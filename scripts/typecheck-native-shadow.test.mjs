/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareLocations,
  diagnosticLocations,
  programKeys,
  renderSummary,
} from './typecheck-native-shadow.mjs';

test('keys a diagnostic by file and position, not by code or message', () => {
  const ts6 = diagnosticLocations(
    "apps/viewer/src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n",
  );
  const ts7 = diagnosticLocations(
    "apps/viewer/src/a.ts(3,7): error TS2741: Property 'x' is missing.\r\n",
  );
  assert.deepEqual([...ts6], ['apps/viewer/src/a.ts(3,7)']);
  assert.deepEqual(compareLocations(ts6, ts7), { onlyA: [], onlyB: [] });
});

test('ignores continuation lines and normalises Windows separators', () => {
  const keys = diagnosticLocations([
    'packages\\x\\src\\b.ts(10,1): error TS2883: The inferred type cannot be named.',
    "  Type 'A' is not assignable to type 'B'.",
    'Found 1 error.',
  ].join('\n'));
  assert.deepEqual([...keys], ['packages/x/src/b.ts(10,1)']);
});

test('a location reported by only one compiler is a difference', () => {
  const a = new Set(['a.ts(1,1)', 'b.ts(2,2)']);
  const b = new Set(['b.ts(2,2)', 'c.ts(3,3)']);
  assert.deepEqual(compareLocations(a, b), { onlyA: ['a.ts(1,1)'], onlyB: ['c.ts(3,3)'] });
});

test('a failed run without a located error cannot match a clean run', () => {
  const failed = programKeys('apps/viewer/tsconfig.json', { code: 1, output: 'error TS5102: Option baseUrl has been removed.' });
  const clean = programKeys('apps/viewer/tsconfig.json', { code: 0, output: '' });
  assert.deepEqual([...failed], ['apps/viewer/tsconfig.json: failed without a located error']);
  assert.equal(clean.size, 0);
  assert.equal(compareLocations(failed, clean).onlyA.length, 1);
});

test('summary reports both timings and lists the differing locations', () => {
  const summary = renderSummary({
    programs: 2,
    passes: [
      { name: 'TS6', ms: 74_200, keys: new Set(['a.ts(1,1)']) },
      { name: 'TS7', ms: 13_800, keys: new Set(['b.ts(2,2)']) },
    ],
    diff: { onlyA: ['a.ts(1,1)'], onlyB: ['b.ts(2,2)'] },
  });
  assert.match(summary, /\| TS6 \| 74\.2s \| 1 \|/);
  assert.match(summary, /\| TS7 \| 13\.8s \| 1 \|/);
  assert.match(summary, /1 only in TS6, 1 only in TS7/);
  assert.match(summary, /- `b\.ts\(2,2\)`/);
});

test('summary says when the compilers agree', () => {
  const summary = renderSummary({
    programs: 1,
    passes: [
      { name: 'TS6', ms: 1000, keys: new Set() },
      { name: 'TS7', ms: 500, keys: new Set() },
    ],
    diff: { onlyA: [], onlyB: [] },
  });
  assert.match(summary, /Diagnostics agree/);
});
