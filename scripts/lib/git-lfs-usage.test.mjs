#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for scripts/lib/git-lfs-usage.mjs, the "does this checkout really use
 * Git LFS?" probe behind check-git-lfs.mjs. Each case builds a throwaway repo
 * and asks real git, with the user's global and system git config shut out.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lfsUsage } from './git-lfs-usage.mjs';

// Each test file runs in its own process, so these need no restoring. The
// GIT_DIR family is dropped so a run from inside a git hook still targets the
// throwaway repos rather than the repo the hook belongs to.
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete process.env[k];
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'git-lfs-usage-')));
const globalConfig = join(sandbox, 'gitconfig');
writeFileSync(globalConfig, '');
process.env.GIT_CONFIG_GLOBAL = globalConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.XDG_CONFIG_HOME = join(sandbox, 'xdg');
process.env.HOME = join(sandbox, 'home');
process.env.USERPROFILE = process.env.HOME; // os.homedir() on Windows

after(() => rmSync(sandbox, { recursive: true, force: true }));

let n = 0;
function repo(files) {
  const dir = join(sandbox, `repo-${n++}`);
  mkdirSync(dir);
  const r = spawnSync('git', ['init', '-q'], { cwd: dir });
  assert.equal(r.status, 0, 'git init');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

test('no filter=lfs rule anywhere: nothing declared, check-attr never asked', () => {
  const dir = repo({ 'a.txt': 'x', '.gitattributes': '*.txt text\n' });
  assert.deepEqual(lfsUsage(dir), { declaring: [], applies: null });
});

test('a rule that matches no path is stale, not usage', () => {
  const dir = repo({ 'a.txt': 'x', '.gitattributes': '*.psd filter=lfs diff=lfs merge=lfs -text\n' });
  assert.deepEqual(lfsUsage(dir), {
    declaring: [join(dir, '.gitattributes')],
    applies: { verdict: 'unused', checked: 2 },
  });
});

test('a rule that matches an untracked file counts (half-way through adopting LFS)', () => {
  const dir = repo({ 'art/x.psd': 'x', '.gitattributes': '*.psd filter=lfs\n' });
  const { declaring, applies } = lfsUsage(dir);
  assert.deepEqual(declaring, [join(dir, '.gitattributes')]);
  assert.deepEqual(applies, { verdict: 'applies', path: 'art/x.psd' });
});

test('a commented-out rule declares nothing', () => {
  const dir = repo({ 'x.psd': 'x', '.gitattributes': '# *.psd filter=lfs\n' });
  assert.deepEqual(lfsUsage(dir), { declaring: [], applies: null });
});

test('.git/info/attributes counts, though it is not version-controlled', () => {
  const dir = repo({ 'x.psd': 'x' });
  mkdirSync(join(dir, '.git', 'info'), { recursive: true });
  writeFileSync(join(dir, '.git', 'info', 'attributes'), '*.psd filter=lfs\n');
  const { declaring, applies } = lfsUsage(dir);
  assert.deepEqual(declaring, [join(dir, '.git', 'info', 'attributes')]);
  assert.equal(applies.verdict, 'applies');
});

test('with no core.attributesFile, $XDG_CONFIG_HOME/git/attributes counts', () => {
  const dir = repo({ 'x.psd': 'x' });
  const attrs = join(process.env.XDG_CONFIG_HOME, 'git', 'attributes');
  mkdirSync(join(attrs, '..'), { recursive: true });
  writeFileSync(attrs, '*.psd filter=lfs\n');
  try {
    const { declaring, applies } = lfsUsage(dir);
    assert.deepEqual(declaring, [attrs]);
    assert.equal(applies.verdict, 'applies');
  } finally {
    rmSync(attrs);
  }
});

test('core.attributesFile with a ~/ path resolves against the home directory', () => {
  const dir = repo({ 'x.psd': 'x' });
  mkdirSync(process.env.HOME, { recursive: true });
  const attrs = join(process.env.HOME, 'lfs-attrs');
  writeFileSync(attrs, '*.psd filter=lfs\n');
  writeFileSync(globalConfig, '[core]\n\tattributesFile = ~/lfs-attrs\n');
  try {
    const { declaring, applies } = lfsUsage(dir);
    assert.deepEqual(declaring, [attrs]);
    assert.equal(applies.verdict, 'applies');
  } finally {
    writeFileSync(globalConfig, '');
  }
});
