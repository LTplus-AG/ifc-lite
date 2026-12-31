/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Executable proof for `scripts/check-release-late-changesets.mjs` (#5647):
 * the merge-queue gate and Release backstop against a release commit that
 * still carries a pending changeset.
 *
 * Every case is a REAL throwaway git repository, because the verdict is a
 * comparison against a base revision and a stubbed git would prove nothing
 * about it. Only the CLI is driven, as a child process: both workflows consume its exit status.
 *
 * Every case asserts the exit STATUS first, and checks stderr with
 * `assert.ok(re.test(...))` rather than `assert.match`, which echoes the
 * input on failure. Both are load-bearing for the revert oracle (`Changed
 * tests observe production`): with the script reverted away, node exits 1
 * with "Cannot find module" on stderr, and echoing that text would make the
 * oracle read the run, rightly by its rules, as a test that never loaded.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(here, 'check-release-late-changesets.mjs');

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * Apply `{ path: content | null }` to the tree: a `package.json` path takes a
 * version string, anything else takes file text; `null` deletes.
 */
function apply(repo, files) {
  for (const [rel, value] of Object.entries(files)) {
    const abs = join(repo, rel);
    if (value === null) {
      rmSync(abs, { force: true });
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    const text = rel.endsWith('package.json')
      ? `${JSON.stringify({ name: rel.replace(/\//g, '-'), version: value }, null, 2)}\n`
      : value;
    writeFileSync(abs, text);
  }
}

/** A repo whose HEAD~1 carries `before` and whose HEAD adds `after` on top. */
function makeRepo(t, before, after) {
  const repo = mkdtempSync(join(tmpdir(), 'ifclite-late-changeset-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'test']);
  if (before) {
    apply(repo, before);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'before']);
  }
  apply(repo, after);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'after', '--allow-empty']);
  return repo;
}

function cli(cwd, args = []) {
  const r = spawnSync(process.execPath, [scriptPath, ...args], { cwd, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// main at the moment 77ace0aa6 landed: two packages, one pending changeset.
const MAIN_WITH_LATE_CHANGESET = {
  'package.json': '8.0.0',
  'packages/geometry/package.json': '7.5.0',
  'packages/parser/package.json': '8.0.0',
  '.changeset/README.md': '# Changesets\n',
  '.changeset/config.json': '{}\n',
  '.changeset/cozy-seals-knock.md': '---\n"@ifc-lite/viewer": patch\n---\n\nlate fix\n',
};

test('a release commit that still carries a pending changeset fails', (t) => {
  // 9e5994c7f's shape: the version PR consumed the changesets it knew about
  // and bumped their packages, then was squashed onto a main that had gained
  // `cozy-seals-knock.md` since its last refresh.
  const repo = makeRepo(t, MAIN_WITH_LATE_CHANGESET, {
    'packages/geometry/package.json': '7.5.1',
    'packages/parser/package.json': '8.2.0',
  });
  const run = cli(repo, ['--context', 'merge']);
  assert.equal(run.status, 1);
  assert.ok(/^::error title=Release commit still carries changesets/m.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
  assert.ok(/Since HEAD~1, 2 workspace version\(s\) moved:\n {2}packages\/geometry\/package\.json: 7\.5\.0 -> 7\.5\.1\n {2}packages\/parser\/package\.json: 8\.0\.0 -> 8\.2\.0\n/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
  assert.ok(/1 pending changeset\(s\):\n {2}\.changeset\/cozy-seals-knock\.md\n/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
  assert.ok(/queue it again/.test(run.stderr), 'the merge remedy tells the operator to refresh and re-queue');

  const release = cli(repo, ['--context', 'release']);
  assert.equal(release.status, 1);
  assert.ok(/published NOTHING/.test(release.stderr), 'stderr lacks the expected text (not echoed; see the header)');
});

test('a release commit that consumed every changeset passes', (t) => {
  const repo = makeRepo(t, MAIN_WITH_LATE_CHANGESET, {
    'packages/geometry/package.json': '7.5.1',
    '.changeset/cozy-seals-knock.md': null,
  });
  const run = cli(repo);
  assert.equal(run.status, 0);
  assert.equal(run.stdout, 'release commit (1 version bump(s)) with no pending changesets\n');
});

test('an ordinary commit that adds a changeset passes', (t) => {
  // The ~50-a-day case: pending changesets are normal on main, and the gate
  // must stay out of their way.
  const repo = makeRepo(t, MAIN_WITH_LATE_CHANGESET, {
    'packages/geometry/src/index.ts': 'export const fixed = true;\n',
    '.changeset/another-fix.md': '---\n"@ifc-lite/geometry": patch\n---\n\nfix\n',
  });
  const run = cli(repo);
  assert.equal(run.status, 0);
  assert.equal(run.stdout, 'no version bump since HEAD~1 (2 pending changeset(s))\n');
});

test('an ordinary commit that ADDS a workspace package with its changeset passes', (t) => {
  // A new package is a "bump" to the publish verifiers (its first publish
  // must be checked) but it is not a release commit; with its changeset it is
  // the normal shape of an ordinary PR.
  const repo = makeRepo(t, MAIN_WITH_LATE_CHANGESET, {
    'packages/brand-new/package.json': '0.1.0',
    '.changeset/brand-new.md': '---\n"packages-brand-new-package.json": minor\n---\n\nnew\n',
  });
  const run = cli(repo);
  assert.equal(run.status, 0);
  assert.equal(run.stdout, 'no version bump since HEAD~1 (2 pending changeset(s))\n');
});

test('files @changesets/read ignores are not pending changesets', (t) => {
  const repo = makeRepo(t, MAIN_WITH_LATE_CHANGESET, {
    'packages/geometry/package.json': '7.5.1',
    '.changeset/cozy-seals-knock.md': null,
    '.changeset/Readme.md': 'README in any case\n',
    '.changeset/AGENTS.md': 'agent notes\n',
    '.changeset/CLAUDE.md': 'agent notes\n',
    '.changeset/GEMINI.md': 'agent notes\n',
    '.changeset/.hidden.md': 'dotfile\n',
    '.changeset/pre/nested.md': 'pre-mode dir is not read\n',
  });
  const run = cli(repo);
  assert.equal(run.status, 0);
  assert.equal(run.stdout, 'release commit (1 version bump(s)) with no pending changesets\n');
});

test('a Version Packages commit and a later changeset in ONE push fail against the push base', (t) => {
  // A push to main (or a GitHub `merge_group`) can carry several commits and
  // Release runs once, on the tip. Here the Version Packages commit is clean on its own
  // (HEAD~1), and the entry behind it adds a changeset (HEAD). Against HEAD~1
  // the tip looks ordinary; against the push base it is a release that
  // publishes nothing.
  const repo = makeRepo(t, MAIN_WITH_LATE_CHANGESET, {
    'packages/geometry/package.json': '7.5.1',
    '.changeset/cozy-seals-knock.md': null,
  });
  apply(repo, { '.changeset/behind-in-queue.md': '---\n"@ifc-lite/parser": patch\n---\n\nfix\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'ordinary PR queued behind the version PR']);

  const alone = cli(repo);
  assert.equal(alone.status, 0, 'HEAD~1 alone cannot see the batch');
  const run = cli(repo, ['--base', 'HEAD~2', '--context', 'push']);
  assert.equal(run.status, 1);
  assert.ok(/Since HEAD~2, 1 workspace version\(s\) moved/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
  assert.ok(/\.changeset\/behind-in-queue\.md/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
  assert.ok(/merge the refreshed PR on its own/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
});

test('an unreadable --base refuses (exit 2)', (t) => {
  const repo = makeRepo(t, MAIN_WITH_LATE_CHANGESET, {});
  const run = cli(repo, ['--base', '0123456789abcdef0123456789abcdef01234567']);
  assert.equal(run.status, 2);
  assert.ok(/is not readable/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
  assert.equal(cli(repo, ['--base']).status, 2, 'a --base without a value is a usage error');
});

test('an unreadable parent refuses (exit 2) rather than reading as clean', (t) => {
  // A depth-1 checkout: nothing to compare against. "Cannot tell" must not
  // pass, or a shallow checkout would switch the gate off silently.
  const repo = makeRepo(t, null, MAIN_WITH_LATE_CHANGESET);
  const run = cli(repo);
  assert.equal(run.status, 2);
  assert.ok(/base revision HEAD~1 is not readable/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
});

test('a tree that cannot be read refuses (exit 2)', (t) => {
  const repo = makeRepo(t, MAIN_WITH_LATE_CHANGESET, {});
  writeFileSync(join(repo, 'packages/geometry/package.json'), '{ not JSON\n');
  const run = cli(repo);
  assert.equal(run.status, 2);
  assert.ok(/could not be evaluated/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
});

test('an unknown --context refuses (exit 2)', (t) => {
  const repo = makeRepo(t, MAIN_WITH_LATE_CHANGESET, {});
  assert.equal(cli(repo, ['--context', 'publish']).status, 2);
});

// ONE ENTRY PER PUSH (the queue ref). Mergify's temporary PR stacks the
// entries ahead of the PR under test: its head is a chain of `Merge of PR <n>`
// commits on main, the PR under test is the tip, and CI checks out the merge
// ref (main merged with that head). Each entry still lands as its own push.

/**
 * A repo checked out at a queue PR's merge ref. `main` is the base tree; each
 * of `ahead` and then `entry` is a PR branched from main and merged onto the
 * queue head with `--no-ff`, as Mergify does. Returns the queue head's SHA.
 */
function makeQueueRepo(t, { main, ahead = [], entry }) {
  const repo = makeRepo(t, null, main);
  const prs = [...ahead, entry];
  prs.forEach((files, i) => {
    git(repo, ['checkout', '-q', '-b', `pr-${i}`, 'main']);
    apply(repo, files);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', `pr ${i}`, '--allow-empty']);
  });
  git(repo, ['checkout', '-q', '-b', 'mergify/merge-queue/0123abcd', 'main']);
  prs.forEach((_, i) => git(repo, ['merge', '-q', '--no-ff', '-m', `Merge of PR ${i}`, `pr-${i}`]));
  const head = git(repo, ['rev-parse', 'HEAD']).trim();
  git(repo, ['checkout', '-q', '--detach', 'main']);
  git(repo, ['merge', '-q', '--no-ff', '-m', 'Merge queue head into main', head]);
  return { repo, head };
}

const queueArgs = (head, ref = 'mergify/merge-queue/0123abcd') => ['--queue-ref', ref, '--queue-head', head];

// The Version Packages PR as it was generated: it consumed main's changeset.
const VERSION_PACKAGES = {
  'package.json': '8.1.0',
  'packages/geometry/package.json': '7.5.1',
  'packages/parser/package.json': '8.0.1',
  '.changeset/cozy-seals-knock.md': null,
};

test('queue: an ordinary PR adding its changeset behind the Version Packages PR passes', (t) => {
  // Real run 46329153034 (anonymised): a queue PR checking an MCP fix that
  // adds one changeset, stacked on `chore: version packages`. Against main
  // (HEAD~1) the tree showed the version bumps AND that changeset, and was
  // kicked. It lands as its own push after the version push has published.
  const { repo, head } = makeQueueRepo(t, {
    main: MAIN_WITH_LATE_CHANGESET,
    ahead: [VERSION_PACKAGES],
    entry: {
      'packages/mcp/src/publish.ts': 'export const pinned = true;\n',
      '.changeset/pin-bundler.md': '---\n"@ifc-lite/mcp": patch\n---\n\npin\n',
    },
  });
  const old = cli(repo, ['--context', 'merge']);
  assert.equal(old.status, 1, 'against main the version bumps ahead read as this entry\'s (the false positive)');

  const run = cli(repo, ['--context', 'merge', '--base', 'HEAD~1', ...queueArgs(head)]);
  assert.equal(run.status, 0);
  assert.equal(run.stdout, `no version bump since ${head}^1 (1 pending changeset(s))\n`);
});

test('queue: a changeset PR stacked on the Version Packages PR and an ordinary PR passes', (t) => {
  // Real run 46384390425 (anonymised): stacked on `chore: version packages`
  // and a CI-only PR without a changeset, checking a PR that adds one.
  const { repo, head } = makeQueueRepo(t, {
    main: MAIN_WITH_LATE_CHANGESET,
    ahead: [VERSION_PACKAGES, { '.github/workflows/release.yml': 'name: Release\n' }],
    entry: {
      'packages/server/src/replay.ts': 'export const chunked = true;\n',
      '.changeset/chunked-replay.md': '---\n"@ifc-lite/server": patch\n---\n\nchunks\n',
    },
  });
  assert.equal(cli(repo).status, 1, 'the false positive against main');
  const run = cli(repo, queueArgs(head));
  assert.equal(run.status, 0);
});

test('queue: a stale Version Packages PR tested on main still fails', (t) => {
  // Nothing ahead: the head's first parent IS main, which gained a changeset
  // the version PR never consumed. The 9e5994c7f shape, on a queue ref.
  const { repo, head } = makeQueueRepo(t, {
    main: MAIN_WITH_LATE_CHANGESET,
    entry: { 'packages/geometry/package.json': '7.5.1', 'packages/parser/package.json': '8.2.0' },
  });
  const run = cli(repo, ['--context', 'merge', ...queueArgs(head)]);
  assert.equal(run.status, 1);
  assert.ok(/2 workspace version\(s\) moved/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
  assert.ok(/\.changeset\/cozy-seals-knock\.md/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
});

test('queue: a Version Packages PR stacked on a PR that adds a changeset still fails', (t) => {
  // The PR ahead lands first with its changeset; the version commit then
  // lands with that changeset unconsumed and publishes nothing.
  const { repo, head } = makeQueueRepo(t, {
    main: { ...MAIN_WITH_LATE_CHANGESET, '.changeset/cozy-seals-knock.md': null },
    ahead: [{ '.changeset/ahead-fix.md': '---\n"@ifc-lite/parser": patch\n---\n\nfix\n' }],
    entry: { 'packages/geometry/package.json': '7.5.1' },
  });
  const run = cli(repo, ['--context', 'merge', ...queueArgs(head, 'queue/main/0123abcd')]);
  assert.equal(run.status, 1, 'the `queue/` prefix is a queue ref too');
  assert.ok(/\.changeset\/ahead-fix\.md/.test(run.stderr), 'stderr lacks the expected text (not echoed; see the header)');
});

test('--queue-ref on a non-queue ref is ignored, and --base applies', (t) => {
  const { repo, head } = makeQueueRepo(t, {
    main: MAIN_WITH_LATE_CHANGESET,
    ahead: [VERSION_PACKAGES],
    entry: { '.changeset/pin-bundler.md': '---\n"@ifc-lite/mcp": patch\n---\n\npin\n' },
  });
  assert.equal(cli(repo, queueArgs(head, 'fix/some-branch')).status, 1);
  assert.equal(cli(repo, queueArgs(head, 'refs/heads/mergify/merge-queue/0123abcd')).status, 0);
});

test('a queue ref without a readable head parent, or without --queue-head, refuses (exit 2)', (t) => {
  const { repo } = makeQueueRepo(t, { main: MAIN_WITH_LATE_CHANGESET, entry: {} });
  const unreadable = cli(repo, queueArgs('0123456789abcdef0123456789abcdef01234567'));
  assert.equal(unreadable.status, 2);
  assert.ok(/is not readable/.test(unreadable.stderr), 'stderr lacks the expected text (not echoed; see the header)');
  assert.equal(cli(repo, ['--queue-ref', 'mergify/merge-queue/0123abcd']).status, 2, 'never falls back to --base');
  assert.equal(cli(repo, ['--queue-ref']).status, 2);
  assert.equal(cli(repo, ['--queue-ref', 'fix/x', '--queue-head']).status, 2);
});

const LOG = 'packages/parser/CHANGELOG.md';
const PRIOR = '# Parser\n\n## 7.10.0\n\nPrevious release\n\n## 7.9.0\n' + 'Earlier release details.\n'.repeat(50_000);
const VERSIONED = { ...MAIN_WITH_LATE_CHANGESET, [LOG]: PRIOR.replace('## 7.10.0', '## 8.0.0\n\nUpdate\n\n## 7.10.0') };
const RESTORED = { '.changeset/restored.md': '---\n"@ifc-lite/parser": patch\n---\n\nParser fix\n' };
const ROLLBACK = {
  'package.json': '7.10.0',
  'packages/parser/package.json': '7.10.0',
  [LOG]: PRIOR,
  ...RESTORED,
};

test('restoring unpublished versions and changesets selects refresh without a release bump', (t) => {
  const repo = makeRepo(t, VERSIONED, ROLLBACK);
  for (const context of ['merge', 'push', 'release']) {
    const run = cli(repo, ['--context', context]);
    assert.equal(run.status, 0);
    assert.ok(/version rollback/.test(run.stdout));
  }
});

test('a rollback cannot mask a forward bump, a new package or ambiguous version changes', (t) => {
  for (const change of [
    { 'package.json': '8.0.1' },
    { 'packages/geometry/package.json': '7.5.1' },
    { 'packages/extra/package.json': '1.0.0' },
    { 'package.json': '7.9.0-rc.1' },
    { 'package.json': 'invalid' },
    { 'package.json': '07.9.0' },
  ]) {
    const repo = makeRepo(t, VERSIONED, { ...ROLLBACK, ...change });
    assert.equal(cli(repo).status, 1, JSON.stringify(change));
  }
});

test('a rollback must restore a pending changeset and preserve the existing ones', (t) => {
  for (const change of [
    { [LOG]: VERSIONED[LOG] },
    { [LOG]: PRIOR.replace('Previous release', 'Rewritten') },
    { 'packages/parser/package.json': '7.9.0' },
    { 'packages/parser/package.json': '8.0.0', [LOG]: VERSIONED[LOG] },
    { '.changeset/restored.md': null },
    { '.changeset/cozy-seals-knock.md': null },
    { '.changeset/cozy-seals-knock.md': 'rewritten' },
  ]) {
    const repo = makeRepo(t, VERSIONED, { ...ROLLBACK, ...change });
    assert.equal(cli(repo).status, 1, JSON.stringify(change));
  }
});

test('unreadable rollback changelogs identify the affected revision and remedy', (t) => {
  for (const [source, before, after] of [
    ['HEAD~1', { ...VERSIONED, [LOG]: null }, ROLLBACK],
    ['working tree', VERSIONED, { ...ROLLBACK, [LOG]: null }],
  ]) {
    const run = cli(makeRepo(t, before, after));
    assert.equal(run.status, 2);
    assert.ok(run.stderr.includes(`Cannot read ${LOG} in ${source}`));
    assert.ok(run.stderr.includes('Restore the changelog'));
    assert.ok(!run.stderr.includes('package manifest'));
  }
});
