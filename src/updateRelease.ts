import { createHash } from 'node:crypto';
import { get } from 'node:https';
import { Readable } from 'node:stream';

const api = 'https://api.github.com/repos/Altarax/hdl-codage-perso';
export const releasesPage = 'https://github.com/Altarax/hdl-codage-perso/releases/latest';
const extensionName = 'hdl-codage-perso';
const publisher = 'local-personal';
const maxVsix = 16 * 1024 * 1024;
const maxJson = 1024 * 1024;
const releaseHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export interface ReleaseUpdate {
  version: string;
  name: string;
  assetId: number;
  bytes: number;
  sha256: string;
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
  const release = payload as { tag_name?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown } | null;
  if (!release || typeof release.tag_name !== 'string' || release.draft !== false || release.prerelease !== false) return;
  const version = release.tag_name.slice(1);
  if (release.tag_name[0] !== 'v' || !isNewer(version, installed)) return;
  const name = extensionName + '-' + version + '.vsix';
  const assets = Array.isArray(release.assets) ? release.assets.filter(asset => asset?.name === name) : [];
  const asset = assets[0];
  if (assets.length !== 1 || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.id) || asset.id < 1
      || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > maxVsix
      || typeof asset.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
    throw new Error('Le VSIX de cette version est absent ou son empreinte est indisponible.');
  }
  return { version, name, assetId: asset.id, bytes: asset.size, sha256: asset.digest.slice(7).toLowerCase() };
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

async function request(url: URL, accept: string, limit: number, token?: string, followAssetRedirect = false): Promise<Buffer> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      const headers: Record<string, string> = { Accept: accept, 'User-Agent': 'VHDL-Codage-Perso' };
      if (token) {
        headers.Authorization = 'Bearer ' + token;
        headers['X-GitHub-Api-Version'] = '2022-11-28';
      }
      get(url, { headers, signal: controller.signal }, resolve).once('error', reject);
    });
    const status = response.statusCode ?? 0;
    if (status === 200) return await readBytes(response, limit);
    response.destroy();
    if (followAssetRedirect && [301, 302, 303, 307, 308].includes(status) && response.headers.location) {
      const redirect = new URL(response.headers.location);
      if (redirect.protocol !== 'https:' || redirect.port || redirect.username || redirect.password || !releaseHosts.has(redirect.hostname)) {
        throw new Error('GitHub a indiqué une adresse de téléchargement inattendue.');
      }
      // The signed URL needs no GitHub credentials.
      return await request(redirect, 'application/octet-stream', limit);
    }
    if (status === 401 || status === 403 || status === 404) {
      throw new Error('Accès refusé (HTTP ' + status + '). Vérifie que ton compte ou ton jeton peut lire le dépôt privé.');
    }
    throw new Error('Requête GitHub impossible (HTTP ' + status + ').');
  } catch (error) {
    if (controller.signal.aborted) throw new Error('GitHub ne répond pas après 30 secondes. Vérifie la connexion réseau.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchUpdate(token: string, installed: string): Promise<ReleaseUpdate | undefined> {
  const bytes = await request(new URL(api + '/releases/latest'), 'application/vnd.github+json', maxJson, token);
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

export async function downloadUpdate(token: string, release: ReleaseUpdate): Promise<Buffer> {
  const bytes = await request(new URL(api + '/releases/assets/' + release.assetId), 'application/octet-stream', release.bytes, token, true);
  await verifyVsix(bytes, release);
  return bytes;
}
