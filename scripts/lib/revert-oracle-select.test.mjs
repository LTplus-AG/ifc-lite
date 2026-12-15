/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { selectRevert } from './revert-oracle-select.mjs';
import { EXIT_NOTHING_CHECKED, EXIT_UNOBSERVED } from './revert-oracle-result.mjs';

/** A repository whose head commit applies `files` on top of a base with scripts/value.mjs. */
function fixtureRepo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'revert-oracle-select-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git('init', '-q');
  git('config', 'user.email', 'oracle@example.invalid');
  git('config', 'user.name', 'oracle');
  write('package.json', '{ "type": "module" }\n');
  write('scripts/value.mjs', 'export const value = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  for (const [path, text] of Object.entries(files)) write(path, text);
  git('add', '.');
  git('commit', '-qm', 'head');
  return { dir, git, write };
}

/** A session whose exits throw, so each early verdict can be asserted in-process. */
function fakeSession(root) {
  const context = {};
  return {
    context,
    setContext(patch) { Object.assign(context, patch); },
    gitOrDie(args) {
      const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      if (r.status !== 0) throw Object.assign(new Error('git failed'), { exit: EXIT_NOTHING_CHECKED });
      return r.stdout;
    },
    die(code, message, extra = [], details = {}) { throw Object.assign(new Error(message), { exit: code, extra, details }); },
    notApplicable(message) { throw Object.assign(new Error(message), { exit: 0, notApplicable: true }); },
  };
}

const options = (overrides = {}) => ({ base: 'HEAD~1', head: 'HEAD', only: [], tests: [], ci: false, ...overrides });

function select(repo, overrides) {
  const session = fakeSession(repo.dir);
  const run = () => selectRevert({ root: repo.dir, opts: options(overrides), session });
  return { session, run };
}

test('a production change with its own test selects both and plans a runner', (t) => {
  const repo = fixtureRepo(t, {
    'scripts/value.mjs': 'export const value = 2;\n',
    'scripts/value.test.mjs': "import { test } from 'node:test';\nimport { value } from './value.mjs';\ntest('v', () => { if (value !== 2) throw new Error('x'); });\n",
  });
  const { session, run } = select(repo);
  const s = run();
  assert.deepEqual(s.prodPaths, ['scripts/value.mjs']);
  assert.deepEqual(s.testPaths, ['scripts/value.test.mjs']);
  assert.equal(s.observer, 'tests');
  assert.equal(s.headSha, repo.git('rev-parse', 'HEAD').trim());
  assert.equal(s.mergeBase, repo.git('rev-parse', 'HEAD~1').trim());
  assert.ok(s.plans.length > 0, 'the changed test gets a runner plan');
  assert.deepEqual(session.context.production, ['scripts/value.mjs']);
  assert.deepEqual(session.context.tests, ['scripts/value.test.mjs']);
});

test('a dirty tree is refused before anything is classified', (t) => {
  const repo = fixtureRepo(t, { 'scripts/value.mjs': 'export const value = 2;\n' });
  repo.write('stray.txt', 'x');
  const { run } = select(repo);
  assert.throws(run, (e) => e.exit === EXIT_NOTHING_CHECKED && /working tree is dirty/.test(e.message));
});

test('base equal to head has nothing to revert', (t) => {
  const repo = fixtureRepo(t, { 'scripts/value.mjs': 'export const value = 2;\n' });
  const { run } = select(repo, { base: 'HEAD' });
  assert.throws(run, (e) => e.exit === EXIT_NOTHING_CHECKED && /same commit/.test(e.message));
});

test('a production change with no test is UNOBSERVED under --ci, and only nothing-checked locally', (t) => {
  const repo = fixtureRepo(t, { 'scripts/value.mjs': 'export const value = 2;\n' });
  assert.throws(select(repo, { ci: true }).run, (e) => e.exit === EXIT_UNOBSERVED
    && e.details.verdict === 'UNOBSERVED' && e.details.channel === 'pull-request'
    && e.extra.includes('changed: scripts/value.mjs'));
  assert.throws(select(repo).run, (e) => e.exit === EXIT_NOTHING_CHECKED && /NO test file/.test(e.message));
});

test('a change with no production file is not applicable under --ci', (t) => {
  const repo = fixtureRepo(t, { 'docs/notes.md': '# notes\n' });
  assert.throws(select(repo, { ci: true }).run, (e) => e.notApplicable && /no production files/.test(e.message));
});

test('--only that matches no changed production file is refused', (t) => {
  const repo = fixtureRepo(t, { 'scripts/value.mjs': 'export const value = 2;\n' });
  assert.throws(select(repo, { only: ['scripts/other.mjs'] }).run, (e) => e.exit === EXIT_NOTHING_CHECKED && /--only matched none/.test(e.message));
});
