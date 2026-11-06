const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const Module = require('node:module');
const fixture = fs.readFileSync('examples/controller.vhd', 'utf8');
const noop = () => ({ dispose() {} });
const uri = value => ({ toString: () => value, get fsPath() { return fileURLToPath(value); }, path: new URL(value).pathname });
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
  Uri: { parse: uri, joinPath: (base, ...parts) => uri(`${base.toString().replace(/\/$/, '')}/${parts.join('/')}`) },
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
    fs: { readFile: async value => Buffer.from(fs.readFileSync(fileURLToPath(value.toString()))) } }
};
const originalLoad = Module._load;
Module._load = function(id, ...args) { return id === 'vscode' ? mock : originalLoad.call(this, id, ...args); };
const { VhdlExplorer } = require('../out/explorer');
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
  assert.equal(next.preferences.followCursor, false);
  assert.equal(saved.get('vhdlExplorer.preferences').views.connections, true);
  await explorer.show(); assert.equal(createCount, 1);
  activePanel.receive({ type: 'open', location: { uri: 'file:///unknown/private.txt', line: 0, character: 0 } }); await settle();
  assert.equal(shownFiles.length, 0);
  activePanel.receive({ type: 'open', location: { uri: doc.uri.toString(), line: 30, character: 0 } }); await settle();
  assert.deepEqual(shownFiles, [doc.uri.toString()]);
  explorer.dispose();
});
