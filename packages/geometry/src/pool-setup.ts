/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LoadTrace } from '@ifc-lite/load-trace';
import type { ProcessParallelOptions } from './geometry-parallel-options.js';
import { writeGeometryLog } from './stderr-log.js';
import type { SparsePool } from './geometry-parallel-sparse.js';
import type { PoolSetupBroadcast } from './prepass-overlap-gate.js';
import type { ShardedPrepass } from './sharded-prepass.js';
import type { createPoolDispatch } from './pool-dispatch.js';
import { globalKeyPlanningField, globalPlanArmed, globalPlanColumns, globalPlanSkip, type GlobalPlanSkip } from './global-instance-plan.js';

interface SetupHost {
  dispatch: ReturnType<typeof createPoolDispatch>;
  setupLog: PoolSetupBroadcast;
  sparse: SparsePool | null;
  shared: boolean;
  globalPlan: boolean;
  trace: LoadTrace;
  elapsed(): number;
  shardPrepass: ShardedPrepass;
  options?: ProcessParallelOptions;
  shareIndex(ids: SharedArrayBuffer, starts: SharedArrayBuffer, lengths: SharedArrayBuffer): void;
}

/** Install per-worker copies before releasing their dependent job chunks. */
export function createPoolSetup(host: SetupHost) {
  const { dispatch, setupLog, sparse, shared, globalPlan, trace, elapsed, shardPrepass, options, shareIndex } = host;
  let globalPlanSkipped: GlobalPlanSkip | undefined;
  const broadcastSetup = (setup: (w: Worker) => void) => setupLog.broadcast(setup); // held until the pre-pass ends on large 1-worker loads (#10264)
  let heldPlanReport: boolean | null = null;
  let prepassColumnsFailed = false;
  let blobRasterNoted = false;
  const noteBlobTexture = () => {
    if (blobRasterNoted) return;
    blobRasterNoted = true;
    broadcastSetup((w) => w.postMessage({ type: 'ensure-blob-raster' as const }));
  };
  /**
   * Deliver a built entity index to every geometry worker (via a shared SAB
   * triple) + the parser worker (`onEntityIndex`), then open the entity-index
   * gate and drain. Shared by the pre-pass path and the SPIKE sharded-early
   * path so both distribute the index identically.
   */
  const deliverEntityIndex = (
    ids: Uint32Array,
    starts: Uint32Array,
    lengths: Uint32Array,
    source: 'prepass' | 'sharded',
    oversizedIdCount: number,
    malformedRecordCount: number | undefined,
    typeIndices?: Uint16Array,
    typeStrings?: string[],
  ) => {
    writeGeometryLog(`[stream] entity-index (${source}) @ ${elapsed()}ms (${ids.length} entries)`);
    trace.milestone('geometry.entityIndex');
    if (shared) {
      let sabIds: SharedArrayBuffer;
      let sabStarts: SharedArrayBuffer;
      let sabLengths: SharedArrayBuffer;
      if (
        ids.buffer instanceof SharedArrayBuffer &&
        starts.buffer instanceof SharedArrayBuffer &&
        lengths.buffer instanceof SharedArrayBuffer
      ) {
        sabIds = ids.buffer;
        sabStarts = starts.buffer;
        sabLengths = lengths.buffer;
      } else {
        sabIds = new SharedArrayBuffer(ids.byteLength);
        sabStarts = new SharedArrayBuffer(starts.byteLength);
        sabLengths = new SharedArrayBuffer(lengths.byteLength);
        new Uint32Array(sabIds).set(ids);
        new Uint32Array(sabStarts).set(starts);
        new Uint32Array(sabLengths).set(lengths);
      }
      if (!sparse) shareIndex(sabIds, sabStarts, sabLengths);
      else if (source === 'prepass') sparse.offerIndex(sabIds, sabStarts, sabLengths); // else the sharded pre-pass sorts it
      if (options?.onEntityIndex) {
        try {
          options.onEntityIndex(
            new Uint32Array(sabIds),
            new Uint32Array(sabStarts),
            new Uint32Array(sabLengths),
            oversizedIdCount,
            malformedRecordCount,
            typeIndices,
            typeStrings,
          );
        } catch (err) {
          console.warn('[stream] onEntityIndex callback failed:', err);
        }
      }
    } else {
      // postMessage copies private columns. Keep the originals for replacements
      // and abort the load if a worker cannot receive its index.
      broadcastSetup((worker) => worker.postMessage({ type: 'set-entity-index', ids, starts, lengths }));
      if (options?.onEntityIndex) {
        try {
          options.onEntityIndex(
            ids.slice(), starts.slice(), lengths.slice(), oversizedIdCount, malformedRecordCount, typeIndices, typeStrings,
          );
        } catch (err) {
          console.warn('[stream] onEntityIndex callback failed:', err);
        }
      }
    }
    dispatch.indexReady();
  };

  function styles(evt: Record<string, unknown>) {
    // Streaming pre-pass resolved styles + voids after its main scan.
    // Push them into every worker, then drain any chunks that were
    // held waiting for styles. Workers will process every chunk with
    // resolved colors — uniform shading across the whole stream.
    const styleIds = evt.styleIds as Uint32Array;
    const styleColors = evt.styleColors as Uint8Array;
    // #5582: absent from an older wasm ⇒ empty ⇒ no finishes.
    const styleFinishes = (evt.styleFinishes as Float32Array | undefined) ?? new Float32Array(0);
    const voidKeys = evt.voidKeys as Uint32Array;
    const voidCounts = evt.voidCounts as Uint32Array;
    const voidValues = evt.voidValues as Uint32Array;
    const materialElementIds = (evt.materialElementIds as Uint32Array | undefined) ?? new Uint32Array(0);
    const materialColorCounts = (evt.materialColorCounts as Uint32Array | undefined) ?? new Uint32Array(0);
    const materialColors = (evt.materialColors as Uint8Array | undefined) ?? new Uint8Array(0);
    writeGeometryLog(`[stream] styles @ ${elapsed()}ms (${styleIds.length} styled, ${voidKeys.length} void hosts), draining ${dispatch.queued} queued chunks`);
    trace.milestone('prepass.styles');

    broadcastSetup((w) => {
      // Slice each typed array per-worker so each can be in its own
      // transfer list without conflict. The slice cost is bounded by
      // `styleIds.length * 4` bytes — under 1 MB for ~250K styles.
      try {
        const sIds = styleIds.slice();
        const sColors = styleColors.slice();
        const sFinishes = styleFinishes.slice();
        const vKeys = voidKeys.slice();
        const vCounts = voidCounts.slice();
        const vValues = voidValues.slice();
        const mIds = materialElementIds.slice();
        const mCounts = materialColorCounts.slice();
        const mColors = materialColors.slice();
        w.postMessage(
          {
            type: 'set-styles' as const,
            styleIds: sIds,
            styleColors: sColors,
            styleFinishes: sFinishes,
            voidKeys: vKeys,
            voidCounts: vCounts,
            voidValues: vValues,
            materialElementIds: mIds,
            materialColorCounts: mCounts,
            materialColors: mColors,
          },
          [
            sIds.buffer, sColors.buffer, sFinishes.buffer, vKeys.buffer, vCounts.buffer, vValues.buffer,
            mIds.buffer, mCounts.buffer, mColors.buffer,
          ],
        );
      } catch (err) {
        if (!shared) throw err;
        console.warn('[stream] set-styles dispatch failed:', err);
      }
    });
    shardPrepass.markStylesReceived();
    dispatch.stylesReady();
  }

  function columns(evt: Record<string, unknown>) {
    // Pre-pass computed the referenced-repmaps + instantiated-type-id sets
    // and the material-layer index ONCE (issue #957 / #563). Forward to
    // every worker so its first batch skips the per-worker full-file
    // rebuild. Small (id sets + one record per material-associated element),
    // so a per-worker structured-clone slice is cheap; each slice goes in
    // its own transfer list. Must reach workers AFTER set-entity-index
    // (whose setter clears these caches) — the pre-pass emits this event
    // after `entity-index` and workers handle messages FIFO, so it holds.
    const referencedRepmaps = evt.referencedRepmaps as Uint32Array;
    const instantiatedTypeIds = evt.instantiatedTypeIds as Uint32Array;
    // #1623 Phase 3 don't-bake plan (RepresentationMap ids repeated >= 2x).
    // Absent on older pre-pass builds -> empty, so the batch never arms.
    const mappedInstancePlan = (evt.mappedInstancePlan as Uint32Array | undefined) ?? new Uint32Array(0);
    const mliElementIds = evt.mliElementIds as Uint32Array;
    const mliAxis = evt.mliAxis as Uint32Array;
    const mliLayerCounts = evt.mliLayerCounts as Uint32Array;
    const mliDirectionSense = evt.mliDirectionSense as Float64Array;
    const mliOffset = evt.mliOffset as Float64Array;
    const mliLayerMaterialIds = evt.mliLayerMaterialIds as Uint32Array;
    const mliLayerThicknesses = evt.mliLayerThicknesses as Float64Array;
    writeGeometryLog(`[stream] prepass-columns @ ${elapsed()}ms (${referencedRepmaps.length} repmaps, ${instantiatedTypeIds.length} inst-types, ${mliElementIds.length} layer-elems)`);
    const postPrepassColumns = () => {
      broadcastSetup((w) => {
        try {
          const rRepmaps = referencedRepmaps.slice(), rTypeIds = instantiatedTypeIds.slice();
          const rMappedPlan = mappedInstancePlan.slice(), mIds = mliElementIds.slice();
          const mAxis = mliAxis.slice(), mCounts = mliLayerCounts.slice();
          const mDir = mliDirectionSense.slice(), mOff = mliOffset.slice();
          const mMatIds = mliLayerMaterialIds.slice(), mThick = mliLayerThicknesses.slice();
          const gp = globalPlanColumns(evt, globalPlan);
          const transfers: ArrayBuffer[] = [
            rRepmaps.buffer, rTypeIds.buffer, rMappedPlan.buffer,
            mIds.buffer, mAxis.buffer, mCounts.buffer, mDir.buffer, mOff.buffer, mMatIds.buffer, mThick.buffer,
          ];
          if (gp.mappedInstanceCounts && gp.mappedInstanceCounts.buffer instanceof ArrayBuffer) {
            transfers.push(gp.mappedInstanceCounts.buffer);
          }
          w.postMessage(
            {
              type: 'set-prepass-columns' as const,
              referencedRepmaps: rRepmaps, instantiatedTypeIds: rTypeIds,
              mappedInstancePlan: rMappedPlan, ...gp,
              mliElementIds: mIds, mliAxis: mAxis, mliLayerCounts: mCounts,
              mliDirectionSense: mDir, mliOffset: mOff, mliLayerMaterialIds: mMatIds, mliLayerThicknesses: mThick,
            },
            transfers,
          );
        } catch (err) {
          prepassColumnsFailed = true;
          console.warn('[stream] set-prepass-columns dispatch failed:', err);
        }
      });
      if (globalPlan) { // armed, or counts that do not match the plan, or skipped past the job cap; a held pool hears it when the columns are released
        globalPlanSkipped = globalPlanSkip(evt); if (globalPlanSkipped) { trace.milestone('prepass.keyPlanSkipped'); writeGeometryLog(`[stream] global instance plan skipped (${globalPlanSkipped}) @ ${elapsed()}ms: per-batch instancing, as off`); }
        const armed = globalPlanArmed(evt);
        heldPlanReport = setupLog.holding ? armed : null;
        if (!setupLog.holding) options?.onGlobalInstancingDecision?.(armed && !prepassColumnsFailed);
      }
    };
    if (sparse?.ready === false) dispatch.deferColumns(postPrepassColumns);
    else postPrepassColumns();

    // Not a dispatch gate (see dispatchJobsChunk); the pre-pass emits this before the first jobs chunk, so drain
    // here only for symmetry with the other post-scan events in case chunks were queued behind styles/index.
    dispatch.drain();
  }

  function finish(shardActive: boolean) {
    if (setupLog.holding) {
      setupLog.release();
      if (heldPlanReport !== null) options?.onGlobalInstancingDecision?.(heldPlanReport && !prepassColumnsFailed); // the held posts ran in release()
      dispatch.drain();
    }
    dispatch.finish(shardActive);
  }

  return { deliverEntityIndex, styles, columns, finish, noteBlobTexture, get globalPlanSkipped() { return globalPlanSkipped; } };
}

/**
 * A recorded `set-entity-index` setup (#4884). Built OUTSIDE `deliverEntityIndex`
 * on purpose: a replay closure created in that scope would keep the pre-pass's
 * transferred id/start/length columns (12 B per entity, ~180 MB on a 1 GB file)
 * alive for the whole load, where before they were collectable right after the
 * copy into the shared buffers. This one captures only its `columns` factory.
 */
export function entityIndexSetup(
  columns: () => { ids: Uint32Array; starts: Uint32Array; lengths: Uint32Array },
): (w: Worker) => void {
  return (w) => {
    try {
      w.postMessage({ type: 'set-entity-index' as const, ...columns() });
    } catch (err) {
      console.warn('[stream] set-entity-index dispatch failed:', err);
    }
  };
}

interface PrepassRequest {
  prepassWorker: Worker;
  options?: ProcessParallelOptions;
  shared: boolean;
  sharedBuffer: SharedArrayBuffer | null;
  snapshot?: ArrayBuffer;
  sparse: SparsePool | null;
  globalPlan: boolean;
  visibilityFilter?: ProcessParallelOptions['visibilityFilter'];
}

export function postStreamingPrepass(
  request: PrepassRequest,
  indexColumns?: { ids: Uint32Array; starts: Uint32Array; lengths: Uint32Array; classes: Uint8Array },
): void {
  const { prepassWorker, options, shared, sharedBuffer, snapshot, sparse, globalPlan, visibilityFilter } = request;
  // Dispatch the streaming pre-pass.
  // chunk_size = 50K is a deliberate compromise:
  //   • small enough that the FIRST chunk (always a tiny one — bounded by
  //     META_EMIT_JOB_THRESHOLD ≈ 50 jobs from the Rust side) reaches workers
  //     within ~1.5 s for fast TTFG;
  //   • large enough that subsequent chunks make few Rust→JS callbacks
  //     and few worker postMessages — each call into processGeometryBatch
  //     has fixed setup cost that compounds badly when invoked 30+ times.
  // Per-chunk fan-out (see `dispatchJobsChunkInternal`) splits each chunk
  // evenly across all workers so parallelism is preserved at every chunk.
  if (indexColumns) {
    // The id/start/length columns are SharedArrayBuffer-backed (two-phase
    // stitch): they CANNOT go on the transfer list (transferring a SAB
    // throws) and don't need to — postMessage shares the SAB for free.
    // `classes` is a plain exact-size buffer and is the pre-pass worker's
    // alone from here, so it still transfers (a structured clone would
    // double its transient memory).
    const transfers: ArrayBuffer[] = [];
    for (const column of [
      indexColumns.ids.buffer,
      indexColumns.starts.buffer,
      indexColumns.lengths.buffer,
      indexColumns.classes.buffer,
    ]) {
      if (typeof SharedArrayBuffer === 'undefined' || !(column instanceof SharedArrayBuffer)) {
        transfers.push(column as ArrayBuffer);
      }
    }
    prepassWorker.postMessage({
      type: 'prepass-streaming-sharded',
      sourceFingerprint: options?.sourceFingerprint, ...globalKeyPlanningField(globalPlan),
      sharedBuffer: sharedBuffer!,
      chunkSize: 50_000,
      ...(visibilityFilter?.disabledTypes ? { disabledTypes: visibilityFilter.disabledTypes } : {}),
      ...(visibilityFilter?.skipTypeGeometry ? { skipTypeGeometry: true } : {}),
      indexIds: indexColumns.ids,
      indexStarts: indexColumns.starts,
      indexLengths: indexColumns.lengths,
      indexClasses: indexColumns.classes, ...(sparse && !sparse.ready ? { emitSparseFacts: true } : {}),
    }, transfers);
  } else {
    prepassWorker.postMessage({
      type: 'prepass-streaming',
      sourceFingerprint: shared ? options?.sourceFingerprint : undefined, ...globalKeyPlanningField(globalPlan),
      sharedBuffer: sharedBuffer ?? snapshot,
      chunkSize: 50_000,
      ...(sparse && !sparse.ready ? { emitSparseFacts: true } : {}),
      ...(visibilityFilter?.disabledTypes ? { disabledTypes: visibilityFilter.disabledTypes } : {}),
      ...(visibilityFilter?.skipTypeGeometry ? { skipTypeGeometry: true } : {}),
    });
  }
}
