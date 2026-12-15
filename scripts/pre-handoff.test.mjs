/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * pre-handoff.mjs scopes its gates and the revert oracle to `base...HEAD`. On a
 * checkout whose origin/main is stale (a fleet mirror with no fetch refspec,
 * where `git fetch origin main` never moves refs/remotes/origin/main) that diff
 * swept in every main commit since the stale tip: 446 spurious paths in the
 * throwaway-clone repro, and a false OBSERVED from the oracle (#7955).
 *
 * The fixture is that checkout: upstream main moves past the clone's
 * origin/main, the branch under test is built on the newer main, and main
 * moves once more after it, so the fetched tip and the merge base differ.
 * The clone cases drive main() with a recording `commands`, so what is
 * asserted is the base each gate was handed.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateCommands, main } from './pre-handoff.mjs';

// The fixture's own commits and tags ignore the developer's signing and hooks.
const HERMETIC = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
const git = (cwd, ...args) =>
  execFileSync('git', [...HERMETIC, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

function commit(repo, file) {
  writeFileSync(join(repo, file), `${file}\n`);
  git(repo, 'add', file);
  git(repo, 'commit', '-q', '-m', file);
  return git(repo, 'rev-parse', 'HEAD');
}

function staleClone(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pre-handoff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const up = join(dir, 'up');
  const clone = join(dir, 'clone');
  git(dir, 'init', '-q', '-b', 'main', up);
  const stale = commit(up, 'base.txt');
  git(dir, 'clone', '-q', up, clone);
  git(clone, 'config', '--unset-all', 'remote.origin.fetch'); // fleet mirror: no refspec
  commit(up, 'main-1.txt');
  const mergeBase = commit(up, 'main-2.txt');
  git(up, 'checkout', '-q', '-b', 'feature');
  const head = commit(up, 'feature.txt');
  git(up, 'checkout', '-q', 'main');
  const tip = commit(up, 'main-3.txt');
  git(clone, 'fetch', '-q', 'origin', 'refs/heads/feature');
  git(clone, 'checkout', '-q', '--detach', 'FETCH_HEAD');
  assert.equal(git(clone, 'rev-parse', 'HEAD'), head);
  assert.equal(git(clone, 'rev-parse', 'refs/remotes/origin/main'), stale, 'fixture: origin/main must be stale');
  return { up, clone, stale, mergeBase, tip };
}

/** main() with a recording `commands`; console output and the results table are captured. */
function runMain(root) {
  const calls = [];
  const lines = [];
  let rows = [];
  const saved = { log: console.log, warn: console.warn, table: console.table };
  console.log = console.warn = (...args) => lines.push(args.join(' '));
  console.table = (table) => { rows = table; };
  try {
    main([], root, (base, tip) => {
      calls.push({ base, tip });
      return [];
    });
    return { calls, rows, out: lines.join('\n') };
  } finally {
    Object.assign(console, saved);
  }
}

const changed = (root, base) => git(root, 'diff', '--name-only', `${base}...HEAD`).split('\n').filter(Boolean);

test('a stale origin/main is replaced by the fetched tip, so the diff is the merge-base diff', (t) => {
  const { clone, stale, mergeBase, tip } = staleClone(t);
  assert.deepEqual(changed(clone, stale).sort(), ['feature.txt', 'main-1.txt', 'main-2.txt'], 'fixture: the stale diff is wide');

  const { calls, out } = runMain(clone);
  assert.deepEqual(calls, [{ base: mergeBase, tip }]);
  assert.deepEqual(changed(clone, calls[0].base), ['feature.txt']);
  assert.match(out, /Pre-handoff: 1 changed paths vs origin\/main /);
});

test('check-silent-revert is handed the tip; every other --base gate the merge base', () => {
  const baseOf = (gate) => gate.args[gate.args.indexOf('--base') + 1];
  const withBase = gateCommands('MERGE-BASE', 'TIP').filter((gate) => gate.args.includes('--base'));
  assert.equal(baseOf(withBase.find((gate) => gate.name === 'silent-revert')), 'TIP');
  for (const gate of withBase.filter((g) => g.name !== 'silent-revert')) assert.equal(baseOf(gate), 'MERGE-BASE', gate.name);
});

test('a tag named main or a local branch named origin/main cannot stand in for the real refs', (t) => {
  const { up, clone, stale, mergeBase, tip } = staleClone(t);
  // Fetch path: upstream carries a `main` tag at the stale commit, which a
  // bare `main` fetch source resolves before the branch.
  git(up, 'tag', 'main', stale);
  assert.deepEqual(runMain(clone).calls, [{ base: mergeBase, tip }]);

  // Offline path: the fallback must read refs/remotes/origin/main, not a
  // local branch that a bare `origin/main` would resolve first.
  git(clone, 'branch', 'origin/main', 'HEAD');
  git(clone, 'remote', 'set-url', 'origin', join(up, 'missing'));
  const { calls, rows, out } = runMain(clone);
  assert.deepEqual(calls, [{ base: stale, tip: stale }]);
  assert.match(out, /git fetch origin main failed \(.+\); diffed against the local refs\/remotes\/origin\/main/);
  // The stale fallback is a WARN row in the table, not only a log line.
  assert.ok(rows.some((row) => row.gate === 'base' && row.result === 'WARN'), JSON.stringify(rows));
});
