/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { realpathSync, statSync, type BigIntStats } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { getFlag } from './output.js';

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
  return realPath(a) === realPath(b);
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
