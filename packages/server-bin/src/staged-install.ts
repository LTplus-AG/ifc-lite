// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Download, verify and unpack a server archive without touching the installed
 * server until the very end (#14675).
 *
 * Everything happens in a staging folder of its own inside the cache folder
 * (same filesystem, so the final move is a plain rename). A download that
 * breaks off, a wrong checksum or a crash therefore leaves the working server
 * exactly as it was.
 */

import { existsSync, mkdirSync, chmodSync, readdirSync, renameSync, rmSync, statSync } from 'fs';
import { writeFile } from 'fs/promises';
import { join, dirname } from 'path';
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { extract } from 'tar';
import { verifyArchiveChecksum } from './checksum.js';
import type { PlatformInfo } from './platform.js';
import { HttpStatusError } from './release-fallback.js';
import { writeServerBinLog } from './stderr-log.js';

/**
 * Download progress callback type.
 */
export type ProgressCallback = (downloaded: number, total: number) => void;

const STAGING_PREFIX = 'staging-';

/** Far longer than any install runs, so another live process's folder is never removed. */
const STALE_STAGING_MS = 24 * 60 * 60 * 1000;

/** Create a staging folder for one install, clearing those left by crashed ones. */
export function createStagingDir(cacheDir: string): string {
  mkdirSync(cacheDir, { recursive: true });
  for (const name of readdirSync(cacheDir)) {
    if (!name.startsWith(STAGING_PREFIX)) continue;
    const path = join(cacheDir, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > STALE_STAGING_MS) removeStagingDir(path);
    } catch {
      // swallow-ok: another process finished and removed its own folder meanwhile
    }
  }
  const dir = join(cacheDir, `${STAGING_PREFIX}${randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Remove a staging folder. A failure only leaves clutter for the next cleanup. */
export function removeStagingDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    console.warn(`Warning: could not remove ${dir}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Download file with progress reporting. Aborting `signal` closes the
 * connection and rejects with the signal's reason.
 */
export async function downloadFile(
  url: string,
  destPath: string,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
  onResponse?: () => void
): Promise<void> {
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'ifc-lite-server-bin',
    },
    redirect: 'follow',
    signal,
  });

  if (!response.ok) {
    throw new HttpStatusError(response.status, response.statusText);
  }
  onResponse?.();

  const contentLength = response.headers.get('content-length');
  const total = contentLength ? parseInt(contentLength, 10) : 0;
  let downloaded = 0;

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('No response body');
  }

  // Ensure directory exists
  mkdirSync(dirname(destPath), { recursive: true });

  const chunks: Uint8Array[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    chunks.push(value);
    downloaded += value.length;

    if (onProgress && total > 0) {
      onProgress(downloaded, total);
    }
  }

  // Write all chunks to file
  const buffer = Buffer.concat(chunks);
  await writeFile(destPath, buffer);
}

/**
 * Extract zip archive (Windows).
 * Uses PowerShell on Windows, unzip on Unix (fallback).
 */
function extractZip(archivePath: string, destDir: string, timeout?: number): void {
  if (process.platform === 'win32') {
    // Use PowerShell on Windows. Pass paths via environment variables and
    // reference them with $env: + -LiteralPath so quoting/wildcard handling in
    // the path cannot break out of the command.
    const psScript =
      `$ErrorActionPreference='Stop'; ` +
      `Expand-Archive -LiteralPath $env:IL_ARCHIVE -DestinationPath $env:IL_DEST -Force`;
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      stdio: 'pipe',
      timeout,
      env: { ...process.env, IL_ARCHIVE: archivePath, IL_DEST: destDir },
    });
  } else {
    // Use unzip on Unix (fallback, shouldn't normally be needed). execFileSync
    // passes argv directly with no shell, so path metacharacters are inert.
    execFileSync('unzip', ['-o', archivePath, '-d', destDir], { stdio: 'pipe', timeout });
  }
}

/** What to install, and where. */
export interface StagedInstall {
  stagingDir: string;
  archivePath: string;
  /** The URL the archive came from; its checksum is fetched from the same release. */
  assetUrl: string;
  platformInfo: PlatformInfo;
  binaryPath: string;
  versionFile: string;
  /** Content of the version file that describes this server. */
  sidecar: string;
  signal?: AbortSignal;
  /** When to give up, in epoch milliseconds: unpacking a zip blocks the timers behind `signal`. */
  deadline?: number;
}

/** Verify and unpack a downloaded archive, then move the server into place. */
export async function installArchive(install: StagedInstall): Promise<void> {
  const { stagingDir, archivePath, platformInfo, binaryPath, signal, deadline = Infinity } = install;
  const checkInTime = () => {
    signal?.throwIfAborted();
    if (Date.now() >= deadline) throw new Error('the time for this install is up');
  };

  // Verify archive integrity before we extract / chmod / execute it. Fails
  // closed on a mismatch AND on a missing checksum: every release this
  // package version can download publishes a .sha256 sidecar per archive
  // (see checksum.ts for why that mapping holds).
  await verifyArchiveChecksum(archivePath, install.assetUrl, platformInfo.archiveName, signal);

  checkInTime();
  writeServerBinLog('Extracting archive...');

  const unpackedDir = join(stagingDir, 'unpacked');
  mkdirSync(unpackedDir, { recursive: true });
  if (platformInfo.archiveType === 'zip') {
    extractZip(archivePath, unpackedDir, deadline === Infinity ? undefined : Math.max(1, deadline - Date.now()));
  } else {
    await extract({ file: archivePath, cwd: unpackedDir });
  }

  // Verify binary exists
  const unpackedBinary = join(unpackedDir, platformInfo.binaryName);
  if (!existsSync(unpackedBinary)) {
    throw new Error(
      `Binary not found after extraction: ${unpackedBinary}\n` +
      `Archive may have unexpected structure.`
    );
  }

  // Make binary executable (Unix only)
  if (platformInfo.platform !== 'win32') {
    chmodSync(unpackedBinary, 0o755);
  }

  const stagedSidecar = join(stagingDir, 'version.txt');
  await writeFile(stagedSidecar, install.sidecar);

  checkInTime();

  // Server first, version file second. A crash in between leaves a file that
  // still names the old server, which only causes another attempt; the other
  // way round the old server would count as the right one for good.
  try {
    renameSync(unpackedBinary, binaryPath);
  } catch (error) {
    // Windows refuses to replace a program that is running.
    throw new Error(
      `the installed server could not be replaced, perhaps because it is still running ` +
      `(${error instanceof Error ? error.message : String(error)})`
    );
  }
  renameSync(stagedSidecar, install.versionFile);
}
