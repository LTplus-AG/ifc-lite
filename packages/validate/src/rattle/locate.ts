/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Finds the Rattle programs on this machine. Node only. */

import { accessSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { SchemaRelease } from '../index.js';

/** Every run needs these for record positions and to explain a refused file. */
const BASE_BINARIES = ['ifc-parse', 'ifc-check'] as const;
/** One process for every check. Renamed from `ifc-certify` in v0.3.0; both names are accepted. */
const UNIFIED_BINARY = 'ifc-schema-check';
const LEGACY_UNIFIED_BINARY = 'ifc-certify';
const SINGLE_CHECK_BINARIES = ['ifc-bind', 'ifc-rel', 'ifc-project', 'ifc-place'] as const;
/** Compiles a raw `.exp` schema. Only needed for IFC2X3 or a caller-supplied schema. */
const SCHEMA_BINARY = 'ifc-exp';
/** Optional checks. Each also needs the compiled bundle of the file's schema. */
const RULE_BINARIES = ['ifc-where', 'ifc-type'] as const;
export const RATTLE_BUNDLES = ['ifc4.wherebin', 'ifc4.where.json', 'ifc4.typebin', 'ifc4x3.wherebin', 'ifc4x3.where.json', 'ifc4x3.typebin'] as const;
export const RATTLE_BINARIES = [
  ...BASE_BINARIES, UNIFIED_BINARY, LEGACY_UNIFIED_BINARY, ...SINGLE_CHECK_BINARIES, SCHEMA_BINARY, ...RULE_BINARIES,
] as const;

export type RattleBundleName = (typeof RATTLE_BUNDLES)[number];

export type RattleBinaryName = (typeof RATTLE_BINARIES)[number];

export type RattleLocationSource = 'explicit' | 'env' | 'platform-package' | 'cache';

export interface RattleBinaries {
  available: boolean;
  /** The directory that was selected, also when it turned out to be unusable. */
  binDir?: string;
  /** Which discovery layer selected `binDir`. */
  source?: RattleLocationSource;
  /** Absolute paths of the programs found. */
  binaries: Partial<Record<RattleBinaryName, string>>;
  /** Absolute paths of the compiled rule and type bundles found beside the programs. */
  bundles: Partial<Record<RattleBundleName, string>>;
  /** Why the engine is unavailable. */
  reason?: string;
}

/** The machine to look at. Defaults to the current process. */
export interface RattleHost {
  platform?: string;
  arch?: string;
  env?: Record<string, string | undefined>;
}

export const RATTLE_PLATFORM_PACKAGE = '@ifc-lite/rattle-linux-x64';

/** Where anyone can get the programs. The npm package is not public. */
const RATTLE_RELEASE = 'https://github.com/LTplus-AG/ifc-rattle/releases/tag/v0.3.0';
const RATTLE_NEEDS = 'Linux on x86-64 with AVX2';

/**
 * Default local cache directory for downloaded verified Rattle binaries:
 * `$XDG_CACHE_HOME/ifc-lite/rattle-bin` or `~/.cache/ifc-lite/rattle-bin`.
 */
export function defaultRattleCacheDir(host: RattleHost = {}): string {
  const env = host.env ?? process.env;
  if (env.XDG_CACHE_HOME) return join(env.XDG_CACHE_HOME, 'ifc-lite', 'rattle-bin');
  const home = env.HOME || homedir();
  return join(home, '.cache', 'ifc-lite', 'rattle-bin');
}

function cacheCandidate(host: RattleHost): string | undefined {
  if (host.env !== undefined) {
    if (host.env.XDG_CACHE_HOME) return join(host.env.XDG_CACHE_HOME, 'ifc-lite', 'rattle-bin');
    if (host.env.HOME) return join(host.env.HOME, '.cache', 'ifc-lite', 'rattle-bin');
    return undefined;
  }
  return defaultRattleCacheDir();
}

function platformPackageBin(): string | undefined {
  try {
    return join(dirname(createRequire(import.meta.url).resolve(`${RATTLE_PLATFORM_PACKAGE}/package.json`)), 'bin');
  } catch (error) {
    if ((error as { code?: unknown }).code === 'MODULE_NOT_FOUND') return undefined;
    throw error;
  }
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    // swallow-ok: a missing or non-executable file is the answer, and the caller names it.
    return false;
  }
}

function readable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return statSync(path).isFile();
  } catch {
    // swallow-ok: a missing bundle is the answer, and the report names the check it disables.
    return false;
  }
}

/** The bundles `ifc-where` and `ifc-type` need for a schema. There are none for IFC2X3. */
export function bundleNames(family: SchemaRelease): { where: ['ifc4.wherebin' | 'ifc4x3.wherebin', 'ifc4.where.json' | 'ifc4x3.where.json']; type: 'ifc4.typebin' | 'ifc4x3.typebin' } | undefined {
  if (family === 'IFC4') return { where: ['ifc4.wherebin', 'ifc4.where.json'], type: 'ifc4.typebin' };
  if (family === 'IFC4X3') return { where: ['ifc4x3.wherebin', 'ifc4x3.where.json'], type: 'ifc4x3.typebin' };
  return undefined;
}

/** The compiled rule and type tables present in `dir`. */
export function findBundles(dir: string): RattleBinaries['bundles'] {
  const bundles: RattleBinaries['bundles'] = {};
  for (const name of RATTLE_BUNDLES) {
    const path = join(dir, name);
    if (readable(path)) bundles[name] = path;
  }
  return bundles;
}

/** The unified checking program present in `binaries`, preferring v0.3.0's `ifc-schema-check` over `ifc-certify`. */
export function unifiedBinaryName(binaries: RattleBinaries['binaries']): typeof UNIFIED_BINARY | typeof LEGACY_UNIFIED_BINARY | undefined {
  if (binaries[UNIFIED_BINARY]) return UNIFIED_BINARY;
  if (binaries[LEGACY_UNIFIED_BINARY]) return LEGACY_UNIFIED_BINARY;
  return undefined;
}

function inspectBinDir(dir: string, source: RattleLocationSource): RattleBinaries {
  const binDir = resolve(dir);
  const binaries: RattleBinaries['binaries'] = {};
  for (const name of RATTLE_BINARIES) {
    const path = join(binDir, name);
    if (executable(path)) binaries[name] = path;
  }
  const bundles = findBundles(binDir);
  const missing: string[] = BASE_BINARIES.filter(name => !binaries[name]);
  if (!unifiedBinaryName(binaries)) {
    const parts = SINGLE_CHECK_BINARIES.filter(name => !binaries[name]);
    if (parts.length) missing.push(`${UNIFIED_BINARY} (or ${parts.join(', ')})`);
  }
  return missing.length
    ? { available: false, binDir, source, binaries, bundles, reason: `No executable ${missing.join(', ')} in ${binDir}` }
    : { available: true, binDir, source, binaries, bundles };
}

/**
 * Looks in `explicitDir`, then `IFC_LITE_RATTLE_BIN`, then the optional
 * `@ifc-lite/rattle-linux-x64` package, then `~/.cache/ifc-lite/rattle-bin`.
 * An explicit directory or `IFC_LITE_RATTLE_BIN` is strict: a wrong path is
 * reported instead of falling through to another installation.
 */
export function locateRattleBinaries(explicitDir?: string, host: RattleHost = {}): RattleBinaries {
  const { platform = process.platform, arch = process.arch, env = process.env } = host;
  if (platform !== 'linux' || arch !== 'x64') {
    return {
      available: false, binaries: {}, bundles: {},
      reason: `The verified programs do not run on this computer (${platform} ${arch}). They need ${RATTLE_NEEDS}`,
    };
  }
  if (explicitDir !== undefined) return inspectBinDir(explicitDir, 'explicit');
  if (env.IFC_LITE_RATTLE_BIN) return inspectBinDir(env.IFC_LITE_RATTLE_BIN, 'env');

  const pkgBin = platformPackageBin();
  if (pkgBin !== undefined) {
    const found = inspectBinDir(pkgBin, 'platform-package');
    if (found.available) return found;
  }
  const cacheDir = cacheCandidate(host);
  if (cacheDir !== undefined) {
    const found = inspectBinDir(cacheDir, 'cache');
    if (found.available) return found;
  }
  return {
    available: false, binaries: {}, bundles: {},
    reason: `The verified programs are not installed, and IFC-Lite does not include them. They need ${RATTLE_NEEDS}. Download and unpack ${RATTLE_RELEASE}, then pass the folder with --rattle-bin or IFC_LITE_RATTLE_BIN`,
  };
}
