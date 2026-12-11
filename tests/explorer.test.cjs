const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const Module = require('node:module');
const fixture = fs.readFileSync('examples/controller.vhd', 'utf8');
const noop = () => ({ dispose() {} });
const uri = value => {
  const parsed = new URL(value);
  return { toString: () => value, get fsPath() { return fileURLToPath(value); }, path: parsed.pathname, scheme: parsed.protocol.slice(0, -1), authority: parsed.host };
};
class Position { constructor(line, character) { this.line = line; this.character = character; } }
class Range { constructor(start, end) { this.start = start; this.end = end; } }
let activePanel;
let createCount = 0;
const shownFiles = [];
const doc = {
  uri: uri('file:///project/controller.vhd'), fileName: 'controller.vhd', languageId: 'vhdl', lineCount: fixture.split('\n').length,
  getText: range => !range ? fixture : fixture.slice(doc.offsetAt(range.start), doc.offsetAt(range.end)),
  offsetAt: point => fixture.split('\n').slice(0, point.line).reduce((offset, text) => offset + text.length + 1, 0) + point.character,
  positionAt: offset => { const before = fixture.slice(0, offset).split('\n'); return new Position(before.length - 1, before.at(-1).length); },
  lineAt: line => ({ text: fixture.split('\n')[line] }),
  getWordRangeAtPosition: point => { const offset = doc.offsetAt(point); const match = [...fixture.matchAll(/[a-z][\w]*/gi)].find(item => item.index <= offset && item.index + item[0].length >= offset); return match ? new Range(doc.positionAt(match.index), doc.positionAt(match.index + match[0].length)) : undefined; }
};
const editor = { document: doc, selection: { active: doc.positionAt(fixture.indexOf('valid_s <= start_i')) }, viewColumn: 1 };
const mock = {
  CancellationTokenSource: class { token = { isCancellationRequested: false }; cancel() { this.token.isCancellationRequested = true; } dispose() {} },
  CancellationError: class extends Error {},
  Uri: { parse: uri, joinPath: (base, ...parts) => uri(new URL(parts.join('/'), base.toString().replace(/\/$/, '') + '/').toString()) },
  FileType: { File: 1 },
  RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
  Position, Range, StatusBarAlignment: { Right: 2 }, ViewColumn: { One: 1, Beside: -2 },
  window: {
    activeTextEditor: editor,
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    onDidChangeActiveTextEditor: noop, onDidChangeTextEditorSelection: noop,
    showQuickPick: async () => { throw new Error('Opening the explorer must not show a picker'); },
    showTextDocument: async document => { shownFiles.push(document.uri.toString()); return editor; },
    createWebviewPanel: () => {
      createCount++;
      activePanel = { html: '', messages: [], reveal() {}, dispose() {}, onDidDispose: noop,
        webview: { cspSource: 'vscode-webview:', asWebviewUri: value => value, onDidReceiveMessage: callback => { activePanel.receive = callback; return noop(); },
          postMessage: async message => { activePanel.messages.push(message); return true; } }
      };
      return activePanel;
    }
  },
  workspace: { onDidChangeTextDocument: noop, asRelativePath: value => value.path, openTextDocument: async () => doc,
    textDocuments: [doc], createFileSystemWatcher: () => ({ ...noop(), onDidCreate: noop, onDidChange: noop, onDidDelete: noop }),
    fs: { readDirectory: async () => [], readFile: async value => Buffer.from(fs.readFileSync(fileURLToPath(value.toString()))) } }
};
const originalLoad = Module._load;
Module._load = function(id, ...args) { return id === 'vscode' ? mock : originalLoad.call(this, id, ...args); };
const { VhdlExplorer } = require('../out/explorer');
const { ProjectIndex } = require('../out/project');
const { ProjectScope, isVhdlPath } = require('../out/projectScope');
Module._load = originalLoad;
const settle = () => new Promise(resolve => setImmediate(resolve));

test('explorer opens directly; checkboxes persist and signal selection reuses the panel and disables cursor following', async () => {
  const saved = new Map();
  const context = { extensionUri: uri(pathToFileURL(path.resolve('.')).toString()), workspaceState: { get: key => saved.get(key), update: async (key, value) => { saved.set(key, structuredClone(value)); } } };
  const explorer = new VhdlExplorer(context);
  await explorer.show();
  assert.equal(createCount, 1);
  activePanel.receive({ type: 'views', views: { connections: false, fsm: true, hierarchy: false, signals: false } }); await settle();
  assert.equal(saved.get('vhdlExplorer.preferences').views.fsm, true);
  assert.equal(saved.get('vhdlExplorer.preferences').views.connections, false);
  activePanel.receive({ type: 'ready' }); await settle(); await settle();
  const first = activePanel.messages.findLast(message => message.type === 'model');
  assert.equal(first.data.architecture, 'controller.rtl');
  activePanel.receive({ type: 'signal', name: 'ready_s' }); await settle(); await settle();
  const next = activePanel.messages.findLast(message => message.type === 'model');
  assert.equal(next.data.selectedSignal, 'ready_s');
  assert.equal(Object.hasOwn(next.preferences, 'followCursor'), false);
  assert.equal(saved.get('vhdlExplorer.preferences').views.connections, true);
  await explorer.show(); assert.equal(createCount, 1);
  activePanel.receive({ type: 'open', location: { uri: 'file:///unknown/private.txt', line: 0, character: 0 } }); await settle();
  assert.equal(shownFiles.length, 0);
  activePanel.receive({ type: 'open', location: { uri: doc.uri.toString(), line: 30, character: 0 } }); await settle();
  assert.deepEqual(shownFiles, [doc.uri.toString()]);
  explorer.dispose();
});

test('arbitrary nested folders and files at root are selectable, with shared packages kept', async () => {
  const root = uri('file:///project');
  mock.workspace.workspaceFolders = [{ uri: root, name: 'project' }];
  const paths = ['rtl/core/Top.VhD', 'rtl/core/Other.VHDL', 'rtl/peripherals/p.vhd', 'libraries/ip/leaf.vhdl', 'Implementation/fpga/p.vhd',
    'standalone.vhd', 'Commons/Package/types.VHD', 'testbench/tb_top.vhd', 'rtl/core/debug_tb.VHD', 'doc.txt'];
  mock.workspace.findFiles = async () => paths.map(path => mock.Uri.joinPath(root, path));
  const token = { isCancellationRequested: false };
  const scope = new ProjectScope();
  try {
    await scope.discover(false, token, mock.Uri.joinPath(root, paths[0]));
    const names = () => scope.selection.files.map(file => file.path).sort();
    assert.deepEqual(names(), ['/project/Commons/Package/types.VHD', '/project/rtl/core/Other.VHDL', '/project/rtl/core/Top.VhD', '/project/rtl/peripherals/p.vhd']);
    const folder = label => scope.folders.find(folder => folder.label === label);
    assert.equal(folder('core').depth, 1);
    assert.equal(folder('commons/package').alwaysIncluded, true);
    scope.setEnabled(folder('core').id, false);
    assert.equal(folder('rtl').mixed, true);
    scope.setEnabled(folder('libraries').id, true);
    scope.setEnabled(folder('À la racine').id, true);
    assert.deepEqual(names(), ['/project/Commons/Package/types.VHD', '/project/libraries/ip/leaf.vhdl', '/project/rtl/peripherals/p.vhd', '/project/standalone.vhd']);
    scope.setEnabled(folder('rtl').id, true);
    assert.equal(folder('rtl').mixed, undefined);
    assert.ok(names().includes('/project/rtl/core/Other.VHDL'));
    scope.setEnabled(folder('testbench').id, true);
    assert.ok(names().includes('/project/testbench/tb_top.vhd'));
    await scope.discover(false, token, mock.Uri.joinPath(root, 'Implementation/fpga/p.vhd'));
    assert.equal(folder('Implementation').enabled, false);
    assert.ok(!names().includes('/project/Implementation/fpga/p.vhd'));
    scope.setEnabled(folder('Implementation').id, true);
    assert.ok(names().includes('/project/Implementation/fpga/p.vhd'));
    assert.ok(isVhdlPath('UPPER.VHdL'));
  } finally { delete mock.workspace.workspaceFolders; delete mock.workspace.findFiles; }
});

test('project uses open VHDL buffers and resolves a split mixed-case entity and architecture', async () => {
  const make = (name, text) => ({ uri: 'file:///project/' + name, name, text });
  const entity = make('interface.VHD', 'ENTITY BaSe IS PORT (InPut : IN bit); END BaSe;');
  const body = make('logic.vhdl', 'ArChItEcTuRe RtL OF bASE IS BEGIN END;');
  const top = make('top.vhd', 'entity Top is port (Src : in bit); end; architecture A of TOP is begin U: ENTITY work.BASE(rtl) PORT MAP (INPUT => src); end;');
  const project = new ProjectIndex();
  mock.workspace.textDocuments = [entity, body, top].map(file => ({ uri: uri(file.uri), getText: () => file.text }));
  project.setScope({ key: 'fixture', files: [entity, body, top].map(file => uri(file.uri)), sharedFiles: [], includeTestbench: false });
  const token = { isCancellationRequested: false }, progress = () => {};
  try {
    const ports = await project.resolvePorts(body, 'base.rtl', token, progress);
    assert.equal(ports[0].name, 'InPut');
    assert.equal(ports[0].location.uri, entity.uri);
    for (const [source, id] of [[entity, 'base.'], [body, 'base.rtl']]) {
      const design = await project.inspect(source, id, 'input', false, token, progress);
      assert.equal(design.parents[0].label, 'TOP.U');
      assert.ok(design.nodes.some(node => node.label === 'TOP.Src'));
    }
  } finally { mock.workspace.textDocuments = [doc]; }
});
