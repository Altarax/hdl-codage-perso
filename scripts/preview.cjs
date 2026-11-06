// Local visual check of the exact webview assets, using the bundled example design.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { buildDashboard } = require('../out/design');
const root = path.resolve(__dirname, '..');
const fixtureName = process.argv[2] ? 'exemple-fourni.vhd' : 'controller.vhd';
const fixture = { uri: 'file:///examples/' + fixtureName, name: 'examples/' + fixtureName, text: fs.readFileSync(process.argv[2] || path.join(root, 'examples/controller.vhd'), 'utf8') };
// Run the real tracer on the bundled source; only the VS Code file API is adapted.
const Module = require('node:module');
const load = Module._load;
const uri = value => ({ path: new URL(value).pathname, toString: () => value });
const vscode = {
  Uri: { parse: uri }, CancellationError: class extends Error {},
  workspace: { workspaceFolders: [{ uri: uri('file:///examples'), name: 'examples' }], asRelativePath: value => 'examples/' + path.basename(value.path), fs: { readFile: async () => Buffer.from(fixture.text) } }
};
let ProjectIndex;
try { Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); }; ({ ProjectIndex } = require('../out/project')); }
finally { Module._load = load; }
const project = new ProjectIndex();
project.setScope({ key: 'example', files: [uri(fixture.uri)] });
const mock = `<script nonce="preview">
window.acquireVsCodeApi = () => {
  let preferences = { views: { connections:true, fsm:true, hierarchy:false, signals:true }, activeView:'connections', layout:'split', splitRatio:50, layoutVersion:2 };
  let signal = 'valid_s', architecture = 'controller.rtl';
  const deliver = async () => {
    const url = '/model?signal=' + encodeURIComponent(signal) + '&architecture=' + encodeURIComponent(architecture) + (location.search.includes('empty') ? '&empty=1' : '');
    const result = await (await fetch(url)).json();
    window.postMessage({type:'model',data:result.data,preferences,projectStatus:preferences.views.connections ? 'loading' : 'disabled'}, '*');
    window.postMessage({type:'folders',folders:[{id:'example',label:'examples',enabled:true}]}, '*');
    if (preferences.views.connections && result.project) window.postMessage({type:'project',data:result.project}, '*');
  };
  return { getState:() => ({}), setState:state => {window.__vhdlState=state;}, postMessage:message => {
    window.__lastMessage=message;
    if (message.type==='views') { preferences.views=message.views; preferences.activeView=message.activeView; }
    if (message.type==='presentation') { Object.assign(preferences, {activeView:message.activeView,layout:message.layout,splitRatio:message.splitRatio}); return; }
    if (message.type==='open') { window.__lastOpen=message.location; return; }
    if (message.type==='signal') {signal=message.name;preferences.views.connections=true;preferences.activeView='connections';}
    if (message.type==='architecture') {architecture=message.id;signal='';}
    if (['ready','refresh','signal','architecture','views','project'].includes(message.type)) void deliver();
  }};
};
</script>`;
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/narrow') {
    response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html><body style="margin:0;background:#141414"><iframe title="Explorateur VHDL — panneau étroit" src="/" style="width:390px;height:950px;border:1px solid #555"></iframe></body></html>'); return;
  }
  if (url.pathname === '/model') {
    const data = url.searchParams.has('empty') ? buildDashboard([], '') : buildDashboard([fixture], fixture.uri, url.searchParams.get('architecture') || '', url.searchParams.get('signal') || '');
    const links = data.architecture ? await project.inspect(fixture, data.architecture, data.selectedSignal, false, { isCancellationRequested: false }, () => {}, true) : undefined;
    response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ data, project: links })); return;
  }
  if (url.pathname === '/') {
    let html = fs.readFileSync(path.join(root, 'media/explorer.html'), 'utf8').replaceAll('{{cspSource}}', "'self'").replaceAll('{{nonce}}', 'preview').replaceAll('{{styleUri}}', '/media/explorer.css').replaceAll('{{scriptUri}}', '/media/explorer.js');
    html = html.replaceAll('{{fsmLayoutUri}}', '/media/fsm-layout.js').replace("default-src 'none';", "default-src 'none'; connect-src 'self';").replace('<script nonce="preview" src=', mock + '<script nonce="preview" src=');
    response.writeHead(200, { 'content-type': 'text/html' }); response.end(html); return;
  }
  const assets = { '/media/explorer.css': ['explorer.css', 'text/css'], '/media/explorer.js': ['explorer.js', 'text/javascript'], '/media/fsm-layout.js': ['fsm-layout.js', 'text/javascript'] };
  const asset = assets[url.pathname];
  if (asset) { response.writeHead(200, { 'content-type': asset[1] }); response.end(fs.readFileSync(path.join(root, 'media', asset[0]))); }
  else { response.writeHead(404); response.end('Not found'); }
});
server.listen(47833, '127.0.0.1', () => console.log('VHDL webview preview: http://127.0.0.1:47833'));
