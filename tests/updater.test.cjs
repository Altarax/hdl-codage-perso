const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const https = require('node:https');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

// Use the exact published archive, including its manifest, for the 0.9.3 migration.
const bytes = fs.readFileSync('archives/vsix/hdl-codage-perso-0.9.4.vsix');
const release = {
  tag_name: 'v0.9.4', draft: false, prerelease: false,
  assets: [{ id: 878741957, state: 'uploaded', name: 'hdl-codage-perso-0.9.4.vsix', size: 941627,
    digest: 'sha256:57e31810427830aab63938e0b7ec62b911f3f07899aadb8f043784b34d996bc1' }]
};

function host(t, mode = require('../package.json').contributes.configuration.properties['hdlCodagePerso.updates.mode'].default, account) {
  const commands = {};
  const state = new Map([['githubReleaseAccount', account]]);
  const secrets = new Map([['githubReleaseReadToken', 'old-token']]);
  const messages = [], warnings = [], requests = [], installed = [];
  const disposable = { dispose() {} };
  const env = { mode, state, secrets, messages, warnings, installed, requests, status: 200,
    command: name => commands['hdlCodagePerso.' + name]() };
  const context = {
    subscriptions: [], extensionMode: 1, extension: { packageJSON: { version: '0.9.3' } },
    globalState: { get: key => state.get(key), update: async (key, value) => state.set(key, value) },
    secrets: { get: async key => secrets.get(key), delete: async key => secrets.delete(key),
      store: async (key, value) => secrets.set(key, value) }
  };
  const vscode = {
    ExtensionMode: { Production: 1 }, ConfigurationTarget: { Global: 1 },
    Uri: { file: path => ({ fsPath: path }) }, ProgressLocation: { Notification: 1 },
    workspace: {
      getConfiguration: () => ({ get: () => env.mode, update: async (_, value) => { env.mode = value; env.changed(); } }),
      onDidChangeConfiguration: callback => {
        env.changed = () => callback({ affectsConfiguration: () => true });
        return disposable;
      }
    },
    window: {
      onDidChangeWindowState: callback => { env.focus = () => callback({ focused: true }); return disposable; },
      showInformationMessage: async (text, ...choices) => {
        messages.push({ text, choices });
        return env.choose?.(choices);
      },
      showWarningMessage: async text => { warnings.push(text); },
      showQuickPick: async choices => choices[env.index ?? 0],
      withProgress: (_, task) => task()
    },
    commands: {
      registerCommand: (id, run) => { commands[id] = run; return disposable; },
      executeCommand: async (id, uri) => {
        assert.equal(id, 'workbench.extensions.installExtension');
        assert.deepEqual(fs.readFileSync(uri.fsPath), bytes);
        installed.push(uri.fsPath);
      }
    }
  };
  t.mock.method(https, 'get', (url, { headers }, done) => {
    requests.push({ host: url.hostname, auth: headers.Authorization });
    const api = url.hostname === 'api.github.com';
    const asset = url.pathname.endsWith('/assets/878741957');
    const body = api ? Buffer.from(JSON.stringify(release)) : env.corrupt ? Buffer.alloc(bytes.length) : bytes;
    const stream = Readable.from([body]);
    stream.statusCode = asset ? 302 : env.status;
    stream.headers = asset ? { location: 'https://release-assets.githubusercontent.com/download' } : {};
    done(stream);
    return new EventEmitter();
  });
  const load = Module._load;
  const mock = t.mock.method(Module, '_load', function (id, ...args) {
    return id === 'vscode' ? vscode : load.call(this, id, ...args);
  });
  delete require.cache[require.resolve('../out/updater')];
  const { registerUpdater } = require('../out/updater');
  mock.mock.restore();
  registerUpdater(context);
  t.after(() => context.subscriptions.forEach(subscription => subscription.dispose()));
  return env;
}

async function until(predicate) {
  for (let i = 0; i < 200 && !predicate(); i++) await delay(10);
  assert.ok(predicate());
}

test('public releases install by default with no credentials, including redirects', async t => {
  const app = host(t);
  app.focus();
  await until(() => app.messages.some(({ text }) => text.includes('est installé')));
  assert.equal(app.mode, 'automatique');
  assert.equal(app.installed.length, 1);
  assert.equal(fs.existsSync(app.installed[0]), false);
  assert.deepEqual(app.requests.map(r => r.auth), [undefined, undefined, undefined]);
  assert.equal(app.requests[2].host, 'release-assets.githubusercontent.com');
  app.focus();
  assert.equal(app.requests.length, 3);
  await app.command('checkUpdates');
  assert.match(app.messages.at(-1).text, /0\.9\.4 est à jour.*automatique/);
  assert.equal(app.installed.length, 1);
});

test('legacy credentials are removed without accessing a GitHub session', async t => {
  const app = host(t, 'notification', 'alice');
  app.focus();
  await until(() => app.messages.length);
  assert.equal(app.state.get('githubReleaseAccount'), undefined);
  assert.equal(app.secrets.size, 0);
  assert.equal(app.requests[0].auth, undefined);
  assert.equal(app.installed.length, 0);
  assert.ok(app.messages[0].choices.includes('Installer'));
});

test('an unanswered notification does not block enabling automatic updates', async t => {
  const app = host(t, 'notification');
  app.choose = () => new Promise(() => {});
  app.focus();
  await until(() => app.messages.length);
  await app.command('configureUpdates');
  assert.equal(app.installed.length, 1);
  assert.equal(app.mode, 'automatique');
  await app.command('disconnectUpdates');
  assert.equal(app.mode, 'désactivé');
});

test('disabled mode allows a manual check but never installs on its own', async t => {
  const app = host(t, 'désactivé');
  app.focus();
  await delay(10);
  assert.equal(app.requests.length, 0);
  await app.command('checkUpdates');
  assert.ok(app.messages[0].choices.includes('Installer'));
  assert.equal(app.requests.length, 1);
  assert.equal(app.installed.length, 0);
});

test('changing the mode cancels an automatic installation in flight', async t => {
  const app = host(t);
  app.focus();
  await app.command('disconnectUpdates');
  await delay(30);
  assert.equal(app.installed.length, 0);
  assert.equal(app.mode, 'désactivé');
});

test('access and integrity failures are visible and never install an invalid VSIX', async t => {
  const app = host(t, 'automatique', 'alice');
  app.status = 404;
  app.focus();
  await until(() => app.warnings.length);
  assert.match(app.warnings[0], /HTTP 404/);
  app.status = 429;
  await app.command('checkUpdates');
  assert.match(app.warnings[1], /Limite de requêtes/);
  app.status = 200;
  app.corrupt = true;
  await app.command('checkUpdates');
  assert.match(app.warnings[2], /empreinte/);
  assert.equal(app.installed.length, 0);
});
