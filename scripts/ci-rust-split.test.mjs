/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Rust tests run in two test.yml jobs. Pinned here: every test runs in
 * exactly one of them, also in a package or test file added later, and the
 * required check goes red when either job fails, is cancelled or is skipped
 * although its tests are due.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { jobs } = parse(readFileSync(join(ROOT, '.github/workflows/test.yml'), 'utf8'));
const HALVES = ['rust-tests', 'rust-tests-files'];
const testStep = (job) => jobs[job].steps.find((s) => s.id === 'rust_tests');
const command = (job) => testStep(job).run.split('\n').find((line) => line.startsWith('cargo nextest run ')); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML; there is no runtime to drive instead
const range = /--test '\[([^!\]]+)\]\*'/.exec(command('rust-tests'))?.[1]; // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML; there is no runtime to drive instead

test('the two commands differ only in what they select, and the file patterns are complements', () => {
  assert.ok(range, `rust-tests must select its files by first letter: ${command('rust-tests')}`);
  // `--workspace` without `--exclude` or `-p`: a new package is in both
  // selections, and crate features stay those of one undivided run.
  assert.equal(command('rust-tests'), `cargo nextest run --workspace --lib --bins --examples --test '[${range}]*' --profile ci -E 'not kind(example)'`);
  assert.equal(command('rust-tests-files'), `cargo nextest run --workspace --test '[!${range}]*' --profile ci`);
  assert.deepEqual(testStep('rust-tests-files').env, testStep('rust-tests').env, 'both halves build and run with one profile');
});

test('every integration test file of every workspace package is in exactly one half', () => {
  // @source-text-assertion-ok reads the workspace's package list, asserts nothing on the text
  const members = [...readFileSync(join(ROOT, 'Cargo.toml'), 'utf8').match(/^members\s*=\s*\[([^\]]*)\]/m)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const names = members.flatMap((member) => {
    assert.ok(existsSync(join(ROOT, member, 'Cargo.toml')), `${member} is a plain path, not a pattern this test cannot follow`);
    const dir = join(ROOT, member, 'tests');
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (e.isFile() && extname(e.name) === '.rs') return [basename(e.name, '.rs')];
      return e.isDirectory() && existsSync(join(dir, e.name, 'main.rs')) ? [e.name] : [];
    });
  });
  const first = new RegExp(`^[${range}]`);
  const second = new RegExp(`^[^${range}]`);
  const counts = [0, 0];
  for (const name of names) {
    const inFirst = first.test(name); // @source-text-assertion-ok a file name against the job's own pattern, no source text
    const inSecond = second.test(name); // @source-text-assertion-ok a file name against the job's own pattern, no source text
    assert.notEqual(inFirst, inSecond, `${name} must run in exactly one half`);
    counts[inFirst ? 0 : 1] += 1;
  }
  assert.ok(counts[0] > 50 && counts[1] > 50, `both halves must have work: ${counts}`);
});

/** Run the required check's own script with the given job results and `changes` outputs. */
function judge(results = {}, outputs = {}) {
  const changes = { rust: 'true', lane: 'full', replay: '', ...outputs };
  const script = jobs.test.steps.find((s) => s.name === 'Gate on dependencies').run
    .replace(/\$\{\{ needs\.([\w-]+)\.result \}\}/g, (_, job) => results[job] ?? 'success')
    .replace(/\$\{\{ needs\.changes\.outputs\.(\w+) \}\}/g, (_, key) => changes[key] ?? '')
    .replace(/\$\{\{ needs\.native-adapter-reuse\.outputs\.\w+ \}\}/g, '');
  assert.doesNotMatch(script, /\$\{\{/, 'every expression must be filled in');
  return spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8' }).status;
}

test('the required check waits for both halves and is red unless both ran green', () => {
  const needed = new Set(jobs.test.needs);
  for (const job of HALVES) assert.ok(needed.has(job), `the required check must need ${job}`);
  assert.equal(judge(), 0, 'both green');
  for (const job of HALVES) {
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      assert.equal(judge({ [job]: result }), 1, `${job}: ${result || 'no result'}`);
    }
  }
});

test('the required check accepts a half that is not due, and nothing else', () => {
  const skipped = { 'rust-tests': 'skipped', 'rust-tests-files': 'skipped' };
  assert.equal(judge(skipped, { rust: 'false' }), 0, 'no Rust change');
  assert.equal(judge(skipped, { replay: 'true' }), 0, 'this exact code was already tested');
  assert.equal(judge({ 'rust-tests-files': 'skipped' }, { lane: 'fast' }), 0, 'fast PR lane');
  assert.equal(judge(skipped, { lane: 'fast' }), 1, 'the fast lane still needs the first half');
  assert.equal(judge(skipped, { lane: '' }), 1, 'an unreadable lane counts as full');
});
