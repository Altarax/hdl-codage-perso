import * as vscode from 'vscode';

export interface ProjectFolder { id: string; label: string; depth: number; enabled: boolean; mixed?: boolean; alwaysIncluded?: boolean }
export interface ProjectSelection { key: string; files: readonly vscode.Uri[]; sharedFiles: readonly vscode.Uri[]; includeTestbench: boolean }
interface ScopedFile { uri: vscode.Uri; path: string; folder: string; shared: boolean; bench: boolean }

const generatedExclude = '**/{node_modules,.git,.Xil,out,dist,*.cache,*.runs,*.sim,ip_user_files}/**';
const basicExclude = '**/{node_modules,.git,out,dist}/**';
export const vhdlGlob = '**/*.{[vV][hH][dD],[vV][hH][dD][lL]}';
export const sharedPackageGlob = '[cC][oO][mM][mM][oO][nN][sS]/[pP][aA][cC][kK][aA][gG][eE]/' + vhdlGlob;
export const isVhdlPath = (path: string): boolean => /\.(?:vhd|vhdl)$/i.test(path);
export const isTestbenchName = (name: string): boolean => /(?:^tb_|_tb$)/i.test(name.replace(/\.(?:vhd|vhdl)$/i, ''));
export const isSharedPackage = (path: string): boolean => /^commons\/package\//i.test(path);
const isBenchFolder = (path: string) => /(?:^|\/)testbench(?:\/|$)/i.test(path);
const isImplementationFolder = (path: string) => /(?:^|\/)impl[eé]mentation(?:\/|$)/i.test(path);
const cancelled = (token: vscode.CancellationToken) => { if (token.isCancellationRequested) throw new vscode.CancellationError(); };
const pathKey = (uri: vscode.Uri, path: string) => uri.scheme === 'file' && process.platform === 'win32' ? path.toLowerCase() : path;
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

export function relativeVhdlPath(root: vscode.Uri, resource: vscode.Uri): string | undefined {
  const prefix = root.path.replace(/\/$/, '') + '/';
  return root.scheme === resource.scheme && root.authority === resource.authority &&
    pathKey(root, resource.path).startsWith(pathKey(root, prefix)) ? resource.path.slice(prefix.length) : undefined;
}

export function workspaceRoot(resource: vscode.Uri): vscode.WorkspaceFolder | undefined {
  return [...(vscode.workspace.workspaceFolders ?? [])].sort((a, b) => b.uri.path.length - a.uri.path.length)
    .find(root => relativeVhdlPath(root.uri, resource) !== undefined);
}

/** Inventory paths without parsing files; selected directories control the source catalogue. */
export class ProjectScope {
  private inventory?: { key: string; files: ScopedFile[] };
  private generation = 0;
  private rootKey = '';
  private activeBranch = '';
  private activeBench = false;
  private directoryPaths = new Map<string, string>();
  private readonly overrides = new Map<string, boolean>();

  constructor(saved: Record<string, boolean> = {}) {
    for (const [id, enabled] of Object.entries(saved)) if (typeof enabled === 'boolean') this.overrides.set(id, enabled);
  }

  invalidate(): void { this.inventory = undefined; this.generation++; }

  private id(path: string): string { return JSON.stringify([this.rootKey, path]); }

  private enabled(path: string): boolean {
    for (let folder = path;; folder = parent(folder)) {
      const value = this.overrides.get(this.id(folder));
      if (value !== undefined) return value;
      if (!folder.includes('/')) return folder === this.activeBranch && !isImplementationFolder(path);
    }
  }

  get folders(): ProjectFolder[] {
    const folders = new Map<string, ProjectFolder>();
    for (const [path, label] of this.directoryPaths) folders.set(path, {
      id: this.id(path), label,
      depth: path ? path.split('/').length - 1 : 0, enabled: this.enabled(path)
    });
    const sort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || a.localeCompare(b);
    const ordered: ProjectFolder[] = [];
    const children = new Map<string, string[]>();
    for (const path of [...folders.keys()].sort(sort)) {
      if (!path) continue;
      const key = parent(path);
      const group = children.get(key) ?? [];
      group.push(path); children.set(key, group);
    }
    const visit = (path: string): boolean => {
      const folder = folders.get(path)!;
      ordered.push(folder);
      for (const child of children.get(path) ?? []) {
        const mixed = visit(child);
        if (mixed || folders.get(child)!.enabled !== folder.enabled) folder.mixed = true;
      }
      return folder.mixed === true;
    };
    if (folders.has('')) ordered.push(folders.get('')!);
    for (const path of children.get('') ?? []) visit(path);
    const shared = this.inventory?.files.find(file => file.shared);
    if (shared) ordered.unshift({ id: this.id('commons/package'), label: 'commons/package', depth: 0, enabled: true, alwaysIncluded: true });
    return ordered;
  }

  setEnabled(id: string, enabled: boolean): boolean {
    const folder = [...this.directoryPaths.keys()].find(path => this.id(path) === id);
    if (folder === undefined) return false;
    let changed = this.overrides.get(id) !== enabled;
    for (const path of this.directoryPaths.keys()) if (folder && path.startsWith(folder + '/')) {
      changed = this.overrides.delete(this.id(path)) || changed;
    }
    this.overrides.set(id, enabled);
    return changed;
  }

  get preferences(): Record<string, boolean> { return Object.fromEntries(this.overrides); }

  get selection(): ProjectSelection {
    const files: vscode.Uri[] = [], sharedFiles: vscode.Uri[] = [];
    let includeTestbench = this.activeBench;
    for (const file of this.inventory?.files ?? []) {
      if (file.shared) sharedFiles.push(file.uri);
      else if (!this.enabled(file.folder) || (!this.activeBench && !file.bench && isTestbenchName(file.path.split('/').pop() ?? ''))) continue;
      if (file.bench) includeTestbench = true;
      files.push(file.uri);
    }
    return { key: JSON.stringify([this.generation, files.map(uri => uri.toString()), includeTestbench]), files, sharedFiles, includeTestbench };
  }

  async discover(includeGenerated: boolean, token: vscode.CancellationToken, sourceUri?: vscode.Uri): Promise<void> {
    cancelled(token);
    if (!sourceUri || sourceUri.scheme === 'untitled') {
      this.inventory = undefined; this.directoryPaths.clear(); this.activeBench = false;
      return;
    }
    const workspace = workspaceRoot(sourceUri);
    const root = workspace?.uri ?? vscode.Uri.joinPath(sourceUri, '..');
    const generation = this.generation;
    const rootKey = root.toString(), key = JSON.stringify([rootKey, includeGenerated]);
    const relative = relativeVhdlPath(root, sourceUri) ?? '';
    if (this.inventory?.key !== key) {
      const exclude = includeGenerated ? basicExclude : generatedExclude;
      const uris = workspace
        ? await vscode.workspace.findFiles(new vscode.RelativePattern(root, vhdlGlob), exclude, undefined, token)
        : (await vscode.workspace.fs.readDirectory(root))
          .filter(([name, type]) => (type & vscode.FileType.File) !== 0 && isVhdlPath(name))
          .map(([name]) => vscode.Uri.joinPath(root, name));
      cancelled(token);
      if (generation !== this.generation) throw new vscode.CancellationError();
      const files: ScopedFile[] = [];
      for (const uri of uris) {
        const path = relativeVhdlPath(root, uri);
        if (!path || !isVhdlPath(path)) continue;
        const folder = pathKey(root, parent(path));
        files.push({ uri, path, folder, shared: isSharedPackage(path), bench: isBenchFolder(folder) });
      }
      files.sort((a, b) => a.path.localeCompare(b.path));
      this.inventory = { key, files };
      this.directoryPaths = new Map();
      for (const file of files) {
        if (file.shared) continue;
        let displayPath = parent(file.path);
        for (let path = file.folder;; path = parent(path)) {
          if (!this.directoryPaths.has(path)) this.directoryPaths.set(path, displayPath.split('/').pop() || 'À la racine');
          if (!path.includes('/')) break;
          displayPath = parent(displayPath);
        }
      }
    }
    this.rootKey = rootKey;
    this.activeBranch = pathKey(root, parent(relative).split('/')[0]);
    this.activeBench = isBenchFolder(relative) || isTestbenchName(relative.split('/').pop() ?? '');
  }
}
