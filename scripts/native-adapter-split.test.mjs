/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pack, unpack, verdict } from './native-adapter-split.mjs';
import { jobLaneSteps, judge, LANES, SPLIT_JUDGE, SPLIT_LANE_JOBS } from './lib/native-adapter-split.mjs';

function scratch(context) {
  const dir = mkdtempSync(join(tmpdir(), 'na-split-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };

/** A fake native job's output: $RUNNER_TEMP references, native-compare, and m7 in the crate. */
function nativeOutputs(base) {
  const temp = join(base, 'temp');
  const root = join(base, 'root');
  put(join(temp, 'm3-native-openings.json'), '{"a":1}');
  put(join(temp, 'native-references/m5-native-clips.json'), '[1]');
  put(join(temp, 'native-compare/products.tsv'), 'model\tid\tms\n1\t2\t3\n');
  put(join(temp, 'retained-native-link-inventory.json'), '{}'); // not a reference
  put(join(root, 'rust/wasm-bindings/m7-native-reference.output.json'), '[7]');
  return { temp, root };
}

test('pack carries every reference, including the m7/m10 files in the wasm crate, and unpack restores them in place', (context) => {
  const base = scratch(context);
  const { temp, root } = nativeOutputs(base);
  const files = pack(join(base, 'pack'), temp, root);
  assert.deepEqual(Object.keys(files).sort(), ['crate/m7-native-reference.output.json', 'temp/m3-native-openings.json', 'temp/native-compare/products.tsv', 'temp/native-references/m5-native-clips.json']);
  const consumer = { temp: join(base, 'c-temp'), root: join(base, 'c-root') };
  unpack(join(base, 'pack'), consumer.temp, consumer.root);
  assert.equal(readFileSync(join(consumer.root, 'rust/wasm-bindings/m7-native-reference.output.json'), 'utf8'), '[7]');
  assert.equal(readFileSync(join(consumer.temp, 'native-references/m5-native-clips.json'), 'utf8'), '[1]');
  assert.equal(readFileSync(join(consumer.temp, 'native-compare/products.tsv'), 'utf8'), 'model\tid\tms\n1\t2\t3\n');
});

test('unpack refuses a file whose bytes changed in transport, before writing anything', (context) => {
  const base = scratch(context);
  const { temp, root } = nativeOutputs(base);
  pack(join(base, 'pack'), temp, root);
  writeFileSync(join(base, 'pack/temp/m3-native-openings.json'), '{"a":2}');
  assert.throws(() => unpack(join(base, 'pack'), join(base, 'c-temp'), join(base, 'c-root')), /does not match its pack manifest/);
  assert.throws(() => readFileSync(join(base, 'c-root/rust/wasm-bindings/m7-native-reference.output.json')), /ENOENT/);
});

test('an empty pack still has a manifest, so its upload never fails for want of files', (context) => {
  const base = scratch(context);
  assert.deepEqual(pack(join(base, 'pack'), join(base, 'nothing'), join(base, 'root')), {});
  assert.deepEqual(JSON.parse(readFileSync(join(base, 'pack/manifest.json'), 'utf8')).files, {});
});

const ok = (ids) => Object.fromEntries(ids.map((id) => [id, { outcome: 'success', conclusion: 'success' }]));

test('a lane job is green only when its status and every lane step it owns are', () => {
  const steps = ok(jobLaneSteps('na-native'));
  assert.equal(verdict('na-native', 'success', steps).ok, true);
  assert.deepEqual(verdict('na-native', 'failure', steps).problems, ['job status failure']);
  // continue-on-error makes the step's conclusion success; its outcome is what failed.
  const red = { ...steps, 'finish-join': { outcome: 'failure', conclusion: 'success' } };
  assert.deepEqual(verdict('na-native', 'success', red).problems, ['finish-join=failure']);
  const absent = { ...steps };
  delete absent['m3-native'];
  assert.deepEqual(verdict('na-native', 'success', absent).problems, ['m3-native=absent']);
  assert.throws(() => verdict('native-adapter', 'success', {}), /unknown split job/);
});

/** `toJSON(needs)` for an all-green split on one commit. */
const greenNeeds = () => Object.fromEntries(SPLIT_LANE_JOBS.map((job) => [job, {
  result: 'success', outputs: { verdict: 'success', head: 'a'.repeat(40), steps: JSON.stringify(ok(jobLaneSteps(job))) },
}]));

test('the judge passes only when every lane job succeeded, on one commit', () => {
  const j = judge(greenNeeds());
  assert.equal(j.ok, true, j.problems.join('; '));
  assert.deepEqual(j.lanes.map((l) => l.lane), LANES.map((l) => l.lane));
  assert.ok(j.lanes.some((l) => l.lane === 'FINISH_JOIN' && l.outcome === 'success'));
});

test('the judge fails a skipped job, a masked failure, a missing verdict or two commits', () => {
  const skipped = greenNeeds();
  skipped['na-viewer'] = { result: 'skipped', outputs: {} };
  assert.ok(judge(skipped).problems.includes('na-viewer: result skipped'));
  // A green job result with a failed verdict is still a failure.
  const masked = greenNeeds();
  masked['na-wasm'].outputs.verdict = 'failure';
  assert.ok(judge(masked).problems.includes('na-wasm: verdict failure'));
  const noVerdict = greenNeeds();
  delete noVerdict['na-browser'].outputs.verdict;
  assert.ok(judge(noVerdict).problems.includes('na-browser: verdict absent'));
  const twoCommits = greenNeeds();
  twoCommits['na-native'].outputs.head = 'b'.repeat(40);
  assert.ok(judge(twoCommits).problems.some((p) => p.startsWith('lane jobs ran different commits')));
  const missing = greenNeeds();
  delete missing['na-cli-parity'];
  assert.ok(judge(missing).problems.includes('na-cli-parity: not in needs'));
  // A lane split over two jobs is red when either half is.
  const half = greenNeeds();
  half['na-cli-parity'].outputs.steps = JSON.stringify({ ...ok(jobLaneSteps('na-cli-parity')), 'cli-parity': { outcome: 'failure' } });
  assert.ok(judge(half).problems.includes('CLI_RETAINED=failure'));
  // na-cli-parity stages its own engine: a failed or absent stage is red, never a pass.
  const stageFailed = greenNeeds();
  stageFailed['na-cli-parity'].outputs.steps = JSON.stringify({ ...ok(jobLaneSteps('na-cli-parity')), 'cli-stage': { outcome: 'failure' } });
  assert.ok(judge(stageFailed).problems.includes('CLI_RETAINED=failure'));
  const stageAbsent = greenNeeds();
  const { 'cli-stage': _stage, ...rest } = ok(jobLaneSteps('na-cli-parity'));
  stageAbsent['na-cli-parity'].outputs.steps = JSON.stringify(rest);
  assert.ok(judge(stageAbsent).problems.includes('CLI_RETAINED=absent'));
});

const EIGHTEEN = [
  'HALFSPACE_GENERATED', 'HALFSPACE_FETCH', 'M3_NATIVE', 'M3_BROWSER', 'NATIVE_COMPARE', 'NATIVE_CTEST', 'NATIVE_CONSUMERS',
  'WASM_CTEST', 'BROWSER_WORKERS', 'BROWSER_RUNTIME', 'BROWSER_API', 'GENERATED_TYPES', 'PACKAGE_BOUNDARY', 'RETAINED_CLIPPY',
  'CLI_RETAINED', 'VIEWER_RETAINED', 'OPEN_TESSELLATION', 'FINISH_JOIN',
];

test('the judge is native-adapter and the eighteen lanes are exactly the ones the lane jobs run', () => {
  assert.equal(SPLIT_JUDGE, 'native-adapter');
  assert.deepEqual(LANES.map((l) => l.lane), EIGHTEEN);
  for (const job of SPLIT_LANE_JOBS) assert.ok(jobLaneSteps(job).length > 0, job);
  for (const lane of LANES) for (const [job] of lane.split) assert.ok(SPLIT_LANE_JOBS.includes(job), `${lane.lane}: ${job}`);
});

