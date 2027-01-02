// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../v1/benchmark.mjs', import.meta.url));
const dir = mkdtempSync(fileURLToPath(new URL('./.contract-', import.meta.url)));
after(() => rmSync(dir, { recursive: true, force: true }));

function run(command, path, status) {
  const child = spawnSync(process.execPath, [cli, command, path], {
    encoding: 'utf8', timeout: 5000,
  });
  if (child.error) throw child.error;
  assert.equal(child.status, status, child.stderr + child.stdout);
  return child;
}

run('generate', dir, 0);
const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8'));
rmSync(join(dir, 'expected.json'));
const file = join(dir, 'results.json');

function score(result, status) {
  writeFileSync(file, JSON.stringify(result));
  return JSON.parse(run('score', file, status).stdout);
}

test('row and key order are immaterial', () => {
  const result = structuredClone(expected);
  result.cases.base.reverse();
  assert.deepEqual(score({ cases: result.cases, version: 1 }, 0),
    { passed: true, matched: 9, total: 9, errors: [] });
});

for (const [label, mutate, matched] of [
  ['string version', r => { r.version = '1'; }, 0],
  ['extra metadata', r => { r.reader = 'demo'; }, 0],
  ['missing case', r => { delete r.cases.base; }, 0],
  ['extra case', r => { r.cases.other = []; }, 0],
  ['non-array case', r => { r.cases.base = null; }, 6],
  ['missing row', r => r.cases.base.pop(), 8],
  ['duplicate replaces another occurrence', r => { r.cases.base[1] = r.cases.base[0]; }, 7],
  ['duplicate ID with different fields', r => {
    r.cases.base[1].GlobalId = r.cases.base[0].GlobalId;
  }, 7],
  ['extra unrelated row despite full points', r => {
    r.cases.base.push({ ...r.cases.base[0], GlobalId: '9'.padStart(22, '0') });
  }, 9],
  ['extra field', r => { r.cases.base[0].id = 21; }, 8],
  ['missing zero', r => { delete r.cases.base[1].Factor; }, 8],
  ['string Factor', r => { r.cases.base[1].Factor = '0'; }, 8],
  ['numeric Mark', r => { r.cases.base[2].Mark = 7; }, 8],
  ['STEP reference as storey', r => { r.cases.renumbered[0].storey = '#11'; }, 8],
  ['stale containment and properties', r => { r.cases.reassigned = r.cases.base; }, 6],
]) {
  test(label, () => {
    const result = structuredClone(expected);
    mutate(result);
    const report = score(result, 1);
    assert.equal(report.passed, false);
    assert.equal(report.total, 9);
    assert.equal(report.matched, matched);
    assert.ok(Array.isArray(report.errors) && report.errors.length > 0);
  });
}

test('stdout mixed with diagnostics is invalid JSON', () => {
  writeFileSync(file, 'loaded\n' + JSON.stringify(expected));
  const child = run('score', file, 1);
  assert.equal(child.stdout, '');
  assert.match(child.stderr, /SyntaxError/);
});
