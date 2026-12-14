/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit tests for scripts/lib/collab-room-region-scan.mjs, the region scan
 * behind check-collab-room-model-target.mjs. The guard's own harness runs it
 * end to end against mutated copies of the real slices; these pin the scan's
 * edge cases on small inputs.
 *
 * Run: node --test scripts/lib/collab-room-region-scan.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { load, region, bannedHitsFor, assertRegion } from './collab-room-region-scan.mjs';

/** Load `source` through `load`, from a temp root, as `src/slice.ts`. */
function loaded(source) {
  const root = mkdtempSync(join(tmpdir(), 'collab-region-scan-'));
  try {
    const abs = join(root, 'src/slice.ts');
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, source);
    return load(root, 'src/slice.ts');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function collector() {
  const failures = [];
  return { failures, fail: (lines) => failures.push(lines) };
}

test('load blanks comments and string contents but keeps offsets and line numbers', () => {
  const file = loaded("const a = 'x.activeModelId'; // get().activeModelId\nconst b = 1;\n");
  assert.equal(file.clean.length, file.raw.length);
  assert.ok(!file.clean.includes('activeModelId'));
  assert.equal(file.lineOf(file.raw.indexOf('const b')), 2);
});

test('load blanks template quasi text but keeps a template interpolation as code', () => {
  // eslint-disable-next-line no-template-curly-in-string -- a real template literal in the source under test
  const file = loaded('const m = `see roomStoreFor(get(), modelId) ${get().activeModelId}`;\n');
  assert.ok(!file.clean.includes('roomStoreFor'));
  assert.ok(file.clean.includes('get().activeModelId'));
});

test('region delimits the brace-balanced body after its marker', () => {
  const file = loaded('const x = 1;\nfunction apply(m) {\n  if (m) { go(m); }\n}\nafter();\n');
  const { failures, fail } = collector();
  const reg = region(file, 'function apply(', 'apply', fail);
  assert.deepEqual(failures, []);
  assert.equal(reg.first, 2);
  assert.equal(reg.last, 4);
  assert.ok(reg.text.endsWith('}'));
  assert.ok(!reg.text.includes('after()'));
});

test('a missing marker records a failure and returns null', () => {
  const { failures, fail } = collector();
  assert.equal(region(loaded('function other() {}\n'), 'function apply(', 'apply', fail), null);
  assert.match(failures[0][0], /apply: could not find `function apply\(` in src\/slice\.ts/);
});

test('a marker with no `{` after it records a failure and returns null', () => {
  // A missing `{` used to send the brace scan back to offset 0 and return an
  // empty region, which only a required-call check caught, with a backwards
  // line range (#13376 review).
  const { failures, fail } = collector();
  assert.equal(region(loaded('const x = { a: 1 };\nfunction apply(\n'), 'function apply(', 'apply', fail), null);
  assert.match(failures[0][0], /apply: no `\{` after `function apply\(` in src\/slice\.ts/);
});

test('unbalanced braces record a failure and return null', () => {
  const { failures, fail } = collector();
  assert.equal(region(loaded('function apply() {\n  if (x) {\n'), 'function apply(', 'apply', fail), null);
  assert.match(failures[0][0], /apply: unbalanced braces/);
});

test('exceptOn excuses only the named receiver, matched as a whole identifier', () => {
  const file = loaded('function apply() {\n  use(payload.geometryResult);\n  use(oldpayload.geometryResult);\n  use(get().geometryResult);\n}\n');
  const reg = region(file, 'function apply(', 'apply', () => assert.fail('region should be found'));
  const hits = bannedHitsFor(reg, { needle: '.geometryResult', exceptOn: ['payload'] });
  assert.equal(hits.length, 2);
  assert.match(hits[0], /^src\/slice\.ts:3: ….*oldpayload\.geometryResult…$/);
  assert.match(hits[1], /^src\/slice\.ts:4: ….*get\(\)\.geometryResult…$/);
});

test('assertRegion fails on a banned shape and, separately, on a missing required call', () => {
  const file = loaded('function apply(modelId) {\n  const s = get();\n  return s.activeModelId;\n}\n');
  const reg = region(file, 'function apply(', 'apply', () => assert.fail('region should be found'));
  const banned = collector();
  assertRegion(reg, { banned: ['.activeModelId'], required: [], consequence: 'why' }, banned.fail);
  assert.equal(banned.failures.length, 1);
  assert.match(banned.failures[0][0], /apply resolves the room's model as the ACTIVE model/);
  assert.equal(banned.failures[0].at(-1), 'why');

  const missing = collector();
  assertRegion(reg, { banned: [], required: ['roomStoreFor(get(), modelId)'], consequence: 'why' }, missing.fail);
  assert.match(missing.failures[0][0], /apply: no `roomStoreFor\(get\(\), modelId\)` in src\/slice\.ts:1-4/);
});

test('assertRegion on a region that was not found records nothing more', () => {
  const { failures, fail } = collector();
  assertRegion(null, { banned: ['.activeModelId'], required: ['x('], consequence: 'why' }, fail);
  assert.deepEqual(failures, []);
});
