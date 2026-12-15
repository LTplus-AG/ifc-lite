/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13694: the daily job lowers from ONE nightly run. Whichever run it lowers
// from, the next nightly of unchanged upload code must still pass the check.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadCeilingFile, validateCeilingFile } from './ceilings.mjs';
import { compareFamily } from './compare.mjs';
import { lowerFamily } from './lower.mjs';

const LIVE = loadCeilingFile(fileURLToPath(new URL('../../tests/perf-ratchets/browser-frames.json', import.meta.url)));
const ID = 'snowdon/streaming-load/gpu-write-kib';

// Snowdon streaming-load gpu_write_kib from qualification-frames cohorts of
// three builds with no upload change between them: runs 49377754947
// (f9da96e7ee), 49377768749 (7bc2e72e38) and 49365272830 (6ec6619fde).
const RUNS = [
  6138.9, 6146.3, 6147.0, 6147.2, 6153.1,
  6153.4, 6153.6, 6156.0, 6157.3,
  6145.5, 6146.6, 6151.2, 6153.4, 6169.5,
];

const measured = (value) => ({
  family: 'browser-frames', commit: 'a'.repeat(40), measuredAt: '2026-12-14T00:00:00Z', metrics: [{ id: ID, value }],
});

/** Lower from `low` starting well above the build, then check `value`. */
function passesAfterLoweringFrom(entry, low, value) {
  const { next, changes } = lowerFamily({ ...LIVE, entries: [{ ...entry, ceiling: 2 * low }] }, measured(low));
  assert.equal(changes.length, 1, `lowering from ${low} must fire`);
  assert.deepEqual(validateCeilingFile(next), []);
  assert.equal(next.entries[0].headroom, entry.headroom, 'lowering keeps headroom');
  return !compareFamily(next, measured(value)).failed;
}

test('#13694 lowering from any run keeps every other run inside the band', () => {
  const entry = LIVE.entries.find((e) => e.id === ID);
  for (const low of RUNS) for (const value of RUNS) {
    assert.ok(passesAfterLoweringFrom(entry, low, value), `lowered from ${low}, ${value} fails`);
  }
});

test('#13694 without headroom, lowering from the lowest run refuses the highest', () => {
  const { headroom: _dropped, ...bare } = LIVE.entries.find((e) => e.id === ID);
  assert.equal(passesAfterLoweringFrom(bare, Math.min(...RUNS), Math.max(...RUNS)), false);
});
