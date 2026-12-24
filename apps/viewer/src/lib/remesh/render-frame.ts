/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Take re-meshed meshes from the worker's frame to the frame their model's
 * load-time meshes live in (#6232 WP1).
 *
 * The worker already meshed in the model's RTC frame, so what is left are
 * the steps the load path applies after meshing, in the same order:
 *
 *  1. the federation id offset (`applyFederationOffsetToMesh`, as at
 *     finalize), so express ids are global;
 *  2. the JS origin shift, when the load needed one on top of the wasm RTC
 *     (`CoordinateHandler.shiftPositions`, same outlier rule);
 *  3. for a model the federation re-aligned onto another model's CRS
 *     ('same-crs' / 'reprojected'), the same `alignGeometryToReference` the
 *     load ran, from the model's pre-alignment frame, into the reference the
 *     model's meshes were re-baked into (`alignmentReference`). Pinning
 *     another anchor moves no mesh until a re-align, so a re-meshed element
 *     must land where the meshes it replaces are, not in the anchor the
 *     federation would pick now (#9229). A model with no record falls back
 *     to that pick. The pre-alignment copies are returned so the model's
 *     snapshot stays restorable.
 *
 * A model-placement rotation is NOT applied here: the rotation baker bakes
 * appended meshes on its next reconcile, exactly as for a streamed batch.
 */

import { CoordinateHandler, type CoordinateInfo, type MeshData, type RtcFrame, type Vec3 } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store/types';
import { applyFederationOffsetToMesh } from '@/hooks/ingest/federationOffset';
import type { PreAlignmentMeshBaseline } from '@/store/slices/data-mesh-prealign';
import { ifcUnknownVerticalPolicy } from '@/hooks/ingest/ifcGeorefAssumptions';
import type { GeorefMutationDataLike } from '@/lib/geo/effective-georef';

/** The frame the model's meshes were produced in, before any federation alignment. */
export function sourceCoordinateInfo(model: FederatedModel): CoordinateInfo | undefined {
  return model.preAlignment?.coordinateInfo ?? model.geometryResult?.coordinateInfo;
}

/** The RTC frame the model was meshed in on load, or null when it was not a wasm mesh load. */
export function loadRtcFrame(model: FederatedModel): RtcFrame | null {
  return sourceCoordinateInfo(model)?.wasmRtcFrame ?? null;
}

/**
 * Whether meshes made in the frame `a` belong into a model standing in `b`: a
 * model loaded far away moves the whole federation onto its origin (#14950).
 */
export function sameLoadFrame(a: CoordinateInfo | undefined, b: CoordinateInfo | undefined): boolean {
  const same = (p: Vec3 | undefined, q: Vec3 | undefined) => (p?.x ?? 0) === (q?.x ?? 0) && (p?.y ?? 0) === (q?.y ?? 0) && (p?.z ?? 0) === (q?.z ?? 0);
  return same(a?.wasmRtcFrame, b?.wasmRtcFrame) && a?.wasmRtcFrame?.needsShift === b?.wasmRtcFrame?.needsShift
    && same(a?.originShift, b?.originShift);
}

export type RenderFrameResult =
  | { ok: true; meshes: MeshData[]; preAligned?: PreAlignmentMeshBaseline[] }
  | { ok: false; reason: 'alignment' };

const coordinateHandler = new CoordinateHandler();

function isZero(v: { x: number; y: number; z: number } | undefined): boolean {
  return !v || (v.x === 0 && v.y === 0 && v.z === 0);
}

/** Steps 1 and 2, in place. */
export function applyLoadFrame(meshes: MeshData[], model: FederatedModel): void {
  const shift = sourceCoordinateInfo(model)?.originShift;
  for (const mesh of meshes) {
    applyFederationOffsetToMesh(mesh, model.idOffset);
    if (!isZero(shift)) coordinateHandler.shiftPositions(mesh.positions, shift!);
  }
}

export function baselineOf(mesh: MeshData): PreAlignmentMeshBaseline {
  return {
    positions: new Float32Array(mesh.positions),
    normals: mesh.normals.length > 0 ? new Float32Array(mesh.normals) : undefined,
    origin: mesh.origin ? [...mesh.origin] : undefined,
    geometryAabb: mesh.geometryAabb,
  };
}

/** All three steps. Mutates `meshes`. */
export async function toRenderFrame(
  meshes: MeshData[],
  model: FederatedModel,
  store: IfcDataStore,
  georefMutations: GeorefMutationDataLike | undefined,
): Promise<RenderFrameResult> {
  applyLoadFrame(meshes, model);
  return alignLoadFrame(meshes, model, store, georefMutations);
}

/** Whether both records place the model's meshes in the same frame. */
export function sameAlignment(a: FederatedModel | undefined, b: FederatedModel | undefined): boolean {
  return a?.federationAlignmentStatus === b?.federationAlignmentStatus && a?.alignmentReference === b?.alignmentReference;
}

/**
 * Step 3, on copies: `meshes` stay in the load frame. Another map projection
 * may have to be downloaded, and the model may be re-aligned meanwhile; the
 * caller then asks again with the model as it stands now (#14950).
 */
export async function alignLoadFrame(
  meshes: readonly MeshData[],
  model: FederatedModel,
  store: IfcDataStore,
  georefMutations: GeorefMutationDataLike | undefined,
): Promise<RenderFrameResult> {
  const copies = meshes.map((mesh) => ({ ...mesh }));
  const status = model.federationAlignmentStatus;
  if (status !== 'same-crs' && status !== 'reprojected') return { ok: true, meshes: copies };

  // Loaded on demand: it reads the viewer store, which imports the slices
  // that import this module, and only aligned federated models need it.
  const { alignGeometryToReference, extractModelSpatialPlacement, findReferenceSpatialModel } =
    await import('@/hooks/ingest/federationAlign');
  const info = sourceCoordinateInfo(model);
  // As the model was aligned, whatever its georeference was edited to since (#14950).
  const source = !info ? null : model.alignmentSource ? { spatialReference: model.alignmentSource, coordinateInfo: info }
    : extractModelSpatialPlacement(store, info, georefMutations);
  const reference = model.alignmentReference ?? findReferenceSpatialModel()?.placement ?? null;
  if (!model.preAlignment || !info || !source || !reference) return { ok: false, reason: 'alignment' };
  const preAligned = meshes.map(baselineOf);
  const staged = { meshes: copies, coordinateInfo: structuredClone(info), totalTriangles: 0, totalVertices: 0 };
  // On the height assumption the model was placed with, or the alignment that worked at load is refused here (#14862).
  const unknownVertical = model.landXmlAssumptionsApplied?.includes('sharedVerticalDatum') ? 'assume-compatible'
    : ifcUnknownVerticalPolicy(source.spatialReference, reference.spatialReference, model.ifcSharedVerticalDatumAssumed !== undefined);
  const aligned = await alignGeometryToReference(staged, source, reference, { unknownVertical });
  if (aligned !== status) return { ok: false, reason: 'alignment' };
  return { ok: true, meshes: staged.meshes, preAligned };
}
