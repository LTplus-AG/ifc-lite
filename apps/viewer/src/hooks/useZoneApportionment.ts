/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Orchestrates VOLUME apportionment for zone straddlers (issue #2508, item 1) —
 * the gather-and-run step, the way `useZoneAssignmentSync` owns v1's and
 * `useClash` owns clash's, while `zonesSlice` only holds state.
 *
 * Three things this deliberately does NOT do:
 *
 *  - **Run on load.** There is no effect here and nothing subscribes. Clipping
 *    is memory-bandwidth bound (more workers gave zero speedup, threaded wasm
 *    measured 0.87x), so the only lever is doing less of it. It runs when a
 *    user asks, over straddlers only, and the answer is cached.
 *  - **Clear the cache on a zone edit.** Entries carry the `zoneSetRevision`
 *    they were computed against and every read goes through `validEntry`. A
 *    forgotten clear is invisible; a forgotten check is impossible.
 *  - **Guess a volume it cannot prove.** An element only apportions when the
 *    mesher certified a single closed orientable solid (#1891/#1993). The rest
 *    are recorded with a REASON, so a per-zone total can say what it left out
 *    instead of quietly omitting it.
 *
 * Federation is free: the renderer's `Scene` is shared across every loaded
 * model and is already keyed by the same federated global id `zoneAssignments`
 * uses, so this walks one map rather than N.
 */

import { useCallback } from 'react';
import { useViewerStore } from '@/store';
import { geometryVolumesSurviveAlignment } from '@/lib/compare/alignmentTrust';
import {
  apportionElementVolume,
  volumeGateVerdict,
  zoneSetRevision,
  PROVED_VOLUME_AGREEMENT_REL,
  type ApportionmentRefusal,
  type ElementApportionment,
  type ElementMeshPiece,
  type ZoneApportionmentEntry,
} from '../lib/zones/index.js';
import type { ZoneSet } from '../lib/zones/types.js';
import { captureZoneResultInputs, recordZoneResultSource } from '@/lib/zones/result-source';
import { storedFlatElements } from '@/lib/geometry-backing/stored-flat-evidence';
import { ModelShapesChangedError } from '@/lib/geometry-backing/stored-flat-meshes';
import {
  assertNoDisplacedStoredModels,
  assertNoUnreadStoredModels,
  awaitZoneSceneReady,
  readZoneStoredPieces,
  resolveZoneMeshPieces,
  verifyZoneStoredPieces,
  type ZoneStoredPieces,
} from '@/lib/zones/zone-stored-meshes';
import { recomputeZoneAssignmentsNow } from './useZoneAssignmentSync';

/**
 * The kernel's proved volumes, and the elements whose stored volume federation
 * alignment invalidated.
 *
 * Read from each model's `geometryResult`, not from the Scene: the Scene's
 * per-entity extraction rebuilds `MeshData` and does not carry
 * `geometryVolume` through, so asking it would refuse every element in a
 * colour-merged batch.
 *
 * The two-map shape exists because ABSENCE is ambiguous otherwise. A model with
 * `federationAlignmentStatus` of `'same-crs'` or `'reprojected'` had every
 * vertex re-baked through a map carrying a scale (#1993), so its stored volumes
 * describe geometry at a size that is no longer drawn — while the clipper
 * measures the size that IS drawn. Merging them anyway makes the gate's 1%
 * agreement test fail for the wrong reason (or, under 1%, pass against a stale
 * magnitude). Simply omitting them would be read as "never proved". So they are
 * named, and refused as `'rescaled-by-alignment'`.
 */
export interface ProvedVolumes {
  /** `globalId -> proved enclosed volume (m3)`, trustworthy models only. */
  byGlobalId: Map<number, number>;
  /** Global ids whose model was re-baked; their stored volume is unusable. */
  rescaled: Set<number>;
}

/** Exported for the alignment-trust test: the branch that decides whether a
 *  model's stored volumes may be used at all is not observable from
 *  `apportionOne` in a headless runner, where the missing renderer refuses
 *  every element with `'no-geometry'` first. */
export function gatherProvedVolumes(): ProvedVolumes {
  const state = useViewerStore.getState();
  const byGlobalId = new Map<number, number>();
  const rescaled = new Set<number>();
  const absorb = (
    result: { meshes?: Array<{ expressId: number; geometryVolume?: number }>; instancedGeometryVolumes?: Map<number, number> } | null | undefined,
    trusted: boolean,
  ) => {
    if (!result) return;
    for (const mesh of result.meshes ?? []) {
      if (typeof mesh.geometryVolume === 'number' && Number.isFinite(mesh.geometryVolume)) {
        if (trusted) byGlobalId.set(mesh.expressId, mesh.geometryVolume);
        else rescaled.add(mesh.expressId);
      }
    }
    if (result.instancedGeometryVolumes) {
      for (const [id, v] of result.instancedGeometryVolumes) {
        if (!Number.isFinite(v)) continue;
        if (trusted) byGlobalId.set(id, v);
        else rescaled.add(id);
      }
    }
  };
  // The legacy single-model result never went through federation alignment.
  absorb(state.geometryResult, true);
  for (const model of state.models.values()) {
    const trusted = geometryVolumesSurviveAlignment(model.federationAlignmentStatus);
    absorb(model.geometryResult, trusted);
    // Reopened from a stored copy (#14770): the volumes are in the copy's table, not on meshes.
    absorb({ meshes: Array.from(storedFlatElements(state, model), ({ globalId, volume }) => ({ expressId: globalId, geometryVolume: volume })) }, trusted);
  }
  return { byGlobalId, rescaled };
}

/** World-space CPU triangles for one element, or `null` when unavailable. */
function piecesFor(globalId: number, loaded: ZoneStoredPieces | null = null): ElementMeshPiece[] | null {
  const pieces = resolveZoneMeshPieces(globalId, loaded);
  if (!pieces || pieces.length === 0) return null;
  return pieces.map((p) => ({ positions: p.positions, indices: p.indices, origin: p.origin }));
}

/** The straddlers of `zoneSet` per v1's classification — the only elements
 *  worth clipping, and the reason this stays cheap. */
export function straddlerIdsFor(zoneSetId: string): number[] {
  const assignments = useViewerStore.getState().zoneAssignments;
  const ids: number[] = [];
  for (const [globalId, record] of assignments) {
    if (record[zoneSetId]?.straddles) ids.push(globalId);
  }
  return ids;
}

export interface ApportionOneResult {
  apportionment: ElementApportionment | null;
  refusal: ApportionmentRefusal | null;
}

/** Clip ONE element against a zone set, without touching the store. Exported so
 *  the per-element path and the whole-set path share the gate rather than
 *  reimplementing it. */
export function apportionOne(
  globalId: number,
  zoneSet: ZoneSet,
  proved: ProvedVolumes,
  loaded: ZoneStoredPieces | null = null,
): ApportionOneResult {
  const pieces = piecesFor(globalId, loaded);
  const result = pieces ? apportionElementVolume(pieces, zoneSet.zones) : null;
  const verdict = volumeGateVerdict(
    proved.byGlobalId.get(globalId),
    result,
    PROVED_VOLUME_AGREEMENT_REL,
    proved.rescaled.has(globalId),
  );
  if (verdict !== 'ok' || !result) return { apportionment: null, refusal: verdict === 'ok' ? 'no-geometry' : verdict };
  return { apportionment: result, refusal: null };
}

/**
 * Apportion every straddler of `zoneSet` and write the result into the store.
 * Synchronous when meshes are resident (or pre-read via `loaded`); refuses
 * synchronously if a straddler belongs to a reopened model whose stored shapes
 * were not read first.
 */
export function computeZoneApportionmentNow(
  zoneSet: ZoneSet,
  loaded?: ZoneStoredPieces | null,
): ZoneApportionmentEntry {
  const ids = straddlerIdsFor(zoneSet.id);
  if (loaded === undefined) assertNoUnreadStoredModels(useViewerStore.getState(), ids);
  const proved = gatherProvedVolumes();
  const source = captureZoneResultInputs(zoneSet, ids);
  const byElement = new Map<number, ElementApportionment>();
  const refused = new Map<number, ApportionmentRefusal>();
  const t0 = performance.now();
  for (const globalId of ids) {
    const { apportionment, refusal } = apportionOne(globalId, zoneSet, proved, loaded ?? null);
    if (apportionment) byElement.set(globalId, apportionment);
    else if (refusal) refused.set(globalId, refusal);
  }
  const entry: ZoneApportionmentEntry = {
    revision: zoneSetRevision(zoneSet),
    byElement,
    refused,
    computedAt: Date.now(),
    elapsedMs: performance.now() - t0,
  };
  if (loaded) verifyZoneStoredPieces(loaded);
  recordZoneResultSource(entry, source, false);
  useViewerStore.getState().setZoneApportionment(zoneSet.id, entry);
  return entry;
}

/** Snapshot of zone, assignment, and model inputs across an async OPFS readback. */
function captureApportionmentSnapshot(zoneSet: ZoneSet) {
  const state = useViewerStore.getState();
  return {
    hadSet: state.zoneSets.some((s) => s.id === zoneSet.id),
    revision: zoneSetRevision(zoneSet),
    assignments: state.zoneAssignments,
    models: state.models,
    placementRevision: state.modelPlacement.revision,
    geometryContentVersion: state.geometryContentVersion,
    mutationVersion: state.mutationVersion,
  };
}

function assertApportionmentSnapshotCurrent(
  zoneSet: ZoneSet,
  before: ReturnType<typeof captureApportionmentSnapshot>,
): ZoneSet {
  const state = useViewerStore.getState();
  assertNoDisplacedStoredModels(state);
  const liveSet = state.zoneSets.find((s) => s.id === zoneSet.id);
  const setChanged = before.hadSet
    ? !liveSet || zoneSetRevision(liveSet) !== before.revision
    : Boolean(liveSet && zoneSetRevision(liveSet) !== before.revision);
  if (
    setChanged
    || state.zoneAssignments !== before.assignments
    || state.models !== before.models
    || state.modelPlacement.revision !== before.placementRevision
    || state.geometryContentVersion !== before.geometryContentVersion
    || state.mutationVersion !== before.mutationVersion
  ) {
    throw new ModelShapesChangedError({
      id: state.models.keys().next().value ?? before.models.keys().next().value ?? '',
      name: zoneSet.name,
    });
  }
  return liveSet ?? zoneSet;
}

/** Read any OPFS-stored flat meshes first, then apportion every straddler of `zoneSet`. */
export async function computeZoneApportionmentAsync(zoneSet: ZoneSet): Promise<ZoneApportionmentEntry> {
  await awaitZoneSceneReady(recomputeZoneAssignmentsNow);
  const snapshot = captureApportionmentSnapshot(zoneSet);
  const ids = straddlerIdsFor(zoneSet.id);
  const loaded = await readZoneStoredPieces(ids);
  const liveSet = assertApportionmentSnapshotCurrent(zoneSet, snapshot);
  return computeZoneApportionmentNow(liveSet, loaded);
}

/**
 * Apportion ONE element and merge it into the set's entry, so selecting a
 * straddler in the properties panel costs one element's clip rather than the
 * whole model's. Merging is only legal while the revision still matches; when
 * it does not, the stale entry is replaced rather than extended.
 */
export function computeZoneApportionmentForElement(
  zoneSet: ZoneSet,
  globalId: number,
  loaded?: ZoneStoredPieces | null,
): ApportionOneResult {
  if (loaded === undefined) assertNoUnreadStoredModels(useViewerStore.getState(), [globalId]);
  const proved = gatherProvedVolumes();
  const source = captureZoneResultInputs(zoneSet, [globalId]);
  const t0 = performance.now();
  const result = apportionOne(globalId, zoneSet, proved, loaded ?? null);
  const elapsedMs = performance.now() - t0;

  const revision = zoneSetRevision(zoneSet);
  const previous = useViewerStore.getState().zoneApportionment.get(zoneSet.id);
  const fresh = previous && previous.revision === revision;
  const byElement = new Map(fresh ? previous.byElement : undefined);
  const refused = new Map(fresh ? previous.refused : undefined);
  byElement.delete(globalId);
  refused.delete(globalId);
  if (result.apportionment) byElement.set(globalId, result.apportionment);
  else if (result.refusal) refused.set(globalId, result.refusal);

  const entry: ZoneApportionmentEntry = {
    revision,
    byElement,
    refused,
    computedAt: Date.now(),
    elapsedMs: (fresh ? previous.elapsedMs : 0) + elapsedMs,
  };
  if (loaded) verifyZoneStoredPieces(loaded);
  recordZoneResultSource(entry, source, true, fresh ? previous : undefined);
  useViewerStore.getState().setZoneApportionment(zoneSet.id, entry);
  return result;
}

/** Read any OPFS-stored flat meshes first, then apportion ONE element. */
export async function computeZoneApportionmentForElementAsync(
  zoneSet: ZoneSet,
  globalId: number,
): Promise<ApportionOneResult> {
  await awaitZoneSceneReady(recomputeZoneAssignmentsNow);
  const snapshot = captureApportionmentSnapshot(zoneSet);
  const loaded = await readZoneStoredPieces([globalId]);
  const liveSet = assertApportionmentSnapshotCurrent(zoneSet, snapshot);
  return computeZoneApportionmentForElement(liveSet, globalId, loaded);
}

/** React-facing handles for the two entry points above. */
export function useZoneApportionment() {
  const computeSet = useCallback((zoneSet: ZoneSet) => computeZoneApportionmentAsync(zoneSet), []);
  const computeElement = useCallback(
    (zoneSet: ZoneSet, globalId: number) => computeZoneApportionmentForElementAsync(zoneSet, globalId),
    [],
  );
  return { computeSet, computeElement };
}
