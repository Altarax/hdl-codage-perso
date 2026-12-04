import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import { buildDashboard, DashboardData, designUnits, entityUnits, SourceFile, SourceLocation } from './design';
import { languageForDocument, wordAt } from './hdl';
import { ProjectIndex } from './project';
import { isSharedPackage, isVhdlPath, ProjectScope, relativeVhdlPath, sharedPackageGlob, vhdlGlob, workspaceRoot } from './projectScope';
import { maskVhdl } from './vhdlSyntax';

const choices = [
  { key: 'connections', label: 'Connexions des signaux', description: 'Sources, destinations et ports associés' },
  { key: 'fsm', label: 'Machines d’état (FSM)', description: 'États, transitions et conditions reconnues' },
  { key: 'hierarchy', label: 'Hiérarchie des instances', description: 'Entités et sous-instances du design' },
  { key: 'signals', label: 'Ports et signaux', description: 'Sens, types et accès au code' }
] as const;
type ViewKey = typeof choices[number]['key'];
export interface ExplorerPreferences { views: Record<ViewKey, boolean>; activeView: ViewKey; layout: 'single' | 'split'; splitRatio: number; layoutVersion: number }
const defaults: ExplorerPreferences = { views: { connections: true, fsm: true, hierarchy: false, signals: true }, activeView: 'connections', layout: 'split', splitRatio: 50, layoutVersion: 2 };

export class VhdlExplorer implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private sourceEditor?: vscode.TextEditor;
  private ready = false;
  private preferences: ExplorerPreferences;
  private selectedSignal = '';
  private selectedArchitecture = '';
  private current?: DashboardData;
  private sourceUris = new Set<string>();
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private revision = 0;
  private readonly project = new ProjectIndex();
  private readonly scope: ProjectScope;
  private readonly sharedPackageCache = new Map<string, SourceFile[]>();
  private folderCancellation?: vscode.CancellationTokenSource;
  private projectLinks?: { uri: string; architecture: string; signal: string; sourceUris: string[] };
  private projectPaused = false;
  private includeGenerated = false;
  private projectCancellation?: vscode.CancellationTokenSource;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);

  constructor(private readonly context: vscode.ExtensionContext) {
    const saved = context.workspaceState.get<ExplorerPreferences>('vhdlExplorer.preferences');
    this.preferences = {
      views: { ...defaults.views, ...saved?.views },
      activeView: choices.some(choice => choice.key === saved?.activeView) ? saved!.activeView : defaults.activeView,
      // Adopt the requested shared default once, including existing 0.7.0 workspaces.
      // Later explicit choices of a single view are still remembered.
      layout: saved?.layoutVersion === defaults.layoutVersion && saved.layout === 'single' ? 'single' : defaults.layout,
      layoutVersion: defaults.layoutVersion,
      splitRatio: typeof saved?.splitRatio === 'number' && Number.isFinite(saved.splitRatio) ? Math.max(25, Math.min(75, saved.splitRatio)) : 50
    };
    this.includeGenerated = context.workspaceState.get<boolean>('vhdlExplorer.includeGenerated') ?? false;
    this.scope = new ProjectScope(context.workspaceState.get<Record<string, boolean>>('vhdlExplorer.projectFolders'));
    this.status.text = '$(circuit-board) VHDL'; this.status.tooltip = 'Ouvrir l’explorateur VHDL'; this.status.command = 'hdlCodagePerso.openExplorer';
    this.capture(vscode.window.activeTextEditor);
    this.disposables.push(this.status,
      vscode.window.onDidChangeActiveTextEditor(editor => { if (editor) { this.capture(editor); this.schedule(); } }),
      vscode.window.onDidChangeTextEditorSelection(event => { void this.traceMouseSelection(event).catch(error => this.reportError(error)); }),
      vscode.workspace.onDidChangeTextDocument(event => {
        if (event.document.uri.toString() === this.sourceEditor?.document.uri.toString()) this.schedule();
        const root = workspaceRoot(event.document.uri);
        if (root && isSharedPackage(relativeVhdlPath(root.uri, event.document.uri) ?? '')) {
          this.sharedPackageCache.delete(root.uri.toString());
        }
        if (this.panel && isVhdlPath(event.document.uri.path) && root?.uri.toString() === (this.sourceEditor && workspaceRoot(this.sourceEditor.document.uri)?.uri.toString())
          && event.document.uri.toString() !== this.sourceEditor?.document.uri.toString()) { this.resetProject(); this.schedule(); }
      })
    );
    const watcher = vscode.workspace.createFileSystemWatcher(vhdlGlob);
    const refreshFile = (uri: vscode.Uri, inventoryChanged: boolean) => {
      const source = this.sourceEditor?.document.uri;
      const root = source && workspaceRoot(source);
      if (!root || relativeVhdlPath(root.uri, uri) === undefined) return;
      this.sharedPackageCache.delete(root.uri.toString());
      if (!this.panel) return;
      if (inventoryChanged) this.scope.invalidate();
      this.resetProject(); this.schedule();
    };
    this.disposables.push(watcher, watcher.onDidCreate(uri => refreshFile(uri, true)),
      watcher.onDidDelete(uri => refreshFile(uri, true)), watcher.onDidChange(uri => refreshFile(uri, false)));
  }

  private capture(editor?: vscode.TextEditor): boolean {
    // VS Code clears activeTextEditor while the webview has focus. Keep its source then.
    if (!editor) return false;
    if (!languageForDocument(editor.document)) { this.sourceEditor = undefined; this.current = undefined; this.status.hide(); return true; }
    const changedFile = this.sourceEditor?.document.uri.toString() !== editor.document.uri.toString();
    this.sourceEditor = editor; this.status.show();
    if (changedFile) {
      this.folderCancellation?.cancel();
      this.selectedArchitecture = '';
      this.selectedSignal = wordAt(editor.document, editor.selection.active) ?? '';
    }
    return changedFile;
  }

  private async traceMouseSelection(event: vscode.TextEditorSelectionChangeEvent): Promise<void> {
    // VS Code exposes mouse selections rather than a native double-click event.
    // Only reuse a double-click to trace when the explorer is already open.
    if (!this.panel) return;
    if (event.kind !== vscode.TextEditorSelectionChangeKind.Mouse || event.selections.length !== 1) return;
    const editor = event.textEditor, document = editor.document, selection = event.selections[0];
    if (!languageForDocument(document) || selection.isEmpty || !selection.isSingleLine) return;
    const name = document.getText(selection);
    if (!/^[a-z][\w]*$/i.test(name)) return;
    const word = document.getWordRangeAtPosition(selection.start, /[a-z][\w]*/i);
    if (!word?.isEqual(selection)) return;
    const text = document.getText(), offset = document.offsetAt(selection.start);
    if (maskVhdl(text).slice(offset, offset + name.length).toLowerCase() !== name.toLowerCase()) return;
    const file = { uri: document.uri.toString(), name: vscode.workspace.asRelativePath(document.uri), text };
    const architectures = designUnits(file);
    const matching = architectures.filter(architecture => architecture.signals.some(signal => signal.name.toLowerCase() === name.toLowerCase()));
    // Entity ports precede their architecture. Resolve their declaration as well
    // as references inside an architecture, without scanning other project files.
    const containing = architectures.find(architecture => offset >= architecture.start && offset < architecture.end);
    const declarations = matching.filter(architecture => architecture.signals.some(signal => signal.name.toLowerCase() === name.toLowerCase() && signal.location.line === selection.start.line));
    const architecture = containing ?? declarations.find(value => value.id === this.selectedArchitecture) ?? declarations[0];
    const symbol = architecture?.signals.find(signal => signal.name.toLowerCase() === name.toLowerCase());
    if (!architecture || (!symbol && !this.current?.signals.some(port => port.name.toLowerCase() === name.toLowerCase() && this.current?.uri === file.uri && this.current.architecture === architecture.id))) return;
    this.capture(editor);
    this.selectedArchitecture = architecture.id;
    await this.show(symbol?.name ?? name, document.uri);
    await this.persist();
  }

  async showDemo(): Promise<void> {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(this.context.extensionUri, 'examples', 'controller.vhd'));
    const offset = document.getText().indexOf('architecture rtl of controller');
    const point = document.positionAt(offset);
    this.sourceEditor = await vscode.window.showTextDocument(document, { viewColumn: this.sourceEditor?.viewColumn ?? vscode.ViewColumn.One, selection: new vscode.Range(point, point) });
    this.selectedArchitecture = 'controller.rtl'; this.selectedSignal = 'valid_s';
    await this.show('valid_s');
  }

  private schedule(): void {
    if (!this.panel) return;
    this.revision++;
    this.projectCancellation?.cancel();
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => { void this.refresh(); }, 180);
  }

  private async persist(): Promise<void> { await this.context.workspaceState.update('vhdlExplorer.preferences', this.preferences); }

  private async sharedPackageSources(resource: vscode.Uri): Promise<SourceFile[]> {
    const root = workspaceRoot(resource);
    if (!root) return [];
    const key = root.uri.toString(), cached = this.sharedPackageCache.get(key);
    if (cached) return cached;
    const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(root, sharedPackageGlob));
    const files = await Promise.all(uris.map(async uri => {
      try {
        const openDocument = vscode.workspace.textDocuments.find(document => document.uri.toString() === uri.toString());
        const text = openDocument?.getText() ?? Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
        return { uri: uri.toString(), name: vscode.workspace.asRelativePath(uri), text };
      }
      catch { return undefined; }
    }));
    const result = files.filter((file): file is SourceFile => Boolean(file));
    this.sharedPackageCache.set(key, result);
    return result;
  }

  async sharedPackageFiles(resource: vscode.Uri): Promise<SourceFile[]> {
    return this.sharedPackageSources(resource);
  }

  async chooseViews(): Promise<void> {
    await this.show();
  }

  async traceSignalAtCursor(editor = vscode.window.activeTextEditor): Promise<void> {
    if (!editor || !languageForDocument(editor.document)) { await this.show(); return; }
    const { document, selection } = editor;
    const range = selection.isEmpty ? document.getWordRangeAtPosition(selection.active, /[a-z][\w]*/i) : selection;
    if (!range || !range.isSingleLine) { await this.show(undefined, document.uri); return; }
    const name = document.getText(range), offset = document.offsetAt(range.start);
    if (!/^[a-z][\w]*$/i.test(name) || maskVhdl(document.getText()).slice(offset, offset + name.length).toLowerCase() !== name.toLowerCase()) {
      await this.show(undefined, document.uri); return;
    }
    const file = { uri: document.uri.toString(), name: vscode.workspace.asRelativePath(document.uri), text: document.getText() };
    const architectures = designUnits(file);
    const matching = architectures.filter(architecture => architecture.signals.some(signal => signal.name.toLowerCase() === name.toLowerCase()));
    const atCursor = document.offsetAt(selection.active);
    const architecture = matching.find(value => atCursor >= value.start && atCursor < value.end) ?? matching.find(value => value.id === this.selectedArchitecture) ?? matching[0];
    const symbol = architecture?.signals.find(signal => signal.name.toLowerCase() === name.toLowerCase());
    if (architecture && symbol) this.selectedArchitecture = architecture.id;
    await this.show(symbol?.name ?? name, document.uri);
  }

  async show(signal?: string, resource?: vscode.Uri): Promise<void> {
    const active = vscode.window.activeTextEditor;
    const editor = resource ? active?.document.uri.toString() === resource.toString() ? active : vscode.window.visibleTextEditors.find(candidate => candidate.document.uri.toString() === resource.toString()) : active;
    this.capture(editor);
    this.projectPaused = false;
    if (signal) { this.selectedSignal = signal; this.preferences.views.connections = true; this.preferences.activeView = 'connections'; }
    if (!this.panel) {
      const panel = vscode.window.createWebviewPanel('vhdlExplorer', 'Explorateur VHDL', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
        enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')]
      });
      this.panel = panel; this.ready = false;
      panel.onDidDispose(() => { if (this.panel === panel) { this.panel = undefined; this.ready = false; this.revision++; this.projectCancellation?.cancel(); this.folderCancellation?.cancel(); } });
      panel.webview.onDidReceiveMessage(message => { void this.receive(message).catch(error => this.reportError(error)); });
      const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(media, 'explorer.html'));
      const nonce = randomBytes(16).toString('hex');
      if (this.panel !== panel) return;
      panel.webview.html = Buffer.from(bytes).toString('utf8')
        .replaceAll('{{cspSource}}', panel.webview.cspSource)
        .replaceAll('{{nonce}}', nonce)
        .replaceAll('{{styleUri}}', panel.webview.asWebviewUri(vscode.Uri.joinPath(media, 'explorer.css')).toString())
        .replaceAll('{{fsmLayoutUri}}', panel.webview.asWebviewUri(vscode.Uri.joinPath(media, 'fsm-layout.js')).toString())
        .replaceAll('{{scriptUri}}', panel.webview.asWebviewUri(vscode.Uri.joinPath(media, 'explorer.js')).toString());
    } else this.panel.reveal(undefined, true);
    await this.refresh();
    if (signal && this.ready) await this.panel?.webview.postMessage({ type: 'revealConnections' });
  }

  private async refresh(): Promise<void> {
    const panel = this.panel;
    if (!panel || !this.ready) return;
    if (this.refreshTimer) { clearTimeout(this.refreshTimer); this.refreshTimer = undefined; }
    this.projectCancellation?.cancel();
    const revision = ++this.revision;
    try {
      const editor = this.sourceEditor;
      const source = editor ? { uri: editor.document.uri.toString(), name: vscode.workspace.asRelativePath(editor.document.uri), text: editor.document.getText() } : undefined;
      const offset = editor?.document.offsetAt(editor.selection.active) ?? 0;
      if (source) await panel.webview.postMessage({ type: 'loading', file: source.name, uri: source.uri, preferences: this.preferences });
      if (revision !== this.revision || panel !== this.panel) return;
      // The active file buffer remains authoritative; only the fixed common package folder is added as context.
      const shared = source ? await this.sharedPackageSources(vscode.Uri.parse(source.uri)) : [];
      if (revision !== this.revision || panel !== this.panel) return;
      const sources = source ? [source, ...shared] : [];
      this.sourceUris = new Set(sources.map(source => source.uri));
      this.current = buildDashboard(sources, source?.uri ?? '', this.selectedArchitecture, this.selectedSignal, offset, this.preferences.views);
      if (this.projectLinks?.uri === this.current.uri && this.projectLinks.architecture === this.current.architecture && this.projectLinks.signal === this.current.selectedSignal) this.projectLinks.sourceUris.forEach(uri => this.sourceUris.add(uri));
      const resolveInterface = source && this.current.architecture && (this.preferences.views.signals || this.preferences.views.connections)
        && !this.current.signals.some(symbol => symbol.kind === 'port')
        && !entityUnits(source).some(unit => this.current?.architecture.startsWith(unit.id));
      const searchProject = this.preferences.views.connections && !this.projectPaused && Boolean(source && this.current.architecture);
      await panel.webview.postMessage({ type: 'model', data: this.current, preferences: this.preferences, includeGenerated: this.includeGenerated, projectStatus: !this.preferences.views.connections ? 'disabled' : this.projectPaused ? 'paused' : searchProject ? 'loading' : 'idle' });
      if (searchProject || (resolveInterface && !this.projectPaused)) void this.refreshProject(revision, resolveInterface ? sources : undefined);
    } catch (error) { if (revision === this.revision) this.reportError(error); }
  }

  private async refreshProject(revision = this.revision, resolveInterface?: SourceFile[]): Promise<void> {
    if ((!this.preferences.views.connections && !resolveInterface) || this.projectPaused) return;
    this.projectCancellation?.cancel(); this.projectCancellation?.dispose();
    const cancellation = new vscode.CancellationTokenSource(); this.projectCancellation = cancellation;
    const editor = this.sourceEditor, panel = this.panel;
    let current = this.current;
    if (!editor || !current?.architecture || !panel) return;
    const source = { uri: editor.document.uri.toString(), name: vscode.workspace.asRelativePath(editor.document.uri), text: editor.document.getText() };
    const isCurrent = () => !cancellation.token.isCancellationRequested && !this.projectPaused && panel === this.panel && revision === this.revision;
    const progress = (message: string) => { if (isCurrent()) void panel.webview.postMessage({ type: 'projectProgress', message }); };
    try {
      progress('Détection des dossiers VHDL…');
      await this.scope.discover(this.includeGenerated, cancellation.token, editor.document.uri);
      if (!isCurrent()) return;
      await panel.webview.postMessage({ type: 'folders', folders: this.scope.folders });
      if (!isCurrent()) return;
      this.project.setScope(this.scope.selection);
      if (resolveInterface) {
        const ports = await this.project.resolvePorts(source, current.architecture, cancellation.token, progress);
        if (!isCurrent()) return;
        if (ports.length) {
          current = this.current = buildDashboard(resolveInterface, source.uri, current.architecture, this.selectedSignal, 0, this.preferences.views, ports);
          ports.forEach(port => this.sourceUris.add(port.location.uri));
          await panel.webview.postMessage({ type: 'model', data: current, preferences: this.preferences, includeGenerated: this.includeGenerated, projectStatus: this.preferences.views.connections ? 'loading' : 'disabled' });
        }
      }
      if (!isCurrent() || !this.preferences.views.connections) return;
      const data = await this.project.inspect(source, current.architecture, current.selectedSignal, this.includeGenerated, cancellation.token, progress, this.preferences.views.hierarchy);
      if (!isCurrent()) return;
      this.projectLinks = data;
      data.sourceUris.forEach(uri => this.sourceUris.add(uri));
      await panel.webview.postMessage({ type: 'project', data });
    } catch (error) {
      if (!isCurrent()) return;
      console.error('Raccordements VHDL', error);
      await panel.webview.postMessage({ type: 'projectError', message: 'La recherche des raccordements a échoué. Clique sur « Actualiser les connexions » pour réessayer.' });
    }
  }

  private resetProject(): void {
    this.revision++;
    this.projectCancellation?.cancel();
    this.project.invalidate();
    this.projectLinks = undefined;
    this.sourceUris = new Set(this.sourceEditor ? [this.sourceEditor.document.uri.toString()] : []);
    void this.panel?.webview.postMessage({ type: 'projectReset' });
  }

  private async showFolders(): Promise<void> {
    this.folderCancellation?.cancel(); this.folderCancellation?.dispose();
    const cancellation = new vscode.CancellationTokenSource(); this.folderCancellation = cancellation;
    const panel = this.panel, includeGenerated = this.includeGenerated;
    if (!panel) return;
    try {
      await this.scope.discover(includeGenerated, cancellation.token, this.sourceEditor?.document.uri);
      if (cancellation.token.isCancellationRequested || this.panel !== panel || includeGenerated !== this.includeGenerated) return;
      await panel.webview.postMessage({ type: 'folders', folders: this.scope.folders });
    } catch (error) {
      if (cancellation.token.isCancellationRequested || this.panel !== panel) return;
      await panel.webview.postMessage({ type: 'folders', error: 'Dossiers indisponibles. Réessaie en rouvrant ce menu.' });
    }
  }

  private reportError(error: unknown): void {
    console.error('Explorateur VHDL', error);
    void this.panel?.webview.postMessage({ type: 'error', message: 'Le design n’a pas pu être analysé. Clique sur Actualiser pour réessayer.' });
  }

  private async receive(message: unknown): Promise<void> {
    if (!message || typeof message !== 'object') return;
    const value = message as Record<string, unknown>;
    if (value.type === 'ready') { this.ready = true; await this.refresh(); }
    else if (value.type === 'refresh') { this.projectPaused = false; this.folderCancellation?.cancel(); this.scope.invalidate(); this.sharedPackageCache.clear(); this.resetProject(); await this.refresh(); }
    else if (value.type === 'folders') await this.showFolders();
    else if (value.type === 'folderSelection' && Array.isArray(value.folders)) {
      let changed = false;
      for (const item of value.folders) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.enabled !== 'boolean') continue;
        changed = this.scope.setEnabled(item.id, item.enabled) || changed;
      }
      if (!changed) return;
      this.projectPaused = false;
      this.resetProject();
      this.schedule();
      await this.context.workspaceState.update('vhdlExplorer.projectFolders', this.scope.preferences);
      await this.panel?.webview.postMessage({ type: 'folders', folders: this.scope.folders });
    }
    else if (value.type === 'project') {
      if (!this.preferences.views.connections) return;
      this.projectPaused = false;
      const includeGenerated = value.includeGenerated === true;
      this.folderCancellation?.cancel();
      if (this.includeGenerated !== includeGenerated || value.reload === true) { this.scope.invalidate(); this.resetProject(); }
      this.includeGenerated = includeGenerated;
      await this.context.workspaceState.update('vhdlExplorer.includeGenerated', this.includeGenerated);
      await this.refresh();
    } else if (value.type === 'cancelProject') {
      this.projectPaused = true; this.projectCancellation?.cancel();
      await this.panel?.webview.postMessage({ type: 'projectError', projectStatus: 'paused', message: 'Recherche arrêtée. Les vues du fichier actif restent disponibles.' });
    }
    else if (value.type === 'presentation') {
      if (choices.some(choice => choice.key === value.activeView) && this.preferences.views[value.activeView as ViewKey]) this.preferences.activeView = value.activeView as ViewKey;
      if (value.layout === 'single' || value.layout === 'split') this.preferences.layout = value.layout;
      if (typeof value.splitRatio === 'number' && Number.isFinite(value.splitRatio)) this.preferences.splitRatio = Math.max(25, Math.min(75, value.splitRatio));
      // Layout changes reuse the existing model and never restart project analysis.
      await this.persist();
    }
    else if (value.type === 'views' && value.views && typeof value.views === 'object') {
      const input = value.views as Record<string, unknown>;
      const wasConnected = this.preferences.views.connections;
      for (const option of choices) if (typeof input[option.key] === 'boolean') this.preferences.views[option.key] = input[option.key] as boolean;
      if (choices.some(choice => choice.key === value.activeView) && this.preferences.views[value.activeView as ViewKey]) this.preferences.activeView = value.activeView as ViewKey;
      if (!this.preferences.views.connections) this.projectCancellation?.cancel();
      else if (!wasConnected) this.projectPaused = false;
      await this.persist(); await this.refresh();
    } else if (value.type === 'signal' && typeof value.name === 'string' && this.current?.signals.some(signal => signal.name === value.name)) {
      this.selectedSignal = value.name; this.preferences.views.connections = true; this.preferences.activeView = 'connections';
      this.projectPaused = false;
      await this.persist(); await this.refresh();
    } else if (value.type === 'architecture' && typeof value.id === 'string' && this.current?.architectures.some(architecture => architecture.id === value.id)) {
      this.selectedArchitecture = value.id; this.selectedSignal = ''; await this.persist(); await this.refresh();
    } else if (value.type === 'open' && value.location && typeof value.location === 'object') {
      const at = value.location as SourceLocation;
      if (typeof at.uri !== 'string' || !this.sourceUris.has(at.uri) || !Number.isInteger(at.line) || !Number.isInteger(at.character)) return;
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(at.uri));
      const line = Math.max(0, Math.min(at.line, document.lineCount - 1));
      const point = new vscode.Position(line, Math.max(0, Math.min(at.character, document.lineAt(line).text.length)));
      await vscode.window.showTextDocument(document, { viewColumn: this.sourceEditor?.viewColumn ?? vscode.ViewColumn.One, selection: new vscode.Range(point, point), preview: false });
    } else if (value.type === 'demo') await this.showDemo();
    else if (value.type === 'openFile') {
      const files = await vscode.window.showOpenDialog({ filters: { VHDL: ['vhd', 'vhdl'] }, canSelectMany: false, openLabel: 'Explorer ce fichier VHDL' });
      if (files?.[0]) {
        const document = await vscode.workspace.openTextDocument(files[0]);
        this.sourceEditor = await vscode.window.showTextDocument(document, this.sourceEditor?.viewColumn ?? vscode.ViewColumn.One);
        this.selectedArchitecture = ''; this.selectedSignal = ''; await this.refresh();
      }
    }
  }

  dispose(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.projectCancellation?.cancel(); this.projectCancellation?.dispose();
    this.folderCancellation?.cancel(); this.folderCancellation?.dispose();
    this.panel?.dispose(); this.disposables.forEach(disposable => disposable.dispose());
  }
}
