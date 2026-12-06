/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc_model_loaded` payload contract (#2385).
 *
 * This event is the project's field perf truth and a regression alert reads it,
 * so the two diagnostic fields added for #2385/#2388 have to arrive intact —
 * including their falsy values, which carry the meaning that matters.
 *
 * The second half of the file pins the last-load snapshot behind the
 * device-loss report (#2624) - see the `last-load snapshot` describe below.
 */

import test, { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { materializeCompactMesh } from '@ifc-lite/geometry/compact';
import type { MeshData } from '@ifc-lite/geometry';
import { posthog } from '@/lib/analytics';
import {
  buildModelLoadedPayload,
  captureModelLoaded,
  clearModelLoadedSnapshot,
  compactRecordsSeen,
  getModelLoadedSnapshot,
  resetModelLoadedSnapshotForTests,
  snapshotFromGeometry,
  type ModelLoadedInputs,
} from './loadTelemetry.js';

function inputs(over: Partial<ModelLoadedInputs> = {}): ModelLoadedInputs {
  return {
    format: 'ifc',
    fileSizeMB: 76.7312,
    loadTarget: 'primary',
    loadPath: 'wasm',
    meshCount: 6668,
    totalElapsedMs: 32994.4,
    totalVertices: 12905776,
    totalTriangles: 4423296,
    fileReadMs: 563.7,
    metadataCompleteMs: 4984.2,
    firstGeometryBatchMs: 15064.6,
    firstVisibleGeometryMs: 15376.1,
    streamCompleteMs: 32508.9,
    totalCsgFailures: 3,
    wasHidden: false,
    compactRecords: true,
    ...over,
  };
}

test('#2385 was_hidden: false survives to the wire', () => {
  const p = buildModelLoadedPayload(inputs({ wasHidden: false }));
  assert.ok('was_hidden' in p, 'a clean load must SAY it is clean');
  assert.equal(p.was_hidden, false);
  // Dropping it would make a clean load indistinguishable from an old client
  // that never reported the field, i.e. from an unfilterable row.
  assert.notEqual(p.was_hidden, undefined);
});

test('#2385 was_hidden: true is reported for a load that spanned a tab switch', () => {
  assert.equal(buildModelLoadedPayload(inputs({ wasHidden: true })).was_hidden, true);
});

test('#2388 total_csg_failures: 0 survives, and is distinct from "cannot tell you"', () => {
  const clean = buildModelLoadedPayload(inputs({ totalCsgFailures: 0 }));
  assert.ok('total_csg_failures' in clean, '0 is a measurement, not an absence');
  assert.equal(clean.total_csg_failures, 0);

  // null = the engine reported no diagnostics at all (older wasm). That must
  // be OMITTED, not coerced to 0 — conflating them would answer the question
  // this field exists to settle with a fabricated zero.
  const unknown = buildModelLoadedPayload(inputs({ totalCsgFailures: null }));
  assert.equal(unknown.total_csg_failures, undefined);
});

test('#2385 a nonzero CSG failure count is carried through unrounded', () => {
  assert.equal(buildModelLoadedPayload(inputs({ totalCsgFailures: 3 })).total_csg_failures, 3);
});

test('compact_records reports what the load ran, false included', () => {
  assert.equal(buildModelLoadedPayload(inputs()).compact_records, true);
  const f32 = buildModelLoadedPayload(inputs({ compactRecords: false }));
  assert.ok('compact_records' in f32, 'an f32 load (small-file tier, federated, or the compact code failed to fetch) must say so');
  assert.equal(f32.compact_records, false);
});

test('compact_records follows the meshes the workers returned, not the cell size the load asked for', () => {
  const f32Mesh = () => ({ positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }) as unknown as MeshData;
  // A load past the tier sets the cell size; a run with no worker pool (single-threaded or native) still returns f32 meshes.
  const poolless = compactRecordsSeen();
  poolless.add([f32Mesh(), f32Mesh()]);
  poolless.add([f32Mesh()]);
  assert.equal(poolless.produced(), false);
  // A worker-pool run returns compact shells; a later decode of one (CPU release, appearance) drops its row.
  const pooled = compactRecordsSeen();
  const shell = { ...f32Mesh(), compact: { row: 0 } } as unknown as MeshData;
  pooled.add([f32Mesh()]);
  pooled.add([shell]);
  materializeCompactMesh(shell);
  assert.equal(shell.compact, undefined, 'the decode dropped the row');
  pooled.add([f32Mesh()]);
  assert.equal(pooled.produced(), true, 'the load made compact records even though none is left by the capture');
});

test('#2385 an unreached milestone is omitted, not sent as null or 0', () => {
  const p = buildModelLoadedPayload(inputs({
    metadataCompleteMs: null,
    firstGeometryBatchMs: null,
    firstVisibleGeometryMs: null,
    streamCompleteMs: null,
  }));
  for (const k of [
    'metadata_complete_ms',
    'first_geometry_batch_ms',
    'first_visible_geometry_ms',
    'stream_complete_ms',
  ]) {
    assert.equal(p[k], undefined, `${k} must be omitted when not measured`);
  }
});

test('#2385 a milestone of 0 is a real measurement and is kept', () => {
  // The valid-but-falsy boundary: `value != null` keeps 0, `value ? ... :` loses it.
  const p = buildModelLoadedPayload(inputs({ metadataCompleteMs: 0, streamCompleteMs: 0 }));
  assert.equal(p.metadata_complete_ms, 0);
  assert.equal(p.stream_complete_ms, 0);
});

test('#2385 timings are rounded and file size keeps 2dp (the fingerprint key)', () => {
  const p = buildModelLoadedPayload(inputs());
  assert.equal(p.total_elapsed_ms, 32994);
  assert.equal(p.stream_complete_ms, 32509);
  assert.equal(p.file_read_ms, 564);
  // file_size_mb + mesh_count IS the model fingerprint the alert groups on, so
  // its precision is a compatibility contract, not a formatting choice.
  assert.equal(p.file_size_mb, 76.73);
  assert.equal(p.mesh_count, 6668);
});

/**
 * The last-load snapshot behind the device-loss report (#2624).
 *
 * The trap these tests pin (found in review on #2643): `useIfcLoader.ts` has
 * SIX completing load paths that capture `ifc_model_loaded` (point-cloud,
 * ifcx, glb, cache-hit, server, local wasm), and originally only the wasm one
 * recorded the snapshot. After a cache-hit or server load - the server path is
 * on by default - the module-level snapshot still held the PREVIOUS model's
 * numbers, so a later GPU loss shipped `last_load_*` fields describing a
 * different model than the one on the device. Stale numbers mislead triage
 * worse than absent ones, which inverts the point of the enrichment.
 *
 * Two halves make that impossible, and each has a test here:
 *  - fail-safe: every primary load CLEARS the snapshot at its start, so a
 *    path that records nothing (or a future seventh path) omits the fields;
 *  - per-path truth: every capture goes through `captureModelLoaded`, whose
 *    mandatory snapshot argument records that path's own numbers.
 * The second half holds by construction, not by a test: the
 * 'ifc_model_loaded' event name lives ONLY inside `captureModelLoaded`, so
 * emitting the event without stating a snapshot does not typecheck anywhere
 * in the codebase. These tests pin what that one seam does when called.
 */
describe('last-load snapshot for the device-loss report (#2624)', () => {
  let events: Array<{ event: string; props: Record<string, unknown> }> = [];
  const realCapture = posthog.capture;

  beforeEach(() => {
    resetModelLoadedSnapshotForTests();
    events = [];
    posthog.capture = ((event: string, props?: Record<string, unknown>) => {
      events.push({ event, props: props ?? {} });
      return undefined;
    }) as typeof posthog.capture;
  });

  afterEach(() => {
    posthog.capture = realCapture;
  });

  describe('captureModelLoaded: the one ifc_model_loaded seam', () => {
    it('emits the event AND retains that load\'s snapshot in one call', async () => {
      const sent = captureModelLoaded(
        { format: 'ifc', load_path: 'server', file_size_mb: 12.34 },
        { fileSizeMB: 12.34, totalTriangles: 250_000, meshCount: 1_200 },
        NOOP_LOAD_TRACE,
      );
      // The snapshot is synchronous; the event follows the field chunk (#6961).
      assert.equal(getModelLoadedSnapshot()?.fileSizeMB, 12.34);
      await sent;
      assert.equal(events.length, 1);
      assert.equal(events[0].event, 'ifc_model_loaded');
      assert.equal(events[0].props.load_path, 'server');
      assert.deepEqual(
        getModelLoadedSnapshot(),
        { fileSizeMB: 12.34, totalTriangles: 250_000, meshCount: 1_200 },
        'the loss report must see the numbers THIS capture reported',
      );
    });

    it('adds the #6961 field properties without overwriting what the path measured', async () => {
      // A single-step path (no streamed milestones): every milestone is the
      // commit time, and the row says so. The flag arm is always present.
      await captureModelLoaded({ load_path: 'server', total_elapsed_ms: 900, first_visible_geometry_ms: 700 }, { fileSizeMB: 2 }, NOOP_LOAD_TRACE);
      const props = events[0].props;
      assert.equal(props.perf_flags, 'default');
      assert.equal(props.milestone_source, 'commit');
      assert.equal(props.stream_complete_ms, 900);
      assert.equal(props.spatial_ready_ms, 900);
      assert.equal(props.metadata_complete_ms, 900);
      assert.equal(props.first_visible_geometry_ms, 700, 'a value the path measured is never replaced');
    });

    it('a later capture replaces the previous model\'s numbers wholesale', () => {
      captureModelLoaded({ load_path: 'wasm' }, { fileSizeMB: 900, totalTriangles: 9_000_000, meshCount: 90_000 }, NOOP_LOAD_TRACE);
      captureModelLoaded({ load_path: 'cache' }, { fileSizeMB: 1.5, totalTriangles: 300, meshCount: 12 }, NOOP_LOAD_TRACE);
      assert.deepEqual(getModelLoadedSnapshot(), { fileSizeMB: 1.5, totalTriangles: 300, meshCount: 12 });
    });

    it('a size-only capture retains a size-only snapshot - absent figures never become 0', () => {
      // The point-cloud path's GeometryResult zeros are placeholders, so it
      // states only the file size; the retained snapshot must not grow a
      // fabricated 0 for the figures the path did not state.
      captureModelLoaded({ load_path: 'point-cloud' }, { fileSizeMB: 40.5 }, NOOP_LOAD_TRACE);
      const snapshot = getModelLoadedSnapshot();
      assert.ok(snapshot, 'the size-only capture still records a snapshot');
      assert.equal(snapshot.fileSizeMB, 40.5);
      assert.ok(!('totalTriangles' in snapshot), 'unknown must stay absent, never 0');
      assert.ok(!('meshCount' in snapshot), 'unknown must stay absent, never 0');
    });
  });

  describe('clearModelLoadedSnapshot: the fail-safe half', () => {
    it('a load that records nothing cannot serve the previous model\'s numbers', () => {
      // The pre-fix failure, in miniature: model A loads via wasm (records),
      // model B starts loading. If B's path never records, the loss report
      // must say NOTHING about the last load - not describe model A.
      captureModelLoaded({ load_path: 'wasm' }, { fileSizeMB: 900, totalTriangles: 9_000_000, meshCount: 90_000 }, NOOP_LOAD_TRACE);
      clearModelLoadedSnapshot();
      assert.equal(
        getModelLoadedSnapshot(),
        null,
        'after a clear, a recording-free path leaves the fields absent, never stale',
      );
    });
  });

  describe('snapshotFromGeometry: absent is not zero', () => {
    it('reads real totals from a GeometryResult-shaped value', () => {
      const snapshot = snapshotFromGeometry(55.5, {
        totalTriangles: 1_000_000,
        meshes: [{}, {}, {}],
      });
      assert.deepEqual(snapshot, { fileSizeMB: 55.5, totalTriangles: 1_000_000, meshCount: 3 });
    });

    it('null geometry records only the size - triangles/meshes stay ABSENT, not 0', () => {
      // A real 0 and an unknown are different facts; a substituted 0 would
      // read as a measured "empty mesh model" in the loss report.
      const snapshot = snapshotFromGeometry(55.5, null);
      assert.equal(snapshot.fileSizeMB, 55.5);
      assert.ok(!('totalTriangles' in snapshot));
      assert.ok(!('meshCount' in snapshot));
    });
  });
});
