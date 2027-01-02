/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { summarize } from './load-scoreboard-report.mjs';
import { aaNoiseFloor, ownNoiseFloor, verdictFor } from './load-scoreboard-stats.mjs';

// #13918: the two complete rounds tie. Independent medians used to report a 50% win.
const unpaired = [...Array(3).fill([100, null]), ...Array(3).fill([null, 50])];
const ties = [[100, 100], [50, 50], ...unpaired];

test('a report cannot combine successes from different rounds to clear the sample minimum', () => {
  const plan = { fixtures: [{ name: 'model' }], lanes: ['native-cold'] };
  const rows = ties.flatMap((pair, round) => pair.map((interactiveMs, i) => ({
    fixture: 'model', lane: 'native-cold', side: i ? 'branch' : 'base', round,
    ok: interactiveMs !== null, interactiveMs, fingerprint: 'same',
  })));
  const { fixtures } = summarize(plan, rows, { floors: { model: { 'native-cold': { interactiveMs: 0.01 } } } });
  const { primary, sides } = fixtures[0].lanes['native-cold'];
  assert.equal(primary.pass, false);
  assert.match(primary.verdict, /^inconclusive/);
  assert.deepEqual(primary.samples, { base: 2, branch: 2 });
  assert.deepEqual(primary.failures, { base: 3, branch: 3 });
  assert.equal(primary.gain, 0);
  assert.equal(sides.base.ok, 5);
  assert.equal(sides.branch.ok, 5);
});

test('unmatched measurements cannot shift the A/A floor or the spread of paired observations', () => {
  const complete = [[100, 100], [50, 50]];
  assert.equal(ownNoiseFloor(ties), ownNoiseFloor(complete));
  assert.equal(aaNoiseFloor(ties), aaNoiseFloor(complete));
  assert.equal(aaNoiseFloor(unpaired), null);
});

test('five complete rounds still resolve a gain, including when other rounds lack this metric', () => {
  const paired = Array(5).fill([100, 80]);
  const extra = [...Array(6).fill([1, NaN]), ...Array(6).fill([Infinity, 500])];
  const result = verdictFor([...paired, ...extra]);
  assert.equal(result.pass, true);
  assert.deepEqual(result, verdictFor(paired));
});

test('failures and host pressure still take precedence over paired timings', () => {
  const failed = verdictFor(ties, { failures: { base: 3, branch: 4 } });
  assert.equal(failed.regression, true);
  assert.equal(failed.verdict, 'regression: more failed loads');
  const busy = verdictFor(Array(5).fill([100, 80]), { underLoad: { base: 0, branch: 1 } });
  assert.equal(busy.pass, false);
  assert.match(busy.verdict, /under host load/);
});

for (const [lane, key] of [['browser-cold', 'frameMs'], ['browser-warm', 'metadataFrameMs']]) {
  test(`an unverifiable ${key} calibration cannot authorize a later gain`, () => {
    const plan = { fixtures: [{ name: 'model' }], lanes: [lane], reopenVerdictMark: 'metadata' };
    const rows = (pairs) => pairs.flatMap((pair, round) => pair.map((value, i) => ({
      fixture: 'model', lane, side: i ? 'branch' : 'base', round, ok: true, fingerprint: 'same',
      interactiveMs: 90, frameMs: 200, [key]: value,
    })));
    const complete = Array(5).fill([100, 100]);
    const aa = (pairs) => summarize({ ...plan, kind: 'aa' }, rows(pairs));
    const compare = ({ floors }) => summarize(plan, rows(Array(5).fill([100, 95])), { floors })
      .fixtures[0].lanes[lane].primary;
    const incomplete = aa([...complete, ...Array(3).fill([200, null])]);
    assert.match(incomplete.fixtures[0].lanes[lane].primary.verdict, /unverifiable/);
    assert.equal(incomplete.floors.model[lane][key], null);
    assert.equal(incomplete.floors.model[lane].interactiveMs, 0);
    assert.equal(compare(incomplete).pass, false);
    assert.match(compare(incomplete).verdict, /no A\/A floor/);
    assert.equal(compare(aa(complete)).pass, true);
  });
}
