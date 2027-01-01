/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Optional Linux x64 platform package for the formally verified Rattle IFC
 * validation binaries. Release builds populate `./bin` with the static-pie
 * Linux x86-64 binaries, compiled `.wherebin`/`.typebin` rule bundles, and
 * `SHA256SUMS` before publishing to npm.
 */

import { accessSync, constants, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLATFORM_PACKAGE_NAME = '@ifc-lite/rattle-linux-x64';
export const RATTLE_PLATFORM = 'linux';
export const RATTLE_ARCH = 'x64';

/** The 31 standalone verified Linux x86-64 binaries shipped in Rattle v0.3.0 releases. */
export const RATTLE_RELEASE_BINARIES = [
  'ifc-scan', 'ifc-parse', 'ifc-check', 'ifc-objects', 'ifc-columns', 'ifc-segments',
  'ifc-exact', 'ifc-big', 'ifc-decimal', 'ifc-frame', 'ifc-layout', 'ifc-conform',
  'ifc-aggregate', 'ifc-required', 'ifc-positive', 'ifc-negative', 'ifc-project',
  'ifc-scale', 'ifc-logic', 'ifc-compose', 'ifc-bind', 'ifc-exp', 'ifc-rel',
  'ifc-type', 'ifc-where', 'ifc-place', 'ifc-schema-check', 'ifc-str',
  'ifc-exptype', 'ifc-expwhere', 'ifc-mvd',
] as const;

/** Compiled rule and attribute-type bundles shipped alongside the binaries. */
export const RATTLE_RELEASE_BUNDLES = [
  'ifc4.wherebin', 'ifc4.where.json', 'ifc4.typebin',
  'ifc4x3.wherebin', 'ifc4x3.where.json', 'ifc4x3.typebin',
] as const;

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Returns the directory where this platform package stores its binaries and bundles. */
export function getRattleBinDir(): string {
  return join(PACKAGE_ROOT, 'bin');
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    // swallow-ok: missing or non-executable binary means the package has not been populated yet.
    return false;
  }
}

/** Returns true when the required core binaries are present and executable in `bin/`. */
export function hasInstalledRattleBinaries(binDir: string = getRattleBinDir()): boolean {
  if (!isExecutableFile(join(binDir, 'ifc-parse')) || !isExecutableFile(join(binDir, 'ifc-check'))) {
    return false;
  }
  return isExecutableFile(join(binDir, 'ifc-schema-check')) || isExecutableFile(join(binDir, 'ifc-certify'));
}
