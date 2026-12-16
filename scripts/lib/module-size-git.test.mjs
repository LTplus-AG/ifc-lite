/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Direct unit tests for scripts/lib/module-size-git.mjs `resolveBase` and
 * `changedFilesWarned`:
 *   1. Qualified `refs/remotes/<remote>/main` beats shadowing tags/branches.
 *   2. Under CI, a missing remote main fails closed without local fallback.
 *   3. Locally, a missing remote main falls back to qualified `refs/heads/main`
 *      (beating a shadowing `main` tag) and warns.
 *   4. An explicit `--base` ref is used as given, with no qualification or fallback.
 *
 * Run: node --test scripts/lib/module-size-git.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFilesWarned, resolveBase } from './module-size-git.mjs';

const CANONICAL_MAIN_REF_CLI = fileURLToPath(new URL('./canonical-main-ref.mjs', import.meta.url));

const HERMETIC = [
  '-c', 'user.name=t',
  '-c', 'user.email=t@example.invalid',
  '-c', 'commit.gpgsign=false',
  '-c', 'tag.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null',
];

function git(cwd, ...args) {
  return execFileSync('git', [...HERMETIC, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commitFile(repo, name, content = `${name}\n`) {
  writeFileSync(join(repo, name), content);
  git(repo, 'add', name);
  git(repo, 'commit', '-q', '-m', name);
  return git(repo, 'rev-parse', 'HEAD');
}

function makeRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'module-size-git-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'main');
  const first = commitFile(dir, 'base.txt');
  return { dir, first };
}

test('resolves qualified refs/remotes/origin/main and ignores shadowing tag and branch', (t) => {
  const { dir, first } = makeRepo(t);
  git(dir, 'update-ref', 'refs/remotes/origin/main', first);
  git(dir, 'checkout', '-q', '-b', 'feature');
  const feature = commitFile(dir, 'feature.txt');

  // An abbreviated `origin/main` resolves a tag or local branch of that name
  // before `refs/remotes/origin/main`; both are planted at `feature`.
  git(dir, 'tag', 'origin/main', feature);
  git(dir, 'branch', 'origin/main', feature);

  const resolved = resolveBase(dir, { env: {} });
  assert.deepEqual(resolved, {
    ref: 'refs/remotes/origin/main',
    sha: first,
    fellBack: false,
  });
});

test('resolves qualified refs/remotes/<canonical>/main for fork clones and ignores shadowing tag/branch', (t) => {
  const { dir, first } = makeRepo(t);
  git(dir, 'remote', 'add', 'origin', 'https://github.com/someone-fork/ifc-lite.git');
  git(dir, 'remote', 'add', 'upstream', 'https://github.com/LTplus-AG/ifc-lite.git');
  git(dir, 'update-ref', 'refs/remotes/upstream/main', first);
  git(dir, 'checkout', '-q', '-b', 'feature');
  const feature = commitFile(dir, 'feature.txt');
  git(dir, 'update-ref', 'refs/remotes/origin/main', feature);
  git(dir, 'tag', 'upstream/main', feature);
  git(dir, 'branch', 'upstream/main', feature);

  const resolved = resolveBase(dir, { env: {} });
  assert.deepEqual(resolved, {
    ref: 'refs/remotes/upstream/main',
    sha: first,
    fellBack: false,
  });
});

test('under CI, missing refs/remotes/origin/main fails without falling back to local main', (t) => {
  const { dir } = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'feature.txt');

  for (const ci of ['true', '1']) {
    const resolved = resolveBase(dir, { env: { CI: ci } });
    assert.deepEqual(resolved, {
      error: 'no merge base with refs/remotes/origin/main',
    });
  }
});

test('locally, missing refs/remotes/origin/main falls back to qualified refs/heads/main and warns', (t) => {
  const { dir, first } = makeRepo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  const feature = commitFile(dir, 'feature.txt');
  // A bare `main` resolves this tag before `refs/heads/main`.
  git(dir, 'tag', 'main', feature);

  for (const env of [{}, { CI: '' }, { CI: '0' }, { CI: 'false' }]) {
    const resolved = resolveBase(dir, { env });
    assert.deepEqual(resolved, {
      ref: 'refs/heads/main',
      sha: first,
      fellBack: true,
      wanted: 'refs/remotes/origin/main',
    });
  }

  const warnings = [];
  const derived = changedFilesWarned(dir, null, (msg) => warnings.push(msg), {});
  assert.equal(derived.error, undefined);
  assert.equal(derived.base.ref, 'refs/heads/main');
  assert.equal(derived.base.sha, first);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /WARNING -- no merge base with refs\/remotes\/origin\/main; fell back to local 'refs\/heads\/main'/);
  assert.match(warnings[0], /Run `git fetch origin \+refs\/heads\/main:refs\/remotes\/origin\/main` and re-run\./);

  // Slash-containing remote names (legal in git) must keep their full name in the fetch remedy.
  git(dir, 'remote', 'add', 'a/b', 'https://github.com/LTplus-AG/ifc-lite.git');
  const slashWarnings = [];
  const slashDerived = changedFilesWarned(dir, null, (msg) => slashWarnings.push(msg), {});
  assert.equal(slashDerived.error, undefined);
  assert.equal(slashDerived.base.wanted, 'refs/remotes/a/b/main');
  assert.equal(slashWarnings.length, 1);
  assert.match(slashWarnings[0], /Run `git fetch a\/b \+refs\/heads\/main:refs\/remotes\/a\/b\/main` and re-run\./);
});

test('fallback fetch remedy populates refs/remotes/origin/main in a single-branch clone', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'module-size-git-single-branch-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const upstream = join(scratch, 'upstream');
  const clone = join(scratch, 'clone');
  git(scratch, 'init', '-q', '-b', 'main', upstream);
  const baseSha = commitFile(upstream, 'base.txt');
  git(upstream, 'checkout', '-q', '-b', 'feature');
  commitFile(upstream, 'feature.txt');
  // Single-branch clone: remote.origin.fetch only tracks `feature`, not `main`.
  git(scratch, 'clone', '-q', '--single-branch', '--branch', 'feature', upstream, clone);
  git(clone, 'branch', 'main', baseSha);

  const firstWarnings = [];
  const before = changedFilesWarned(clone, null, (msg) => firstWarnings.push(msg), {});
  assert.equal(before.error, undefined);
  assert.equal(before.base.fellBack, true);
  assert.equal(firstWarnings.length, 1);

  const match = firstWarnings[0].match(/Run `git (fetch [^`]+)` and re-run\./);
  assert.ok(match, `expected explicit fetch command in warning: ${firstWarnings[0]}`);
  git(clone, ...match[1].split(' '));

  const secondWarnings = [];
  const after = changedFilesWarned(clone, null, (msg) => secondWarnings.push(msg), {});
  assert.equal(after.error, undefined);
  assert.equal(after.base.fellBack, false);
  assert.equal(after.base.ref, 'refs/remotes/origin/main');
  assert.equal(after.base.sha, baseSha);
  assert.deepEqual(secondWarnings, []);
});

test('canonical-main-ref CLI prints qualified refs/remotes/<canonical>/main', (t) => {
  const { dir } = makeRepo(t);
  const readCli = () => execFileSync(process.execPath, [CANONICAL_MAIN_REF_CLI], { cwd: dir, encoding: 'utf8' }).trim();
  assert.equal(readCli(), 'refs/remotes/origin/main');

  git(dir, 'remote', 'add', 'origin', 'https://github.com/someone-fork/ifc-lite.git');
  git(dir, 'remote', 'add', 'upstream', 'https://github.com/LTplus-AG/ifc-lite.git');
  assert.equal(readCli(), 'refs/remotes/upstream/main');
});

test('explicit ref (--base) is used as given with no qualification or fallback', (t) => {
  const { dir, first } = makeRepo(t);
  git(dir, 'update-ref', 'refs/remotes/origin/main', first);
  git(dir, 'checkout', '-q', '-b', 'feature');
  const feature = commitFile(dir, 'feature.txt');
  git(dir, 'tag', 'custom-base', feature);

  for (const env of [{}, { CI: 'true' }]) {
    const named = resolveBase(dir, { ref: 'custom-base', env });
    assert.deepEqual(named, {
      ref: 'custom-base',
      sha: feature,
      fellBack: false,
    });

    const missing = resolveBase(dir, { ref: 'no-such-ref', env });
    assert.deepEqual(missing, {
      error: 'no merge base with no-such-ref',
    });
  }
});
