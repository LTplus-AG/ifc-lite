/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TIMINGS_S, SHARD_COUNT, packShards, selectedFiles } from './ci-e2e-shards.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CAP_S = 13 * 60;
/**
 * A busy queue runner ran the suite ~30% slower than TIMINGS_S (b-0747 shard 8:
 * 729 s of tests where the table says 557 s), and the test step spent ~55 s
 * outside the tests (783 s step). The plan must fit the cap under both; the
 * eight-shard plan (556 s) fails this, so the next drift fails here and not
 * in the merge queue.
 */
const SLOWDOWN = 1.3;
const STEP_OVERHEAD_S = 60;

/**
 * Rounded median seconds per file, from the same runs as TIMINGS_S (see there).
 * Scoring the current shard plan against these values catches stale-timing
 * regressions that still look balanced under outdated TIMINGS_S weights.
 */
const MEASURED_REFERENCE_S = Object.freeze({
  'tests/e2e/document-text.e2e.spec.ts': 337,
  'tests/e2e/panel-close-in-reach.e2e.spec.ts': 317,
  'tests/e2e/viewport-hud.e2e.spec.ts': 299,
  'tests/e2e/cold-load-scene-snapshot.e2e.spec.ts': 287,
  'tests/e2e/validation-colors.e2e.spec.ts': 242,
  'tests/e2e/ortho-depth-nudge.e2e.spec.ts': 227,
  'tests/e2e/command-palette-access.e2e.spec.ts': 216,
  'tests/e2e/viewer-smoke.e2e.spec.ts': 182,
  'tests/e2e/compare-impact-6921.e2e.spec.ts': 132,
  'tests/e2e/rhino-import.e2e.spec.ts': 114,
  'tests/e2e/camera-orbit-zoom.e2e.spec.ts': 113,
  'tests/e2e/ribbon-band-overflow.e2e.spec.ts': 112,
  'tests/e2e/saved-clash-reports-6947.e2e.spec.ts': 95,
  'tests/e2e/opfs-instant-reopen.e2e.spec.ts': 88,
  'tests/e2e/assistant-check-authoring.e2e.spec.ts': 87,
  'tests/e2e/semantic-assist.e2e.spec.ts': 87,
  'tests/e2e/ortho-axis-views-9501.e2e.spec.ts': 71,
  'tests/e2e/entity-context-menu.e2e.spec.ts': 68,
  'tests/e2e/landxml-units-smoke.e2e.spec.ts': 68,
  'tests/e2e/model-reposition.e2e.spec.ts': 65,
  'tests/e2e/command-palette-ux.e2e.spec.ts': 60,
  'tests/e2e/flow-ai-review.e2e.spec.ts': 56,
  'tests/e2e/assistant-report-claims.e2e.spec.ts': 55,
  'tests/e2e/semantic-linked-records.e2e.spec.ts': 54,
  'tests/e2e/flow-assistant-context.e2e.spec.ts': 51,
  'tests/e2e/lists-value-rules.e2e.spec.ts': 50,
  'tests/e2e/assistant-context.e2e.spec.ts': 47,
  'tests/e2e/assistant-artifacts.e2e.spec.ts': 46,
  'tests/e2e/command-palette-access-extension.e2e.spec.ts': 46,
  'tests/e2e/ribbon-reachability-5874.e2e.spec.ts': 46,
  'tests/e2e/ids-bcf-export.e2e.spec.ts': 45,
  'tests/e2e/rhino-export.e2e.spec.ts': 44,
  'tests/e2e/visibility-scenarios.e2e.spec.ts': 44,
  'tests/e2e/gaussian-browser-journey.e2e.spec.ts': 43,
  'tests/e2e/small-file-fast-path.e2e.spec.ts': 42,
  'tests/e2e/document-chart-source-6629.e2e.spec.ts': 40,
  'tests/e2e/retained-browser-never-fetch.e2e.spec.ts': 40,
  'tests/e2e/review-workspace.e2e.spec.ts': 40,
  'tests/e2e/update-edited-quantities.e2e.spec.ts': 40,
  'tests/e2e/reopen-held-pick.e2e.spec.ts': 38,
  'tests/e2e/target-size-focus-5826.e2e.spec.ts': 36,
  'tests/e2e/added-model-frame.e2e.spec.ts': 32,
  'tests/e2e/content-storage.e2e.spec.ts': 32,
  'tests/e2e/mobile-journey.e2e.spec.ts': 30,
  'tests/e2e/hierarchy-row-selection.e2e.spec.ts': 29,
  'tests/e2e/narrow-sidebar-labels.e2e.spec.ts': 27,
  'tests/e2e/script-panel-height.e2e.spec.ts': 27,
  'tests/e2e/mobile-form-factor.e2e.spec.ts': 26,
  'tests/e2e/swept-disk-inspection.e2e.spec.ts': 26,
  'tests/e2e/bulk-target-sources.e2e.spec.ts': 25,
  'tests/e2e/location-button-narrow.e2e.spec.ts': 25,
  'tests/e2e/section-extra-planes.e2e.spec.ts': 25,
  'tests/e2e/camera-adaptive-pan.e2e.spec.ts': 24,
  'tests/e2e/swept-disk-centreline.e2e.spec.ts': 23,
  'tests/e2e/raster-reflections.e2e.spec.ts': 21,
  'tests/e2e/pop-out-keeps-panels.e2e.spec.ts': 20,
  'tests/e2e/selective-clipping.e2e.spec.ts': 20,
  'tests/e2e/wheel-zoom-easing.e2e.spec.ts': 20,
  'tests/e2e/keyboard-dispatcher.e2e.spec.ts': 19,
  'tests/e2e/section-measure-lasting-5893.e2e.spec.ts': 19,
  'tests/e2e/selection-mask-depth.e2e.spec.ts': 19,
  'tests/e2e/schedule-toolbar-phone.e2e.spec.ts': 16,
  'tests/e2e/swept-disk-source-snap.e2e.spec.ts': 16,
  'tests/e2e/symbolic-parse-outcomes.e2e.spec.ts': 16,
  'tests/e2e/visibility-chips.e2e.spec.ts': 16,
  'tests/e2e/edge-line-continuity.e2e.spec.ts': 14,
  'tests/e2e/federation-control-triplet.e2e.spec.ts': 14,
  'tests/e2e/hierarchy-names.e2e.spec.ts': 14,
  'tests/e2e/panel-groups-5873.e2e.spec.ts': 14,
  'tests/e2e/visibility-empty-result.e2e.spec.ts': 14,
  'tests/e2e/deviation-attribution.e2e.spec.ts': 13,
  'tests/e2e/ids-correction-list.e2e.spec.ts': 13,
  'tests/e2e/copc-deviation.e2e.spec.ts': 12,
  'tests/e2e/bulk-filter-groups.e2e.spec.ts': 11,
  'tests/e2e/export-dialog-footer.e2e.spec.ts': 11,
  'tests/e2e/omitted-type-records-8341.e2e.spec.ts': 11,
  'tests/e2e/navigation-presets.e2e.spec.ts': 9,
  'tests/e2e/projection-texture.e2e.spec.ts': 8,
  'tests/e2e/ribbon-entity-actions.e2e.spec.ts': 8,
  'tests/e2e/geometry-backing-idb.e2e.spec.ts': 7,
  'tests/e2e/mobile-long-press.e2e.spec.ts': 7,
  'tests/e2e/unbounded-pick-section-exempt.e2e.spec.ts': 7,
  'tests/e2e/dialog-notices.e2e.spec.ts': 6,
  'tests/e2e/document-block-jump-8227.e2e.spec.ts': 6,
  'tests/e2e/lens-filter-groups.e2e.spec.ts': 6,
  'tests/e2e/ribbon-labels.e2e.spec.ts': 6,
  'tests/e2e/mobile-panels.e2e.spec.ts': 5,
  'tests/e2e/sticky-overrides.e2e.spec.ts': 5,
  'tests/e2e/command-palette-entry.e2e.spec.ts': 4,
  'tests/e2e/copc-lod.e2e.spec.ts': 4,
  'tests/e2e/gpu-revolved-equivalence.e2e.spec.ts': 2,
  'tests/e2e/raster-diffuse-ibl.e2e.spec.ts': 2,
  'tests/e2e/raster-resolve-reference.e2e.spec.ts': 2,
  'tests/e2e/raster-taa-stationary-hide.e2e.spec.ts': 2,
  'tests/e2e/ribbon-classic-migration.e2e.spec.ts': 2,
  'tests/e2e/usd-export.e2e.spec.ts': 2,
  'tests/e2e/laz-wasm.e2e.spec.ts': 1,
  'tests/e2e/mobile-page-zoom.e2e.spec.ts': 1,
  'tests/e2e/perspective-distance-depth.e2e.spec.ts': 0,
  'tests/e2e/projection-depth.e2e.spec.ts': 0,
  'tests/e2e/reporter-6729.e2e.spec.ts': 0,
});

test('the shards cover every selected E2E spec once, none empty, and TIMINGS_S has no stale entries', () => {
  const files = selectedFiles(REPO_ROOT);
  assert.ok(files.length > 50, `expected >50 selected specs, got ${files.length}`);
  const { shards } = packShards(files, SHARD_COUNT, TIMINGS_S);
  assert.equal(shards.length, SHARD_COUNT);
  const packed = shards.flat();
  assert.equal(packed.length, files.length);
  assert.equal(new Set(packed).size, files.length, 'duplicate spec across shards');
  assert.deepEqual([...packed].sort(), files);
  for (const [i, shard] of shards.entries()) {
    assert.ok(shard.length > 0, `shard ${i + 1} must not be empty`);
  }
  const selectedSet = new Set(files);
  for (const [file, seconds] of Object.entries(TIMINGS_S)) {
    assert.ok(selectedSet.has(file), `stale TIMINGS_S entry: ${file}`);
    assert.ok(Number.isInteger(seconds) && seconds >= 0, `invalid duration for ${file}: ${seconds}`);
  }
});

test('issue #13172: underestimated specs reflect current durations and viewer-smoke separates from command-palette-access', () => {
  assert.ok(
    TIMINGS_S['tests/e2e/viewer-smoke.e2e.spec.ts'] >= 150,
    `viewer-smoke.e2e.spec.ts should be >= 150s, got ${TIMINGS_S['tests/e2e/viewer-smoke.e2e.spec.ts']}`,
  );
  assert.ok(
    TIMINGS_S['tests/e2e/flow-ai-review.e2e.spec.ts'] >= 45,
    `flow-ai-review.e2e.spec.ts should be >= 45s, got ${TIMINGS_S['tests/e2e/flow-ai-review.e2e.spec.ts']}`,
  );

  const { shards } = packShards(selectedFiles(REPO_ROOT), SHARD_COUNT, TIMINGS_S);
  const viewerSmokeShard = shards.findIndex((s) => s.includes('tests/e2e/viewer-smoke.e2e.spec.ts'));
  const paletteShard = shards.findIndex((s) => s.includes('tests/e2e/command-palette-access.e2e.spec.ts'));
  assert.ok(viewerSmokeShard >= 0, 'viewer-smoke.e2e.spec.ts missing from shard plan');
  assert.ok(paletteShard >= 0, 'command-palette-access.e2e.spec.ts missing from shard plan');
  assert.notEqual(
    viewerSmokeShard,
    paletteShard,
    `viewer-smoke and command-palette-access both landed on shard ${viewerSmokeShard + 1}`,
  );
});

test('every shard stays balanced and well under the 13-minute timeout cap under measured durations', () => {
  const { shards, loads } = packShards(selectedFiles(REPO_ROOT), SHARD_COUNT, TIMINGS_S);
  const maxPredicted = Math.max(...loads);
  const minPredicted = Math.min(...loads);
  assert.ok(maxPredicted * SLOWDOWN + STEP_OVERHEAD_S <= CAP_S, `heaviest shard predicts ${maxPredicted}s; x${SLOWDOWN} + ${STEP_OVERHEAD_S}s overhead exceeds the ${CAP_S}s cap`);
  assert.ok(maxPredicted < CAP_S, `heaviest shard predicts ${maxPredicted}s (>= ${CAP_S}s cap)`);
  assert.ok(maxPredicted - minPredicted <= 60, `predicted shard spread is ${maxPredicted - minPredicted}s`);

  const measuredLoads = shards.map((shard) =>
    shard.reduce((sum, file) => sum + (MEASURED_REFERENCE_S[file] ?? TIMINGS_S[file] ?? 30), 0),
  );
  const maxMeasured = Math.max(...measuredLoads);
  const minMeasured = Math.min(...measuredLoads);
  assert.ok(maxMeasured * SLOWDOWN + STEP_OVERHEAD_S <= CAP_S, `heaviest shard scores ${maxMeasured}s under measured durations; x${SLOWDOWN} + ${STEP_OVERHEAD_S}s overhead exceeds the ${CAP_S}s cap`);
  assert.ok(maxMeasured < CAP_S, `heaviest shard scores ${maxMeasured}s (>= ${CAP_S}s cap)`);
  assert.ok(maxMeasured - minMeasured <= 60, `measured shard spread is ${maxMeasured - minMeasured}s`);
});

test('issue #13306: expanded cold-load-scene-snapshot isolates from heavy shard-7/8 siblings and unmeasured specs carry weights', () => {
  assert.ok(
    TIMINGS_S['tests/e2e/cold-load-scene-snapshot.e2e.spec.ts'] >= 280,
    `cold-load-scene-snapshot.e2e.spec.ts should be >= 280s, got ${TIMINGS_S['tests/e2e/cold-load-scene-snapshot.e2e.spec.ts']}`,
  );
  assert.ok(
    TIMINGS_S['tests/e2e/camera-orbit-zoom.e2e.spec.ts'] >= 90,
    `camera-orbit-zoom.e2e.spec.ts should be >= 90s, got ${TIMINGS_S['tests/e2e/camera-orbit-zoom.e2e.spec.ts']}`,
  );

  const { shards } = packShards(selectedFiles(REPO_ROOT), SHARD_COUNT, TIMINGS_S);
  const coldShard = shards.findIndex((s) => s.includes('tests/e2e/cold-load-scene-snapshot.e2e.spec.ts'));
  assert.ok(coldShard >= 0, 'cold-load-scene-snapshot.e2e.spec.ts missing from shard plan');
  for (const sibling of [
    'tests/e2e/rhino-import.e2e.spec.ts',
    'tests/e2e/assistant-check-authoring.e2e.spec.ts',
    'tests/e2e/command-palette-ux.e2e.spec.ts',
  ]) {
    assert.equal(
      shards[coldShard].includes(sibling),
      false,
      `${sibling} should not share shard ${coldShard + 1} with cold-load-scene-snapshot.e2e.spec.ts`,
    );
  }
});

function withConfigTree(testMatch, fn) {
  const root = mkdtempSync(join(tmpdir(), 'ci-e2e-shards-'));
  try {
    mkdirSync(join(root, 'tests/e2e'), { recursive: true });
    for (const f of ['alpha', 'beta', 'collab-one']) writeFileSync(join(root, `tests/e2e/${f}.e2e.spec.ts`), '');
    writeFileSync(join(root, 'playwright.config.ts'), `projects: [{\n  name: 'viewer-e2e-ci',\n  testMatch: /${testMatch}/,\n}]\n`);
    return fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('#12921: a testMatch name that selects no spec file is refused, naming it', () => {
  withConfigTree(String.raw`(alpha|beta)\.e2e\.spec\.ts`, (root) => {
    assert.deepEqual(selectedFiles(root), ['tests/e2e/alpha.e2e.spec.ts', 'tests/e2e/beta.e2e.spec.ts']);
  });
  withConfigTree(String.raw`collab-(one|two)\.e2e\.spec\.ts`, (root) => {
    assert.throws(() => selectedFiles(root), /no file under tests\/e2e matches the viewer-e2e-ci testMatch name\(s\) `two`\./);
  });
  withConfigTree(String.raw`e2e\/(alpha|gone)\.e2e\.spec\.ts`, (root) => {
    assert.throws(() => selectedFiles(root), /name\(s\) `gone`\./);
  });
  withConfigTree(String.raw`(alpha|deleted|beta)\.e2e\.spec\.ts`, (root) => {
    const cli = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/ci-e2e-shards.mjs'), '--plan', '--root', root], { encoding: 'utf8' });
    assert.equal(cli.status, 1);
    assert.match(cli.stdout + cli.stderr, /::error::ci-e2e-shards: no file under tests\/e2e matches the viewer-e2e-ci testMatch name\(s\) `deleted`\./);
  });
});

test('#12921: a deleted spec\'s leftover snapshot directory neither keeps its name alive nor joins the plan', () => {
  // Review thread on #13532: the testMatch regex is unanchored, so it matches
  // `foo.e2e.spec.ts-snapshots/snap.png`. Playwright skips that file (not a test
  // extension); the plan and the stale-name check must skip it too.
  withConfigTree(String.raw`(alpha|gone)\.e2e\.spec\.ts`, (root) => {
    mkdirSync(join(root, 'tests/e2e/gone.e2e.spec.ts-snapshots'));
    writeFileSync(join(root, 'tests/e2e/gone.e2e.spec.ts-snapshots/snap.png'), '');
    assert.throws(() => selectedFiles(root), /name\(s\) `gone`\./);
  });
  withConfigTree(String.raw`(alpha|beta)\.e2e\.spec\.ts`, (root) => {
    mkdirSync(join(root, 'tests/e2e/beta.e2e.spec.ts-snapshots'));
    writeFileSync(join(root, 'tests/e2e/beta.e2e.spec.ts-snapshots/snap.png'), '');
    assert.deepEqual(selectedFiles(root), ['tests/e2e/alpha.e2e.spec.ts', 'tests/e2e/beta.e2e.spec.ts']);
  });
});

test('#12921: the real playwright.config.ts testMatch has the shape the name check reads', () => {
  // Without this, reshaping the real testMatch would switch the check off silently.
  const all = selectedFiles(REPO_ROOT);
  const basename = (f) => f.split('/').pop();
  // A spec whose basename no other selected path contains, so dropping it leaves its name stale.
  const dropped = all.find((f) => all.every((g) => g === f || !g.includes(basename(f))));
  const root = mkdtempSync(join(tmpdir(), 'ci-e2e-shards-real-'));
  try {
    writeFileSync(join(root, 'playwright.config.ts'), readFileSync(join(REPO_ROOT, 'playwright.config.ts')));
    for (const f of all.filter((g) => g !== dropped)) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      writeFileSync(join(root, f), '');
    }
    const name = basename(dropped).replace(/\.e2e\.spec\.ts$/, '');
    assert.throws(() => selectedFiles(root), (err) => err.message.includes(`name(s) \`${name}\`.`));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#12921: the name check leaves any testMatch shape but plain names alone, and never throws', () => {
  for (const shape of [
    String.raw`(alpha|(gone|beta))\.e2e\.spec\.ts`,
    String.raw`(?:alpha|beta|gone)\.e2e\.spec\.ts`,
    String.raw`(alpha|beta|[|]gone)\.e2e\.spec\.ts`,
    String.raw`(alpha|beta|gone)?\.e2e\.spec\.ts`,
  ]) {
    // `gone` selects nothing, but none of these shapes is a plain name list, so it is not refused.
    withConfigTree(shape, (root) => {
      assert.ok(selectedFiles(root).includes('tests/e2e/beta.e2e.spec.ts'), shape);
    });
  }
});

function runCheckListFixture(specNames, timingsObj) {
  const root = mkdtempSync(join(tmpdir(), 'ci-e2e-guard-'));
  try {
    mkdirSync(join(root, 'tests/e2e'), { recursive: true });
    for (const name of specNames) writeFileSync(join(root, `tests/e2e/${name}.e2e.spec.ts`), '');
    writeFileSync(
      join(root, 'playwright.config.ts'),
      `testDir: './tests',\nprojects: [{\n  name: 'viewer-e2e-ci',\n  testMatch: /(${specNames.join('|')})\\.e2e\\.spec\\.ts/,\n}]\n`,
    );
    const listFile = join(root, 'list.txt');
    writeFileSync(
      listFile,
      specNames.map((name) => `  [viewer-e2e-ci] › e2e/${name}.e2e.spec.ts:1:1 › smoke`).join('\n') + '\n',
    );
    const timingsFile = join(root, 'timings.json');
    writeFileSync(timingsFile, JSON.stringify(timingsObj));
    const res = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/ci-e2e-shards.mjs'), '--check-list', listFile, '--root', root, '--timings', timingsFile],
      { encoding: 'utf8' },
    );
    return { status: res.status, output: `${res.stdout}${res.stderr}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('guard: real repo stays within unmeasured E2E spec limit and passes --check-list without shard-cap warnings', () => {
  const files = selectedFiles(REPO_ROOT);
  const unmeasured = files.filter((f) => !(f in TIMINGS_S));
  assert.ok(
    unmeasured.length <= 3,
    `${unmeasured.length} unmeasured E2E spec(s) missing from scripts/lib/ci-e2e-timings.mjs (max 3): ${unmeasured.join(', ')}`,
  );
  const listDir = mkdtempSync(join(tmpdir(), 'ci-e2e-real-list-'));
  try {
    const listFile = join(listDir, 'list.txt');
    writeFileSync(
      listFile,
      files.map((f) => `  [viewer-e2e-ci] › ${f.replace(/^tests\//, '')}:1:1 › smoke`).join('\n') + '\n',
    );
    const res = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/ci-e2e-shards.mjs'), '--check-list', listFile],
      { encoding: 'utf8' },
    );
    assert.equal(res.status, 0, res.stdout + res.stderr);
    // 1-3 unmeasured specs are allowed to emit the unmeasured-timing warning (e.g. a PR
    // adding a new browser spec before timings are re-measured); reject any other warning
    // such as a shard approaching the 13m cap.
    const unexpectedWarnings = (res.stdout + res.stderr)
      .split('\n')
      .filter(
        (line) =>
          line.startsWith('::warning::') &&
          !/^::warning::ci-e2e-shards: [1-3] selected E2E spec\(s\) have no measured timing/.test(line),
      );
    assert.deepEqual(unexpectedWarnings, []);
  } finally {
    rmSync(listDir, { recursive: true, force: true });
  }
});

test('guard: --check-list warns on 1-3 unmeasured specs and refuses 4+ unmeasured specs', () => {
  const names = ['s1', 's2', 's3', 's4', 's5'];
  const twoMissing = runCheckListFixture(names, {
    'tests/e2e/s1.e2e.spec.ts': 50,
    'tests/e2e/s2.e2e.spec.ts': 50,
    'tests/e2e/s3.e2e.spec.ts': 50,
  });
  assert.equal(twoMissing.status, 0, twoMissing.output);
  assert.match(twoMissing.output, /::warning::ci-e2e-shards: 2 selected E2E spec\(s\) have no measured timing/);
  assert.match(twoMissing.output, /tests\/e2e\/s4\.e2e\.spec\.ts/);
  assert.match(twoMissing.output, /tests\/e2e\/s5\.e2e\.spec\.ts/);

  const threeMissing = runCheckListFixture(names, {
    'tests/e2e/s1.e2e.spec.ts': 50,
    'tests/e2e/s2.e2e.spec.ts': 50,
  });
  assert.equal(threeMissing.status, 0, threeMissing.output);
  assert.match(threeMissing.output, /::warning::ci-e2e-shards: 3 selected E2E spec\(s\) have no measured timing/);
  assert.doesNotMatch(threeMissing.output, /::error::/);

  const fourMissing = runCheckListFixture(names, {
    'tests/e2e/s1.e2e.spec.ts': 50,
  });
  assert.equal(fourMissing.status, 1, fourMissing.output);
  assert.match(fourMissing.output, /::error::ci-e2e-shards: 4 selected E2E spec\(s\) have no entry in TIMINGS_S/);
});

test('guard: --check-list warns when a shard nears the 13m cap and refuses when it exceeds the safe ceiling', () => {
  const atWarnLimit = runCheckListFixture(['heavy', 'light'], {
    'tests/e2e/heavy.e2e.spec.ts': 490,
    'tests/e2e/light.e2e.spec.ts': 20,
  });
  assert.equal(atWarnLimit.status, 0, atWarnLimit.output);
  assert.doesNotMatch(atWarnLimit.output, /::warning::/);
  assert.doesNotMatch(atWarnLimit.output, /::error::/);

  const justOverWarn = runCheckListFixture(['heavy', 'light'], {
    'tests/e2e/heavy.e2e.spec.ts': 491,
    'tests/e2e/light.e2e.spec.ts': 20,
  });
  assert.equal(justOverWarn.status, 0, justOverWarn.output);
  assert.match(justOverWarn.output, /::warning::ci-e2e-shards: shard 1\/12 \(491s\) approach the 553s planned ceiling/);
  assert.doesNotMatch(justOverWarn.output, /::error::/);

  const atFailLimit = runCheckListFixture(['heavy', 'light'], {
    'tests/e2e/heavy.e2e.spec.ts': 553,
    'tests/e2e/light.e2e.spec.ts': 20,
  });
  assert.equal(atFailLimit.status, 0, atFailLimit.output);
  assert.match(atFailLimit.output, /::warning::ci-e2e-shards: shard 1\/12 \(553s\) approach the 553s planned ceiling/);
  assert.doesNotMatch(atFailLimit.output, /::error::/);

  const justOverFail = runCheckListFixture(['heavy', 'light'], {
    'tests/e2e/heavy.e2e.spec.ts': 554,
    'tests/e2e/light.e2e.spec.ts': 20,
  });
  assert.equal(justOverFail.status, 1, justOverFail.output);
  assert.match(justOverFail.output, /::error::ci-e2e-shards: shard 1\/12 \(554s\) exceed\(s\) the safe planned ceiling of 553s/);
});
