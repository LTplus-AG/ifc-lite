/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TIMINGS_S, SHARD_COUNT, packShards, selectedFiles } from './ci-e2e-shards.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CAP_S = 13 * 60;

/**
 * Rounded median seconds per file measured across the 4 all-green queue runs
 * (48477183296, 48467954743, 48460601082, 48453525440) for issue #13172.
 * Scoring the current shard plan against these values catches stale-timing
 * regressions that still look balanced under outdated TIMINGS_S weights.
 */
const MEASURED_REFERENCE_S = Object.freeze({
  'tests/e2e/document-text.e2e.spec.ts': 383,
  'tests/e2e/viewport-hud.e2e.spec.ts': 335,
  'tests/e2e/validation-colors.e2e.spec.ts': 254,
  'tests/e2e/ortho-depth-nudge.e2e.spec.ts': 221,
  'tests/e2e/command-palette-access.e2e.spec.ts': 204,
  'tests/e2e/viewer-smoke.e2e.spec.ts': 197,
  'tests/e2e/rhino-import.e2e.spec.ts': 156,
  'tests/e2e/saved-clash-reports-6947.e2e.spec.ts': 151,
  'tests/e2e/ribbon-band-overflow.e2e.spec.ts': 107,
  'tests/e2e/assistant-check-authoring.e2e.spec.ts': 96,
  'tests/e2e/semantic-assist.e2e.spec.ts': 93,
  'tests/e2e/flow-ai-review.e2e.spec.ts': 90,
  'tests/e2e/compare-impact-6921.e2e.spec.ts': 88,
  'tests/e2e/command-palette-ux.e2e.spec.ts': 82,
  'tests/e2e/entity-context-menu.e2e.spec.ts': 79,
  'tests/e2e/model-reposition.e2e.spec.ts': 75,
  'tests/e2e/landxml-units-smoke.e2e.spec.ts': 68,
  'tests/e2e/gaussian-browser-journey.e2e.spec.ts': 66,
  'tests/e2e/ortho-axis-views-9501.e2e.spec.ts': 59,
  'tests/e2e/command-palette-access-extension.e2e.spec.ts': 58,
  'tests/e2e/assistant-report-claims.e2e.spec.ts': 57,
  'tests/e2e/cold-load-scene-snapshot.e2e.spec.ts': 56,
  'tests/e2e/small-file-fast-path.e2e.spec.ts': 54,
  'tests/e2e/assistant-context.e2e.spec.ts': 52,
  'tests/e2e/lists-value-rules.e2e.spec.ts': 52,
  'tests/e2e/semantic-linked-records.e2e.spec.ts': 50,
  'tests/e2e/flow-assistant-context.e2e.spec.ts': 49,
  'tests/e2e/assistant-artifacts.e2e.spec.ts': 47,
  'tests/e2e/rhino-export.e2e.spec.ts': 47,
  'tests/e2e/ribbon-reachability-5874.e2e.spec.ts': 47,
  'tests/e2e/content-storage.e2e.spec.ts': 46,
  'tests/e2e/review-workspace.e2e.spec.ts': 43,
  'tests/e2e/target-size-focus-5826.e2e.spec.ts': 43,
  'tests/e2e/ids-bcf-export.e2e.spec.ts': 42,
  'tests/e2e/retained-browser-never-fetch.e2e.spec.ts': 42,
  'tests/e2e/mobile-form-factor.e2e.spec.ts': 39,
  'tests/e2e/visibility-scenarios.e2e.spec.ts': 36,
  'tests/e2e/reopen-held-pick.e2e.spec.ts': 35,
  'tests/e2e/document-chart-source-6629.e2e.spec.ts': 34,
  'tests/e2e/hierarchy-row-selection.e2e.spec.ts': 34,
  'tests/e2e/section-measure-lasting-5893.e2e.spec.ts': 33,
  'tests/e2e/mobile-journey.e2e.spec.ts': 31,
  'tests/e2e/update-edited-quantities.e2e.spec.ts': 30,
  'tests/e2e/swept-disk-inspection.e2e.spec.ts': 29,
  'tests/e2e/swept-disk-centreline.e2e.spec.ts': 27,
  'tests/e2e/visibility-chips.e2e.spec.ts': 26,
  'tests/e2e/hierarchy-names.e2e.spec.ts': 23,
  'tests/e2e/visibility-empty-result.e2e.spec.ts': 21,
  'tests/e2e/selection-mask-depth.e2e.spec.ts': 20,
  'tests/e2e/bulk-target-sources.e2e.spec.ts': 19,
  'tests/e2e/deviation-attribution.e2e.spec.ts': 19,
  'tests/e2e/keyboard-dispatcher.e2e.spec.ts': 19,
  'tests/e2e/selective-clipping.e2e.spec.ts': 19,
  'tests/e2e/bulk-filter-groups.e2e.spec.ts': 18,
  'tests/e2e/copc-deviation.e2e.spec.ts': 18,
  'tests/e2e/section-extra-planes.e2e.spec.ts': 18,
  'tests/e2e/swept-disk-source-snap.e2e.spec.ts': 18,
  'tests/e2e/federation-control-triplet.e2e.spec.ts': 16,
  'tests/e2e/symbolic-parse-outcomes.e2e.spec.ts': 15,
  'tests/e2e/wheel-zoom-easing.e2e.spec.ts': 15,
  'tests/e2e/panel-groups-5873.e2e.spec.ts': 13,
  'tests/e2e/edge-line-continuity.e2e.spec.ts': 10,
  'tests/e2e/omitted-type-records-8341.e2e.spec.ts': 10,
  'tests/e2e/navigation-presets.e2e.spec.ts': 9,
  'tests/e2e/projection-texture.e2e.spec.ts': 9,
  'tests/e2e/ribbon-labels.e2e.spec.ts': 9,
  'tests/e2e/sticky-overrides.e2e.spec.ts': 8,
  'tests/e2e/command-palette-entry.e2e.spec.ts': 7,
  'tests/e2e/dialog-notices.e2e.spec.ts': 7,
  'tests/e2e/document-block-jump-8227.e2e.spec.ts': 7,
  'tests/e2e/lens-filter-groups.e2e.spec.ts': 7,
  'tests/e2e/ribbon-entity-actions.e2e.spec.ts': 7,
  'tests/e2e/copc-lod.e2e.spec.ts': 5,
  'tests/e2e/mobile-long-press.e2e.spec.ts': 5,
  'tests/e2e/mobile-panels.e2e.spec.ts': 5,
  'tests/e2e/geometry-backing-idb.e2e.spec.ts': 4,
  'tests/e2e/mobile-page-zoom.e2e.spec.ts': 3,
  'tests/e2e/ribbon-classic-migration.e2e.spec.ts': 3,
  'tests/e2e/usd-export.e2e.spec.ts': 2,
  'tests/e2e/laz-wasm.e2e.spec.ts': 1,
  'tests/e2e/perspective-distance-depth.e2e.spec.ts': 0,
  'tests/e2e/projection-depth.e2e.spec.ts': 0,
  'tests/e2e/reporter-6729.e2e.spec.ts': 0,
});

test('8 shards cover every selected E2E spec once, none empty, and TIMINGS_S has no stale entries', () => {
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
    TIMINGS_S['tests/e2e/flow-ai-review.e2e.spec.ts'] >= 60,
    `flow-ai-review.e2e.spec.ts should be >= 60s, got ${TIMINGS_S['tests/e2e/flow-ai-review.e2e.spec.ts']}`,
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
  assert.ok(maxPredicted <= 600, `heaviest shard predicts ${maxPredicted}s (> 600s)`);
  assert.ok(maxPredicted < CAP_S, `heaviest shard predicts ${maxPredicted}s (>= ${CAP_S}s cap)`);
  assert.ok(maxPredicted - minPredicted <= 60, `predicted shard spread is ${maxPredicted - minPredicted}s`);

  const measuredLoads = shards.map((shard) =>
    shard.reduce((sum, file) => sum + (MEASURED_REFERENCE_S[file] ?? TIMINGS_S[file] ?? 30), 0),
  );
  const maxMeasured = Math.max(...measuredLoads);
  const minMeasured = Math.min(...measuredLoads);
  assert.ok(maxMeasured <= 600, `heaviest shard scores ${maxMeasured}s under measured durations (> 600s)`);
  assert.ok(maxMeasured < CAP_S, `heaviest shard scores ${maxMeasured}s (>= ${CAP_S}s cap)`);
  assert.ok(maxMeasured - minMeasured <= 60, `measured shard spread is ${maxMeasured - minMeasured}s`);
});
