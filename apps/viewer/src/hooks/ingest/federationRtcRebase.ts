/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The store/spatial-index wiring for `convergeGeometryOntoRtcAnchor`
 * (`@ifc-lite/geometry/rtc-rebase`), split out of `useIfcFederation.ts` for
 * module size, same reason `federationRealign.ts` was (#4897).
 *
 * Call {@link convergeFederationRtcFrame} after EVERY federated load settles,
 * whether or not that load is still the newest session. It reads the store as
 * it is then, not a snapshot taken before the load: federated loads can
 * overlap, and two loads that both started with no anchor would otherwise each
 * see "no peer" and leave one model raw beside another's anchor. Recomputing
 * on the final set means the last load to settle always converges everything
 * that has settled, in either completion order.
 */

import { resolve as translate } from '@/i18n/registry';
import {
  carriesGpuInstancedGeometry,
  convergeGeometryOntoRtcAnchor,
  isOnRtcAnchor,
  rtcConvergeAction,
  rebaseCoordinateInfoOntoRtcAnchor,
  rebaseOriginByRtcDelta,
  rtcRebaseDeltaFor,
} from '@ifc-lite/geometry/rtc-rebase';
import { chooseSharedRtcOffset, totalYupOffset } from '@ifc-lite/geometry/world-frame';
import type { CoordinateInfo, Vec3 } from '@ifc-lite/geometry';
import { toast } from '@/components/ui/toast';
import { hasSettledGeometry, isMeshlessLandXml, meshBearingFrame } from '@/lib/render-frame/meshlessLandXml';
import { useViewerStore, type FederatedModel } from '../../store/index.js';
import type { PreAlignmentSnapshot } from '../../store/index.js';
import { invalidateSpatialIndex } from '../../utils/loadingUtils.js';
import { keepsFlatMeshesStored } from '../../lib/geometry-backing/stored-flat-meshes.js';
import { hasInstancedShards } from '../../store/instancedShardModels.js';
import { modelRotationBaker } from '../../lib/model-placement/rotation-bake.js';
import { shiftLandXmlRenderedLines } from './landXmlSpatialLines.js';

/**
 * The pre-alignment snapshot is the model's own frame that a later re-align
 * restores to. It must follow the model onto the anchor, or a restore (and a
 * model then skipped for having no georeference) drops it back into the raw
 * frame beside anchored models. A model with GPU-instanced parts keeps the
 * snapshot of its own frame: the records of those parts stay in it, and
 * alignment takes both halves from there together (#14862).
 */
function convergeSnapshot(snapshot: PreAlignmentSnapshot, anchor: Readonly<Vec3>): boolean {
  // capturePreAlignment stores inspection pieces separately so their slots
  // cannot be confused with editable meshes. Both snapshots share the frame.
  if (snapshot.displayOnly) moveSnapshot(snapshot.displayOnly, anchor);
  return moveSnapshot(snapshot, anchor);
}

function moveSnapshot(snapshot: PreAlignmentSnapshot, anchor: Readonly<Vec3>): boolean {
  if (isOnRtcAnchor(snapshot.coordinateInfo, anchor)) return false;
  const delta = rtcRebaseDeltaFor(snapshot.coordinateInfo, anchor);
  snapshot.origins = snapshot.origins.map((origin) => rebaseOriginByRtcDelta(origin, delta));
  snapshot.clouds = snapshot.clouds?.map((cloud) => (cloud.chunk.pointCount === 0 ? cloud
    : { ...cloud, origin: rebaseOriginByRtcDelta(cloud.origin, delta) }));
  snapshot.coordinateInfo = rebaseCoordinateInfoOntoRtcAnchor(snapshot.coordinateInfo, anchor);
  return true;
}

function sameOrigin(a: CoordinateInfo, b: CoordinateInfo): boolean {
  const p = totalYupOffset(a), q = totalYupOffset(b);
  return p.x === q.x && p.y === q.y && p.z === q.z;
}

/**
 * The reference an aligned model stands in moves with the model, or whatever
 * is placed beside its meshes later (an element meshed again, the selected
 * curve, the site context) lands where they stood before (#14950). A new
 * record, so that work begun with the old one is seen to be out of date. The
 * lines of a LandXML are stored in that frame too. A document without meshes
 * has `adopted` a whole frame, which need not differ in the RTC offset.
 */
function followFrame(
  model: FederatedModel,
  former: CoordinateInfo,
  adopted: boolean,
  liveDelta?: Readonly<Vec3>,
  preDelta?: Readonly<Vec3>,
  nativeCoordinateInfo?: CoordinateInfo,
): Pick<FederatedModel, 'alignmentReference' | 'instanceAlignment' | 'nativeCoordinateInfo'> {
  const { alignmentReference: reference, instanceAlignment, landXmlDocument } = model, now = model.geometryResult!.coordinateInfo;
  const from = reference?.coordinateInfo ?? former;
  // Keep `instanceAlignment.frame.map` mapping from `preAlignment.coordinateInfo`
  // into the live render frame (matching `standsAt`/`displayed-move.ts`), while
  // `nativeCoordinateInfo` preserves the model's original small-coordinate parse
  // frame across RTC convergence and subsequent realignments (#15099).
  const rebasedInstance = instanceAlignment && (liveDelta || preDelta)
    ? (() => {
      const prevMap = instanceAlignment.frame.map;
      const px = preDelta?.x ?? 0, py = preDelta?.y ?? 0, pz = preDelta?.z ?? 0;
      const lx = liveDelta?.x ?? 0, ly = liveDelta?.y ?? 0, lz = liveDelta?.z ?? 0;
      return {
        ...instanceAlignment,
        frame: {
          map: (x: number, y: number, z: number): [number, number, number] | null => {
            const mapped = prevMap(x + px, y + py, z + pz);
            return mapped ? [mapped[0] - lx, mapped[1] - ly, mapped[2] - lz] : null;
          },
        },
      };
    })()
    : undefined;
  const nativePatch = nativeCoordinateInfo && !model.nativeCoordinateInfo
    ? { nativeCoordinateInfo: structuredClone(nativeCoordinateInfo) }
    : {};
  if (sameOrigin(from, now)) return { ...nativePatch, ...(rebasedInstance ? { instanceAlignment: rebasedInstance } : {}) };
  if (landXmlDocument) shiftLandXmlRenderedLines(landXmlDocument, from, now);
  return {
    ...(reference ? { alignmentReference: { ...reference, coordinateInfo: adopted || !now.wasmRtcOffset ? structuredClone(now)
      : rebaseCoordinateInfoOntoRtcAnchor(from, now.wasmRtcOffset) } } : {}),
    ...(rebasedInstance ? { instanceAlignment: rebasedInstance } : {}),
    ...nativePatch,
  };
}

let lastRefusalKey = '';

/**
 * A geometry-free LandXML document still renders authored boundary, breakline
 * and contour overlays. Those overlays are absolute survey coordinates, so
 * their sole render-frame input is `coordinateInfo`; unlike a mesh there is
 * no origin to translate. Copy the settled mesh-bearing model's full frame
 * instead of relying on an RTC offset, because native adapters may establish
 * a frame with `originShift` alone.
 *
 * Returns how far each adopted model's frame moved: a recorded pivot has to
 * follow it, like that of a model that is moved (#14889).
 */
function adoptMeshlessLandXmlFrame(
  settled: ReadonlyArray<readonly [string, FederatedModel]>,
): Map<string, Vec3> {
  const frame = meshBearingFrame(settled.map(([, model]) => model));
  const adopted = new Map<string, Vec3>();
  if (!frame) return adopted;
  const to = totalYupOffset(frame);
  for (const [modelId, model] of settled) {
    const geometry = model.geometryResult;
    if (!geometry || !isMeshlessLandXml(model)) continue;
    const from = totalYupOffset(geometry.coordinateInfo);
    geometry.coordinateInfo = structuredClone(frame);
    adopted.set(modelId, { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z });
  }
  return adopted;
}

function settledModels(): Array<[string, FederatedModel]> {
  return [...useViewerStore.getState().models].filter(
    (entry): entry is [string, FederatedModel] => hasSettledGeometry(entry[1] as FederatedModel),
  );
}

/**
 * The settled models {@link convergeFederationRtcFrame} would move and whose flat meshes are still in their stored
 * copy. Moving one as it is would shift nothing but its frame record, so its shapes come into memory first (#14787).
 */
export function storedModelsToConverge(): FederatedModel[] {
  const settled = settledModels().map(([, model]) => model);
  const anchor = chooseSharedRtcOffset(settled);
  if (!anchor) return [];
  return settled.filter((model) => keepsFlatMeshesStored(model)
    && rtcConvergeAction(model.geometryResult!, anchor, () => hasInstancedShards(model.id)) === 'move');
}

/**
 * Converge every settled federated model onto the federation's RTC anchor
 * (the earliest-loaded settled model with a `wasmRtcOffset`). A no-op while
 * no settled model has one.
 *
 * GPU-instanced models cannot be moved (see `carriesGpuInstancedGeometry`);
 * they are named in a warning and a toast, and every other model still
 * converges, so at most those models render apart.
 *
 * After an add, go through `convergeAfterAdd` (`federationStoredModels.ts`), which brings
 * reopened models into memory first.
 */
export function convergeFederationRtcFrame(): void {
  // A model whose shapes are not in memory yet must not get the new frame without them; see `storedModelsToConverge`.
  const held = new Set(storedModelsToConverge().map((model) => model.id));
  const settled = settledModels().filter(([id]) => !held.has(id));
  const former = new Map(settled.map(([modelId, model]) => [modelId, model.geometryResult!.coordinateInfo]));
  const preDeltas = new Map<string, Vec3>();
  const nativeInfos = new Map<string, CoordinateInfo>();
  const adopted = adoptMeshlessLandXmlFrame(settled);
  const publish = (modelId: string, model: FederatedModel, liveDelta?: Readonly<Vec3>) => useViewerStore.getState().updateModel(
    modelId,
    followFrame(
      model,
      former.get(modelId)!,
      adopted.has(modelId),
      liveDelta,
      preDeltas.get(modelId),
      nativeInfos.get(modelId),
    ),
  );
  const reframed = new Map([...adopted].filter(([, delta]) => delta.x !== 0 || delta.y !== 0 || delta.z !== 0));
  for (const [modelId, delta] of reframed) modelRotationBaker.rebaseFrame(modelId, delta);
  if (reframed.size > 0) useViewerStore.getState().rebasePlacementFrame(reframed);
  const anchor = chooseSharedRtcOffset(settled.map(([, model]) => model));
  if (!anchor) {
    for (const [modelId, model] of settled) if (adopted.has(modelId)) publish(modelId, model);
    return;
  }

  const instancedIds = new Set(settled.filter(([id]) => hasInstancedShards(id)).map(([, model]) => model.geometryResult!));
  // Decide up front with the re-base's own rule, so a model it leaves (a
  // streamed scan, or one on the anchor) or refuses never has its index withdrawn.
  const movable = settled.filter(([, model]) =>
    rtcConvergeAction(model.geometryResult!, anchor, (geometry) => instancedIds.has(geometry)) === 'move');
  // Captured BEFORE the move, while each model's `CoordinateInfo` still
  // records the frame it is leaving: everything recorded in that frame outside
  // the geometry has to be shifted by the same vector.
  const deltas = new Map(movable.map(([modelId, model]) =>
    [modelId, rtcRebaseDeltaFor(model.geometryResult!.coordinateInfo, anchor)] as const));
  // Withdraw each index BEFORE the geometry moves: the rebuild below is
  // async, and until it lands raycasts and bounds queries would be answered
  // from the previous frame's boxes.
  for (const [, model] of movable) {
    if (model.ifcDataStore) invalidateSpatialIndex(model.ifcDataStore);
  }

  const { moved, refused } = convergeGeometryOntoRtcAnchor(
    settled.map(([, model]) => model.geometryResult!),
    anchor,
    (geometry) => instancedIds.has(geometry),
  );

  // A snapshot follows its model only once the live geometry is on the anchor:
  // restoring an anchor-framed snapshot onto a refused model or a point cloud
  // would mix two frames in one model.
  for (const [modelId, model] of settled) {
    if (model.preAlignment && !instancedIds.has(model.geometryResult!) && !carriesGpuInstancedGeometry(model.geometryResult!)
      && isOnRtcAnchor(model.geometryResult!.coordinateInfo, anchor)) {
      const prevPre = model.preAlignment.coordinateInfo;
      if (convergeSnapshot(model.preAlignment, anchor)) {
        preDeltas.set(modelId, rtcRebaseDeltaFor(prevPre, anchor));
        if (!model.nativeCoordinateInfo) {
          nativeInfos.set(modelId, model.instanceAlignment?.sourceCoordinateInfo ?? prevPre);
        }
      }
    }
  }

  if (refused.length > 0) {
    const names = settled.filter(([, model]) => refused.includes(model.geometryResult!)).map(([, model]) => model.name);
    const key = `${names.join(', ')}|${anchor.x},${anchor.y},${anchor.z}`;
    const message = translate('notices.federation.instancedApart', { models: names.join(', ') });
    console.warn(`[ifc-lite] Federation RTC re-base refused (#4897): ${message}`);
    if (key !== lastRefusalKey) toast.info(message);
    lastRefusalKey = key;
  }
  if (moved.length === 0) {
    for (const [modelId, model] of settled) {
      if (!adopted.has(modelId) && !preDeltas.has(modelId)) continue;
      publish(modelId, model);
    }
    return;
  }

  // A model's HEADING rides the move for free — a yaw and a pure translation
  // commute, so the already-baked vertices are still correct. What does not is
  // the render-frame state the rotation feature records ALONGSIDE the geometry:
  // the pristine baseline a later heading edit restores, and the stored pivot
  // that edit turns about (`rotation-bake.ts`, contract 3). Both move here,
  // BEFORE the `updateModel` calls below republish `models` and wake the
  // rotation sync, so no bake can ever observe a half-converged frame.
  const movedIds = settled.filter(([, model]) => moved.includes(model.geometryResult!)).map(([modelId]) => modelId);
  for (const modelId of movedIds) {
    const delta = deltas.get(modelId);
    if (delta) modelRotationBaker.rebaseFrame(modelId, delta);
  }
  useViewerStore.getState().rebasePlacementFrame(new Map(
    movedIds.flatMap((modelId) => { const delta = deltas.get(modelId); return delta ? [[modelId, delta] as const] : []; }),
  ));

  // Origins and coordinateInfo changed in place: bump the content version so
  // the merged-mesh cache and GPU buffers rebuild from them.
  useViewerStore.getState().bumpGeometryContentVersion();
  for (const [modelId, model] of settled) {
    const liveMoved = moved.includes(model.geometryResult!);
    if (!liveMoved && !adopted.has(modelId) && !preDeltas.has(modelId)) continue;
    if (liveMoved && !model.nativeCoordinateInfo && !nativeInfos.has(modelId) && !model.preAlignment) {
      nativeInfos.set(modelId, former.get(modelId)!);
    }
    // Re-wrap the entry so subscribers keyed on `models` see the change.
    publish(modelId, model, liveMoved ? deltas.get(modelId) : undefined);
  }
}
