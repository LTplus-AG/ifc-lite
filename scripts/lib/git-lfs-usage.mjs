/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Does a checkout genuinely use Git LFS? `check-git-lfs.mjs` asks this only
 * after it found git-lfs hooks, to tell hooks that belong there from leftovers.
 */

/** Read-only git call against the repo at `root`. */
export function runGit(root, args, opts = {}) {
  // 64 MiB by default, not node's 1 MiB: `ls-files` over a big checkout can
  // exceed that, and spawnSync truncates silently rather than erroring, which
  // would make a repo look like it has fewer paths than it does. Callers can
  // still override.
  const r = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
  // `raw` is for NUL-separated output, where trimming could eat a leading
  // space in the first path.
  return { ok: r.status === 0, status: r.status, stdout: (r.stdout || '').trim(), raw: r.stdout || '' };
}

// WHAT COUNTS AS USING LFS
// A file is an LFS file because a `filter=lfs` attribute APPLIES TO IT, so a
// rule on its own settles nothing: a leftover `*.psd filter=lfs` in a repo
// with no `.psd` files would otherwise silence this check for exactly the
// person who needs it. So this is two questions, and both must answer yes:
//
//   1. is there a `filter=lfs` rule at all, and in which file?  (cheap, and
//      it is what lets the output name the file)
//   2. does that rule apply to a path that exists in this checkout?  (asked
//      of `git check-attr`, which is git's own answer to it)
//
// The attributes that count are the ones on disk right now: `git lfs track`
// writes `.gitattributes` without committing it, so a repo half-way through
// ADOPTING LFS must not read as one that retired it. `git check-attr` without
// `--cached` reads the working tree, and also honours `.git/info/attributes`
// and `core.attributesFile` (both verified).
const ATTR_LFS_RE = /(^|\s)filter=lfs(\s|$)/;

function declaresLfs(text) {
  return text.split('\n').some((raw) => {
    const line = raw.replace(/\r$/, '').trim();
    if (!line || line.startsWith('#')) return false;
    return ATTR_LFS_RE.test(line);
  });
}

function readIfFile(path) {
  try {
    if (!statSync(path).isFile()) return null;
    return readFileSync(path, 'utf-8');
  } catch {
    // swallow-ok: a missing or unreadable attributes file declares no rule;
    // the gate then errs toward reporting the hooks, never toward silence.
    return null;
  }
}

function globalAttributesPath(root) {
  const cfg = runGit(root, ['config', '--get', 'core.attributesFile']);
  if (cfg.ok && cfg.stdout) {
    return cfg.stdout.startsWith('~/') ? join(homedir(), cfg.stdout.slice(2)) : resolve(root, cfg.stdout);
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg ? join(xdg, 'git', 'attributes') : join(homedir(), '.config', 'git', 'attributes');
}

function attributeFilesDeclaringLfs(root) {
  const candidates = [];
  // Search from the work tree root, so a `.gitattributes` above this directory
  // is seen too. Tracked (`--cached`, read from disk) and untracked
  // (`--others`) alike; nothing here reads blob contents.
  const top = runGit(root, ['rev-parse', '--show-toplevel']);
  if (top.ok && top.stdout) {
    const ls = runGit(
      root,
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':(glob)**/.gitattributes', '.gitattributes'],
      { cwd: top.stdout },
    );
    if (ls.ok) candidates.push(...ls.raw.split('\0').filter(Boolean).map((rel) => resolve(top.stdout, rel)));
  }
  // `.git/info/attributes` is not version-controlled but carries the same
  // weight, and so does the user's global attributes file.
  const info = runGit(root, ['rev-parse', '--git-path', 'info/attributes']);
  if (info.ok && info.stdout) candidates.push(resolve(root, info.stdout));
  candidates.push(globalAttributesPath(root));

  const declaring = [];
  for (const path of [...new Set(candidates)]) {
    const text = readIfFile(path);
    if (text !== null && declaresLfs(text)) declaring.push(path);
  }
  return declaring;
}

// How many paths this is willing to hand to `git check-attr`. On this repo the
// whole listing is ~4.2k paths and `ls-files | check-attr` takes ~20ms, so the
// bound only bites on a checkout more than about five times this size. It is a
// bound on work, not on correctness for repos of this size, and the scan runs
// at most once, only after a `filter=lfs` rule was already found.
const CHECK_ATTR_PATH_LIMIT = 20000;

/**
 * Ask git whether `filter=lfs` actually applies to a path that exists here.
 * Returns 'applies' with the first such path, 'unused' when the complete
 * listing was checked and nothing matched, or 'unknown' when git would not
 * answer or the listing was longer than the bound.
 */
function lfsFilterAppliesToAPath(root) {
  const top = runGit(root, ['rev-parse', '--show-toplevel']);
  if (!top.ok || !top.stdout) return { verdict: 'unknown', why: '`git rev-parse --show-toplevel` failed' };

  const ls = runGit(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: top.stdout });
  if (!ls.ok) return { verdict: 'unknown', why: '`git ls-files` failed' };
  const paths = ls.raw.split('\0').filter(Boolean);
  if (paths.length === 0) return { verdict: 'unused', checked: 0 };
  const checked = paths.slice(0, CHECK_ATTR_PATH_LIMIT);

  // `--stdin -z` so paths with spaces, quotes or newlines survive the trip.
  const attr = runGit(root, ['check-attr', 'filter', '--stdin', '-z'], {
    cwd: top.stdout,
    input: `${checked.join('\0')}\0`,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (!attr.ok) return { verdict: 'unknown', why: `\`git check-attr\` exited ${attr.status}` };

  // Output is flat NUL-separated triples: <path> <attr> <value>.
  const f = attr.raw.split('\0');
  for (let i = 0; i + 2 < f.length; i += 3) {
    if (f[i + 1] === 'filter' && f[i + 2] === 'lfs') return { verdict: 'applies', path: f[i] };
  }
  if (checked.length < paths.length) {
    return { verdict: 'unknown', why: `checked the first ${checked.length} of ${paths.length} paths`, checked: checked.length };
  }
  return { verdict: 'unused', checked: checked.length };
}

/**
 * `declaring` lists the attribute files with a live `filter=lfs` rule.
 * `applies` is `null` when there are none, and otherwise the verdict of
 * `lfsFilterAppliesToAPath`.
 */
export function lfsUsage(root) {
  const declaring = attributeFilesDeclaringLfs(root);
  return { declaring, applies: declaring.length > 0 ? lfsFilterAppliesToAPath(root) : null };
}
