import * as vscode from 'vscode';
import { collectDeclarations, HdlDeclaration, languageForDocument, maskCommentsAndStrings, wordAt } from './hdl';
import { buildDashboard, designUnits, packageConstants, parseArchitectures, PackageConstant, SourceFile } from './design';
import { lintDocument } from './linter';
import { VhdlExplorer } from './explorer';
import { registerUpdater } from './updater';
import { formatVhdl } from './formatter';
import { registerReferenceDiagnostics } from './referenceDiagnostics';

interface DocumentSnapshot {
  version: number;
  clean: string;
  declarations: HdlDeclaration[];
}

const diagnostics = vscode.languages.createDiagnosticCollection('hdlCodagePerso');
let snapshots = new WeakMap<vscode.TextDocument, DocumentSnapshot>();

class UnusedFileDecorationProvider implements vscode.FileDecorationProvider {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
  readonly onDidChangeFileDecorations = this.changeEmitter.event;
  private readonly unusedFiles = new Set<string>();

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (!this.unusedFiles.has(uri.toString())) return undefined;
    return {
      color: new vscode.ThemeColor('editorWarning.foreground'),
      tooltip: 'Signal ou port non utilisé dans ce fichier.'
    };
  }

  update(uri: vscode.Uri, hasUnusedSignals: boolean): void {
    const key = uri.toString();
    const isDecorated = this.unusedFiles.has(key);
    if (isDecorated === hasUnusedSignals) return;
    if (hasUnusedSignals) this.unusedFiles.add(key);
    else this.unusedFiles.delete(key);
    this.changeEmitter.fire(uri);
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}

function snapshot(document: vscode.TextDocument): DocumentSnapshot {
  const cached = snapshots.get(document);
  if (cached?.version === document.version) return cached;
  const text = document.getText();
  const value = {
    version: document.version,
    clean: maskCommentsAndStrings(text),
    declarations: collectDeclarations(text, document.uri.toString())
  };
  snapshots.set(document, value);
  return value;
}

function unusedSignalDiagnostics(document: vscode.TextDocument): vscode.Diagnostic[] {
  const file: SourceFile = { uri: document.uri.toString(), name: vscode.workspace.asRelativePath(document.uri), text: document.getText() };
  const architectures = parseArchitectures(file);
  if (!architectures.length) return [];
  const clean = snapshot(document).clean;
  const occurrences = new Map<string, Map<string, number[]>>();
  for (const architecture of architectures) {
    const byName = new Map<string, number[]>();
    const body = clean.slice(architecture.start, architecture.end);
    for (const match of body.matchAll(/[a-z][\w]*/gi)) {
      const name = match[0].toLowerCase(), offsets = byName.get(name) ?? [];
      offsets.push(architecture.start + (match.index ?? 0));
      byName.set(name, offsets);
    }
    occurrences.set(architecture.id, byName);
  }
  const reported = new Set<string>();
  const diagnostics: vscode.Diagnostic[] = [];
  for (const architecture of architectures) for (const symbol of architecture.signals) {
    if (symbol.kind !== 'signal' && symbol.kind !== 'port') continue;
    const key = symbol.kind === 'port'
      ? `port:${architecture.entity.toLowerCase()}:${symbol.location.line}:${symbol.location.character}:${symbol.name.toLowerCase()}`
      : `signal:${architecture.id}:${symbol.location.line}:${symbol.location.character}:${symbol.name.toLowerCase()}`;
    if (reported.has(key)) continue;
    reported.add(key);
    const scopes = symbol.kind === 'port'
      ? architectures.filter(candidate => candidate.entity.toLowerCase() === architecture.entity.toLowerCase())
      : [architecture];
    const used = scopes.some(scope => (occurrences.get(scope.id)?.get(symbol.name.toLowerCase()) ?? [])
      .some(offset => offset !== document.offsetAt(new vscode.Position(symbol.location.line, symbol.location.character))));
    if (used) continue;
    const start = new vscode.Position(symbol.location.line, symbol.location.character);
    const range = new vscode.Range(start, start.translate(0, symbol.name.length));
    const label = symbol.kind === 'port' ? 'port' : 'signal';
    const diagnostic = new vscode.Diagnostic(range, `Le ${label} « ${symbol.name} » n’est pas utilisé dans le fichier courant.`, vscode.DiagnosticSeverity.Warning);
    diagnostic.code = 'HDL002';
    diagnostic.source = 'VHDL Codage Perso';
    diagnostics.push(diagnostic);
  }
  return diagnostics;
}

function symbolInformation(document: vscode.TextDocument, declaration: HdlDeclaration): vscode.DocumentSymbol {
  const range = new vscode.Range(document.positionAt(declaration.offset), document.positionAt(declaration.endOffset));
  return new vscode.DocumentSymbol(declaration.name, declaration.scope, declaration.kind, range, range);
}

function languageSelector(): vscode.DocumentSelector {
  return [{ language: 'vhdl' }, { pattern: '**/*.{[vV][hH][dD],[vV][hH][dD][lL]}' }];
}

function formattingEdits(document: vscode.TextDocument, tabSize: number): vscode.TextEdit[] {
  if (!languageForDocument(document)) return [];
  const config = vscode.workspace.getConfiguration('hdlCodagePerso.format', document.uri);
  const aligned = formatVhdl(document.getText(), {
    comments: config.get('alignComments', true),
    declarations: config.get('alignDeclarations', true),
    ports: config.get('alignPorts', true),
    tabSize
  });
  return aligned.flatMap((line, index) => {
    const original = document.lineAt(index);
    return original.text === line ? [] : [vscode.TextEdit.replace(original.range, line)];
  });
}

function declarationLocations(document: vscode.TextDocument, name: string): vscode.Location[] {
  const normalized = name.toLowerCase();
  return snapshot(document).declarations.filter(declaration => declaration.name.toLowerCase() === normalized)
    .map(declaration => new vscode.Location(document.uri, new vscode.Range(document.positionAt(declaration.offset), document.positionAt(declaration.endOffset))));
}

function tokenLocations(document: vscode.TextDocument, name: string): vscode.Location[] {
  const matches: vscode.Location[] = [];
  const normalized = name.toLowerCase();
  for (const match of snapshot(document).clean.matchAll(/[a-zA-Z_$][\w$]*/g)) {
    const token = match[0].toLowerCase();
    if (token !== normalized) continue;
    const start = match.index ?? 0;
    matches.push(new vscode.Location(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(start + match[0].length))));
  }
  return matches;
}

export function activate(context: vscode.ExtensionContext): void {
  registerUpdater(context);
  const selector = languageSelector();
  const explorer = new VhdlExplorer(context);
  context.subscriptions.push(explorer);
  registerReferenceDiagnostics(context, uri => explorer.sharedPackageFiles(uri));
  context.subscriptions.push(vscode.languages.registerDocumentFormattingEditProvider(selector, {
    provideDocumentFormattingEdits: (document, options) => formattingEdits(document, options.tabSize)
  }));
  context.subscriptions.push(vscode.commands.registerTextEditorCommand('hdlCodagePerso.formatVhdl', (editor, edit) => {
    const tabSize = typeof editor.options.tabSize === 'number' ? editor.options.tabSize : 4;
    for (const change of formattingEdits(editor.document, tabSize)) edit.replace(change.range, change.newText);
  }));

  const unusedFileDecorations = new UnusedFileDecorationProvider();
  context.subscriptions.push(
    unusedFileDecorations,
    vscode.window.registerFileDecorationProvider(unusedFileDecorations)
  );

  const lintOne = (document: vscode.TextDocument) => {
    if (!languageForDocument(document)) return;
    const unused = unusedSignalDiagnostics(document);
    unusedFileDecorations.update(document.uri, unused.length > 0);
    if (document !== vscode.window.activeTextEditor?.document) return;
    diagnostics.set(document.uri, [...lintDocument(document), ...unused]);
  };

  context.subscriptions.push(diagnostics);
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(lintOne));
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event => lintOne(event.document)));
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(lintOne));
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => {
    diagnostics.clear();
    if (editor) lintOne(editor.document);
  }));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('hdlCodagePerso') && vscode.window.activeTextEditor) lintOne(vscode.window.activeTextEditor.document);
  }));
  for (const document of vscode.workspace.textDocuments) lintOne(document);
  if (vscode.window.activeTextEditor) lintOne(vscode.window.activeTextEditor.document);

  context.subscriptions.push(vscode.languages.registerDocumentSymbolProvider(selector, {
    provideDocumentSymbols(document) {
      const language = languageForDocument(document);
      return language ? snapshot(document).declarations.map(declaration => symbolInformation(document, declaration)) : [];
    }
  }));

  context.subscriptions.push(vscode.languages.registerDefinitionProvider(selector, {
    async provideDefinition(document, position) {
      const language = languageForDocument(document);
      const name = wordAt(document, position);
      if (!language || !name) return undefined;
      return declarationLocations(document, name);
    }
  }));

  context.subscriptions.push(vscode.languages.registerReferenceProvider(selector, {
    async provideReferences(document, position, options) {
      const language = languageForDocument(document);
      const name = wordAt(document, position);
      if (!language || !name) return [];
      const refs = tokenLocations(document, name);
      return options.includeDeclaration ? refs : refs.filter(location => {
        return !snapshot(document).declarations.some(declaration => document.positionAt(declaration.offset).isEqual(location.range.start));
      });
    }
  }));

  context.subscriptions.push(vscode.languages.registerRenameProvider(selector, {
    async prepareRename(document, position) {
      const name = wordAt(document, position);
      if (!name) throw new Error('Aucun identifiant HDL à renommer ici.');
      const range = document.getWordRangeAtPosition(position, /[a-zA-Z_$][\w$]*/);
      if (!range) throw new Error('Aucun identifiant HDL à renommer ici.');
      return { range, placeholder: name };
    },
    async provideRenameEdits(document, position, newName) {
      const language = languageForDocument(document);
      const oldName = wordAt(document, position);
      if (!language || !oldName) return undefined;
      const edit = new vscode.WorkspaceEdit();
      for (const location of tokenLocations(document, oldName)) edit.replace(location.uri, location.range, newName);
      return edit;
    }
  }));

  context.subscriptions.push(vscode.languages.registerHoverProvider(selector, {
    async provideHover(document, position) {
      const language = languageForDocument(document);
      const name = wordAt(document, position);
      if (!language || !name) return undefined;
      const range = document.getWordRangeAtPosition(position, /[a-zA-Z_$][\w$]*/);
      if (!range || snapshot(document).clean.slice(document.offsetAt(range.start), document.offsetAt(range.end)).toLowerCase() !== name.toLowerCase()) return undefined;
      const file: SourceFile = { uri: document.uri.toString(), name: vscode.workspace.asRelativePath(document.uri), text: document.getText() };
      const architectures = designUnits(file);
      const matches = architectures.filter(architecture => architecture.signals.some(signal => signal.name.toLowerCase() === name.toLowerCase()));
      const offset = document.offsetAt(position);
      const architecture = matches.find(value => offset >= value.start && offset < value.end) ?? matches[0];
      const symbol = architecture?.signals.find(signal => signal.name.toLowerCase() === name.toLowerCase());
      let packageConstant: PackageConstant | undefined;
      const declarations = declarationLocations(document, name);
      if (!symbol) {
        packageConstant = packageConstants(file).find(constant => constant.name.toLowerCase() === name.toLowerCase());
        const before = snapshot(document).clean.slice(Math.max(0, document.offsetAt(range.start) - 48), document.offsetAt(range.start));
        const after = snapshot(document).clean.slice(document.offsetAt(range.end), document.offsetAt(range.end) + 48);
        const looksLikeValue = /(?:<=|:=|=>|=|,)\s*$/.test(before) || /^\s*(?:=>|=|,|\))/.test(after) || /\bwhen\s+[^;]*$/i.test(before);
        if (!packageConstant && !declarations.length && looksLikeValue) {
          const packages = await explorer.sharedPackageFiles(document.uri);
          packageConstant = packages.flatMap(packageConstants).find(constant => constant.name.toLowerCase() === name.toLowerCase());
        }
      }
      const hover = new vscode.MarkdownString();
      if (symbol) {
        const signature = symbol.kind === 'port'
          ? `${symbol.direction ?? 'in'} ${symbol.name} : ${symbol.type}${symbol.value ? ` := ${symbol.value}` : ''};`
          : `${symbol.kind} ${symbol.name} : ${symbol.type}${symbol.value ? ` := ${symbol.value}` : ''};`;
        hover.appendCodeblock(signature, language);
        const details: string[] = [];
        if (symbol.kind === 'port') details.push(`Direction du port : ${symbol.direction ?? 'in'}`);
        details.push(`Type : ${symbol.type}`);
        if (symbol.value) details.push(`${symbol.kind === 'constant' ? 'Valeur' : 'Valeur initiale'} : ${symbol.value}`);
        if (architecture && symbol.kind !== 'constant') {
          const dashboard = buildDashboard([file], file.uri, architecture.id, symbol.name, offset, { connections: true, fsm: false, hierarchy: false, signals: false });
          const related = dashboard.connections.connections.filter(connection =>
            connection.kind === 'assignment' && connection.to.toLowerCase() === symbol.name.toLowerCase()
            || connection.kind === 'port' && (connection.from.toLowerCase() === symbol.name.toLowerCase() || connection.to.toLowerCase() === symbol.name.toLowerCase())
          );
          const lines = [...new Set(related.map(connection => connection.detail))].slice(0, 5);
          if (lines.length) details.push(`Affectations ou raccordements locaux :\n${lines.map(line => `  ${line}`).join('\n')}`);
          if (symbol.kind === 'port' && symbol.direction === 'in' && !lines.length) details.push('Valeur fournie par le module parent ; aucun raccordement local détecté.');
        }
        if (details.length) hover.appendText(`\n\n${details.join('\n')}`);
      } else if (packageConstant) {
        hover.appendCodeblock(`constant ${packageConstant.name} : ${packageConstant.type ?? 'type inconnu'} := ${packageConstant.value};`, language);
        hover.appendText(`\n\nValeur : ${packageConstant.value}`);
      } else {
        hover.appendCodeblock(name, language);
      }
      if (declarations.length) {
        hover.appendMarkdown(`\n\nDéclaration trouvée dans **${declarations.length}** emplacement(s).`);
        const first = declarations[0];
        hover.appendMarkdown(`\n\n${vscode.workspace.asRelativePath(first.uri)}:${first.range.start.line + 1}`);
      } else if (packageConstant) {
        hover.appendMarkdown(`Déclaration trouvée dans **${packageConstant.file}**:${packageConstant.location.line + 1}.`);
      } else {
        hover.appendText('\n\nAucune déclaration trouvée dans ce fichier VHDL.');
      }
      return new vscode.Hover(hover);
    }
  }));

  context.subscriptions.push(vscode.languages.registerCodeActionsProvider(selector, {
    provideCodeActions(document, range, actionContext) {
      const actions: vscode.CodeAction[] = [];
      for (const item of actionContext.diagnostics) {
        if (item.code === 'HDL001' && item.range.start.line < document.lineCount) {
          const action = new vscode.CodeAction('Supprimer les espaces de fin', vscode.CodeActionKind.QuickFix);
          action.diagnostics = [item];
          action.isPreferred = true;
          const line = document.lineAt(item.range.start.line);
          action.edit = new vscode.WorkspaceEdit();
          action.edit.delete(document.uri, new vscode.Range(item.range.start.line, line.text.search(/\s+$/), item.range.start.line, line.text.length));
          actions.push(action);
        }
      }
      return actions;
    }
  }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }));

  const lintActiveFile = () => {
    const document = vscode.window.activeTextEditor?.document;
    if (document && languageForDocument(document)) {
      lintOne(document);
      void vscode.window.showInformationMessage('Vérification du fichier VHDL actif terminée.');
    }
  };
  context.subscriptions.push(vscode.commands.registerCommand('hdlCodagePerso.lintActiveFile', lintActiveFile));
  // Compatibility with older keybindings: this command now also stays in the active file.
  context.subscriptions.push(vscode.commands.registerCommand('hdlCodagePerso.lintWorkspace', lintActiveFile));

  context.subscriptions.push(vscode.commands.registerCommand('hdlCodagePerso.openRules', async () => {
    await vscode.commands.executeCommand('workbench.action.openSettings', 'hdlCodagePerso');
  }));

  context.subscriptions.push(vscode.commands.registerCommand('hdlCodagePerso.openExplorer', (resource?: vscode.Uri) => explorer.show(undefined, resource)));
  context.subscriptions.push(vscode.commands.registerCommand('hdlCodagePerso.openDemo', () => explorer.showDemo()));
  context.subscriptions.push(vscode.commands.registerCommand('hdlCodagePerso.chooseViews', () => explorer.chooseViews()));
  context.subscriptions.push(vscode.commands.registerCommand('hdlCodagePerso.traceSignal', () => explorer.traceSignalAtCursor()));
}

export function deactivate(): void {
  snapshots = new WeakMap();
}
