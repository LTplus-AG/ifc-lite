/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { refuseCaptureHeldPick } from '@/lib/viewport-capture';
import { Raycaster, type Renderer, type Intersection } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { resolveEntityRef, resolveGlobalId, useViewerStore } from '@/store';
import { meshTriangleCount, meshVertexCount } from '@ifc-lite/geometry/compact';
import { getOpfsAnalysisBacking, hasOpfsSharedFlatOwner } from '@/services/opfs-cache/opfs-analysis-backing';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';
import { placedMesh } from '@/lib/model-placement/placed-geometry';
import { placementFor } from '@/lib/model-placement/state';
import { placementFrameCoordinateInfo } from '@/lib/model-placement/persistence';
import { fromRenderTranslation } from '@/lib/model-placement/translation';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import type { ScanSession } from './session';
import type { ScanLandmark, ScanPoint, ScanRegistrationReport } from './types';

/** Raycaster weights are A:w, B:u, C:v (Möller–Trumbore convention). */
export function sourceLandmark(
  mesh: MeshData,
  hit: Pick<Intersection, 'triangleIndex' | 'barycentricCoord'>,
  meshOrdinal: number,
): ScanLandmark {
  const triangle = hit.triangleIndex,
    weights: ScanPoint = [hit.barycentricCoord.w, hit.barycentricCoord.u, hit.barycentricCoord.v];
  const tolerance = 1e-6;
  if (
    !weights.every((value) => Number.isFinite(value) && value >= -tolerance && value <= 1 + tolerance) ||
    Math.abs(weights[0] + weights[1] + weights[2] - 1) > tolerance
  )
    throw new Error('Choose valid barycentric weights on the native source triangle.');
  if (!Number.isInteger(triangle) || triangle < 0 || triangle * 3 + 2 >= mesh.indices.length)
    throw new Error('The picked scan triangle is no longer available.');
  for (const axis of [0, 1, 2] as const) weights[axis] = Math.max(0, Math.min(1, weights[axis]));
  const total = weights[0] + weights[1] + weights[2];
  for (const axis of [0, 1, 2] as const) weights[axis] /= total;
  const point: ScanPoint = [0, 0, 0];
  for (let corner = 0; corner < 3; corner++)
    for (let axis = 0; axis < 3; axis++)
      point[axis] += mesh.positions[mesh.indices[triangle * 3 + corner] * 3 + axis] * weights[corner];
  for (let axis = 0; axis < 3; axis++) point[axis] += mesh.origin?.[axis] ?? 0;
  return {
    kind: 'triangle',
    point,
    triangle,
    barycentric: weights,
    observation: `surface:${meshOrdinal}:triangle:${triangle}:bary:${weights.join(',')}`,
  };
}

const PICK_TOLERANCE = 1e-4;

/** A single item can fold back behind the visible face. Across a triangle
 * boundary, compare depth along the pointer ray against the sampled plane.
 * Comparing world points directly would reject even a flat wall at low zoom. */
function sameSurface(sample: Intersection, hit: Intersection, direction: Intersection['normal']): boolean {
  if (sample.meshIndex !== hit.meshIndex) return false;
  if (sample.triangleIndex === hit.triangleIndex) return true;
  const n = sample.normal;
  const dot = (v: typeof n) => n.x * v.x + n.y * v.y + n.z * v.z;
  const incidence = Math.abs(dot(direction));
  const separation = dot({
    x: hit.point.x - sample.point.x,
    y: hit.point.y - sample.point.y,
    z: hit.point.z - sample.point.z,
  });
  // Geometric normals may face either way on adjacent coplanar triangles.
  return Math.abs(dot(hit.normal)) >= 1 - 1e-6 && incidence > 0 &&
    Math.abs(separation) <= PICK_TOLERANCE * incidence;
}

/** Resolve the visible owner, then query its retained raw pieces in stable order.
 * A BVH-filtered renderer meshIndex is not an original source-piece identity. */
export async function targetLandmark(
  session: ScanSession,
  renderer: Renderer,
  x: number,
  y: number,
): Promise<{ point: ScanPoint; feature: string; retain(beforeRetain?: () => void): void } | null> {
  if (refuseCaptureHeldPick(renderer)) return null;
  session.validate();
  if (renderer.hasActiveClipping())
    throw new Error('Turn off section, terrain and box clipping before picking scan alignment landmarks.');
  const state = useViewerStore.getState();
  const target = state.models.get(session.targetModelId)!;
  const store = target.ifcDataStore!;
  const backing = getOpfsAnalysisBacking(store);
  const options = { hiddenIds: state.hiddenEntities, isolatedIds: state.isolatedEntities };
  const sceneModels = Array.from(state.models.values());
  const revision = renderer.getPickGeometryRevision();
  const view = renderer.readbackRaycastViewKey();
  const check = () => {
    session.validate();
    const now = useViewerStore.getState();
    if (refuseCaptureHeldPick(renderer) || renderer.hasActiveClipping() || renderer.getPickGeometryRevision() !== revision ||
        renderer.readbackRaycastViewKey() !== view || now.hiddenEntities !== options.hiddenIds ||
        now.isolatedEntities !== options.isolatedIds || now.models.size !== sceneModels.length ||
        sceneModels.some(model => now.models.get(model.id)?.visible !== model.visible))
      throw new Error('The picked surface changed. Pick again.');
  };
  // Even a resident target can sit behind a reopened model. A scene raycast
  // without that model's readback cannot witness which owner is in front.
  const needsPick = !!backing || sceneModels.some(model =>
    model.visible && model.ifcDataStore && getOpfsAnalysisBacking(model.ifcDataStore));
  const gpu = needsPick ? await renderer.pick(x, y, options) : null;
  check();
  const visible = needsPick ? undefined : renderer.raycastScene(x, y, options)?.intersection;
  const id = gpu?.expressId ?? visible?.expressId;
  if (id === undefined) throw new Error('Pick a visible IFC surface.');
  const ref = resolveEntityRef(id);
  if (gpu?.cpuRay === 'partial')
    throw new Error('The viewer cannot confirm which surface is in front here. Hide point clouds or wait until all models have finished loading, then pick again.');
  if (ref.modelId !== session.targetModelId) throw new Error('Pick a surface in the chosen IFC model.');
  let raw = target.geometryResult?.meshes.filter(mesh => mesh.expressId === id) ?? [];
  const stored = !raw.length && !!backing;
  if (stored) {
    if (!backing?.readOwner || storedShapesDisplaced(state, target) || hasOpfsSharedFlatOwner(store, ref.expressId) ||
        state.getMutationView(target.id)?.isDeleted(ref.expressId)) throw new Error('The picked surface changed. Pick again.');
    raw = await backing.readOwner(ref.expressId);
    check();
    if (raw.some(mesh => mesh.expressId !== ref.expressId) || target.geometryResult?.meshes.some(mesh => mesh.expressId === id))
      throw new Error('The picked surface changed. Pick again.');
  }
  if (!raw.length || raw.some(mesh => mesh.entityIds || mesh.geometryClass === 2) ||
      raw.reduce((n, mesh) => n + meshTriangleCount(mesh), 0) > 200_000 ||
      raw.reduce((n, mesh) => n + meshVertexCount(mesh), 0) > 200_000)
    throw new Error('Choose an IFC object with at most 200,000 concrete triangles and vertices.');
  if (stored) raw = raw.map(mesh => ({ ...mesh, expressId: id }));
  const canvas = renderer.getCanvas(),
    rect = canvas.getBoundingClientRect();
  const ray = renderer
    .getCamera()
    .unprojectToRay((x * canvas.width) / rect.width, (y * canvas.height) / rect.height, canvas.width, canvas.height);
  const meshes = raw.map((mesh) => placedMesh(mesh, placementFor(state.modelPlacement, ref.modelId).translation));
  const hit = new Raycaster().raycast(ray, meshes);
  // The GPU samples a texel centre. Verify depth on that ray, but keep
  // barycentrics on the original CSS ray just like a resident pick. When
  // renderer.pick fell back to the CPU, its point is on the CSS ray already.
  const witness = gpu?.worldXYZ ?? visible?.point;
  let sample = hit;
  if (gpu && !gpu.cpuRay) {
    // PickingManager.pickViewport uses DPR 1 and a uniform 8192 cap,
    // independently of the display buffer's device or adaptive scale.
    const scale = Math.min(1, 8192 / rect.width, 8192 / rect.height);
    const width = Math.max(1, Math.round(rect.width * scale));
    const height = Math.max(1, Math.round(rect.height * scale));
    const texel = (css: number, extent: number, pixels: number) =>
      Math.min(pixels - 1, Math.max(0, Math.floor(css * (pixels / extent)))) + 0.5;
    sample = new Raycaster().raycast(renderer.getCamera().unprojectToRay(
      texel(x, rect.width, width), texel(y, rect.height, height), width, height,
    ), meshes);
  }
  if (!hit || !sample || !witness || !sameSurface(sample, hit, ray.direction) ||
      (gpu?.geometryItemId !== undefined && raw[hit.meshIndex].geometryItemId !== gpu.geometryItemId) ||
      !(Math.hypot(sample.point.x - witness.x, sample.point.y - witness.y, sample.point.z - witness.z) <= PICK_TOLERANCE))
    throw new Error('The picked surface changed. Pick again.');
  const guid = scanTargetGlobalId(id);
  const offset = totalYupOffset(placementFrameCoordinateInfo(state));
  const point = fromRenderTranslation({
    x: hit.point.x + offset.x,
    y: hit.point.y + offset.y,
    z: hit.point.z + offset.z,
  });
  const mesh = raw[hit.meshIndex];
  const weights = hit.barycentricCoord;
  return {
    // The panel may unmount or the tool version may change during the read.
    // Only an accepted pair can spend the session's geometry budget.
    retain(beforeRetain) {
      // Restoring a staged preview advances the renderer's pick revision.
      // Verify the pick, surface identity and cumulative budget before running
      // cleanup so a rejected pick never cancels a staged preview, then require
      // cleanup to succeed before charging the session.
      const storedOrdinal = stored ? hit.meshIndex : undefined;
      check();
      if (scanTargetGlobalId(id) !== guid || (stored && storedShapesDisplaced(useViewerStore.getState(), target)))
        throw new Error('The picked surface changed. Pick again.');
      if (beforeRetain) {
        session.checkRetainTargetMesh(mesh, storedOrdinal);
        beforeRetain();
        session.validate();
        if (scanTargetGlobalId(id) !== guid || (stored && storedShapesDisplaced(useViewerStore.getState(), target)))
          throw new Error('The picked surface changed. Pick again.');
      }
      session.retainTargetMesh(mesh, storedOrdinal);
    },
    point: [...point],
    feature: `${guid}:piece:${hit.meshIndex}:item:${mesh.geometryItemId ?? 'body'}:triangle:${hit.triangleIndex}:bary:${weights.w},${weights.u},${weights.v}`,
  };
}

/** Effective identity includes newly authored owners and explicit GUID edits. */
export function scanTargetGlobalId(globalId: number): string {
  const state = useViewerStore.getState(),
    ref = resolveEntityRef(globalId);
  const view = state.mutationViews.get(ref.modelId),
    positional = view?.getPositionalMutationsForEntity(ref.expressId);
  const guid = positional?.has(0)
    ? positional.get(0)
    : (view?.getAttributeMutationsForEntity(ref.expressId).find((attribute) => attribute.name === 'GlobalId')?.value ??
      resolveGlobalId(globalId));
  if (typeof guid !== 'string' || !guid) throw new Error('The IFC object needs a stable GlobalId.');
  return guid;
}

/** Evaluate the native fitted transform. This performs no fitting or solving. */
export function registeredPoint(report: ScanRegistrationReport, point: ScanPoint): ScanPoint {
  const delta = point.map((v, i) => v - report.sourceAnchor[i]);
  return report.targetAnchor.map(
    (v, i) => v + report.rotation[i].reduce((sum, value, j) => sum + value * delta[j], 0),
  ) as ScanPoint;
}
