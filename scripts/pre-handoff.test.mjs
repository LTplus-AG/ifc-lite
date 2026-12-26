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
 * asserted is the base each gate was handed, plus main()'s exit code: the
 * fixture carries the test.yml jobs and scripts main()'s CI mirror needs.
 * Exports newer than main are read through the namespace, so the revert
 * oracle sees an assertion fail rather than a load error.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import * as preHandoff from './pre-handoff.mjs';

const { gateCommands, main } = preHandoff;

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
  // What main()'s CI mirror reads and runs, so its exit code is about the base alone.
  mkdirSync(join(up, '.github/workflows'), { recursive: true });
  mkdirSync(join(up, 'scripts'));
  writeFileSync(join(up, '.github/workflows/test.yml'), [
    'jobs:',
    '  changes:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: dorny/paths-filter@v4',
    '        with:',
    '          filters: |',
    '            any:',
    "              - '**'",
    '  revert-oracle:',
    '    runs-on: ubuntu-latest',
    '  node-guards:',
    '    runs-on: ubuntu-latest',
    '',
  ].join('\n'));
  for (const stub of ['check-test-revert-oracle.mjs', 'check-ui-drift.mjs']) writeFileSync(join(up, 'scripts', stub), '');
  git(up, 'add', '.');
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
  return { dir, up, clone, stale, mergeBase, tip, head };
}

/** main() with a recording `commands`; console output and the results table are captured. */
async function runMain(root, gitRunner, argv = [], customCommands = null) {
  const calls = [];
  const lines = [];
  let rows = [];
  const saved = { log: console.log, warn: console.warn, table: console.table };
  console.log = console.warn = (...args) => lines.push(args.join(' '));
  console.table = (table) => { rows = table; };
  try {
    const code = await main(argv, root, (base, tip) => {
      calls.push({ base, tip });
      return customCommands ? customCommands(base, tip) : [];
    }, gitRunner);
    return { code, calls, rows, out: lines.join('\n') };
  } finally {
    Object.assign(console, saved);
  }
}

/** The throwaway fetch ref must not outlive the run. */
const leftovers = (root) => git(root, 'for-each-ref', '--format=%(refname)', 'refs/worktree/pre-handoff/');

const changed = (root, base) => git(root, 'diff', '--name-only', `${base}...HEAD`).split('\n').filter(Boolean);

test('a stale origin/main is replaced by the fetched tip, so the diff is the merge-base diff', async (t) => {
  const { clone, stale, mergeBase, tip } = staleClone(t);
  assert.deepEqual(changed(clone, stale).sort(), ['feature.txt', 'main-1.txt', 'main-2.txt'], 'fixture: the stale diff is wide');

  const fetchHead = () => readFileSync(join(clone, '.git/FETCH_HEAD'), 'utf8');
  const before = fetchHead();
  const { code, calls, rows, out } = await runMain(clone);
  assert.deepEqual(calls, [{ base: mergeBase, tip }]);
  assert.deepEqual(changed(clone, calls[0].base), ['feature.txt']);
  assert.equal(fetchHead(), before, 'FETCH_HEAD was rewritten');
  assert.match(out, /Pre-handoff: 1 changed paths vs origin\/main /);
  assert.equal(code, 0, JSON.stringify(rows));
  assert.equal(leftovers(clone), '');
});

test('a mirror-style +refs/*:refs/* refspec does not let the fetch rewrite local main', async (t) => {
  const { dir, up, mergeBase, tip, head } = staleClone(t);
  const mirror = join(dir, 'mirror.git');
  const work = join(dir, 'work');
  git(dir, 'clone', '-q', '--mirror', up, mirror);
  // Local main diverges from upstream: it is the feature commit, not an ancestor of the tip.
  git(mirror, 'update-ref', 'refs/heads/main', head);
  git(mirror, 'worktree', 'add', '-q', '--detach', work, head);
  git(work, 'fetch', '-q', 'origin', 'refs/heads/feature');
  const fetchHead = () => readFileSync(resolve(work, git(work, 'rev-parse', '--git-path', 'FETCH_HEAD')), 'utf8');
  const before = fetchHead();

  const { code, calls, rows } = await runMain(work);
  assert.equal(git(mirror, 'rev-parse', 'refs/heads/main'), head, 'local main was rewritten');
  assert.equal(fetchHead(), before, 'FETCH_HEAD was rewritten');
  assert.deepEqual(calls, [{ base: mergeBase, tip }]);
  assert.equal(code, 0, JSON.stringify(rows));
  assert.equal(leftovers(work), '');
});

test('check-silent-revert is handed the tip; every other --base gate the merge base', () => {
  const baseOf = (gate) => gate.args[gate.args.indexOf('--base') + 1];
  const withBase = gateCommands('MERGE-BASE', 'TIP').filter((gate) => gate.args.includes('--base'));
  assert.equal(baseOf(withBase.find((gate) => gate.name === 'silent-revert')), 'TIP');
  for (const gate of withBase.filter((g) => g.name !== 'silent-revert')) assert.equal(baseOf(gate), 'MERGE-BASE', gate.name);
});

test('a tag named main or a local branch named origin/main cannot stand in for the real refs', async (t) => {
  const { up, clone, stale, mergeBase, tip } = staleClone(t);
  // Fetch path: upstream carries a `main` tag at the stale commit, which a
  // bare `main` fetch source resolves before the branch.
  git(up, 'tag', 'main', stale);
  assert.deepEqual((await runMain(clone)).calls, [{ base: mergeBase, tip }]);

  // Offline path: the fallback must read refs/remotes/origin/main, not a
  // local branch that a bare `origin/main` would resolve first.
  git(clone, 'branch', 'origin/main', 'HEAD');
  git(clone, 'remote', 'set-url', 'origin', join(up, 'missing'));
  const { code, calls, rows, out } = await runMain(clone);
  assert.deepEqual(calls, [{ base: stale, tip: stale }]);
  assert.match(out, /git fetch origin main failed \(.+\); diffed against the local refs\/remotes\/origin\/main/);
  // The stale fallback is a WARN row in the table, not only a log line, and not a failure.
  assert.ok(rows.some((row) => row.gate === 'base' && row.result === 'WARN'), JSON.stringify(rows));
  assert.equal(code, 0, JSON.stringify(rows));
  assert.equal(leftovers(clone), '');
});

test('a fetch whose ref then fails to resolve falls back with the reason', (t) => {
  const { clone, stale } = staleClone(t);
  assert.equal(typeof preHandoff.resolveFetchedBase, 'function', 'resolveFetchedBase is exported');
  const realGit = (args) => spawnSync('git', args, { cwd: clone, encoding: 'utf8' });
  const lostRef = (args) => (args[0] === 'rev-parse' && args.some((arg) => arg.startsWith('refs/worktree/pre-handoff/'))
    ? { status: 1, stdout: '', stderr: '' } : realGit(args));
  const saved = console.warn;
  console.warn = () => {};
  try {
    const resolved = preHandoff.resolveFetchedBase(clone, 'origin/main', lostRef);
    assert.deepEqual({ ...resolved, stale: undefined }, { tip: stale, mergeBase: stale, stale: undefined });
    assert.match(resolved.stale, /^git fetch origin main failed \(the fetched ref did not resolve to a commit\)/);
  } finally {
    console.warn = saved;
  }
  assert.equal(leftovers(clone), '');
});

// #13800 review: a fetch stuck on a prompt must not hang the handoff.
test('a fetch that hangs is killed at the timeout and falls back with a WARN', { skip: process.platform === 'win32' && 'POSIX shell shim' }, async (t) => {
  assert.equal(typeof preHandoff.nonInteractiveGit, 'function', 'nonInteractiveGit is exported');
  const { dir, clone, stale } = staleClone(t);
  // A `git` whose fetch never returns, used for the fetch alone (its
  // core.sshCommand probe just reports nothing configured).
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), '#!/bin/sh\nfor a in "$@"; do [ "$a" = fetch ] && exec sleep 30; done\nexit 1\n', { mode: 0o755 });
  const started = Date.now();
  const hang = preHandoff.nonInteractiveGit(clone, { timeout: 1000, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` } });
  const real = preHandoff.nonInteractiveGit(clone);
  const hangingFetch = (args) => (args.includes('fetch') ? hang : real)(args);

  const { code, calls, rows } = await runMain(clone, hangingFetch);
  assert.ok(Date.now() - started < 20000, 'the hung fetch outlived its timeout');
  assert.deepEqual(calls, [{ base: stale, tip: stale }]);
  const base = rows.find((row) => row.gate === 'base');
  assert.equal(base?.result, 'WARN', JSON.stringify(rows));
  assert.match(base.detail, /ETIMEDOUT|SIGKILL/);
  assert.equal(code, 0, JSON.stringify(rows));
  assert.equal(leftovers(clone), '');
});

test('git runs without askpass helpers; ssh gets BatchMode only when nobody configured it', (t) => {
  assert.equal(typeof preHandoff.nonInteractiveGitEnv, 'function', 'nonInteractiveGitEnv is exported');
  const { clone } = staleClone(t);
  const env = (extra) => preHandoff.nonInteractiveGitEnv(clone, { PATH: process.env.PATH, HOME: clone, GIT_CONFIG_NOSYSTEM: '1', ...extra });
  const asked = env({ GIT_ASKPASS: '/bin/askpass', SSH_ASKPASS: '/bin/askpass' });
  assert.deepEqual([asked.GIT_TERMINAL_PROMPT, asked.GIT_ASKPASS, asked.SSH_ASKPASS], ['0', '', '']);
  assert.equal(asked.GIT_SSH_COMMAND, 'ssh -o BatchMode=yes');
  const quoted = '"/usr/bin/ssh" -o BatchMode=no -i "key file"';
  assert.equal(env({ GIT_SSH_COMMAND: quoted }).GIT_SSH_COMMAND, quoted, 'a configured command is passed through byte-identical');
  const wrapped = env({ GIT_SSH: '/opt/wrapper' });
  assert.deepEqual([wrapped.GIT_SSH, wrapped.GIT_SSH_COMMAND], ['/opt/wrapper', undefined], 'a GIT_SSH wrapper is left alone');
  git(clone, 'config', 'core.sshCommand', 'ssh -F cfg');
  assert.equal(env({}).GIT_SSH_COMMAND, undefined, 'core.sshCommand is left to git');
});

test('fetch disables auto-maintenance and submodule recursion, and explicit --base origin/main also fetches', async (t) => {
  const { clone, stale, mergeBase, tip } = staleClone(t);
  const real = preHandoff.nonInteractiveGit(clone);
  const fetchCalls = [];
  const spy = (args) => {
    if (args.includes('fetch')) fetchCalls.push(args);
    return real(args);
  };

  const explicit = await runMain(clone, spy, ['--base', 'origin/main']);
  assert.equal(explicit.code, 0, JSON.stringify(explicit.rows));
  assert.deepEqual(explicit.calls, [{ base: mergeBase, tip }]);
  assert.equal(fetchCalls.length, 1);
  assert.ok(fetchCalls[0].includes('--no-auto-maintenance'), `expected --no-auto-maintenance in ${fetchCalls[0].join(' ')}`);
  assert.ok(fetchCalls[0].includes('--no-recurse-submodules'), `expected --no-recurse-submodules in ${fetchCalls[0].join(' ')}`);

  // Passing the qualified remote-tracking ref bypasses the fetch and reads it locally.
  const qualified = await runMain(clone, spy, ['--base', 'refs/remotes/origin/main']);
  assert.equal(qualified.code, 0, JSON.stringify(qualified.rows));
  assert.deepEqual(qualified.calls, [{ base: stale, tip: stale }]);
  assert.equal(fetchCalls.length, 1, 'non-origin/main --base must not fetch');
});

test('startup sweeps dead-PID leftover refs and .lock files while keeping live-PID entries intact', async (t) => {
  const { dir, up, clone, stale, mergeBase, tip, head } = staleClone(t);
  // Obtain a guaranteed-dead PID from an already-exited child process.
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
  assert.ok(Number.isSafeInteger(deadPid) && deadPid > 0);

  // Exercise both a standard clone and a linked worktree (different --git-path layouts).
  const mirror = join(dir, 'mirror.git');
  const work = join(dir, 'work');
  git(dir, 'clone', '-q', '--mirror', up, mirror);
  git(mirror, 'worktree', 'add', '-q', '--detach', work, head);

  for (const repo of [clone, work]) {
    const refDir = resolve(repo, git(repo, 'rev-parse', '--git-path', 'refs/worktree/pre-handoff'));
    const deadRef = `refs/worktree/pre-handoff/${deadPid}-deadbeef`;
    const liveRef = `refs/worktree/pre-handoff/${process.pid}-11111111`;
    git(repo, 'update-ref', deadRef, stale);
    git(repo, 'update-ref', liveRef, stale);
    const deadLocked = join(refDir, `${deadPid}-deadbeef.lock`);
    const deadOrphanLock = join(refDir, `${deadPid}-cafe0000.lock`);
    const liveLock = join(refDir, `${process.pid}-11111111.lock`);
    writeFileSync(deadLocked, '');
    writeFileSync(deadOrphanLock, '');
    writeFileSync(liveLock, '');

    const { code, calls, rows } = await runMain(repo);
    assert.equal(code, 0, JSON.stringify(rows));
    assert.deepEqual(calls, [{ base: mergeBase, tip }]);
    assert.equal(existsSync(deadLocked), false, `${repo}: dead-PID .lock next to ref should be swept`);
    assert.equal(existsSync(deadOrphanLock), false, `${repo}: dead-PID orphaned .lock should be swept`);
    assert.equal(existsSync(liveLock), true, `${repo}: live-PID .lock must be preserved`);
    assert.deepEqual(
      leftovers(repo).split('\n').filter(Boolean),
      [liveRef],
      `${repo}: dead-PID ref must be swept while live-PID ref stays`,
    );
  }
});

test('runGates executes read-only gates concurrently and prints output in deterministic original order', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pre-handoff-parallel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
  // Gate 0 starts first, waits briefly for Gate 1 to prove concurrent overlap,
  // and finishes AFTER Gate 1 so output ordering is genuinely tested.
  writeFileSync(join(dir, 'gate.mjs'), [
    "import { existsSync, writeFileSync } from 'node:fs';",
    'const [id, peer, extraMs] = process.argv.slice(2);',
    'writeFileSync(id + ".started", "");',
    'const deadline = Date.now() + 800;',
    'let sawPeer = false;',
    'while (Date.now() < deadline) {',
    '  if (existsSync(peer + ".started")) { sawPeer = true; break; }',
    '  await new Promise((r) => setTimeout(r, 15));',
    '}',
    'if (Number(extraMs) > 0) await new Promise((r) => setTimeout(r, Number(extraMs)));',
    'console.log("gate=" + id + " overlap=" + (sawPeer ? "yes" : "no"));',
  ].join('\n'));

  const logged = [];
  const rows = await preHandoff.runGates(dir, [
    { name: 'slow-first', args: ['gate.mjs', 'a', 'b', '80'] },
    { name: 'fast-second', args: ['gate.mjs', 'b', 'a', '0'] },
    { name: 'skipped-third', args: ['gate.mjs', 'c', 'a', '0'], unavailable: 'skip reason' },
  ], (line) => logged.push(line), { concurrency: 2 });

  assert.deepEqual(rows.map((r) => [r.gate, r.result]), [
    ['slow-first', 'PASS'],
    ['fast-second', 'PASS'],
    ['skipped-third', 'SKIPPED'],
  ]);
  const output = logged.join('\n');
  assert.match(output, /gate=a overlap=yes/, `gates must run concurrently, got:\n${output}`);
  assert.match(output, /gate=b overlap=yes/, `gates must run concurrently, got:\n${output}`);
  assert.ok(output.indexOf('gate=a') < output.indexOf('gate=b'), `expected deterministic log order:\n${output}`);
  assert.ok(output.indexOf('gate=b') < output.indexOf('SKIPPED skipped-third'), `expected skipped row last:\n${output}`);
});

test('runGates bounds concurrency to the configured pool size and honors PRE_HANDOFF_CONCURRENCY', async (t) => {
  assert.equal(typeof preHandoff.defaultConcurrency, 'function', 'defaultConcurrency is exported');
  assert.equal(preHandoff.defaultConcurrency({ PRE_HANDOFF_CONCURRENCY: '3' }), 3);
  assert.throws(() => preHandoff.defaultConcurrency({ PRE_HANDOFF_CONCURRENCY: '0' }), /PRE_HANDOFF_CONCURRENCY/);
  assert.throws(() => preHandoff.defaultConcurrency({ PRE_HANDOFF_CONCURRENCY: 'abc' }), /PRE_HANDOFF_CONCURRENCY/);

  const dir = mkdtempSync(join(tmpdir(), 'pre-handoff-bound-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
  writeFileSync(join(dir, 'worker.mjs'), [
    "import { readdirSync, unlinkSync, writeFileSync } from 'node:fs';",
    'const id = process.argv[2];',
    'const marker = "active-" + id;',
    'writeFileSync(marker, "");',
    'let peak = 0;',
    'const end = Date.now() + 120;',
    'while (Date.now() < end) {',
    '  const count = readdirSync(".").filter((f) => f.startsWith("active-")).length;',
    '  if (count > peak) peak = count;',
    '  await new Promise((r) => setTimeout(r, 15));',
    '}',
    'unlinkSync(marker);',
    'console.log("peak=" + peak);',
  ].join('\n'));

  const logged = [];
  const rows = await preHandoff.runGates(dir, [
    { name: 'w0', args: ['worker.mjs', '0'] },
    { name: 'w1', args: ['worker.mjs', '1'] },
    { name: 'w2', args: ['worker.mjs', '2'] },
    { name: 'w3', args: ['worker.mjs', '3'] },
  ], (line) => logged.push(line), { concurrency: 2 });

  assert.deepEqual(rows.map((r) => r.result), ['PASS', 'PASS', 'PASS', 'PASS']);
  const peaks = [...logged.join('\n').matchAll(/peak=(\d+)/g)].map((m) => Number(m[1]));
  assert.equal(peaks.length, 4);
  assert.equal(Math.max(...peaks), 2, `expected bounded concurrency of 2, observed peaks: ${JSON.stringify(peaks)}`);
});

test('main runs tree-mutating revert-oracle strictly AFTER all read-only gates finish', async (t) => {
  const { dir, clone } = staleClone(t);
  const eventsDir = join(dir, 'events');
  mkdirSync(eventsDir, { recursive: true });
  const roMarker = join(eventsDir, 'readonly.active');
  const uiMarker = join(eventsDir, 'uidrift.active');

  // A read-only gate and ui-drift both hold markers while running, then remove them on exit.
  const roScript = join(eventsDir, 'ro-gate.mjs');
  writeFileSync(roScript, [
    "import { unlinkSync, writeFileSync } from 'node:fs';",
    `writeFileSync(${JSON.stringify(roMarker)}, '');`,
    'await new Promise((r) => setTimeout(r, 120));',
    `unlinkSync(${JSON.stringify(roMarker)});`,
  ].join('\n'));
  writeFileSync(join(clone, 'scripts/check-ui-drift.mjs'), [
    "import { unlinkSync, writeFileSync } from 'node:fs';",
    `writeFileSync(${JSON.stringify(uiMarker)}, '');`,
    'await new Promise((r) => setTimeout(r, 120));',
    `unlinkSync(${JSON.stringify(uiMarker)});`,
  ].join('\n'));
  // The tree-mutating revert-oracle fails if either read-only gate is still active.
  writeFileSync(join(clone, 'scripts/check-test-revert-oracle.mjs'), [
    "import { existsSync } from 'node:fs';",
    `if (existsSync(${JSON.stringify(roMarker)}) || existsSync(${JSON.stringify(uiMarker)})) {`,
    "  console.error('revert-oracle overlapped with a read-only gate');",
    '  process.exit(1);',
    '}',
  ].join('\n'));
  git(clone, 'add', 'scripts/check-ui-drift.mjs', 'scripts/check-test-revert-oracle.mjs');
  git(clone, 'commit', '-q', '-m', 'instrument stubs');

  const { code, rows } = await runMain(clone, undefined, [], () => [{ name: 'ro-gate', args: [roScript] }]);
  assert.equal(code, 0, JSON.stringify(rows));
  assert.deepEqual(
    rows.map((r) => r.gate),
    ['ro-gate', 'oracle discovery', 'revert-oracle (CI changed-tests)', 'ui-drift'],
  );
});
