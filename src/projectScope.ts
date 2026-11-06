import * as vscode from 'vscode';

export interface ProjectFolder { id: string; label: string; enabled: boolean; alwaysIncluded?: boolean }
interface Folder { id: string; label: string; defaultEnabled: boolean; alwaysIncluded?: boolean }
interface ScopedFile { uri: vscode.Uri; folder: string }
export interface ProjectSelection { key: string; files: readonly vscode.Uri[]; sharedFiles: readonly vscode.Uri[]; includeTestbench: boolean }

const generatedExclude = '**/{node_modules,.git,.Xil,out,dist,*.cache,*.runs,*.sim,ip_user_files}/**';
const basicExclude = '**/{node_modules,.git,out,dist}/**';
/** Match the entity name or the file stem, never an unrelated parent path. */
export const isTestbenchName = (name: string): boolean => /(?:^tb_|_tb$)/i.test(name.replace(/\.(?:vhd|vhdl)$/i, ''));
const cancelled = (token: vscode.CancellationToken) => { if (token.isCancellationRequested) throw new vscode.CancellationError(); };
const pathKey = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;
const vhdlGlob = '*.{vhd,vhdl,VHD,VHDL}';

/** Discover file names first. Excluded folders never reach the VHDL catalogue. */
export class ProjectScope {
  private inventoryKey?: string;
  private generation = 0;
  private files: ScopedFile[] = [];
  private sharedFiles: vscode.Uri[] = [];
  private activeMaster?: 'modules' | 'testbench';
  private groups = new Map<string, Folder>();
  private readonly overrides = new Map<string, boolean>();

  constructor(saved: Record<string, boolean> = {}) {
    for (const [id, enabled] of Object.entries(saved)) if (typeof enabled === 'boolean') this.overrides.set(id, enabled);
  }

  invalidate(): void { this.inventoryKey = undefined; this.generation++; }

  get folders(): ProjectFolder[] {
    return [...this.groups.values()].map(folder => ({ id: folder.id, label: folder.label, enabled: folder.alwaysIncluded || (this.overrides.get(folder.id) ?? folder.defaultEnabled), alwaysIncluded: folder.alwaysIncluded }));
  }

  setEnabled(id: string, enabled: boolean): boolean {
    const folder = this.groups.get(id);
    if (!folder || folder.alwaysIncluded || (this.overrides.get(id) ?? folder.defaultEnabled) === enabled) return false;
    this.overrides.set(id, enabled); return true;
  }

  get preferences(): Record<string, boolean> { return Object.fromEntries(this.overrides); }

  get selection(): ProjectSelection {
    const enabled = new Set(this.folders.filter(folder => folder.enabled).map(folder => folder.id));
    return {
      key: JSON.stringify([this.inventoryKey, this.generation, [...enabled].sort()]),
      files: this.files.filter(file => enabled.has(file.folder)).map(file => file.uri),
      sharedFiles: this.sharedFiles,
      includeTestbench: this.activeMaster === 'testbench'
    };
  }

  async discover(includeGenerated: boolean, token: vscode.CancellationToken, sourceUri?: vscode.Uri): Promise<void> {
    cancelled(token);
    const roots = [...(vscode.workspace.workspaceFolders ?? [])].sort((a, b) => b.uri.path.length - a.uri.path.length);
    const sourceRoot = sourceUri && roots.find(candidate => candidate.uri.scheme === sourceUri.scheme && candidate.uri.authority === sourceUri.authority && pathKey(sourceUri.path).startsWith(pathKey(candidate.uri.path.replace(/\/$/, '') + '/')));
    const relative = sourceRoot && sourceUri ? sourceUri.path.slice(sourceRoot.uri.path.replace(/\/$/, '').length + 1) : '';
    const segments = relative.split('/').filter(Boolean);
    const rootFolder = segments[0] ?? '';
    const master = /^modules$/i.test(rootFolder) ? 'modules' : /^testbench$/i.test(rootFolder) ? 'testbench' : undefined;
    const key = JSON.stringify([includeGenerated, sourceRoot?.uri.toString(), master, rootFolder]);
    if (this.inventoryKey === key) return;
    const generation = this.generation;
    const exclude = includeGenerated ? basicExclude : generatedExclude;
    const patterns: Array<{ kind: 'master' | 'shared'; pattern: string }> = [];
    if (sourceRoot && master) patterns.push({ kind: 'master', pattern: `${rootFolder}/**/${vhdlGlob}` });
    if (sourceRoot) patterns.push({ kind: 'shared', pattern: `commons/package/**/${vhdlGlob}` });
    const found = await Promise.all(patterns.map(async item => ({
      kind: item.kind,
      uris: await vscode.workspace.findFiles(new vscode.RelativePattern(sourceRoot!, item.pattern), exclude, undefined, token)
    })));
    cancelled(token);
    if (generation !== this.generation) throw new vscode.CancellationError();
    const groups = new Map<string, Folder>(), files: ScopedFile[] = [], sharedFiles: vscode.Uri[] = [];
    const masterId = sourceRoot && master ? JSON.stringify([sourceRoot.uri.toString(), master]) : undefined;
    const sharedId = sourceRoot ? JSON.stringify([sourceRoot.uri.toString(), 'commons/package']) : undefined;
    if (masterId && master) groups.set(masterId, { id: masterId, label: `${sourceRoot!.name} / ${master}`, defaultEnabled: true });
    if (sharedId) groups.set(sharedId, { id: sharedId, label: `${sourceRoot!.name} / commons/package`, defaultEnabled: true, alwaysIncluded: true });
    const seen = new Set<string>();
    for (const result of found) for (const uri of result.uris) {
      const id = result.kind === 'shared' ? sharedId : masterId;
      if (!id || seen.has(uri.toString())) continue;
      seen.add(uri.toString());
      if (result.kind === 'shared') sharedFiles.push(uri);
      // Testbench source is included only when it is the active master folder.
      else if (master === 'testbench' || !isTestbenchName(uri.path.split('/').pop() ?? '')) files.push({ uri, folder: id });
    }
    cancelled(token);
    this.files = files;
    this.sharedFiles = sharedFiles;
    this.activeMaster = master;
    this.groups = groups;
    this.inventoryKey = key;
  }
}
