/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareLocations,
  diagnosticLocations,
  programKeys,
  renderSummary,
  ts7Executable,
} from './typecheck-native-shadow.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('keys a diagnostic by file and position only, skipping continuation lines', () => {
  const ts6 = diagnosticLocations([
    "packages\\x\\src\\a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
    "  Type 'A' is not assignable to type 'B'.",
    'Found 1 error.',
  ].join('\n'));
  const ts7 = diagnosticLocations("packages/x/src/a.ts(3,7): error TS2741: Property 'x' is missing.\r\n");
  assert.deepEqual([...ts6], ['packages/x/src/a.ts(3,7)']);
  assert.deepEqual(compareLocations(ts6, ts7), { onlyA: [], onlyB: [], agree: true });
});

test('a location reported by only one compiler is a difference', () => {
  const a = new Set(['a.ts(1,1)', 'b.ts(2,2)']);
  const b = new Set(['b.ts(2,2)', 'c.ts(3,3)']);
  assert.deepEqual(compareLocations(a, b), { onlyA: ['a.ts(1,1)'], onlyB: ['c.ts(3,3)'], agree: false });
});

test('a crash is always a difference, even when both compilers crash', () => {
  const crash = { code: 134, output: 'FATAL ERROR: Reached heap limit' };
  const ts6 = programKeys('apps/viewer/tsconfig.json', 'TS6', crash);
  const ts7 = programKeys('apps/viewer/tsconfig.json', 'TS7', crash);
  assert.deepEqual([...ts6], ['apps/viewer/tsconfig.json: TS6 exited 134 without reporting an error']);
  assert.equal(compareLocations(ts6, ts7).agree, false);
  assert.equal(programKeys('apps/viewer/tsconfig.json', 'TS6', { code: 0, output: '' }).size, 0);
});

test('an error without a location is keyed per program next to located ones', () => {
  const keys = programKeys('packages/x/tsconfig.tests.json', 'TS7', {
    code: 1,
    output: "error TS2318: Cannot find global type 'Disposable'.\npackages/x/src/a.ts(1,1): error TS2322: x\n",
  });
  assert.deepEqual([...keys].sort(), [
    'packages/x/tsconfig.tests.json: error without a location',
    'packages/x/tsconfig.tests.json: packages/x/src/a.ts(1,1)',
  ]);
});

test('the same location in two programs is compared per program, not merged', () => {
  // viewer-embed's program includes ../viewer/src, so one file is checked twice.
  const error = { code: 1, output: 'apps/viewer/src/x.ts(3,7): error TS2322: x\n' };
  const clean = { code: 0, output: '' };
  const pass = (results) => new Set(results.flatMap(([program, result]) => [...programKeys(program, 'TSx', result)]));
  const ts6 = pass([['apps/viewer/tsconfig.json', error], ['apps/viewer-embed/tsconfig.json', error]]);
  const ts7 = pass([['apps/viewer/tsconfig.json', error], ['apps/viewer-embed/tsconfig.json', clean]]);
  assert.deepEqual(compareLocations(ts6, ts7), {
    onlyA: ['apps/viewer-embed/tsconfig.json: apps/viewer/src/x.ts(3,7)'], onlyB: [], agree: false,
  });
});

test('summary reports both timings and lists the differing locations', () => {
  const summary = renderSummary({
    programs: 2,
    passes: [
      { name: 'TS6', ms: 74_200, keys: new Set(['a.ts(1,1)']) },
      { name: 'TS7', ms: 13_800, keys: new Set(['b.ts(2,2)']) },
    ],
    diff: { onlyA: ['a.ts(1,1)'], onlyB: ['b.ts(2,2)'], agree: false },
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
    diff: { onlyA: [], onlyB: [], agree: true },
  });
  assert.match(summary, /Diagnostics agree/);
});

test('root tsc stays TypeScript 6 and TS7 runs from its native executable', () => {
  // Without the patch, TS7 (also named `typescript`) wins root `.bin/tsc`.
  const ts7 = JSON.parse(readFileSync(path.join(ROOT, 'node_modules/typescript-7/package.json'), 'utf8'));
  assert.equal(ts7.bin, undefined, 'patches/typescript@7.0.2.patch must drop the TS7 bin entry');
  assert.doesNotMatch(readFileSync(path.join(ROOT, 'node_modules/.bin/tsc'), 'utf8'), /typescript-7/);
  assert.match(execFileSync(ts7Executable(), ['--version'], { encoding: 'utf8' }), /^Version 7\./);
});

test('TS7 typechecks drawing-2d OutlineDepthIndex without TS7022 on grid bucket lookup', () => {
  // Runs TS7 directly against the production source with a minimal MeshData stub
  // so it works in dist-free node-tests lanes as well as full builds.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ts7-outline-depth-'));
  try {
    writeFileSync(
      path.join(dir, 'geometry.d.ts'),
      'export interface MeshData { positions: Float32Array; indices: Uint32Array; origin?: [number, number, number]; }\n',
    );
    writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          skipLibCheck: true,
          paths: { '@ifc-lite/geometry': ['./geometry.d.ts'] },
        },
        files: [path.join(ROOT, 'packages/drawing-2d/src/outline-depth.ts')],
      }),
    );
    const out = execFileSync(ts7Executable(), ['--noEmit', '--pretty', 'false', '-p', path.join(dir, 'tsconfig.json')], {
      encoding: 'utf8',
    });
    assert.equal(out.trim(), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
