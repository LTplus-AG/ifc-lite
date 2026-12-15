/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SESSION = pathToFileURL(join(import.meta.dirname, 'revert-oracle-session.mjs')).href;

/** A two-commit repository whose head changes value.txt, plus the head patch on disk. */
function fixtureRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'revert-oracle-session-'));
  const patchDir = mkdtempSync(join(tmpdir(), 'revert-oracle-session-patch-'));
  t.after(() => {
    rmSync(patchDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  });
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  git('init', '-q');
  git('config', 'user.email', 'oracle@example.invalid');
  git('config', 'user.name', 'oracle');
  writeFileSync(join(dir, 'value.txt'), 'base\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  writeFileSync(join(dir, 'value.txt'), 'head\n');
  git('commit', '-qam', 'head');
  const head = git('rev-parse', 'HEAD').trim();
  const patch = join(patchDir, 'production.patch');
  writeFileSync(patch, git('diff', '--binary', 'HEAD~1', 'HEAD'));
  return { dir, head, patch, git };
}

/** Runs `body` against an armed, reverted session in a child, since die() exits. */
function child(repo, body) {
  const script = `
    import { createOracleSession } from ${JSON.stringify(SESSION)};
    const session = createOracleSession({ root: ${JSON.stringify(repo.dir)}, json: true });
    session.installProcessHandlers();
    session.armPatch(${JSON.stringify(repo.patch)}, { head: ${JSON.stringify(repo.head)}, paths: ['value.txt'] });
    session.revert(['value.txt']);
    ${body}
  `;
  return spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: repo.dir });
}

function collect(proc) {
  return new Promise((resolve) => {
    let out = '', err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('close', (code) => resolve({ code, out, err }));
  });
}

/** The emitter pretty-prints its one record, so it starts at a line that is exactly `{`. */
const record = (out) => JSON.parse(out.slice(out.indexOf('\n{\n') + 1));

test('revert reverse-applies the patch and restore puts the head bytes back', async (t) => {
  const repo = fixtureRepo(t);
  const { createOracleSession } = await import(SESSION);
  const session = createOracleSession({ root: repo.dir, json: false });
  session.armPatch(repo.patch, { head: repo.head, paths: ['value.txt'] });
  assert.equal(session.restore('before revert'), true, 'nothing is owed before the revert lands');

  session.revert(['value.txt']);
  assert.equal(readFileSync(join(repo.dir, 'value.txt'), 'utf8'), 'base\n');

  assert.equal(session.restore('test'), true);
  assert.equal(readFileSync(join(repo.dir, 'value.txt'), 'utf8'), 'head\n');
  assert.equal(repo.git('status', '--porcelain'), '');
});

test('restore refuses to call a tree restored when it is not byte-identical', async (t) => {
  const repo = fixtureRepo(t);
  const { createOracleSession } = await import(SESSION);
  const session = createOracleSession({ root: repo.dir, json: false });
  session.armPatch(repo.patch, { head: repo.head, paths: ['value.txt'] });
  session.revert(['value.txt']);
  writeFileSync(join(repo.dir, 'stray.txt'), 'left behind by a runner\n');

  assert.equal(session.restore('test'), false);
  assert.equal(session.restore('again'), false, 'a failed restoration stays failed');
});

test('die restores the tree first and emits exactly one record with its own exit code', async (t) => {
  const repo = fixtureRepo(t);
  const r = await collect(child(repo, `session.setContext({ production: ['value.txt'] }); session.die(2, 'stop here');`));
  assert.equal(r.code, 2);
  assert.match(r.err, /ABORT: stop here/);
  assert.equal(readFileSync(join(repo.dir, 'value.txt'), 'utf8'), 'head\n');
  const rec = record(r.out);
  assert.equal(rec.verdict, 'ERROR');
  assert.equal(rec.exitCode, 2);
  assert.equal(rec.restoration, 'verified');
  assert.deepEqual(rec.production, ['value.txt']);
  assert.equal(r.out.split('\n').filter((l) => l === '{').length, 1);
});

test('die reports RESTORE-FAILED with exit 5 when the tree cannot be put back', async (t) => {
  const repo = fixtureRepo(t);
  const r = await collect(child(repo, `
    (await import('node:fs')).writeFileSync(${JSON.stringify(join(repo.dir, 'stray.txt'))}, 'x');
    session.die(2, 'stop here');`));
  assert.equal(r.code, 5);
  const rec = record(r.out);
  assert.equal(rec.verdict, 'RESTORE-FAILED');
  assert.equal(rec.channel, 'oracle');
  assert.match(rec.reason, /could not restore the working tree after: stop here/);
});

test('SIGTERM mid-run restores the tree and exits INCONCLUSIVE', async (t) => {
  const repo = fixtureRepo(t);
  const proc = child(repo, `console.log('reverted'); setInterval(() => {}, 1000);`);
  proc.stdout.once('data', () => proc.kill('SIGTERM'));
  const r = await collect(proc);
  assert.equal(r.code, 3);
  assert.equal(readFileSync(join(repo.dir, 'value.txt'), 'utf8'), 'head\n');
  assert.equal(record(r.out).verdict, 'INTERRUPTED');
});

test('finish restores a normal exit, and assertRestored then lets the verdict through', async (t) => {
  const repo = fixtureRepo(t);
  const r = await collect(child(repo, `session.finish(); session.assertRestored(); console.log('verdict allowed');`));
  assert.equal(r.code, 0);
  assert.match(r.out, /verdict allowed/);
  assert.equal(readFileSync(join(repo.dir, 'value.txt'), 'utf8'), 'head\n');
});

test('finish exits 5 with RESTORE-FAILED when the normal-exit restore fails', async (t) => {
  const repo = fixtureRepo(t);
  const r = await collect(child(repo, `
    (await import('node:fs')).writeFileSync(${JSON.stringify(join(repo.dir, 'stray.txt'))}, 'x');
    session.finish();
    console.log('unreachable');`));
  assert.equal(r.code, 5);
  assert.doesNotMatch(r.out, /unreachable/);
  assert.match(r.err, /working tree was NOT restored/);
  assert.equal(record(r.out).verdict, 'RESTORE-FAILED');
});
