import { createHash } from 'node:crypto';
import { IncomingHttpHeaders } from 'node:http';
import { get } from 'node:https';
import { Readable } from 'node:stream';

const releasesBase = 'https://github.com/Altarax/hdl-codage-perso/releases';
export const releasesPage = releasesBase + '/latest';
const updateFile = 'vhdl-update.json';
const extensionName = 'hdl-codage-perso';
const publisher = 'local-personal';
const maxVsix = 16 * 1024 * 1024;
const maxUpdateFile = 4096;
const maxJson = 1024 * 1024;
const releaseHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export interface ReleaseUpdate {
  version: string;
  name: string;
  bytes: number;
  sha256: string;
}

export class UpdateRateLimitError extends Error {
  constructor(readonly retryAt: number) {
    super('GitHub limite temporairement les téléchargements. Prochaine vérification possible à partir de ' +
      new Date(retryAt).toLocaleTimeString('fr-FR') + '.');
  }
}

interface ZipEntry { fileName: string; uncompressedSize: number }
interface ZipFile {
  eachEntry(): AsyncIterable<ZipEntry>;
  openReadStreamPromise(entry: ZipEntry): Promise<Readable>;
  close(): void;
}
const yauzl: { fromBufferPromise(bytes: Buffer): Promise<ZipFile> } = require('yauzl');

export function isNewer(candidate: string, installed: string): boolean {
  if (!versionPattern.test(candidate) || !versionPattern.test(installed)) return false;
  const left = candidate.split('.').map(Number), right = installed.split('.').map(Number);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] > right[i];
  }
  return false;
}

export function selectUpdate(payload: unknown, installed: string): ReleaseUpdate | undefined {
  const release = payload as Partial<ReleaseUpdate> | null;
  if (!release || typeof release.version !== 'string' || !versionPattern.test(release.version)
      || typeof release.bytes !== 'number' || !Number.isSafeInteger(release.bytes) || release.bytes < 1 || release.bytes > maxVsix
      || typeof release.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(release.sha256)) {
    throw new Error('Le fichier de mise à jour est invalide.');
  }
  const { version, bytes, sha256 } = release;
  if (!isNewer(version, installed)) return;
  return { version, name: extensionName + '-' + version + '.vsix', bytes, sha256: sha256.toLowerCase() };
}

function retryAt(headers: IncomingHttpHeaders): number {
  const now = Date.now();
  const retry = String(headers['retry-after'] ?? '');
  const date = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
  return Number.isFinite(date) && date > now ? date : now + 5 * 60_000;
}

function allowedRedirect(source: URL, target: URL): boolean {
  if (target.protocol !== 'https:' || target.port || target.username || target.password) return false;
  if (releaseHosts.has(target.hostname)) return true;
  const taggedPath = new URL(releasesBase).pathname + '/download/';
  if (source.href !== releasesPage + '/download/' + updateFile || target.hostname !== 'github.com'
      || !target.pathname.startsWith(taggedPath)) return false;
  const parts = target.pathname.slice(taggedPath.length).split('/');
  return parts.length === 2 && parts[0].startsWith('v') && versionPattern.test(parts[0].slice(1)) && parts[1] === updateFile;
}

async function readBytes(stream: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > limit) throw new Error('Le fichier dépasse la taille maximale prévue.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function request(url: URL, accept: string, limit: number): Promise<Buffer> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    for (let redirects = 0; redirects < 4; redirects++) {
      const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
        const headers = { Accept: accept, 'User-Agent': 'VHDL-Codage-Perso' };
        get(url, { headers, signal: controller.signal }, resolve).once('error', reject);
      });
      const status = response.statusCode ?? 0;
      if (status === 200) return await readBytes(response, limit);
      response.destroy();
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        const redirect = new URL(response.headers.location, url);
        if (allowedRedirect(url, redirect)) {
          url = redirect;
          continue;
        }
        throw new Error('GitHub a indiqué une adresse de téléchargement inattendue.');
      }
      if (status === 429 || (status === 403 && response.headers['retry-after'])) {
        throw new UpdateRateLimitError(retryAt(response.headers));
      }
      if (status === 404) {
        throw new Error('Version publique indisponible sur GitHub (HTTP 404).');
      }
      throw new Error('Requête GitHub impossible (HTTP ' + status + ').');
    }
    throw new Error('GitHub a renvoyé trop de redirections.');
  } catch (error) {
    if (controller.signal.aborted) throw new Error('GitHub ne répond pas après 30 secondes. Vérifie la connexion réseau.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchUpdate(installed: string): Promise<ReleaseUpdate | undefined> {
  const bytes = await request(new URL(releasesPage + '/download/' + updateFile), 'application/json', maxUpdateFile);
  return selectUpdate(JSON.parse(bytes.toString('utf8')), installed);
}

export async function verifyVsix(bytes: Buffer, release: ReleaseUpdate): Promise<void> {
  if (bytes.length !== release.bytes || createHash('sha256').update(bytes).digest('hex') !== release.sha256) {
    throw new Error('Le VSIX téléchargé ne correspond pas à l’empreinte de la Release.');
  }
  const zip = await yauzl.fromBufferPromise(bytes);
  let manifests = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      // VS Code reads the VSIX manifest path without regard to case.
      if (entry.fileName.toLowerCase() !== 'extension/package.json') continue;
      if (++manifests > 1 || entry.uncompressedSize > maxJson) throw new Error('Le VSIX contient un manifeste ambigu ou trop volumineux.');
      const data = await readBytes(await zip.openReadStreamPromise(entry), maxJson);
      const manifest = JSON.parse(data.toString('utf8'));
      if (manifest?.name !== extensionName || manifest.publisher !== publisher || manifest.version !== release.version) {
        throw new Error('Le VSIX ne correspond pas à la version attendue de VHDL Codage Perso.');
      }
    }
  } finally {
    zip.close();
  }
  if (manifests !== 1) throw new Error('Le VSIX ne contient pas le manifeste de l’extension.');
}

export async function downloadUpdate(release: ReleaseUpdate): Promise<Buffer> {
  const url = new URL(releasesBase + '/download/v' + release.version + '/' + release.name);
  const bytes = await request(url, 'application/octet-stream', release.bytes);
  await verifyVsix(bytes, release);
  return bytes;
}
