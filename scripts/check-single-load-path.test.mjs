/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
// The changed-test oracle removes newly added production files. Keep this test
// loadable in that state so a missing detector fails an assertion, not import.
const detector = await import('./lib/single-load-path.mjs').catch(() => null);
const lib = () => {
  assert.ok(detector, 'single-load-path detector must be available');
  return detector;
};
const calls = (source, path = 'apps/viewer/src/lib/example.ts') =>
  lib().scanParserEntryCalls(path, source).map((hit) => hit.call).sort();

test('#12216 every parser entry point is detected, by constructor, function and method', () => {
  assert.deepEqual(calls(`
    const a = new IfcParser();
    const b = new ColumnarParser(x);
    await worker.parseColumnar(buffer);
    await parseModel(buffer); await parseAuto(buffer);
    await parseIfcx(buffer); await parseFederatedIfcx(buffers);
    await parseIfcxViewerModel(buffer);
    await ingest.parseIfcxViewerModel(buffer);
  `), ['.parseColumnar(', '.parseIfcxViewerModel(', 'new ColumnarParser(', 'new IfcParser(',
    'parseAuto(', 'parseFederatedIfcx(', 'parseIfcx(', 'parseIfcxViewerModel(', 'parseModel(']);
});

test('#12216 comments, strings, type references and the injected collab dep do not count', () => {
  assert.deepEqual(calls(`
    // new IfcParser().parseColumnar(buffer)
    const s = 'parseIfcx(buffer)';
    type P = typeof parseFederatedIfcx;
    import { IfcParser } from '@ifc-lite/parser';
    const payload = await deps.parseIfcx(buffer);
  `), []);
});

test('#12216 tsx files parse, and the hit carries its line', () => {
  const hits = lib().scanParserEntryCalls('apps/viewer/src/x.tsx', 'const v = <div />;\nconst s = new IfcParser();');
  assert.deepEqual(hits, [{ line: 2, call: 'new IfcParser(' }]);
});

test('#12216 only viewer production files are gated', () => {
  const { isViewerProductionFile } = lib();
  for (const path of ['apps/viewer/src/lib/a.ts', 'apps/viewer/src/components/B.tsx', 'apps/viewer/src/workers/c.worker.ts', 'apps/viewer/src/lib/testing.ts']) {
    assert.equal(isViewerProductionFile(path), true, path);
  }
  for (const path of ['apps/viewer/src/lib/a.test.ts', 'apps/viewer/src/B.spec.tsx', 'apps/viewer/src/x.d.ts',
    'apps/viewer/src/test/fixture.ts', 'apps/viewer/src/lib/__fixtures__/m.ts', 'apps/viewer/src/lib/a.test-support.ts',
    'apps/viewer/src/lib/a.fixture.ts', 'apps/viewer/src/test/a.harness.tsx', 'apps/viewer/src/styles.css']) {
    assert.equal(isViewerProductionFile(path), false, path);
  }
});

test('#12216 an unreviewed file fails with its call sites; a reviewed one passes', () => {
  const { judgeSingleLoadPath, parseReviewedList } = lib();
  const hits = new Map([
    ['apps/viewer/src/hooks/useIfcLoader.ts', [{ line: 10, call: 'new IfcParser(' }]],
    ['apps/viewer/src/lib/new-pipeline.ts', [{ line: 3, call: 'parseIfcx(' }]],
  ]);
  const reviewed = parseReviewedList('# header\napps/viewer/src/hooks/useIfcLoader.ts  # loadFile itself\n');
  assert.deepEqual(judgeSingleLoadPath(hits, reviewed), {
    unreviewed: ['apps/viewer/src/lib/new-pipeline.ts:3: parseIfcx('],
    stale: [],
  });
});

test('#12216 a reviewed row whose file no longer parses is stale', () => {
  const { judgeSingleLoadPath, parseReviewedList } = lib();
  const reviewed = parseReviewedList('apps/viewer/src/lib/gone.ts  # was an export re-parse\n');
  assert.deepEqual(judgeSingleLoadPath(new Map(), reviewed), { unreviewed: [], stale: ['apps/viewer/src/lib/gone.ts'] });
});

test('#12216 a reviewed row needs a reason and may appear once', () => {
  const { parseReviewedList } = lib();
  assert.throws(() => parseReviewedList('apps/viewer/src/lib/a.ts\n'), /expected "<path>  # <reason>"/);
  assert.throws(() => parseReviewedList('apps/viewer/src/lib/a.ts  #\n'), /expected/);
  assert.throws(() => parseReviewedList('a.ts  # one\na.ts  # two\n'), /duplicate row a\.ts/);
});
