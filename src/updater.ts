import * as vscode from 'vscode';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadUpdate, fetchUpdate, releasesPage, ReleaseUpdate } from './updateRelease';

const secretKey = 'githubReleaseReadToken';
const accountKey = 'githubReleaseAccount';
const offeredKey = 'githubUpdateSetupOffered';
const scopes = ['repo'];
type UpdateMode = 'notification' | 'automatique' | 'désactivé';
type Access = { token: string; accountId?: string; mode: 'automatique' | 'notification' };
type Action = 'background' | 'check' | 'configure' | 'github' | 'enable' | 'install';
const mode = () => vscode.workspace.getConfiguration('hdlCodagePerso').get<UpdateMode>('updates.mode', 'notification');
const setup = 'hdlCodagePerso.configureUpdates';
const enableAuto = 'Activer l’installation automatique';
const connect = 'Activer avec GitHub';

async function chooseAccess(direct: boolean): Promise<Access | undefined> {
  const choices = [
    { label: connect, detail: 'Installer automatiquement les versions du dépôt privé via ton compte GitHub.', method: 'github', mode: 'automatique' },
    { label: 'Activer avec un jeton', detail: 'Installation automatique avec accès limité à ce dépôt.', method: 'token', mode: 'automatique' },
    { label: 'Notifications uniquement avec GitHub', method: 'github', mode: 'notification' },
    { label: 'Notifications uniquement avec un jeton', method: 'token', mode: 'notification' }
  ] as const;
  const choice = direct ? choices[0] : await vscode.window.showQuickPick(choices, { title: 'Configurer les mises à jour VHDL' });
  if (!choice) return;
  if (choice.method === 'github') {
    const session = await vscode.authentication.getSession('github', scopes, { createIfNone: true, clearSessionPreference: true });
    return { token: session.accessToken, accountId: session.account.id, mode: choice.mode };
  }
  const token = await vscode.window.showInputBox({
    title: 'Accès aux Releases GitHub privées',
    prompt: 'Jeton GitHub limité à Altarax/hdl-codage-perso avec Contents en lecture.',
    placeHolder: 'github_pat_…',
    password: true,
    ignoreFocusOut: true,
    validateInput: value => /^github_pat_[a-z0-9_]+$/i.test(value.trim()) ? undefined : 'Utilise un jeton GitHub à permissions fines.'
  });
  if (token) return { token: token.trim(), mode: choice.mode };
}

export function registerUpdater(context: vscode.ExtensionContext): void {
  let version = context.extension.packageJSON.version as string;
  let busy = false;
  let announced = '';
  let disposed = false;
  let accessRevision = 0;
  let lastCheck = 0;
  let lastError = '';
  let missingAccess = false;

  const readToken = async () => {
    const accountId = context.globalState.get<string>(accountKey);
    if (!accountId) return context.secrets.get(secretKey);
    const session = await vscode.authentication.getSession('github', scopes, { silent: true });
    return session?.account.id === accountId ? session?.accessToken : undefined;
  };
  const setMode = (value: UpdateMode) => vscode.workspace.getConfiguration('hdlCodagePerso')
    .update('updates.mode', value, vscode.ConfigurationTarget.Global);

  const install = async (token: string, update: ReleaseUpdate, automatic: boolean, revision: number) => {
    const installed = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: 'VHDL Codage Perso · Installation de la version ' + update.version
    }, async () => {
      const bytes = await downloadUpdate(token, update);
      if (disposed || (automatic && mode() !== 'automatique')) return false;
      const directory = await mkdtemp(join(tmpdir(), 'hdl-codage-perso-'));
      try {
        const path = join(directory, update.name);
        await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
        const currentToken = await readToken();
        if (disposed || revision !== accessRevision || (automatic && mode() !== 'automatique')) return false;
        if (currentToken !== token) throw new Error('La session GitHub a changé. Reconnecte-toi au dépôt privé.');
        await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(path));
        return true;
      } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      }
    });
    if (!installed) return;
    version = update.version;
    void vscode.window.showInformationMessage(
      'VHDL Codage Perso ' + version + ' est installé. Recharge la fenêtre pour activer la nouvelle version.',
      'Recharger la fenêtre'
    ).then(choice => {
      if (choice) return vscode.commands.executeCommand('workbench.action.reloadWindow');
    }).then(undefined, () => undefined);
  };

  // Notifications can stay open indefinitely. Never hold the check lock while awaiting one.
  const prompt = (message: Thenable<string | undefined>, revision: number) => {
    void message.then(choice => {
      if (!choice || disposed || revision !== accessRevision) return;
      if (choice === connect) return check('github');
      if (choice === 'Configurer') return check('configure');
      if (choice === enableAuto) return check('enable');
      if (choice === 'Installer') return check('install');
      if (choice === 'Réessayer') return check('check');
      if (choice === 'Voir la Release') void vscode.env.openExternal(vscode.Uri.parse(releasesPage));
    });
  };

  const check = async (action: Action): Promise<void> => {
    const manual = action !== 'background';
    if (busy) {
      if (manual) void vscode.window.showInformationMessage('Une vérification des mises à jour est déjà en cours.');
      return;
    }
    if (disposed || (!manual && mode() === 'désactivé')) return;
    busy = true;
    lastCheck = Date.now();
    const revision = accessRevision;
    try {
      const configure = action === 'configure' || action === 'github';
      const replacement = configure ? await chooseAccess(action === 'github') : undefined;
      if (configure && !replacement) return;
      const token = replacement?.token ?? await readToken();
      if (disposed || revision !== accessRevision || (!manual && mode() === 'désactivé')) return;
      if (!token) {
        const needsLogin = mode() === 'automatique' || !!context.globalState.get(accountKey);
        if (!manual && (missingAccess || (!needsLogin && context.globalState.get(offeredKey)))) return;
        missingAccess = true;
        await context.globalState.update(offeredKey, true);
        prompt(vscode.window.showInformationMessage(
          'VHDL Codage Perso ' + version + ' · ' + (needsLogin ? 'Connexion GitHub requise. ' : '') +
          'Pour installer les mises à jour automatiques depuis le dépôt privé, autorise l’accès à GitHub.',
          connect, 'Configurer'
        ), revision);
        return;
      }
      missingAccess = false;
      const update = await fetchUpdate(token, version);
      if (disposed || revision !== accessRevision) return;
      if (replacement) {
        if (replacement.accountId) await context.secrets.delete(secretKey);
        else await context.secrets.store(secretKey, token);
        await context.globalState.update(accountKey, replacement.accountId);
        await setMode(replacement.mode);
        await context.globalState.update(offeredKey, true);
      } else if (action === 'enable') {
        await setMode('automatique');
      }
      if (disposed || revision !== accessRevision || (!manual && mode() === 'désactivé')) return;
      const automatic = mode() === 'automatique';
      const autoOption = !replacement && !automatic ? [enableAuto] : [];
      if (!update) {
        lastError = '';
        announced = '';
        if (manual) {
          const status = automatic ? 'Installation automatique activée.' :
            mode() === 'notification' ? 'Notifications uniquement.' : 'Mises à jour désactivées.';
          prompt(vscode.window.showInformationMessage('VHDL Codage Perso ' + version + ' est à jour. ' + status, ...autoOption), revision);
        } else if (!automatic && !context.globalState.get(offeredKey)) {
          await context.globalState.update(offeredKey, true);
          prompt(vscode.window.showInformationMessage('VHDL Codage Perso · Les mises à jour GitHub sont en mode notification.', enableAuto), revision);
        }
        return;
      }
      if (automatic || action === 'install') {
        await install(token, update, automatic, revision);
        lastError = '';
        return;
      }
      lastError = '';
      if (!manual && announced === update.version) return;
      announced = update.version;
      prompt(vscode.window.showInformationMessage(
        'VHDL Codage Perso ' + update.version + ' est disponible.',
        'Installer', ...autoOption, 'Voir la Release'
      ), revision);
    } catch (error) {
      if (disposed || revision !== accessRevision || (!manual && mode() === 'désactivé')) return;
      const detail = error instanceof Error ? error.message : 'Erreur inconnue.';
      if (!manual && lastError === detail) return;
      lastError = detail;
      prompt(vscode.window.showWarningMessage('Mise à jour VHDL indisponible. ' + detail, 'Réessayer', 'Configurer'), revision);
    } finally {
      busy = false;
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('hdlCodagePerso.checkUpdates', () => check('check')),
    vscode.commands.registerCommand(setup, () => check('configure')),
    vscode.commands.registerCommand('hdlCodagePerso.disconnectUpdates', async () => {
      accessRevision++;
      await context.secrets.delete(secretKey);
      await context.globalState.update(accountKey, undefined);
      await context.globalState.update(offeredKey, true);
      await setMode('désactivé');
      announced = '';
      void vscode.window.showInformationMessage('Accès aux mises à jour GitHub retiré de VS Code.');
    })
  );
  if (context.extensionMode === vscode.ExtensionMode.Production) {
    const background = () => {
      if (!lastCheck || Date.now() - lastCheck >= 5 * 60_000) void check('background');
    };
    const initial = setTimeout(background, 5_000);
    const periodic = setInterval(background, 30 * 60_000);
    context.subscriptions.push(
      vscode.window.onDidChangeWindowState(state => { if (state.focused) background(); }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (!busy && event.affectsConfiguration('hdlCodagePerso.updates.mode')) {
          missingAccess = false;
          void check('background');
        }
      }),
      { dispose: () => { disposed = true; clearTimeout(initial); clearInterval(periodic); } }
    );
  }
}
