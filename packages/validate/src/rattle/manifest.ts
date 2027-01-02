/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Verified release manifest checking (`SHA256SUMS`) and atomic SHA-256-verified
 * downloader for the standalone Rattle Linux x64 binaries and schema bundles.
 */

import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { defaultRattleCacheDir } from './locate.js';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]+$/;
// v0.2.0 adds exactly one kind of nested artifact. Keep every other path flat.
const MVD_BUNDLE_RE = /^mvd\/[A-Z][A-Z0-9_]*\.mvdbin$/;

/** A downloaded or local Rattle binary/bundle failed SHA-256 verification. */
export class RattleIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RattleIntegrityError';
  }
}

export interface RattleManifestEntry {
  /** Lowercase 64-character hex SHA-256 digest. */
  sha256: string;
  /** Release basename or an mvd/NAME.mvdbin bundle relative to the binary directory. */
  file: string;
}

export interface RattleManifestVerification {
  ok: boolean;
  verified: Array<{ file: string; sha256: string }>;
  mismatched: Array<{ file: string; expected: string; actual: string }>;
  missing: string[];
}

export interface VerifyRattleManifestOptions {
  /** Files that must be present both in `SHA256SUMS` and on disk. */
  requiredFiles?: readonly string[];
}

export interface InstallRattleOptions {
  /** Target directory for verified binaries and bundles. Defaults to `~/.cache/ifc-lite/rattle-bin`. */
  destDir?: string;
  /** Base URL hosting `SHA256SUMS` and each release artifact. */
  releaseUrl: string;
  /** Expected 64-char hex SHA-256 digest of the `SHA256SUMS` manifest itself. */
  expectedSha256: string;
  /** Optional subset of filenames from `SHA256SUMS` to install. Defaults to every entry. */
  files?: readonly string[];
  /** Optional custom `fetch` implementation (for tests or proxies). */
  fetch?: typeof globalThis.fetch;
}

export interface InstallRattleResult {
  destDir: string;
  manifestSha256: string;
  installed: Array<{ file: string; sha256: string; executable: boolean }>;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function assertValidDigest(digest: string, label: string): string {
  const normalized = digest.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(normalized)) {
    throw new RattleIntegrityError(`Invalid SHA-256 digest for ${label}: expected 64 hex characters`);
  }
  return normalized;
}

function assertSafeFilename(name: string): string {
  if (MVD_BUNDLE_RE.test(name)) return name;
  if (!name || name === '.' || name === '..' || name.toLowerCase() === 'mvd' || !SAFE_FILENAME_RE.test(name)) {
    throw new RattleIntegrityError(`Unsafe filename in SHA256SUMS manifest: ${JSON.stringify(name)}`);
  }
  return name;
}

/** Refuse a pre-existing symlink where the release expects a real subdirectory. */
async function checkMvdDirectory(root: string, create: boolean): Promise<void> {
  const directory = join(root, 'mvd');
  if (create) {
    try {
      await mkdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  if (!(await lstat(directory)).isDirectory()) {
    throw new RattleIntegrityError('Expected a real mvd directory inside the Rattle release');
  }
}

function assertAllowedReleaseUrl(releaseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(releaseUrl);
  } catch {
    throw new RattleIntegrityError(`Invalid releaseUrl: ${releaseUrl}`);
  }
  const loopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new RattleIntegrityError(`releaseUrl must use https (or http on localhost): ${releaseUrl}`);
  }
  return releaseUrl.replace(/\/+$/, '');
}

/**
 * Parses standard `sha256sum` output (`<64-hex>  <filename>` or `<64-hex> *<filename>`).
 * Rejects malformed lines, unsafe paths, and duplicate filenames.
 */
export function parseSha256Sums(text: string): RattleManifestEntry[] {
  const entries: RattleManifestEntry[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;
    const match = /^([A-Fa-f0-9]{64})[ \t]+[* ]?(.+)$/.exec(raw);
    if (!match) {
      throw new RattleIntegrityError(`Malformed SHA256SUMS line ${i + 1}: ${raw.slice(0, 80)}`);
    }
    const sha256 = match[1].toLowerCase();
    const file = assertSafeFilename(match[2].trim());
    if (seen.has(file)) {
      throw new RattleIntegrityError(`Duplicate entry for ${file} in SHA256SUMS`);
    }
    seen.add(file);
    entries.push({ sha256, file });
  }
  return entries;
}

/**
 * Verifies every binary and bundle listed in `sha256sumsText` inside `binDir`.
 * When `requiredFiles` is given, any required file absent from `SHA256SUMS` or disk
 * is reported in `missing`, causing `ok` to be `false`.
 */
export async function verifyRattleManifest(
  binDir: string,
  sha256sumsText: string,
  options: VerifyRattleManifestOptions = {},
): Promise<RattleManifestVerification> {
  const entries = parseSha256Sums(sha256sumsText);
  if (entries.length === 0) {
    throw new RattleIntegrityError('SHA256SUMS manifest contains no entries');
  }
  const root = resolve(binDir);
  const byFile = new Map(entries.map(entry => [entry.file, entry.sha256]));
  const targets = options.requiredFiles
    ? [...new Set(options.requiredFiles)]
    : entries.map(entry => entry.file);

  const verified: RattleManifestVerification['verified'] = [];
  const mismatched: RattleManifestVerification['mismatched'] = [];
  const missing: string[] = [];

  for (const file of targets) {
    const expected = byFile.get(file);
    if (!expected) {
      missing.push(file);
      continue;
    }
    let bytes: Buffer;
    try {
      if (MVD_BUNDLE_RE.test(file)) {
        await checkMvdDirectory(root, false);
        if (!(await lstat(join(root, file))).isFile()) {
          throw new RattleIntegrityError(`Expected a regular file for ${file}`);
        }
      }
      bytes = await readFile(join(root, file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        missing.push(file);
        continue;
      }
      throw error;
    }
    const actual = sha256Hex(bytes);
    if (actual === expected) verified.push({ file, sha256: actual });
    else mismatched.push({ file, expected, actual });
  }

  return {
    ok: mismatched.length === 0 && missing.length === 0 && verified.length > 0,
    verified,
    mismatched,
    missing,
  };
}

/** Formats a verification failure into a human-readable integrity error message. */
export function formatManifestFailure(result: RattleManifestVerification): string {
  const parts: string[] = [];
  if (result.mismatched.length > 0) {
    parts.push(`checksum mismatch for ${result.mismatched.map(m => m.file).join(', ')}`);
  }
  if (result.missing.length > 0) {
    parts.push(`missing or unpinned ${result.missing.join(', ')}`);
  }
  return `Rattle SHA256SUMS verification failed: ${parts.join('; ') || 'no files verified'}`;
}

async function fetchBytes(fetchFn: typeof globalThis.fetch, url: string): Promise<Uint8Array> {
  const response = await fetchFn(url);
  if (!response.ok) {
    throw new RattleIntegrityError(`Failed to download ${url}: HTTP ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function isRattleBinaryFile(file: string): boolean {
  return file.startsWith('ifc-') && !file.includes('.');
}

/**
 * Downloads `SHA256SUMS` from `releaseUrl`, verifies its SHA-256 against `expectedSha256`,
 * downloads and verifies every listed binary and bundle into an isolated staging directory,
 * and atomically installs them into `destDir` (default `~/.cache/ifc-lite/rattle-bin`).
 * Refuses tampered or mismatched downloads before touching `destDir`.
 */
export async function installRattleBinaries(options: InstallRattleOptions): Promise<InstallRattleResult> {
  const baseUrl = assertAllowedReleaseUrl(options.releaseUrl);
  const expectedManifestSha = assertValidDigest(options.expectedSha256, 'SHA256SUMS');
  const fetchFn = options.fetch ?? globalThis.fetch;
  const destDir = resolve(options.destDir ?? defaultRattleCacheDir());

  const manifestBytes = await fetchBytes(fetchFn, `${baseUrl}/SHA256SUMS`);
  const manifestSha256 = sha256Hex(manifestBytes);
  if (manifestSha256 !== expectedManifestSha) {
    throw new RattleIntegrityError(
      `SHA256SUMS digest mismatch: expected ${expectedManifestSha}, got ${manifestSha256}`,
    );
  }

  const manifestText = new TextDecoder().decode(manifestBytes);
  const allEntries = parseSha256Sums(manifestText);
  if (allEntries.length === 0) {
    throw new RattleIntegrityError('SHA256SUMS manifest contains no entries');
  }
  const byFile = new Map(allEntries.map(entry => [entry.file, entry]));

  let selectedEntries: RattleManifestEntry[];
  if (options.files !== undefined) {
    selectedEntries = options.files.map(file => {
      const entry = byFile.get(file);
      if (!entry) throw new RattleIntegrityError(`Requested file ${file} is not listed in SHA256SUMS`);
      return entry;
    });
  } else {
    selectedEntries = allEntries;
  }

  await mkdir(dirname(destDir), { recursive: true });
  const stagingDir = await mkdtemp(join(dirname(destDir), '.rattle-install-'));
  try {
    const hasMvd = selectedEntries.some(entry => MVD_BUNDLE_RE.test(entry.file));
    if (hasMvd) await mkdir(join(stagingDir, 'mvd'));
    const installed: InstallRattleResult['installed'] = [];
    for (const entry of selectedEntries) {
      const bytes = await fetchBytes(fetchFn, `${baseUrl}/${entry.file}`);
      const actual = sha256Hex(bytes);
      if (actual !== entry.sha256) {
        throw new RattleIntegrityError(
          `Checksum mismatch for ${entry.file}: expected ${entry.sha256}, got ${actual}`,
        );
      }
      const target = join(stagingDir, entry.file);
      const executable = isRattleBinaryFile(entry.file);
      await writeFile(target, bytes);
      await chmod(target, executable ? 0o755 : 0o644);
      installed.push({ file: entry.file, sha256: actual, executable });
    }
    await writeFile(join(stagingDir, 'SHA256SUMS'), manifestBytes);
    await chmod(join(stagingDir, 'SHA256SUMS'), 0o644);

    const check = await verifyRattleManifest(stagingDir, manifestText, {
      requiredFiles: selectedEntries.map(e => e.file),
    });
    if (!check.ok) {
      throw new RattleIntegrityError(formatManifestFailure(check));
    }

    await mkdir(destDir, { recursive: true });
    if (hasMvd) await checkMvdDirectory(destDir, true);
    for (const entry of selectedEntries) {
      await rename(join(stagingDir, entry.file), join(destDir, entry.file));
    }
    await rename(join(stagingDir, 'SHA256SUMS'), join(destDir, 'SHA256SUMS'));
    return { destDir, manifestSha256, installed };
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}
