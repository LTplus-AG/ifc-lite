/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundedSpawnSync } from './bounded-process.mjs';

const WRAPPER = fileURLToPath(new URL('./bounded-process.mjs', import.meta.url));
const macOnly = process.platform === 'darwin' ? false : 'macOS only: other systems do not answer EPERM for an ended, unreaped process';
const posixOnly = process.platform === 'win32' ? 'POSIX only: Windows ends the tree with taskkill' : false;

/**
 * A runner that prints a green summary and exits with `code`, leaving one ended
 * process in its group. Nobody reaps that one: its parent has moved to a group
 * of its own and sleeps.
 */
const leavesEndedProcess = (code) => ['/usr/bin/perl', ['-e', `
  $| = 1;
  if (!fork) {
    if (!fork) { exit 0 }
    setpgrp(0, 0);
    open(STDIN, '<', '/dev/null'); open(STDOUT, '>', '/dev/null'); open(STDERR, '>', '/dev/null');
    sleep 2; exit 0;
  }
  select(undef, undef, undef, 0.4);
  print "15 passed\\n"; exit ${code};
`]];

test('a green runner that leaves an ended, unreaped process stays green (#14652)', { skip: macOnly }, async () => {
  const [bin, args] = leavesEndedProcess(0);
  // The premise: without it, this test would pass on any wrapper.
  const direct = spawn(bin, args, { detached: true, stdio: 'ignore' });
  assert.deepEqual(await once(direct, 'close'), [0, null]);
  assert.throws(() => process.kill(-direct.pid, 'SIGKILL'), { code: 'EPERM' });

  const run = boundedSpawnSync(bin, args, { encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.stderr, '');
  assert.equal(run.stdout, '15 passed\n');
  assert.equal(run.status, 0);
});

test('a runner that fails and leaves an ended, unreaped process keeps its own exit code', { skip: macOnly }, () => {
  const run = boundedSpawnSync(...leavesEndedProcess(3), { encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.stderr, '');
  assert.equal(run.status, 3);
});

test("a runner's own failure code comes through", () => {
  const run = boundedSpawnSync(process.execPath, ['-e', 'process.exit(7)'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.status, 7);
  assert.equal(run.error, undefined);
});

test('a runner that outlives its limit gives 124 and ETIMEDOUT', () => {
  const run = boundedSpawnSync(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { encoding: 'utf8', timeout: 500 });
  assert.equal(run.status, 124);
  assert.equal(run.error?.code, 'ETIMEDOUT');
});

/** Gone, or on Linux ended but not reaped: in a container the first process may never do that. */
function hasEnded(pid) {
  try { process.kill(pid, 0); } catch (error) { return error.code === 'ESRCH'; }
  try {
    // "pid (name) state ...", where the name may hold spaces and brackets.
    // @source-text-assertion-ok reads a process's state from the Linux kernel, not a source file
    return /^ [ZX]/.test(readFileSync(`/proc/${pid}/stat`, 'utf8').split(')').at(-1));
  } catch { return false; }
}

test('a process still running after a green runner is ended', { skip: posixOnly }, () => {
  const leftover = "const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' }); c.unref(); console.log(c.pid);";
  const run = boundedSpawnSync(process.execPath, ['-e', leftover], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.status, 0);
  const pid = Number(run.stdout);
  assert.ok(pid > 0);
  // Ended at once, but the system may take a moment to reap it.
  const until = Date.now() + 5_000;
  let ended = false;
  while (!ended && Date.now() < until) ended = hasEnded(pid);
  assert.ok(ended, `process ${pid} is still running`);
});

/** Runs the wrapper as if on `platform`, with a `process.kill` that always answers EPERM. */
async function withRefusedKill({ milliseconds = 30_000, platform = process.platform, runner = "console.log('up'); setTimeout(() => {}, 3000)", act = () => {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'bounded-process-'));
  try {
    const refuse = join(dir, 'refuse.cjs');
    writeFileSync(refuse, `Object.defineProperty(process, 'platform', { value: '${platform}' });\n`
      + "process.kill = () => { throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }); };\n");
    const child = spawn(process.execPath, ['--require', refuse, WRAPPER, String(milliseconds), process.execPath, '-e', runner], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdout.once('data', () => act(child));
    const [code] = await once(child, 'exit');
    return { code, stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [platform, exits, expected] of [['darwin', 0, 0], ['darwin', 3, 3], ['linux', 0, 1]]) {
  test(`EPERM from the cleanup after a runner that exits ${exits} gives ${expected} on ${platform}`, { skip: posixOnly }, async () => {
    const { code, stderr } = await withRefusedKill({ platform, runner: `process.exit(${exits})` });
    assert.equal(code, expected);
    assert.match(stderr, platform === 'darwin' ? /^$/ : /kill EPERM/);
  });
}

test('EPERM stays an error when the timeout cannot end the runner', { skip: posixOnly }, async () => {
  const { code, stderr } = await withRefusedKill({ milliseconds: 500 });
  assert.equal(code, 1);
  assert.match(stderr, /kill EPERM/);
});

test('EPERM stays an error when a signal handler cannot end the runner', { skip: posixOnly }, async () => {
  const { code, stderr } = await withRefusedKill({ act: (child) => child.kill('SIGTERM') });
  assert.equal(code, 1);
  assert.match(stderr, /kill EPERM/);
});
