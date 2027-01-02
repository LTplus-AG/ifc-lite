#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Is this a release commit that still carries a pending changeset?" (#5647)
 *
 * changesets/action publishes only when the checked-out tree has NO pending
 * `.changeset/*.md`. A `chore: version packages` commit that still carries one
 * takes the version-PR path instead: the Release run goes green and nothing is
 * published. That happens whenever a PR with a changeset lands after the
 * Version Packages PR was last refreshed, and on this repo's merge queue it is
 * routine: the refresh lags `main` by at least one Release run, and the queue
 * squashes the version PR's diff onto whatever landed ahead of it. Observed on
 * 9e5994c7f, which bumped 20 manifests with `cozy-seals-knock.md` (added two
 * minutes earlier by 77ace0aa6) still in its tree.
 *
 * The same hole opens without a stale PR when one push carries several
 * commits: Release runs once, on its tip, so a Version Packages commit
 * followed by a commit that adds a changeset publishes nothing either. Hence
 * `--base`: the comparison spans everything one push can carry. On a push to
 * `main` that is `github.event.before`; on GitHub's own `merge_group` it is
 * the current `main` tip, because that queue may land several entries at once.
 *
 * ONE ENTRY PER PUSH: THE QUEUE REF. Mergify runs `batch_size: 1` with
 * squash merges, and Release has `concurrency: queue: max`, so every queued
 * PR lands as its own push with its own Release run. Its temporary
 * `mergify/merge-queue/*` PR still STACKS the entries ahead of it: the head
 * is a chain of `Merge of PR <n>` commits on `main`, the entry under test is
 * the tip, and the tip's first parent is the tree of the entries ahead. The
 * Version Packages PR takes priority, so it is usually the entry ahead.
 * Comparing that PR with `main` (the merge ref's HEAD~1) therefore saw the
 * Version Packages bumps AND the changeset the PR under test adds, and kicked
 * it. All 51 `Detect changes` failures of the queue between 2026-11-24 and
 * 12-01 were that shape (27 queue PRs, every one an ordinary PR adding its
 * own changeset behind `chore: version packages`), and none was a hazard: the
 * Version Packages push publishes first, then the changeset lands on its own.
 * So `--queue-ref <head ref> --queue-head <sha>` makes the base `<sha>^1`, the
 * entries ahead, whenever the ref is a queue ref. The real hazards still fail
 * against it: a stale Version Packages PR tested on `main` (its first parent
 * is `main`, which gained a changeset it did not consume), and a Version
 * Packages entry stacked on an entry that adds a changeset (the entries ahead
 * carry the changeset, and the version commit lands with it unconsumed).
 *
 * Three callers, one verdict:
 *
 *   - `.github/workflows/test.yml`, `changes` job (feeds the required
 *     `Build + WASM + Rust + Node` context). On a queue PR the entry is
 *     checked against the entries ahead of it (`--queue-ref`), on
 *     `merge_group` against the current `main` tip, so a stale Version
 *     Packages PR, or a Version Packages entry that would land with a
 *     changeset it did not consume, is kicked from the queue instead of
 *     landing. `--context merge` (`push` on a push to main, where it can
 *     only report).
 *   - `.github/workflows/release-pr-freshness.yml` (#5951). Merges normally
 *     bypass the queue, so on every push to `main` or `changeset-release/main`
 *     it squashes the open Version Packages PR onto the current `main` tip and
 *     runs this check (`--context merge`, `--base <main tip>`); a stale PR is
 *     converted to a draft, which not even an admin bypass can merge.
 *   - `.github/workflows/release.yml`, the backstop: a release commit that
 *     reaches `main` anyway fails the Release route before publication. The
 *     independent Version Packages workflow can still refresh the PR. `--context release`.
 *
 * WHAT COUNTS AS A RELEASE COMMIT. `versionChanged` from
 * `release-version-changed.mjs` (the verifier gate, measured 60/60 on release
 * commits and 0/40 on ordinary pushes), narrowed to packages that EXISTED at
 * the parent. A brand-new workspace package is a bump there, deliberately, so
 * its first publish is verified. The release router sends pending changesets to the version PR.
 * Here a new package would be a false positive: an
 * ordinary PR that adds a package ships a changeset for it, and "new package
 * plus pending changeset" is the normal shape of that PR, not a stale release.
 *
 * An all-stable rollback that restores the previous changelog entries and
 * only adds pending changesets goes to refresh. Verification still observes
 * every version move, including rollbacks.
 *
 * WHAT COUNTS AS PENDING. The file rule @changesets/read applies (its
 * `ignoredMdFiles`): a top-level `*.md` that is not a dotfile, not README (any
 * case), not AGENTS.md, CLAUDE.md or GEMINI.md. The same rule as the `pre`
 * step's `find` in release.yml. `.changeset/pre/` is not read; this repo does
 * not use pre mode.
 *
 * FAIL CLOSED. Exit 0 clean, 1 late changesets, 2 cannot tell (unreadable
 * base, a manifest that is not JSON, no git). "Cannot tell" is not "clean":
 * both workflows make the base revision available, so a 2 is a wiring
 * defect, and it must be as visible as the defect it would hide.
 *
 * Executable proof: `scripts/check-release-late-changesets.test.mjs`, against
 * real throwaway git repositories.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isStableDowngrade } from './lib/release-version-diff.mjs';
import { pendingChangesets } from './lib/pending-changesets.mjs';
export { pendingChangesets } from './lib/pending-changesets.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { versionChanged } from './release-version-changed.mjs';

/**
 * Head refs of a merge queue that lands ONE entry per push: Mergify's
 * temporary PRs, and `queue/` for the queue bot that replaces it.
 * TODO(B-3): replace with `isQueueRef()` from `scripts/lib/queue-ref.mjs`
 * once that shared helper exists. test.yml's fetch matches these prefixes;
 * a prefix it misses leaves `<head>^1` unfetched, which exits 2 (closed).
 */
export const QUEUE_REF_PREFIXES = ['mergify/merge-queue/', 'queue/'];

export function isQueueRef(ref) {
  const name = String(ref ?? '').replace(/^refs\/heads\//, '');
  return QUEUE_REF_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * The base for a queue entry: the first parent of its head, i.e. the tree of
 * the entries stacked ahead of it (or `main` when none is). `null` when
 * `headRef` is not a queue ref, so the caller keeps its own `--base`.
 */
export function queueEntryBase(headRef, headRev) {
  return isQueueRef(headRef) ? `${headRev}^1` : null;
}

class RollbackChangelogError extends Error {}

function readChangelog(file, source, read) {
  try {
    return read();
  } catch (cause) {
    const remedy = source === 'working tree'
      ? 'Restore the changelog in the checkout and verify its read permissions.'
      : 'Restore the changelog at the base revision or select the correct base and fetch its history.';
    throw new RollbackChangelogError(`Cannot read ${file} in ${source}. ${remedy}`, { cause });
  }
}

// A failed version commit can be undone before the next refresh. Require
// the preceding changelog entry for each package and an additive changeset
// diff. The private root has no changelog and cannot establish this alone.
function restoresReleaseInputs(repoRoot, base, moves, pending) {
  if (!moves.every(({ from, to }) => isStableDowngrade(from, to))) return false;
  const packages = moves.filter(({ path }) => path !== 'package.json');
  if (!packages.length) return false;
  // The viewer changelog alone exceeds the default 1 MiB buffer.
  const git = (...args) => execFileSync('git', args, {
    cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  });
  const diff = git('diff', '--no-renames', '--name-status', '-z', base, '--', '.changeset').split('\0');
  if (diff.length < 3) return false;
  for (let i = 0; i < diff.length - 1; i += 2) {
    if (diff[i] !== 'A' || !pending.includes(diff[i + 1].slice('.changeset/'.length))) return false;
  }
  return packages.every(({ path, from, to }) => {
    const file = posix.join(posix.dirname(path), 'CHANGELOG.md');
    const before = readChangelog(file, base, () => git('show', `${base}:${file}`));
    const after = readChangelog(file, 'working tree', () => readFileSync(join(repoRoot, file), 'utf8'));
    const top = before.indexOf('\n## ');
    const previous = before.indexOf('\n## ', top + 1);
    return top >= 0 && previous > top && before.startsWith(`\n## ${from}\n`, top) &&
      before.startsWith(`\n## ${to}\n`, previous) && after === before.slice(0, top) + before.slice(previous);
  });
}

/**
 * The verdict for the checked-out tree against `previousRev`, which may be
 * any number of commits back (see `--base` below).
 *
 * Returns `{ verdict, bumps, pending }` where `verdict` is `'clean'`,
 * `'late-changesets'` or `'unknown'` (no readable parent). `bumps` are the
 * version moves of packages that existed at `previousRev`. THROWS when the
 * tree cannot be read (see `versionChanged`); the CLI maps that to exit 2.
 */
export function lateChangesets(repoRoot, { previousRev = 'HEAD~1' } = {}) {
  const result = versionChanged(repoRoot, { previousRev });
  const pending = pendingChangesets(repoRoot);
  if (result.reason === 'no-parent') return { verdict: 'unknown', bumps: [], pending };
  const bumps = result.bumps.filter((b) => b.from !== null);
  if (bumps.length && pending.length && restoresReleaseInputs(repoRoot, previousRev, result.bumps, pending)) {
    return { verdict: 'clean', bumps, pending, rollback: true };
  }
  const verdict = bumps.length > 0 && pending.length > 0 ? 'late-changesets' : 'clean';
  return { verdict, bumps, pending };
}

const REMEDY = {
  merge:
    'Landing this queue entry would put a Version Packages commit and pending changesets into one push to main, ' +
    'which publishes nothing (changesets/action only publishes a tree with no pending changesets). ' +
    'If this is the Version Packages PR, it is stale: let the Version Packages workflow for the latest main push refresh it, then queue it again. ' +
    'If this is an ordinary PR queued behind the Version Packages PR, queue it again once that PR has landed on main.',
  push:
    'This push put a Version Packages commit and pending changesets on main together, so its Release run publishes nothing. ' +
    'Wait for the Version Packages workflow to refresh the Version Packages PR, then merge the refreshed PR on its own; ' +
    '`changeset publish` then ships every workspace version that is not on npm yet, including the ones bumped here.',
  release:
    'This release commit published NOTHING: changesets/action only publishes a tree with no pending changesets, ' +
    'so the Release route refused publication. Recover by merging the refreshed Version Packages PR on its own; ' +
    '`changeset publish` then ships every workspace version that is not on npm yet, including the ones bumped here.',
};

function list(items, max = 10) {
  const shown = items.slice(0, max).map((s) => `  ${s}`);
  if (items.length > max) shown.push(`  ... and ${items.length - max} more`);
  return shown.join('\n');
}

/** The value after `flag`, `undefined` when the flag is absent, `null` when it has no value. */
function flagValue(argv, flag) {
  const i = argv.indexOf(flag);
  if (i === -1) return undefined;
  const value = argv[i + 1];
  return value === undefined || value.startsWith('--') ? null : value;
}

/** The verdict as an exit status: 0 clean, 1 late changesets, 2 cannot tell. */
function evaluate(context, base) {
  let result;
  try {
    result = lateChangesets(process.cwd(), { previousRev: base });
  } catch (err) {
    if (err instanceof RollbackChangelogError) {
      process.stderr.write(`::error title=Late-changeset gate::${err.message}\n`);
      return 2;
    }
    process.stderr.write(
      `::error title=Late-changeset gate::could not be evaluated (${err.message}). ` +
        'Fix the unreadable package manifest or .changeset directory and re-run; this gate does not pass on "cannot tell".\n'
    );
    return 2;
  }
  if (result.verdict === 'unknown') {
    process.stderr.write(
      `::error title=Late-changeset gate::the base revision ${base} is not readable, so this commit cannot be checked. ` +
        'The checkout must contain it (fetch it, or deepen the clone).\n'
    );
    return 2;
  }
  if (result.rollback) {
    process.stdout.write(`version rollback (${result.bumps.length} version moves, ${result.pending.length} pending changesets)\n`);
    return 0;
  }
  if (result.verdict === 'clean') {
    process.stdout.write(
      result.bumps.length > 0
        ? `release commit (${result.bumps.length} version bump(s)) with no pending changesets\n`
        : `no version bump since ${base} (${result.pending.length} pending changeset(s))\n`
    );
    return 0;
  }
  process.stderr.write(
    `::error title=Release commit still carries changesets (#5647)::${REMEDY[context]}\n` +
      `Since ${base}, ${result.bumps.length} workspace version(s) moved:\n` +
      `${list(result.bumps.map((b) => `${b.path}: ${b.from} -> ${b.to}`))}\n` +
      `and the tree still carries ${result.pending.length} pending changeset(s):\n` +
      `${list(result.pending.map((p) => `.changeset/${p}`))}\n`
  );
  return 1;
}

/**
 * `--context merge|push|release` picks the remedy text (default `merge`).
 *
 * `--base <rev>` is what the tree is compared against (default `HEAD~1`).
 * Pass the base of everything that will reach main in ONE push: the Release
 * run happens once per push, on its tip, so a Version Packages commit and a
 * changeset from a later commit of the same push publish nothing together.
 * test.yml passes the current `main` tip on `merge_group` (GitHub's queue
 * may land several entries at once) and `github.event.before` on push;
 * release.yml and release-pr-freshness.yml pass theirs as before.
 *
 * `--queue-ref <head ref> --queue-head <sha>` (test.yml, on a PR): when the
 * ref is a queue ref (`QUEUE_REF_PREFIXES`) the entry lands alone, so the
 * base becomes `<sha>^1`, the entries stacked ahead of it, and `--base` is
 * ignored. On any other ref both are ignored. `--queue-ref` without
 * `--queue-head` on a queue ref is a usage error (exit 2), never `--base`.
 */
function main(argv) {
  // `null` (flag given without a value) must survive to the usage check, so
  // default only `undefined` (flag absent); `??` would swallow both.
  const withDefault = (v, dflt) => (v === undefined ? dflt : v);
  const context = withDefault(flagValue(argv, '--context'), 'merge');
  const queueRef = flagValue(argv, '--queue-ref');
  const queueHead = flagValue(argv, '--queue-head');
  const queued = typeof queueRef === 'string' && isQueueRef(queueRef);
  let base = withDefault(flagValue(argv, '--base'), 'HEAD~1');
  if (queued && typeof queueHead === 'string') base = queueEntryBase(queueRef, queueHead);
  if (
    !(context in REMEDY) ||
    base === null ||
    queueRef === null ||
    queueHead === null ||
    (queued && queueHead === undefined)
  ) {
    process.stderr.write(
      'usage: check-release-late-changesets.mjs [--context merge|push|release] [--base <rev>] ' +
        '[--queue-ref <head ref> --queue-head <sha>]\n'
    );
    return 2;
  }
  return evaluate(context, base);
}

if (isMainEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
