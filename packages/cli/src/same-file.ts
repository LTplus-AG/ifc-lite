/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readlinkSync, realpathSync, rmdirSync, statSync, type BigIntStats } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fatal, getFlag } from './output.js';

/**
 * True when two paths name one file (#13652). Two existing paths are compared
 * by device + inode after following links, so a symlink, a hard link or a case
 * variant on a case-insensitive disk counts, and `dir-link/../x` is judged by
 * where it really leads. A path that does not exist yet is compared by its
 * real parent directory and name. `-` is an ordinary file name here: the
 * writers behind `--out` never treat it as stdout.
 */
export function isSameFile(a: string, b: string): boolean {
  const x = identity(a);
  const y = identity(b);
  // Some filesystems report inode 0 for every file; that proves nothing, so fall back to the real path.
  if (x && y && x.ino !== 0n) return x.dev === y.dev && x.ino === y.ino;
  const left = realPath(a);
  const right = realPath(b);
  if (left === right) return true;
  if (basename(left).toLowerCase() !== basename(right).toLowerCase()) return false;
  const parent = dirname(left);
  if (parent !== dirname(right)) {
    const first = identity(parent);
    const second = identity(dirname(right));
    if (!first || !second || !first.ino || first.dev !== second.dev || first.ino !== second.ino) return false;
  }
  if (basename(left) === basename(right)) return true;
  // On a case-insensitive directory both spellings of an existing leaf
  // would have resolved. Avoid probing (or needing write access) here.
  if (Boolean(x) !== Boolean(y)) return false;
  return ignoresCase(parent);
}

/** Only needed for two prospective names differing by case. Probe the
 * destination directory itself: different volumes can have different rules.
 * Never touch either proposed output, even temporarily. */
function ignoresCase(parent: string): boolean {
  let probe: string;
  try {
    probe = mkdtempSync(join(parent, '.ifc-lite-A-'));
  } catch {
    // swallow-ok: unable to establish that the two outputs are distinct
    return true;
  }
  try {
    return identity(join(parent, basename(probe).replace('-A-', '-a-'))) !== undefined;
  } finally {
    rmdirSync(probe);
  }
}

function identity(path: string): BigIntStats | undefined {
  // bigint: a 64-bit file id does not fit a JS number exactly.
  try { return statSync(path, { bigint: true }); } catch {
    // swallow-ok: a missing or unreadable path is compared by its real path; reading or writing it reports the error
    return undefined;
  }
}

function realPath(path: string): string {
  // native: the JS realpath folds `link/..` lexically before following links.
  try { return realpathSync.native(path); } catch { /* swallow-ok: a path that does not exist yet */ }
  // realpath fails for a dangling link. Follow the final component explicitly
  // and leave any link/.. in the target for the OS to interpret (#13789).
  for (let hops = 0; hops < 40; hops++) {
    let target: string;
    try { target = readlinkSync(path); } catch {
      // swallow-ok: the missing leaf is not a readable symbolic link
      break;
    }
    path = isAbsolute(target) ? target : `${dirname(path)}${sep}${target}`;
  }
  try { return join(realpathSync.native(dirname(path)), basename(path)); } catch { /* swallow-ok: the parent is missing too */ }
  // A missing directory on the way: POSIX would fail the write, but Windows folds `..` lexically, so compare it spelled out.
  const spelled = resolve(path);
  try { return join(realpathSync.native(dirname(spelled)), basename(spelled)); } catch {
    // swallow-ok: nothing on the way exists; the spelled path is all there is to compare
    return spelled;
  }
}

/** `--flag value` for the first of `flags` whose value is the same file as `input`, else undefined. */
export function outputOverInput(args: string[], flags: readonly string[], input: string): string | undefined {
  for (const flag of flags) {
    const out = getFlag(args, flag);
    if (out && isSameFile(out, input)) return `${flag} ${out}`;
  }
  return undefined;
}

/** Validate all proposed files before the first write. Commands pass only
 * destinations they actually use, including any inferred sidecar names. */
export function guardOutputs(
  inputs: readonly (string | undefined)[],
  outputs: Readonly<Record<string, string | undefined>>,
  refuse: (message: string) => never = fatal,
): void {
  const seen: [string, string][] = [];
  for (const [flag, path] of Object.entries(outputs)) {
    if (!path) continue;
    for (const input of inputs) {
      if (input && isSameFile(path, input)) refuse(`${flag} ${path} would overwrite the input file ${input}. Pass a different output path.`);
    }
    for (const [other, file] of seen) {
      if (isSameFile(path, file)) refuse(`${other} and ${flag} must have different output paths.`);
    }
    seen.push([flag, path]);
  }
}
