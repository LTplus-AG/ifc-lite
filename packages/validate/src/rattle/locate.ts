/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Finds the formally verified Rattle programs on this machine. Node only. */

import { accessSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { SchemaRelease } from '../index.js';

/** Every run needs these for record positions and to explain a refused file. */
const BASE_BINARIES = ['ifc-parse', 'ifc-check'] as const;
/** One process for every check. It replaces the single-check programs. */
const UNIFIED_BINARY = 'ifc-certify';
const SINGLE_CHECK_BINARIES = ['ifc-bind', 'ifc-rel', 'ifc-project', 'ifc-place'] as const;
/** Compiles a raw `.exp` schema. Only needed for IFC2X3 or a caller-supplied schema. */
const SCHEMA_BINARY = 'ifc-exp';
/** Optional checks. Each also needs the compiled bundle of the file's schema. */
const RULE_BINARIES = ['ifc-where', 'ifc-type'] as const;
const BUNDLES = ['ifc4.wherebin', 'ifc4.where.json', 'ifc4.typebin', 'ifc4x3.wherebin', 'ifc4x3.where.json', 'ifc4x3.typebin'] as const;

export type RattleBundleName = (typeof BUNDLES)[number];

export type RattleBinaryName = (typeof BASE_BINARIES)[number] | typeof UNIFIED_BINARY | (typeof SINGLE_CHECK_BINARIES)[number]
  | typeof SCHEMA_BINARY | (typeof RULE_BINARIES)[number];

export interface RattleBinaries {
  available: boolean;
  /** The directory that was selected, also when it turned out to be unusable. */
  binDir?: string;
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

const PLATFORM_PACKAGE = '@ifc-lite/verified-linux-x64';

function platformPackageBin(): string | undefined {
  try {
    return join(dirname(createRequire(import.meta.url).resolve(`${PLATFORM_PACKAGE}/package.json`)), 'bin');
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

/**
 * Looks in `explicitDir`, then `IFC_LITE_RATTLE_BIN`, then the optional
 * platform package. The first source that is set decides: a wrong explicit
 * directory is reported instead of being replaced by another engine.
 */
export function locateRattleBinaries(explicitDir?: string, host: RattleHost = {}): RattleBinaries {
  const { platform = process.platform, arch = process.arch, env = process.env } = host;
  if (platform !== 'linux' || arch !== 'x64') {
    return { available: false, binaries: {}, bundles: {}, reason: `The verified Rattle programs run on Linux x64 only (this is ${platform} ${arch})` };
  }
  const selected = explicitDir ?? (env.IFC_LITE_RATTLE_BIN || undefined) ?? platformPackageBin();
  if (selected === undefined) {
    return {
      available: false, binaries: {}, bundles: {},
      reason: `No verified Rattle programs found: pass their directory, set IFC_LITE_RATTLE_BIN, or install ${PLATFORM_PACKAGE}`,
    };
  }
  const binDir = resolve(selected);
  const binaries: RattleBinaries['binaries'] = {};
  for (const name of [...BASE_BINARIES, UNIFIED_BINARY, ...SINGLE_CHECK_BINARIES, SCHEMA_BINARY, ...RULE_BINARIES] as const) {
    const path = join(binDir, name);
    if (executable(path)) binaries[name] = path;
  }
  const bundles: RattleBinaries['bundles'] = {};
  for (const name of BUNDLES) {
    const path = join(binDir, name);
    if (readable(path)) bundles[name] = path;
  }
  const missing: string[] = BASE_BINARIES.filter(name => !binaries[name]);
  if (!binaries[UNIFIED_BINARY]) {
    const parts = SINGLE_CHECK_BINARIES.filter(name => !binaries[name]);
    if (parts.length) missing.push(`${UNIFIED_BINARY} (or ${parts.join(', ')})`);
  }
  return missing.length
    ? { available: false, binDir, binaries, bundles, reason: `No executable ${missing.join(', ')} in ${binDir}` }
    : { available: true, binDir, binaries, bundles };
}
