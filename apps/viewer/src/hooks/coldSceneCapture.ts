/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-load finished-scene capture arming. Kept slim and free of snapshot
 * decoding / IDB chunk imports so the viewer's eager bundle does not pull in
 * the legacy cache-hit adoption module (`sceneSnapshotLoad.ts`).
 */

import { importOptionalChunk } from '../lib/chunk-version-skew.js';
import type { Renderer, SceneContents, SceneSnapshot } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { useViewerStore } from '../store/index.js';
import {
  lastFinalFitBounds,
  sceneSnapshotKey,
  setPendingColdCapture,
  withdrawPendingColdCapture,
} from '../components/viewer/sceneSnapshotOwnership.js';
import { readPerfFlag } from '../lib/perf/flags.js';
import type { CapturedScene, SnapshotEntry, SnapshotWriteOutcome } from './sceneSnapshotWrite.js';
import type { WriteOpfsColdSnapshotParams } from './opfsSnapshotWrite.js';

/**
 * Merged flat geometry a capture may keep from the swap until it is stored.
 * Above it the capture is skipped (`over-cap`).
 */
export const SNAPSHOT_CAPTURE_MAX_BYTES = 64 * 1024 * 1024;

/** On by default; `perf.sceneSnapshot=0` (or `__IFC_LITE_SCENE_SNAPSHOT = 0`) turns it off. */
export function snapshotsEnabled(): boolean {
  const raw = readPerfFlag('sceneSnapshot');
  return raw === undefined || raw === null || raw === 1 || raw === true;
}

export function snapshotKey(scene: SceneContents): string {
  return sceneSnapshotKey(scene.sceneSnapshotPolicy());
}

/** Level display moves pieces at arrival, so the batches would not be the cached geometry. */
export function sceneMatchesCachedGeometry(): boolean {
  return useViewerStore.getState().appliedEntityLevelOffsets.size === 0;
}

function mergedBytes(snapshot: SceneSnapshot): number {
  let bytes = 0;
  for (const b of snapshot.batches) {
    bytes += b.vertexData.byteLength + b.indices.byteLength + (b.lod1Indices?.byteLength ?? 0) + b.expressIds.byteLength + b.ordinals.byteLength;
  }
  return bytes;
}

export function noteSnapshotSkip(trace: LoadTrace, outcome: 'not-armed' | 'not-captured', reason: string): void {
  const now = performance.now();
  trace.record('cache.writeSceneSnapshot', now, now, { outcome, reason });
}

/**
 * Arm the capture of the next finalize. At the swap, keep the scene with the
 * fit and type-visibility key it was built under, or nothing when it is not
 * the cached geometry. Synchronous at the swap; all later work is deferred.
 */
export function armSceneCapture(
  renderer: Renderer,
  isStale: () => boolean,
  trace: LoadTrace,
  onCaptured: (captured: CapturedScene) => void,
  loadFailed: () => boolean = () => false,
): void {
  renderer.getScene().captureNextFinalize((snapshot: SceneSnapshot, sources: readonly MeshData[], sceneUnchanged: () => boolean) => {
    const camera = renderer.getCamera();
    const sceneBounds = camera.getSceneBounds();
    const fitBounds = lastFinalFitBounds();
    const skipped = isStale() ? 'superseded' : loadFailed() ? 'load-failed' : mergedBytes(snapshot) > SNAPSHOT_CAPTURE_MAX_BYTES ? 'over-cap'
      : !sceneBounds ? 'no-scene-bounds' : !fitBounds ? 'no-fit-bounds' : !sceneMatchesCachedGeometry() ? 'level-offsets' : null;
    if (skipped || !sceneBounds || !fitBounds) return noteSnapshotSkip(trace, 'not-captured', skipped ?? 'no-bounds');
    onCaptured({
      snapshot,
      sources,
      key: snapshotKey(renderer.getScene()),
      fit: { fitBounds, sceneBounds, orbitAnchorBounds: camera.getOrbitAnchorBounds() },
      policyNow: () => renderer.getScene().sceneSnapshotPolicy(),
      loadFailed,
      changedSince: () => (!sceneUnchanged() ? 'scene-changed' : !sceneMatchesCachedGeometry() ? 'level-offsets' : null),
    });
  }, (dropped) => noteSnapshotSkip(trace, 'not-captured', dropped));
}

/** Begin the pending write's span at the swap and hand the capture to the deferred writer. */
export function writeWhenSettled(
  captured: CapturedScene,
  entry: Promise<SnapshotEntry | null>,
  isStale: () => boolean,
  trace: LoadTrace,
  modelId: string | null,
): void {
  const span = trace.begin('cache.writeSceneSnapshot', { batches: captured.snapshot.batches.length });
  const model = modelId === null ? undefined : useViewerStore.getState().models.get(modelId);
  const swap = { hadRecord: model !== undefined, store: model?.ifcDataStore ?? null };
  void importOptionalChunk(() => import('./sceneSnapshotWrite.js'), err => {
    console.warn('[useIfcCache] Scene snapshot writer did not load:', err);
  }).then(writer => {
    if (writer) return writer.writeCapturedScene(captured, entry, isStale, trace, span, modelId, swap);
    trace.end(span, { outcome: 'failed', reason: 'writer-load' });
  });
}

/** A cold load's capture: the entry it belongs to is known only once the load's cache write committed. */
export interface ColdSceneCapture {
  /** The committed entry, or null when nothing was written; pass `allowLegacyFallback` only when OPFS write fell back to IDB. */
  entryWritten(entry: SnapshotEntry | null, options?: { allowLegacyFallback?: boolean }): void;
}

/** Which loads keep their finished scene (W2): primary loads the cache plan writes, without textures the format cannot hold. */
export function coldCaptureEligible(load: { primary: boolean; shouldCache: boolean; textured: boolean }): boolean {
  return load.primary && load.shouldCache && !load.textured;
}

/**
 * Capture the scene a primary cold load is about to stream, so the first reopen
 * adopts it instead of streaming the hit (W2). Never awaits on the load's path.
 */
export function armColdSceneCapture(
  isStale: () => boolean,
  trace: LoadTrace,
  modelId: string,
  opfs?: { onCaptured: (captured: CapturedScene) => void; skipLegacyWrite?: boolean },
): ColdSceneCapture {
  let settleEntry!: (entry: SnapshotEntry | null) => void;
  const entry = new Promise<SnapshotEntry | null>((resolve) => { settleEntry = resolve; });
  if (!snapshotsEnabled() || !sceneMatchesCachedGeometry()) {
    noteSnapshotSkip(trace, 'not-armed', snapshotsEnabled() ? 'level-offsets' : 'snapshots-off');
    return { entryWritten: (written) => settleEntry(written) };
  }
  const loadFailed = () => useViewerStore.getState().models.get(modelId)?.loadState === 'error';
  let stopWatching = () => {};
  let latestCaptured: CapturedScene | null = null;
  let legacyEnabled = !opfs?.skipLegacyWrite;
  let legacyStarted = false;
  const startLegacyWrite = (captured: CapturedScene) => {
    if (legacyStarted) return;
    legacyStarted = true;
    writeWhenSettled(captured, entry, isStale, trace, modelId);
  };
  const end = (outcome: 'not-armed', reason: string) => { stopWatching(); noteSnapshotSkip(trace, outcome, reason); };
  const pending = {
    arm: (renderer: Renderer) => {
      stopWatching();
      if (isStale()) return noteSnapshotSkip(trace, 'not-armed', 'superseded');
      armSceneCapture(renderer, isStale, trace, (captured) => {
        latestCaptured = captured;
        opfs?.onCaptured(captured);
        if (legacyEnabled) startLegacyWrite(captured);
      }, loadFailed);
    },
    replaced: () => end('not-armed', 'superseded'),
    notStreamed: () => end('not-armed', 'not-streamed'),
  };
  setPendingColdCapture(pending);
  stopWatching = useViewerStore.subscribe(() => {
    if (loadFailed() && withdrawPendingColdCapture(pending)) end('not-armed', 'load-failed');
  });
  return {
    entryWritten: (written, options) => {
      if (withdrawPendingColdCapture(pending)) end('not-armed', 'no-geometry');
      if (written && options?.allowLegacyFallback) {
        legacyEnabled = true;
        if (latestCaptured) startLegacyWrite(latestCaptured);
      }
      settleEntry(written);
    },
  };
}

/** Lazily load and run the off-path OPFS snapshot writer (keeps its chunk map out of eager `useIfcLoader`). */
export async function writeOpfsCapturedScene(params: WriteOpfsColdSnapshotParams): Promise<SnapshotWriteOutcome> {
  const writer = await importOptionalChunk(() => import('./opfsSnapshotWrite.js'), error => {
    console.warn('[OPFS Cache] Snapshot writer unavailable:', error);
  });
  return writer ? writer.writeOpfsColdSnapshot(params) : 'failed';
}
