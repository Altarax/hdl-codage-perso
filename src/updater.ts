import * as vscode from 'vscode';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadUpdate, fetchUpdate, releasesPage, ReleaseUpdate } from './updateRelease';

const secretKey = 'githubReleaseReadToken';
const accountKey = 'githubReleaseAccount';
const scopes = ['repo'];
type Access = { token: string; accountId?: string };
type UpdateMode = 'notification' | 'automatique' | 'désactivé';
const mode = () => vscode.workspace.getConfiguration('hdlCodagePerso').get<UpdateMode>('updates.mode', 'notification');
const setup = 'hdlCodagePerso.configureUpdates';
const enableAuto = 'Activer l’installation automatique';

async function chooseAccess(): Promise<Access | undefined> {
  const choice = await vscode.window.showQuickPick([
    { label: 'Se connecter à GitHub', detail: 'VS Code demandera l’accès aux dépôts privés de ton compte.', method: 'github' },
    { label: 'Utiliser un jeton GitHub', detail: 'Permet de limiter l’accès à ce seul dépôt.', method: 'token' }
  ], { title: 'Configurer les mises à jour VHDL' });
  if (choice?.method === 'github') {
    const session = await vscode.authentication.getSession('github', scopes, { createIfNone: true, clearSessionPreference: true });
    return { token: session.accessToken, accountId: session.account.id };
  }
  if (choice?.method !== 'token') return;
  const token = await vscode.window.showInputBox({
    title: 'Accès aux Releases GitHub privées',
    prompt: 'Jeton GitHub limité à Altarax/hdl-codage-perso avec Contents en lecture.',
    placeHolder: 'github_pat_…',
    password: true,
    ignoreFocusOut: true,
    validateInput: value => /^github_pat_[a-z0-9_]+$/i.test(value.trim()) ? undefined : 'Utilise un jeton GitHub à permissions fines.'
  });
  if (token) return { token: token.trim() };
}

export function registerUpdater(context: vscode.ExtensionContext): void {
  let version = context.extension.packageJSON.version as string;
  let busy = false;
  let announced = '';
  let disposed = false;
  let accessRevision = 0;

  const readToken = async () => {
    const accountId = context.globalState.get<string>(accountKey);
    if (!accountId) return context.secrets.get(secretKey);
    const session = await vscode.authentication.getSession('github', scopes, { silent: true });
    return session?.account.id === accountId ? session?.accessToken : undefined;
  };
  const useAutomatic = () => vscode.workspace.getConfiguration('hdlCodagePerso')
    .update('updates.mode', 'automatique', vscode.ConfigurationTarget.Global);

  const install = async (token: string, update: ReleaseUpdate, automatic: boolean) => {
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
        if (disposed || await readToken() !== token || (automatic && mode() !== 'automatique')) return false;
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

  const check = async (manual: boolean, configure = false) => {
    if (busy) {
      if (manual) void vscode.window.showInformationMessage('Une vérification des mises à jour est déjà en cours.');
      return;
    }
    if (disposed || (!manual && mode() === 'désactivé')) return;
    busy = true;
    const revision = accessRevision;
    try {
      const replacement = configure ? await chooseAccess() : undefined;
      if (configure && !replacement) return;
      const token = replacement?.token ?? await readToken();
      if (!token) {
        if (manual) {
          // Start setup after the current check has released its lock.
          void vscode.window.showInformationMessage('Configure l’accès au dépôt privé pour vérifier les mises à jour.', 'Configurer')
            .then(choice => choice ? vscode.commands.executeCommand(setup) : undefined);
        }
        return;
      }
      const update = await fetchUpdate(token, version);
      if (disposed || revision !== accessRevision) return;
      if (replacement) {
        if (!replacement.accountId) await context.secrets.store(secretKey, token);
        await context.globalState.update(accountKey, replacement.accountId);
      }
      const autoOption = replacement && mode() !== 'automatique' ? [enableAuto] : [];
      if (!update) {
        if (manual) {
          const text = replacement ? 'Accès aux mises à jour configuré. VHDL Codage Perso est à jour.' : 'VHDL Codage Perso ' + version + ' est à jour.';
          const choice = await vscode.window.showInformationMessage(text, ...autoOption);
          if (choice === enableAuto && revision === accessRevision) await useAutomatic();
        }
        return;
      }
      if (!manual && mode() === 'désactivé') return;
      if (!manual && mode() === 'automatique') {
        await install(token, update, true);
        return;
      }
      if (!manual && announced === update.version) return;
      announced = update.version;
      const choice = await vscode.window.showInformationMessage(
        'VHDL Codage Perso ' + update.version + ' est disponible.',
        'Installer', ...autoOption, 'Voir la Release'
      );
      if (revision !== accessRevision) return;
      if (choice === enableAuto && !disposed) {
        await useAutomatic();
        await install(token, update, true);
      }
      if (choice === 'Installer' && !disposed) await install(token, update, false);
      if (choice === 'Voir la Release') await vscode.env.openExternal(vscode.Uri.parse(releasesPage));
    } catch (error) {
      if (manual) {
        const detail = error instanceof Error ? error.message : 'Erreur inconnue.';
        void vscode.window.showWarningMessage('Mise à jour VHDL indisponible. ' + detail);
      } else if (mode() === 'automatique' && announced !== 'error') {
        announced = 'error';
        void vscode.window.showWarningMessage('Mise à jour automatique VHDL indisponible. Lance « Vérifier les mises à jour » pour voir le détail.');
      }
    } finally {
      busy = false;
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('hdlCodagePerso.checkUpdates', () => check(true)),
    vscode.commands.registerCommand(setup, () => check(true, true)),
    vscode.commands.registerCommand('hdlCodagePerso.disconnectUpdates', async () => {
      accessRevision++;
      await context.secrets.delete(secretKey);
      await context.globalState.update(accountKey, undefined);
      announced = '';
      void vscode.window.showInformationMessage('Accès aux mises à jour GitHub retiré de VS Code.');
    })
  );
  if (context.extensionMode === vscode.ExtensionMode.Production) {
    const initial = setTimeout(() => { void check(false); }, 15_000);
    const periodic = setInterval(() => { void check(false); }, 4 * 60 * 60 * 1000);
    context.subscriptions.push({ dispose: () => { disposed = true; clearTimeout(initial); clearInterval(periodic); } });
  }
}
