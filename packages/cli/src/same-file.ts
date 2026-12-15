/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { getFlag } from './output.js';

/**
 * True when two paths name one file: the same resolved path, or one existing
 * file by device + inode after following links, so a symlink, a hard link or a
 * case variant on a case-insensitive disk counts. Commands call it before
 * writing an output over their input (#13652). A missing path is never the
 * same file: an input that does not exist cannot be overwritten.
 */
export function isSameFile(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true;
  try {
    // bigint: a 64-bit file id does not fit a JS number exactly.
    const x = statSync(a, { bigint: true });
    const y = statSync(b, { bigint: true });
    // Some filesystems report inode 0 for every file; that proves nothing.
    return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
  } catch {
    // swallow-ok: a missing or unreadable path cannot be the input; reading or writing it reports the error
    return false;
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
