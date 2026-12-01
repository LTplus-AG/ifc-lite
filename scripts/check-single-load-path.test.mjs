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
    const c = new parserModule.IfcParser();
    await worker.parseColumnar(buffer);
    await parseModel(buffer); await parseAuto(buffer);
    await parseIfcx(buffer); await parseFederatedIfcx(buffers);
    await parseIfcxViewerModel(buffer);
    await ingest.parseIfcxViewerModel(buffer);
    await ifcx.parseIfcx(buffer);
    await deps.parseIfcx(buffer);
  `), ['.parseColumnar(', '.parseIfcx(', '.parseIfcx(', '.parseIfcxViewerModel(', 'new ColumnarParser(', 'new IfcParser(',
    'new IfcParser(', 'parseAuto(', 'parseFederatedIfcx(', 'parseIfcx(', 'parseIfcxViewerModel(', 'parseModel(']);
});

test('#12216 comments, strings and type references do not count', () => {
  assert.deepEqual(calls(`
    // new IfcParser().parseColumnar(buffer)
    const s = 'parseIfcx(buffer)';
    type P = typeof parseFederatedIfcx;
    import { IfcParser } from '@ifc-lite/parser';
  `), []);
});

test('#12216 tsx files parse, and a method hit carries the line of the method name', () => {
  const hits = lib().scanParserEntryCalls('apps/viewer/src/x.tsx', 'const v = <div />;\nconst s = new IfcParser();\nawait worker\n  .ready()\n  .parseColumnar(b);');
  assert.deepEqual(hits, [{ line: 2, call: 'new IfcParser(' }, { line: 5, call: '.parseColumnar(' }]);
});

test('#12216 only viewer production files are gated', () => {
  const { isViewerProductionFile } = lib();
  for (const path of ['apps/viewer/src/lib/a.ts', 'apps/viewer/src/components/B.tsx', 'apps/viewer/src/workers/c.worker.ts', 'apps/viewer/src/lib/testing.ts', 'apps/viewer/src/lib/d.mjs']) {
    assert.equal(isViewerProductionFile(path), true, path);
  }
  for (const path of ['apps/viewer/src/lib/a.test.ts', 'apps/viewer/src/B.spec.tsx', 'apps/viewer/src/x.d.ts', 'apps/viewer/src/lib/d.d.mts', 'apps/viewer/src/lib/e.test.mjs',
    'apps/viewer/src/test/fixture.ts', 'apps/viewer/src/lib/__fixtures__/m.ts', 'apps/viewer/src/i18n/__tests__/helper.ts',
    'apps/viewer/src/lib/a.test-support.ts', 'apps/viewer/src/lib/a.fixture.ts', 'apps/viewer/src/test/a.harness.tsx',
    'apps/viewer/src/styles.css']) {
    assert.equal(isViewerProductionFile(path), false, path);
  }
});

test('#12216 calls must equal the reviewed count: a new file or an extra call fails, a lower count is stale', () => {
  const { judgeSingleLoadPath, parseReviewedList } = lib();
  const call = (line) => ({ line, call: 'new IfcParser(' });
  const hits = new Map([
    ['apps/viewer/src/hooks/useIfcLoader.ts', [call(10)]],
    ['apps/viewer/src/hooks/useIfcFederation.ts', [call(4), call(9)]],
    ['apps/viewer/src/lib/new-pipeline.ts', [call(3)]],
    ['apps/viewer/src/lib/shrunk.ts', [call(1)]],
  ]);
  const reviewed = parseReviewedList(`# header
1 apps/viewer/src/hooks/useIfcLoader.ts  # loadFile itself
1 apps/viewer/src/hooks/useIfcFederation.ts  # known second pipeline
2 apps/viewer/src/lib/shrunk.ts  # export re-parse
1 apps/viewer/src/lib/gone.ts  # was an export re-parse
`);
  assert.deepEqual(judgeSingleLoadPath(hits, reviewed), {
    unreviewed: [
      'apps/viewer/src/hooks/useIfcFederation.ts: 2 call(s), 1 reviewed (4: new IfcParser(, 9: new IfcParser()',
      'apps/viewer/src/lib/new-pipeline.ts: 1 call(s), 0 reviewed (3: new IfcParser()',
    ],
    stale: ['apps/viewer/src/lib/gone.ts: 0 call(s), row says 1', 'apps/viewer/src/lib/shrunk.ts: 1 call(s), row says 2'],
  });
});

test('#12216 a reviewed row needs a count and a reason, and may appear once', () => {
  const { parseReviewedList } = lib();
  assert.throws(() => parseReviewedList('apps/viewer/src/lib/a.ts  # reason\n'), /expected "<count> <path>  # <reason>"/);
  assert.throws(() => parseReviewedList('1 apps/viewer/src/lib/a.ts\n'), /expected/);
  assert.throws(() => parseReviewedList('1 apps/viewer/src/lib/a.ts  #\n'), /expected/);
  assert.throws(() => parseReviewedList('0 apps/viewer/src/lib/a.ts  # none\n'), /expected/);
  assert.throws(() => parseReviewedList('1 a.ts  # one\n2 a.ts  # two\n'), /duplicate row a\.ts/);
});
