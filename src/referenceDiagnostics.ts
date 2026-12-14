import * as vscode from 'vscode';
import { SourceFile } from './design';
import { languageForDocument } from './hdl';
import { isVhdlPath, relativeVhdlPath, vhdlGlob, workspaceRoot } from './projectScope';
import { referenceDependencies, undeclaredReferences } from './undeclared';

const excluded = '**/{node_modules,.git,out,dist,.Xil,*.cache,*.runs,*.sim,ip_user_files}/**';

function source(document: vscode.TextDocument): SourceFile {
  return { uri: document.uri.toString(), name: document.fileName, text: document.getText() };
}

async function findSources(base: vscode.Uri, names: string[], inWorkspace: boolean): Promise<SourceFile[]> {
  const wanted = new Set(names);
  const uris = inWorkspace
    ? await vscode.workspace.findFiles(new vscode.RelativePattern(base, '**/{' + names.flatMap(name => {
      const stem = name.replace(/[a-z]/g, c => '[' + c + c.toUpperCase() + ']');
      return [stem + '.[vV][hH][dD]', stem + '.[vV][hH][dD][lL]'];
    }).join(',') + '}'), excluded, 64)
    : (await vscode.workspace.fs.readDirectory(base))
      .filter(([name, type]) => (type & vscode.FileType.File) && isVhdlPath(name) && wanted.has(name.replace(/\.[^.]+$/, '').toLowerCase()))
      .map(([name]) => vscode.Uri.joinPath(base, name));
  const files = await Promise.all(uris.map(async uri => {
    try {
      return { uri: uri.toString(), name: uri.path, text: Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8') };
    } catch { return undefined; }
  }));
  return files.filter((file): file is SourceFile => file !== undefined);
}

export function registerReferenceDiagnostics(context: vscode.ExtensionContext, sharedFiles: (uri: vscode.Uri) => Promise<SourceFile[]>): void {
  const diagnostic = vscode.languages.createDiagnosticCollection('hdlCodagePersoReferences');
  const watcher = vscode.workspace.createFileSystemWatcher(vhdlGlob);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  let cache: { key: string; files: Promise<SourceFile[]> } | undefined;

  const schedule = () => {
    const request = ++revision;
    clearTimeout(timer);
    const document = vscode.window.activeTextEditor?.document;
    if (!document || !languageForDocument(document) ||
        !vscode.workspace.getConfiguration('hdlCodagePerso', document.uri).get('checkUndeclaredSignals', true)) {
      diagnostic.clear();
      return;
    }
    const version = document.version;
    const active = source(document);
    timer = setTimeout(async () => {
      const current = () => request === revision && document.version === version;
      try {
        const root = workspaceRoot(document.uri);
        const base = root?.uri ?? (document.uri.scheme === 'file' ? vscode.Uri.joinPath(document.uri, '..') : undefined);
        const related = base ? vscode.workspace.textDocuments
          .filter(other => other !== document && languageForDocument(other) && relativeVhdlPath(base, other.uri) !== undefined)
          .map(source) : [];
        let names = referenceDependencies(active, related);
        if (names.length && root) {
          related.push(...await sharedFiles(document.uri).catch(() => []));
          if (!current()) return;
          names = referenceDependencies(active, related);
        }
        if (names.length && base) {
          const unique = [...new Set(names)].sort();
          const key = JSON.stringify([base.toString(), unique]);
          if (cache?.key !== key) cache = { key, files: findSources(base, unique, Boolean(root)).catch(() => []) };
          related.push(...await cache.files);
          if (!current()) return;
        }
        const markers = undeclaredReferences(active, related).map(reference => {
          const range = new vscode.Range(document.positionAt(reference.offset), document.positionAt(reference.offset + reference.name.length));
          const label = reference.formal ? 'Port absent de l’interface instanciée' : 'Port, signal ou autre objet non déclaré';
          const item = new vscode.Diagnostic(range, label + ' : « ' + reference.name + ' ».', vscode.DiagnosticSeverity.Error);
          item.code = 'HDL004';
          item.source = 'VHDL Codage Perso';
          return item;
        });
        if (current()) diagnostic.set(document.uri, markers);
      } catch {
        if (current()) diagnostic.delete(document.uri);
      }
    }, 190);
  };
  const invalidate = () => { cache = undefined; schedule(); };
  context.subscriptions.push(
    diagnostic, watcher,
    watcher.onDidCreate(invalidate), watcher.onDidChange(invalidate), watcher.onDidDelete(invalidate),
    vscode.window.onDidChangeActiveTextEditor(() => { diagnostic.clear(); schedule(); }),
    vscode.workspace.onDidOpenTextDocument(document => { if (languageForDocument(document)) schedule(); }),
    vscode.workspace.onDidChangeTextDocument(event => { if (languageForDocument(event.document) && event.contentChanges.length) schedule(); }),
    vscode.workspace.onDidSaveTextDocument(document => { if (languageForDocument(document)) invalidate(); }),
    vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('hdlCodagePerso.checkUndeclaredSignals')) schedule(); }),
    { dispose: () => { revision++; clearTimeout(timer); } }
  );
  schedule();
}
