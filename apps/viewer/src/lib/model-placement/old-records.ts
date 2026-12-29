/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { carriesGpuInstancedGeometry, isOnRtcAnchor, rtcConvergeAction } from '@ifc-lite/geometry/rtc-rebase';
import { realRtcAnchorOf } from '@ifc-lite/geometry/world-frame';
import { isMeshlessLandXml } from '@/lib/render-frame/meshlessLandXml';
import { frameCandidateModels } from '@/lib/render-frame/sharedRenderFrame';
import type { FederatedModel, ViewerState } from '@/store';
import { hasInstancedShards } from '@/store/instancedShardModels';
import type { Translation } from './translation.js';
import { pivotAtOffset, pivotFrameOffset, type PlacementManifestEntry } from './manifest.js';

/** How the records of earlier viewers are read, which do not say where a pivot was measured from (#14889). */

export const isLoading = (model: FederatedModel) => model.loadState === 'pending' || model.loadState === 'streaming-geometry';

/** The frames that say how a record without an offset is read, as they were when it was read. */
export interface RecordFrames { workspace: CoordinateInfo | null; meshBearing: CoordinateInfo | null }

/**
 * `entry` with the offset its pivot was measured from, which records of earlier viewers do not have (#14889). They were
 * saved while the model stood in the workspace's frame. Only a model that is not moved onto that frame, such as a
 * GPU-instanced one, had its pivots in a frame of its own: they are taken as they are.
 */
export function withPivotOffset(entry: PlacementManifestEntry, model: FederatedModel, frames: RecordFrames): PlacementManifestEntry {
  if (entry.pivotOffset || !entry.rotation?.angle) return entry;
  return { ...entry, pivotOffset: legacyPivotOffset(model, frames) };
}

const offsetOf = (coordinateInfo?: CoordinateInfo | null) =>
  pivotFrameOffset({ geometryResult: { coordinateInfo: coordinateInfo ?? undefined } });

function legacyPivotOffset(model: FederatedModel, { workspace, meshBearing }: RecordFrames) {
  const geometry = model.geometryResult;
  if (!geometry) return offsetOf(workspace);
  // Takes over the other frame as a whole, with its `originShift`.
  if (meshBearing && isMeshlessLandXml(model)) return offsetOf(meshBearing);
  const anchor = realRtcAnchorOf({ loadedAt: 0, geometryResult: { coordinateInfo: workspace } });
  // If the frames already agree, coordinates alone suffice even before meshes are available.
  if (anchor && isOnRtcAnchor(geometry.coordinateInfo, anchor)) return offsetOf(geometry.coordinateInfo);
  const moves = anchor && !model.gaussianSplat && rtcConvergeAction(geometry, anchor, () => hasInstancedShards(model.id)) === 'move';
  return offsetOf(moves ? { ...geometry.coordinateInfo, wasmRtcOffset: { ...anchor } } : geometry.coordinateInfo);
}

/**
 * Whether `entry` can be from either of two frames: an earlier viewer drew a model that cannot be moved in the workspace's
 * frame when it was opened after the model that gives that frame, and in its own when it was opened before. For the model
 * that gives the frame the two are the same.
 */
export function frameUnknown(entry: PlacementManifestEntry, model: FederatedModel, { workspace }: RecordFrames, models: ViewerState['models']): boolean {
  const shared = realRtcAnchorOf({ loadedAt: 0, geometryResult: { coordinateInfo: workspace } }), own = realRtcAnchorOf(model);
  if (entry.pivotOffset || !entry.rotation?.angle || !shared) return false;
  if (!hasInstancedShards(model.id) && !(model.geometryResult && carriesGpuInstancedGeometry(model.geometryResult))) return false;
  const gives = own && own.x === shared.x && own.y === shared.y && own.z === shared.z &&
    frameCandidateModels(models.values()).every((other) => other.id === model.id || !realRtcAnchorOf(other) || other.loadedAt > model.loadedAt);
  return !gives;
}

/** Freeze only the two offsets per unique source. A queued save must validate a saved
 * rotation even after the source closes or the workspace moves (#15032). */
export function capturePivotCheck(models: ViewerState['models'], frames: RecordFrames) {
  const offsets = new Map<string, { current?: Translation; legacy?: Translation } | null>();
  for (const model of models.values()) {
    const hash = model.sourceContentHash;
    if (!hash) continue;
    offsets.set(hash, offsets.has(hash) ? null : {
      current: model.geometryResult ? pivotFrameOffset(model) : offsetOf(frames.workspace),
      legacy: legacyPivotOffset(model, frames),
    });
  }
  return (entry: PlacementManifestEntry) => {
    const at = entry.sourceContentHash && offsets.get(entry.sourceContentHash);
    if (at) pivotAtOffset(entry.pivotOffset ? entry : { ...entry, pivotOffset: at.legacy }, at.current);
  };
}
