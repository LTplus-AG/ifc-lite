// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Binary download, caching, and execution.
 */

import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { spawn, type SpawnOptions } from 'child_process';
import { fileURLToPath } from 'url';
import { getPlatformInfo, getPlatformDescription, type PlatformInfo } from './platform.js';
import { retryExactRelease } from './fallback-retry.js';
import { createStagingDir, downloadFile, installArchive, removeStagingDir, type ProgressCallback } from './staged-install.js';
import { fallbackInUseWarning, findFallbackRelease, HttpStatusError, noBinaryMessage, parseVersionSidecar,
  serverReleaseTag, versionSidecar, type FallbackLookup } from './release-fallback.js';
import { writeServerBinLog, writeServerBinProgress } from './stderr-log.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// GitHub release URL pattern
const GITHUB_REPO = 'LTplus-AG/ifc-lite';
const RELEASE_BASE_URL = `https://github.com/${GITHUB_REPO}/releases/download`;

// Cache directory (inside the package for portability)
const CACHE_DIR = join(__dirname, '..', '.cache');
const VERSION_FILE = join(CACHE_DIR, 'version.txt');

/**
 * Get the current package version.
 */
async function getPackageVersion(): Promise<string> {
  try {
    const pkgPath = join(__dirname, '..', 'package.json');
    const pkg = JSON.parse(await readFile(pkgPath, 'utf-8'));
    return pkg.version;
  } catch (error) {
    throw new Error(
      `Cannot determine @ifc-lite/server-bin package version (corrupt or unreadable package.json): ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Get the path to the cached binary.
 */
export function getBinaryPath(platformInfo?: PlatformInfo): string {
  const info = platformInfo ?? getPlatformInfo();
  return join(CACHE_DIR, info.binaryName);
}

/**
 * The installed server for this package version, or null when there is none.
 * `fallback` names the older release that supplied it, if one did.
 */
async function readInstalled(): Promise<{ version: string; fallback: string | null } | null> {
  if (!existsSync(getBinaryPath()) || !existsSync(VERSION_FILE)) return null;

  try {
    const cached = parseVersionSidecar(await readFile(VERSION_FILE, 'utf-8'));
    return cached.version === (await getPackageVersion()) ? cached : null;
  } catch {
    // Legitimately silent: an unreadable version sidecar means "not cached",
    // which triggers a fresh download — the same, safe outcome as a genuine
    // cache miss. The download path reports its own failures.
    return null;
  }
}

/**
 * Check if binary exists and is the correct version. An older fallback server
 * counts as cached, with a warning; {@link ensureBinary} tries to replace it.
 */
export async function isBinaryCached(): Promise<boolean> {
  const installed = await readInstalled();
  if (installed?.fallback) console.warn(fallbackInUseWarning(installed.version, installed.fallback));
  return installed !== null;
}

export type { ProgressCallback };

function exactAssetUrl(version: string, platformInfo: PlatformInfo): string {
  return `${RELEASE_BASE_URL}/${serverReleaseTag(version)}/${platformInfo.archiveName}`;
}

/**
 * Download and cache the binary for the current platform.
 */
export async function downloadBinary(onProgress?: ProgressCallback): Promise<string> {
  const platformInfo = getPlatformInfo();
  const version = await getPackageVersion();

  writeServerBinLog(`Downloading IFC-Lite server for ${getPlatformDescription(platformInfo)}...`);
  writeServerBinLog(`Version: ${version}`);

  const stagingDir = createStagingDir(CACHE_DIR);
  try {
    return await downloadInto(stagingDir, platformInfo, version, onProgress);
  } finally {
    removeStagingDir(stagingDir);
  }
}

async function downloadInto(
  stagingDir: string,
  platformInfo: PlatformInfo,
  version: string,
  onProgress?: ProgressCallback
): Promise<string> {
  const tag = serverReleaseTag(version);
  const downloadUrl = exactAssetUrl(version, platformInfo);
  const archivePath = join(stagingDir, platformInfo.archiveName);
  const binaryPath = getBinaryPath(platformInfo);

  writeServerBinLog(`Downloading from: ${downloadUrl}`);

  // The asset URL that produced the archive: the checksum sidecar is fetched
  // from the SAME release/asset, which is the fallback's on a fallback.
  let resolvedAssetUrl = downloadUrl;
  let fallbackVersion: string | undefined;

  try {
    await downloadFile(downloadUrl, archivePath, onProgress);
  } catch (error) {
    // Only a clean "not found" means this version has no release; any other
    // failure (network, 5xx) must not silently swap in a different server
    // version.
    const notFound = error instanceof HttpStatusError && error.status === 404;
    const errorText = error instanceof Error ? error.message : String(error);
    const lookup: FallbackLookup = notFound
      ? await findFallbackRelease(platformInfo.archiveName, version)
      : { found: null, reason: `the download failed for a reason other than a missing release (${errorText})` };

    if (!lookup.found) {
      throw new Error(noBinaryMessage({
        version, downloadUrl, errorText, reason: lookup.reason, archiveName: platformInfo.archiveName, notFound,
      }));
    }

    const fallback = lookup.found;
    console.warn(
      `Warning: @ifc-lite/server-bin@${version} has no published binary for ${platformInfo.targetTriple} ` +
      `(release ${tag} is missing or lacks this platform's archive).\n` +
      `Warning: falling back to the server binary from release ${serverReleaseTag(fallback.version)}.`
    );
    writeServerBinLog(`Downloading from: ${fallback.assetUrl}`);
    try {
      await downloadFile(fallback.assetUrl, archivePath, onProgress);
    } catch (fallbackError) {
      throw new Error(
        `Release ${tag} has no binary, and downloading the fallback from ${serverReleaseTag(fallback.version)} failed: ` +
        `${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}\n` +
        `Fix: npm i @ifc-lite/server-bin@${fallback.version}`
      );
    }
    resolvedAssetUrl = fallback.assetUrl;
    fallbackVersion = fallback.version;
  }

  // Keyed on THIS package's version even for a fallback install; the sidecar
  // names the fallback, so each start warns and ensureBinary tries again.
  await installArchive({
    stagingDir, archivePath, assetUrl: resolvedAssetUrl, platformInfo, binaryPath,
    versionFile: VERSION_FILE, sidecar: versionSidecar(version, fallbackVersion),
  });

  writeServerBinLog(`Binary installed at: ${binaryPath}`);
  return binaryPath;
}

/** Replace the fallback server with the one this package version was built for, if it can be had now. */
async function replaceFallback(version: string, fallback: string, onProgress?: ProgressCallback): Promise<void> {
  const platformInfo = getPlatformInfo();
  const assetUrl = exactAssetUrl(version, platformInfo);
  let responded = false;
  const outcome = await retryExactRelease(CACHE_DIR, version, async ({ signal, deadline }, onResponse) => {
    const stagingDir = createStagingDir(CACHE_DIR);
    try {
      const archivePath = join(stagingDir, platformInfo.archiveName);
      await downloadFile(assetUrl, archivePath, onProgress, signal, () => {
        onResponse();
        responded = true;
        writeServerBinLog(`Release ${serverReleaseTag(version)} is available now, replacing the older server...`);
      });
      await installArchive({
        stagingDir, archivePath, assetUrl, platformInfo, signal, deadline, binaryPath: getBinaryPath(platformInfo),
        versionFile: VERSION_FILE, sidecar: versionSidecar(version),
      });
    } finally {
      removeStagingDir(stagingDir);
    }
  });
  if (outcome.installed) writeServerBinLog(`Server v${version} installed.`);
  // After a broken-off download the cursor is still on its progress line.
  else console.warn(`${responded ? '\n' : ''}${fallbackInUseWarning(version, fallback, outcome)}`);
}

/**
 * Ensure binary is available, downloading if necessary. While an older
 * fallback server is in use, this also tries the exact release again; if that
 * fails, the older server stays in use.
 */
export async function ensureBinary(onProgress?: ProgressCallback): Promise<string> {
  const installed = await readInstalled();
  if (!installed) return downloadBinary(onProgress);
  if (installed.fallback) await replaceFallback(installed.version, installed.fallback, onProgress);
  return getBinaryPath();
}

/** Options for {@link runBinary}. */
export interface RunBinaryOptions {
  /**
   * The server's environment, which is where all of its configuration comes
   * from (`PORT`, `CACHE_DIR`, ...). Default: `process.env`.
   */
  env?: NodeJS.ProcessEnv;
}

/**
 * Run the server binary; resolves with its exit code.
 *
 * The server reads its configuration from the environment only, so pass
 * settings through `options.env`. `args` go to the binary verbatim, and the
 * binary parses no configuration flags (`--panic-strategy-selftest` is the
 * one flag it reads).
 */
export async function runBinary(args: string[] = [], options: RunBinaryOptions = {}): Promise<number> {
  const binaryPath = await ensureBinary((downloaded, total) => {
    const percent = Math.round((downloaded / total) * 100);
    writeServerBinProgress(`\rDownloading: ${percent}%`);
    if (downloaded === total) {
      writeServerBinLog(''); // New line after progress
    }
  });

  return new Promise((resolve, reject) => {
    const spawnOptions: SpawnOptions = {
      stdio: 'inherit',
      env: options.env ?? process.env,
    };

    const child = spawn(binaryPath, args, spawnOptions);

    // Forward signals to child process. Track the handlers so they can be
    // removed once the child exits or fails to start, preventing unbounded
    // listener accumulation and stale child.kill calls on subsequent calls.
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const handlers = new Map<NodeJS.Signals, () => void>();
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      for (const [sig, handler] of handlers) {
        process.removeListener(sig, handler);
      }
    };

    child.on('error', (error) => {
      cleanup();
      reject(new Error(`Failed to start server: ${error.message}`));
    });

    child.on('exit', (code, signal) => {
      cleanup();
      if (signal) {
        // Process was killed by a signal
        resolve(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGTERM' ? 15 : 1));
      } else {
        resolve(code ?? 0);
      }
    });

    for (const sig of signals) {
      const handler = () => {
        child.kill(sig);
      };
      handlers.set(sig, handler);
      process.on(sig, handler);
    }
  });
}

/**
 * Get binary info without downloading.
 */
export function getBinaryInfo(): {
  platform: PlatformInfo;
  binaryPath: string;
  cacheDir: string;
  isCached: boolean;
} {
  const platform = getPlatformInfo();
  const binaryPath = getBinaryPath(platform);
  return {
    platform,
    binaryPath,
    cacheDir: CACHE_DIR,
    isCached: existsSync(binaryPath) && existsSync(VERSION_FILE),
  };
}
