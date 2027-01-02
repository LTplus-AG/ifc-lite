/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The sharded pre-pass of `processParallel` (large files, shard scan on): the
 * pool's idle geometry workers scan the file in shards, the host stitches
 * their columns into the entity index, the styled items are resolved in
 * slices across the pool, and worker 0 finalizes the merged styles. Each
 * phase that waits on one worker's reply is bounded (#4902): a silent shard
 * scan falls back to the serial pre-pass, a silent style slice or finalize
 * replaces the worker and carries on with what answered.
 *
 * One instance per load. It does nothing until {@link ShardedPrepass.start};
 * a load below the shard threshold never starts it. Its bounded waits arm on
 * the load's {@link PhaseBoundTimers}, which the host clears at teardown.
 */

import type { LoadTrace } from '@ifc-lite/load-trace';
import { unpackShardResultMessage } from './geometry-parallel-ooc-dispatch.js';
import {
  PREPASS_CLASS_STYLED_ITEM, PREPASS_CLASS_INDEXED_COLOUR_MAP, PREPASS_CLASS_MATERIAL_DEF_REPR,
  PREPASS_CLASS_REL_ASSOCIATES_MATERIAL, PREPASS_CLASS_REL_VOIDS, PREPASS_CLASS_REL_FILLS, PREPASS_CLASS_REL_AGGREGATES,
  PREPASS_CLASS_REL_DEFINES_BY_TYPE, extractPrepassSpanLists,
} from './prepass-routing.js';
import { mergeShardStyleSlices, type MergedShardStyles, type StylesSlice } from './shard-style-merge.js';
import { stitchShards, type ShardColumns, type StitchedShards } from './shard-stitch.js';
import { collectTransferableBuffers } from './worker-post.js';
import { writeGeometryLog } from './stderr-log.js';
import type { FileShardBlockPiece } from './shard-stitch-index.js';
import type { GateTracker, PhaseBoundTimers } from './stall-phase.js';

/** What the sharded pre-pass needs from the load that runs it. */
export interface ShardedPrepassHost {
  /** The pool; a replaced worker takes its predecessor's slot. */
  readonly workers: readonly Worker[];
  readonly sourceSessionId: string;
  readonly fileSizeMB: number;
  /** The load reads a `File`: shard scans then also return its compressed block pieces. */
  readonly fromFile: boolean;
  readonly trace: LoadTrace;
  readonly gateTracker: GateTracker;
  readonly phaseBoundTimers: PhaseBoundTimers;
  /** The pool's trace span, the parent of the shard spans. */
  poolSpan(): number;
  /** Milliseconds since the load started, for the log. */
  elapsed(): number;
  sharedBuffer(): SharedArrayBuffer | null;
  /** The pre-pass `meta` event, once it arrived: finalize seeds its decoder with the plane-angle unit. */
  meta(): { planeAngleToRadians?: number } | null;
  /** Replace a worker that stayed silent in a pre-worker phase. */
  replaceWorker(index: number, reason: string): void;
  /** Record a pre-worker phase failure in the load's diagnostics. */
  noteFailure(reason: string): void;
  /** Fall back to the serial pre-pass. */
  startSerialPrepass(): void;
  /** The shards stitched into a non-empty index: deliver it and start the pre-pass over it. */
  onStitched(stitched: StitchedShards, pieces: FileShardBlockPiece[] | null): void;
  /** Feed the pre-pass an empty styles event, so every held chunk drains with default colours. */
  replayEmptyStyles(): void;
}

/** Support spans extracted from the shard classes, carried to the styles finalize. */
interface SupportSpans {
  colourMapSpans: Uint32Array; materialDefSpans: Uint32Array;
  relMaterialSpans: Uint32Array; voidSpans: Uint32Array;
  fillsSpans: Uint32Array; aggregateSpans: Uint32Array;
  definesByTypeSpans: Uint32Array;
}

export class ShardedPrepass {
  /**
   * The styles reached the load, through finalize or the serial pre-pass
   * (#4902): a late finalize reply must not reopen that gate, and the
   * finalize bound is moot.
   */
  finalizeSettled = false;
  private readonly shardResults: (ShardColumns | null)[] = [];
  private readonly fileBlockPieces: (FileShardBlockPiece | null)[] = [];
  private shardResultsRemaining = 0;
  private shardScanDispatchedAt = -1;
  private shardScanSpan = -1;
  /** #4902: settles once, normally or via the bounded-wait timeout. */
  private shardScanSettled = false;
  private stylesSlicesSettled = false;
  /** Shard-resolved styled-item slices (see {@link onAllStyleSlicesReceived}). */
  private readonly stylesSliceResults: (StylesSlice | null)[] = [];
  private stylesSlicesRemaining = 0;
  private supportSpans: SupportSpans | null = null;
  /**
   * Deferred finalize: needs BOTH the merged style slices and the meta event's
   * planeAngleToRadians (finalize seeds its decoder with it, exactly like the
   * serial styles block).
   */
  private mergedStylesForFinalize: MergedShardStyles | null = null;
  private finalizeDispatched = false;

  constructor(private readonly host: ShardedPrepassHost) {}

  /**
   * Kick off the shard scans on the idle workers (before the pre-pass
   * worker's single scan). The workers' tail-promise serialiser runs them
   * after their `init`. `dispatchScans` posts them and returns how many.
   */
  start(sourceBytes: number, dispatchScans: () => number): void {
    const { host } = this;
    this.shardScanDispatchedAt = host.elapsed();
    const dispatched = dispatchScans();
    this.shardResults.length = dispatched;
    this.fileBlockPieces.length = dispatched;
    this.fileBlockPieces.fill(null);
    this.shardResultsRemaining = dispatched;
    this.shardScanSpan = host.trace.begin('geometry.shardScan', { shards: dispatched }, host.poolSpan());
    host.gateTracker.markShardScanStarted();
    writeGeometryLog(`[stream][shard] dispatching ${dispatched} ${host.fromFile ? 'file-' : ''}shard scans over ${(sourceBytes / (1024 * 1024)).toFixed(1)}MB @ ${this.shardScanDispatchedAt}ms`);
    // #4902 bound: falls back to the serial pre-pass, same as an unresolved
    // stitch (`onAllShardsReceived`'s `!stitched` branch) — see stall-phase.ts.
    host.phaseBoundTimers.arm(host.fileSizeMB, () => this.shardScanSettled, () => {
      this.shardScanSettled = true;
      host.gateTracker.markShardScanDone();
      console.warn(`[stream][shard] ${this.shardResultsRemaining}/${dispatched} shard scan(s) silent — falling back to the serial pre-pass (#4902)`);
      host.trace.end(this.shardScanSpan, { fallback: true });
      host.noteFailure('shard-scan-timeout');
      for (let i = 0; i < dispatched; i++) {
        if (this.shardResults[i] === undefined) host.replaceWorker(i, 'shard-scan-timeout'); // null: a refused window answered
      }
      this.shardResults.length = 0;
      this.fileBlockPieces.length = 0;
      host.startSerialPrepass();
    });
  }

  markStylesReceived(): void {
    this.finalizeSettled = true;
    if (this.finalizeDispatched) this.host.phaseBoundTimers.clearAll();
  }

  /** A worker's `shard-result`. */
  onShardResult(msg: Record<string, unknown>, workerIndex: number): void {
    if (this.shardScanSettled) return;
    const si = msg.shardIndex as number;
    const unpacked = unpackShardResultMessage(msg);
    this.shardResults[si] = unpacked.columns;
    this.fileBlockPieces[si] = unpacked.blockPiece;
    if (this.host.trace.enabled) this.host.trace.span('geometry.shardScanReceived', () => {}, { worker: workerIndex, shard: si }, this.shardScanSpan);
    this.shardResultsRemaining--;
    writeGeometryLog(`[stream][shard] worker[${workerIndex}] shard ${si} done @ ${this.host.elapsed()}ms (${(msg.ids as Uint32Array | undefined)?.length ?? 'no window'} entities, remaining=${this.shardResultsRemaining})`);
    if (this.shardResultsRemaining === 0) this.onAllShardsReceived();
  }

  /** The load was aborted: no shard result counts any more, and the shard columns are released. */
  abort(): void {
    this.shardScanSettled = true;
    this.host.phaseBoundTimers.clearAll();
    this.shardResults.length = 0;
    this.fileBlockPieces.length = 0;
  }

  private onAllShardsReceived(): void {
    const { host } = this;
    // A late straggler shard result may land after the #4902 bound already fell back.
    if (this.shardScanSettled) return;
    this.shardScanSettled = true;
    // Only one shard phase waits at a time. Retire its bound before arming the next.
    host.phaseBoundTimers.clearAll();
    host.gateTracker.markShardScanDone();
    host.trace.end(this.shardScanSpan);
    const shardResults = this.shardResults, fileBlockPieces = this.fileBlockPieces;
    const shards = shardResults.every(Boolean) ? shardResults as ShardColumns[] : null; // null: a window refused
    const pieces = host.fromFile && fileBlockPieces.length === shardResults.length && fileBlockPieces.every(Boolean)
      ? fileBlockPieces.slice() as FileShardBlockPiece[]
      : null;
    const stitched = shards && host.trace.span('shard.stitch', () => stitchShards(shards), undefined, host.poolSpan());
    // Release per-shard raw arrays & compressed pieces (~200-600 MiB on 1 GB+ files) before meshing.
    shardResults.length = 0;
    fileBlockPieces.length = 0;
    if (!stitched || stitched.ids.length === 0) {
      console.warn(`[stream][shard] stitch fallback (${stitched ? 'no entities' : shards ? 'handoff not found' : 'unconfirmed window'}) — serial pre-pass`);
      host.startSerialPrepass();
      return;
    }
    writeGeometryLog(`[stream][shard] stitched ${stitched.ids.length} entities @ ${host.elapsed()}ms (shard scan started @ ${this.shardScanDispatchedAt}ms)`);
    host.onStitched(stitched, pieces);
  }

  /**
   * Resolve the styled items across the pool, two slices per worker, and keep
   * the support spans for the finalize. Runs once the stitched index reached
   * the workers and the source is in `sab`.
   */
  fanOutStyleSlices(sab: SharedArrayBuffer, stitched: StitchedShards): void {
    const { host } = this;
    const spanLists = extractPrepassSpanLists(stitched.classes, stitched.ids, stitched.starts, stitched.lengths);
    this.supportSpans = {
      colourMapSpans: spanLists.get(PREPASS_CLASS_INDEXED_COLOUR_MAP)!,
      materialDefSpans: spanLists.get(PREPASS_CLASS_MATERIAL_DEF_REPR)!,
      relMaterialSpans: spanLists.get(PREPASS_CLASS_REL_ASSOCIATES_MATERIAL)!,
      voidSpans: spanLists.get(PREPASS_CLASS_REL_VOIDS)!,
      fillsSpans: spanLists.get(PREPASS_CLASS_REL_FILLS)!,
      aggregateSpans: spanLists.get(PREPASS_CLASS_REL_AGGREGATES)!,
      definesByTypeSpans: spanLists.get(PREPASS_CLASS_REL_DEFINES_BY_TYPE)!,
    };
    const styledSpans = spanLists.get(PREPASS_CLASS_STYLED_ITEM)!;
    const styledCount = styledSpans.length / 3;
    const workers = host.workers;
    const sliceCount = workers.length * 2;
    writeGeometryLog(`[stream][shard] ${styledCount} styled items -> ${sliceCount} style slices @ ${host.elapsed()}ms`);
    this.stylesSliceResults.length = sliceCount;
    this.stylesSlicesRemaining = sliceCount;
    for (let i = 0; i < sliceCount; i++) {
      const from = Math.floor((i * styledCount) / sliceCount) * 3;
      const to = i + 1 === sliceCount ? styledCount * 3 : Math.floor(((i + 1) * styledCount) / sliceCount) * 3;
      const slice = styledSpans.slice(from, to);
      workers[i % workers.length].postMessage(
        { type: 'resolve-styles-shard' as const, sourceSessionId: host.sourceSessionId, sharedBuffer: sab, sliceIndex: i, spans: slice },
        [slice.buffer],
      );
    }
    host.phaseBoundTimers.arm(host.fileSizeMB, () => this.stylesSlicesSettled, () => {
      console.warn(`[stream][shard] ${this.stylesSlicesRemaining}/${sliceCount} style slice(s) silent — proceeding with the slices that answered (#4902)`);
      host.noteFailure('style-slice-timeout');
      const hungWorkers = new Set<number>();
      for (let i = 0; i < sliceCount; i++) if (!this.stylesSliceResults[i]) hungWorkers.add(i % workers.length);
      for (const idx of hungWorkers) host.replaceWorker(idx, 'style-slice-timeout');
      this.stylesSlicesRemaining = 0;
      this.onAllStyleSlicesReceived();
    });
  }

  /** A worker's `styles-shard-result`. */
  onStyleSlice(msg: Record<string, unknown>, workerIndex: number): void {
    const si = msg.sliceIndex as number;
    this.stylesSliceResults[si] = {
      orphanIds: msg.orphanIds as Uint32Array,
      orphanColors: msg.orphanColors as Float32Array,
      geomIds: msg.geomIds as Uint32Array,
      geomColors: msg.geomColors as Float32Array,
      geomFinishes: msg.geomFinishes as Float32Array | undefined, // #5582
      error: msg.error as string | undefined,
    };
    this.stylesSlicesRemaining--;
    writeGeometryLog(`[stream][shard] worker[${workerIndex}] style slice ${si} done @ ${this.host.elapsed()}ms (${(msg.geomIds as Uint32Array).length} geometry styles, remaining=${this.stylesSlicesRemaining})`);
    if (this.stylesSlicesRemaining === 0) {
      this.onAllStyleSlicesReceived();
    }
  }

  /**
   * Merge the shard-resolved style maps IN SLICE ORDER with first-wins per id
   * (reproducing the serial resolver's file-order precedence) and queue the
   * finalize call on geometry worker 0 when the metadata is ready.
   */
  private onAllStyleSlicesReceived(): void {
    // A late straggler slice may land after the #4902 bound already merged.
    if (this.stylesSlicesSettled) return;
    this.stylesSlicesSettled = true;
    this.host.phaseBoundTimers.clearAll();
    this.mergedStylesForFinalize = mergeShardStyleSlices(this.stylesSliceResults);
    writeGeometryLog(`[stream][shard] styles merged: ${this.mergedStylesForFinalize.geomIds.length} geometry + ${this.mergedStylesForFinalize.orphanIds.length} orphan @ ${this.host.elapsed()}ms`);
    this.maybeDispatchFinalize();
  }

  /**
   * Dispatch the styles finalize to geometry worker 0 once BOTH the merged
   * style slices and the meta event (for planeAngleToRadians) are in. Worker 0
   * already holds the entity index (set-entity-index preceded the style
   * slices, FIFO), and is idle until the first jobs drain — which itself
   * waits on the styles event this call produces.
   */
  maybeDispatchFinalize(): void {
    const { host } = this;
    const meta = host.meta();
    if (this.finalizeDispatched || !this.mergedStylesForFinalize || !this.supportSpans || !meta) return;
    this.finalizeDispatched = true;
    const m = this.mergedStylesForFinalize;
    const spans = this.supportSpans;
    this.mergedStylesForFinalize = null;
    this.supportSpans = null;
    const message = {
      type: 'finalize-styles' as const, sourceSessionId: host.sourceSessionId,
      sharedBuffer: host.sharedBuffer()!,
      orphanIds: m.orphanIds,
      orphanColors: m.orphanColors,
      geomIds: m.geomIds,
      geomColors: m.geomColors,
      geomFinishes: m.geomFinishes,
      ...spans,
      planeAngleToRadians: meta.planeAngleToRadians ?? 1,
    };
    host.workers[0].postMessage(message, collectTransferableBuffers(message));
    writeGeometryLog(`[stream][shard] styles finalize dispatched to worker[0] @ ${host.elapsed()}ms`);
    // #4902 bound: replay the empty-styles event (stall-phase.ts) so every
    // held chunk drains with default colours instead of never draining.
    host.phaseBoundTimers.arm(host.fileSizeMB, () => this.finalizeSettled, () => {
      this.finalizeSettled = true;
      console.warn('[stream][shard] styles finalize silent — draining with default colours (#4902)');
      host.noteFailure('styles-finalize-timeout');
      // worker[0] is the sole target of `finalize-styles`; replace it before
      // the fallback drains chunks, or its still-wedged FIFO queue would
      // never consume the `stream-chunk`/`stream-end` the drain sends it.
      host.replaceWorker(0, 'styles-finalize-timeout');
      host.replayEmptyStyles();
    });
  }
}
