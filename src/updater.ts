import * as vscode from 'vscode';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadUpdate, fetchUpdate, releasesPage, ReleaseUpdate } from './updateRelease';

const secretKey = 'githubReleaseReadToken';
type UpdateMode = 'notification' | 'automatique' | 'désactivé';
const mode = () => vscode.workspace.getConfiguration('hdlCodagePerso').get<UpdateMode>('updates.mode', 'notification');
const setup = 'hdlCodagePerso.configureUpdates';

export function registerUpdater(context: vscode.ExtensionContext): void {
  let version = context.extension.packageJSON.version as string;
  let busy = false;
  let announced = '';
  let disposed = false;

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
        if (disposed || await context.secrets.get(secretKey) !== token || (automatic && mode() !== 'automatique')) return false;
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

  const check = async (manual: boolean, replacementToken?: string) => {
    if (busy) {
      if (manual) void vscode.window.showInformationMessage('Une vérification des mises à jour est déjà en cours.');
      return;
    }
    if (disposed || (!manual && mode() === 'désactivé')) return;
    busy = true;
    try {
      const token = replacementToken ?? await context.secrets.get(secretKey);
      if (!token) {
        if (manual) {
          // Start setup after the current check has released its lock.
          void vscode.window.showInformationMessage('Configure l’accès au dépôt privé pour vérifier les mises à jour.', 'Configurer')
            .then(choice => choice ? vscode.commands.executeCommand(setup) : undefined);
        }
        return;
      }
      const update = await fetchUpdate(token, version);
      if (disposed) return;
      if (replacementToken) await context.secrets.store(secretKey, replacementToken);
      if (!update) {
        if (manual) void vscode.window.showInformationMessage('VHDL Codage Perso ' + version + ' est à jour.');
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
        'Installer', 'Voir la Release'
      );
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
    vscode.commands.registerCommand(setup, async () => {
      const token = await vscode.window.showInputBox({
        title: 'Accès aux Releases GitHub privées',
        prompt: 'Jeton GitHub limité à Altarax/hdl-codage-perso avec Contents en lecture.',
        placeHolder: 'github_pat_…',
        password: true,
        ignoreFocusOut: true,
        validateInput: value => /^github_pat_[a-z0-9_]+$/i.test(value.trim()) ? undefined : 'Utilise un jeton GitHub à permissions fines.'
      });
      if (token) await check(true, token.trim());
    }),
    vscode.commands.registerCommand('hdlCodagePerso.disconnectUpdates', async () => {
      await context.secrets.delete(secretKey);
      void vscode.window.showInformationMessage('Accès aux mises à jour GitHub retiré de VS Code.');
    })
  );
  if (context.extensionMode === vscode.ExtensionMode.Production) {
    const initial = setTimeout(() => { void check(false); }, 15_000);
    const periodic = setInterval(() => { void check(false); }, 4 * 60 * 60 * 1000);
    context.subscriptions.push({ dispose: () => { disposed = true; clearTimeout(initial); clearInterval(periodic); } });
  }
}
