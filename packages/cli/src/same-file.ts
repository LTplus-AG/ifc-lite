/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmdirSync, statSync, type BigIntStats } from 'node:fs';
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
  const firstName = basename(left);
  const secondName = basename(right);
  // Cheap rejection only for ASCII. Filesystems may fold Unicode case or
  // canonical equivalents differently from JavaScript (#13789).
  // Windows path handling can also depend on trailing dots or spaces.
  const windowsSuffix = /[. ]$/.test(firstName) || /[. ]$/.test(secondName);
  const shortName = mayGenerateAlias(firstName, secondName) || mayGenerateAlias(secondName, firstName);
  if (!windowsSuffix && !shortName && /^\p{ASCII}*$/u.test(firstName + secondName)
    && firstName.toLowerCase() !== secondName.toLowerCase()) return false;
  const parent = dirname(left);
  if (parent !== dirname(right)) {
    const first = identity(parent);
    const second = identity(dirname(right));
    if (!first || !second || !first.ino || first.dev !== second.dev || first.ino !== second.ino) return false;
  }
  if (firstName === secondName) return true;
  // On a case-insensitive directory both spellings of an existing leaf
  // would have resolved. Avoid probing (or needing write access) here.
  if (Boolean(x) !== Boolean(y)) return false;
  // NTFS also exposes short names through mounts on non-Windows hosts.
  // A sibling may already own ~1, so the exact suffix assigned in an empty
  // directory is not predictive. Detect generation and refuse ambiguous pairs.
  if (shortName && equivalentNames(parent, 'Longfilename.ifc', 'LONGFI~1.IFC')) return true;
  return equivalentNames(parent, firstName, secondName);
}

// Printable ASCII characters allowed in either component of a DOS name.
const DOS_NAME = /^[a-z0-9!#$%&'()@^_`{}~-]{1,8}(?:\.[a-z0-9!#$%&'()@^_`{}~-]{1,3})?$/i;

function mayGenerateAlias(long: string, short: string): boolean {
  const candidate = short.replace(/[. ]+$/, '');
  const name = long.replace(/[. ]+$/, '');
  const stem = candidate.split('.')[0]!;
  if (stem.length > 8 || !/^[^.\s]{1,6}~[1-9][0-9]*(?:\.[^.\s]{1,3})?$/.test(candidate)
    || DOS_NAME.test(name) || (/^\p{ASCII}+$/u.test(candidate) && !DOS_NAME.test(candidate))) return false;
  // NTFS may hash the end of a stem under contention, but retains
  // the leading alphanumeric character of an ordinary ASCII name.
  if (/^[a-z0-9]/i.test(name) && /^[a-z0-9]/i.test(stem)
    && name.charAt(0).toUpperCase() !== stem.charAt(0).toUpperCase()) return false;
  // The numeric suffix depends on siblings, but an ordinary ASCII
  // extension is always truncated to its first three characters.
  if (name.startsWith('.')) return true;
  const ext = name.slice(name.lastIndexOf('.') + 1);
  if (!name.includes('.')) return !candidate.includes('.');
  if (!/^[a-z0-9_-]+$/i.test(ext) || !/^\p{ASCII}+$/u.test(candidate)) return true;
  return candidate.toUpperCase().endsWith('.' + ext.slice(0, 3).toUpperCase());
}

/**
 * Test the actual spellings in a private directory on the destination volume.
 * No proposed output is opened. If we cannot prove them distinct, refuse.
 */
function equivalentNames(parent: string, first: string, second: string): boolean {
  let probe: string;
  try {
    probe = mkdtempSync(join(parent, '.ifc-lite-'));
  } catch (error) {
    // ACLs can permit new files but deny the probe directory. Never
    // infer that DOS alias generation or trailing-name folding is off.
    const code = (error as NodeJS.ErrnoException).code;
    if ((code === 'EACCES' || code === 'EPERM')
      && (mayGenerateAlias(first, second) || mayGenerateAlias(second, first))) return true;
    if (code === 'ENOENT' || code === 'EROFS' || code === 'EACCES' || code === 'EPERM') {
      const folded = (name: string) => name.replace(/[. ]+$/, '').normalize('NFD').toUpperCase();
      return folded(first) === folded(second);
    }
    return true;
  }
  const leaf = join(probe, first);
  try {
    try { mkdirSync(leaf); } catch {
      // swallow-ok: an unsupported name cannot establish distinct outputs
      return true;
    }
    try {
      return statSync(join(probe, second), { throwIfNoEntry: false }) !== undefined;
    } catch {
      // swallow-ok: only a missing second name proves distinctness
      return true;
    } finally {
      rmdirSync(leaf);
    }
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
