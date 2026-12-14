import * as vscode from 'vscode';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadUpdate, fetchUpdate, releasesPage, ReleaseUpdate, UpdateRateLimitError } from './updateRelease';

type UpdateMode = 'notification' | 'automatique' | 'désactivé';
const checkInterval = 30 * 60_000;
const mode = () => vscode.workspace.getConfiguration('hdlCodagePerso').get<UpdateMode>('updates.mode', 'automatique');
const setup = 'hdlCodagePerso.configureUpdates';
const choices = [
  { label: 'Installation automatique', value: 'automatique' },
  { label: 'Notifications uniquement', value: 'notification' },
  { label: 'Désactiver les mises à jour', value: 'désactivé' }
] as const;

async function clearLegacyAccess(context: vscode.ExtensionContext) {
  // Before 0.9.6, the private repository required a stored token or an account preference.
  if (context.globalState.get('publicUpdatesMigrated')) return;
  await context.secrets.delete('githubReleaseReadToken');
  await context.globalState.update('githubReleaseAccount', undefined);
  await context.globalState.update('githubUpdateSetupOffered', undefined);
  await context.globalState.update('publicUpdatesMigrated', true);
}

export function registerUpdater(context: vscode.ExtensionContext): void {
  let version = context.extension.packageJSON.version as string;
  let busy = false;
  let announced = '';
  let disposed = false;
  let lastCheck = 0;
  let lastError = '';
  let downloadLimit: UpdateRateLimitError | undefined;
  let revision = 0;
  let backgroundTimer: ReturnType<typeof setTimeout> | undefined;

  const scheduleBackground = (delay = checkInterval) => {
    if (disposed || context.extensionMode !== vscode.ExtensionMode.Production) return;
    clearTimeout(backgroundTimer);
    backgroundTimer = setTimeout(() => { void check('background'); }, delay);
  };

  const showDownloadLimit = (error: UpdateRateLimitError) => {
    void vscode.window.showWarningMessage(error.message, 'Voir les versions').then(choice => {
      if (choice) void vscode.env.openExternal(vscode.Uri.parse(releasesPage));
    });
  };

  void clearLegacyAccess(context).catch(() => {
    void vscode.window.showWarningMessage('VHDL Codage Perso n’a pas pu effacer les anciens réglages d’accès. Nouvelle tentative au prochain démarrage.');
  });

  const setMode = async (value: UpdateMode) => {
    await vscode.workspace.getConfiguration('hdlCodagePerso')
      .update('updates.mode', value, vscode.ConfigurationTarget.Global);
    if (value === 'désactivé') {
      void vscode.window.showInformationMessage('Mises à jour VHDL désactivées.');
    } else {
      await check('manual');
    }
  };

  const install = async (update: ReleaseUpdate, current: () => boolean) => {
    const installed = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: 'VHDL Codage Perso · Installation de la version ' + update.version
    }, async () => {
      const bytes = await downloadUpdate(update);
      if (!current()) return false;
      const directory = await mkdtemp(join(tmpdir(), 'hdl-codage-perso-'));
      try {
        const path = join(directory, update.name);
        await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
        if (!current()) return false;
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

  const check = async (action: 'manual' | 'background' | 'install'): Promise<void> => {
    const manual = action !== 'background';
    const selected = mode();
    if (disposed || (!manual && selected === 'désactivé')) return;
    if (downloadLimit && Date.now() < downloadLimit.retryAt) {
      if (manual) showDownloadLimit(downloadLimit);
      else scheduleBackground();
      return;
    }
    if (busy) {
      if (manual) void vscode.window.showInformationMessage('Une vérification des mises à jour est déjà en cours.');
      return;
    }
    const startRevision = revision;
    const current = () => !disposed && startRevision === revision && mode() === selected;
    busy = true;
    lastCheck = Date.now();
    try {
      const update = await fetchUpdate(version);
      if (!current()) return;
      if (!update) {
        announced = '';
        if (manual) {
          const status = choices.find(item => item.value === selected)?.label;
          void vscode.window.showInformationMessage('VHDL Codage Perso ' + version + ' est à jour. Mode · ' + status);
        }
      } else if (selected === 'automatique' || action === 'install') {
        await install(update, current);
      } else if (manual || announced !== update.version) {
        announced = update.version;
        // Don't block subsequent checks while a notification remains open.
        void vscode.window.showInformationMessage(
          'VHDL Codage Perso ' + update.version + ' est disponible.', 'Installer', 'Voir la Release'
        ).then(choice => {
          if (!current() || announced !== update.version) return;
          if (choice === 'Installer') void check('install');
          if (choice === 'Voir la Release') void vscode.env.openExternal(vscode.Uri.parse(releasesPage));
        });
      }
      lastError = '';
    } catch (error) {
      if (error instanceof UpdateRateLimitError) {
        downloadLimit = error;
        if (manual && current()) showDownloadLimit(error);
        return;
      }
      if (!current()) return;
      const detail = error instanceof Error ? error.message : 'Erreur inconnue.';
      if (!manual && lastError === detail) return;
      lastError = detail;
      void vscode.window.showWarningMessage('Mise à jour VHDL indisponible. ' + detail, 'Réessayer').then(choice => {
        if (choice && current()) void check('manual');
      });
    } finally {
      busy = false;
      scheduleBackground();
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('hdlCodagePerso.checkUpdates', () => check('manual')),
    vscode.commands.registerCommand(setup, async () => {
      const result = await vscode.window.showQuickPick(choices.map(item => ({
        ...item, description: item.value === mode() ? 'Mode actuel' : undefined
      })), { title: 'Mises à jour VHDL depuis GitHub' });
      if (result) await setMode(result.value);
    }),
    vscode.commands.registerCommand('hdlCodagePerso.disconnectUpdates', () => setMode('désactivé')),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('hdlCodagePerso.updates.mode')) return;
      revision++;
      announced = '';
      lastCheck = 0;
      scheduleBackground(5_000);
    })
  );
  if (context.extensionMode === vscode.ExtensionMode.Production) {
    const background = () => {
      if (!lastCheck || Date.now() - lastCheck >= checkInterval) void check('background');
    };
    scheduleBackground(5_000);
    context.subscriptions.push(
      vscode.window.onDidChangeWindowState(state => { if (state.focused) background(); }),
      { dispose: () => { disposed = true; clearTimeout(backgroundTimer); } }
    );
  }
}
