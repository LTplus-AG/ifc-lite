/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Georeferencing / federation alignment helpers.
 *
 * comments, which encode subtle alignment behaviour. Since then, #2526 routed
 * every read of a model's MapConversion through `effectiveConv` (the
 * map-absolute guard); that is the only deliberate change to the maths.
 */

import { atLoadedHeight, copyLiftedPositions, replacePositions } from '@/lib/held-lift';
import {
  type IfcDataStore,
} from '@ifc-lite/parser';
import { type CoordinateInfo } from '@ifc-lite/geometry';
import { useViewerStore, type FederatedModel, type ViewerState } from '../../store/index.js';
import { getEffectiveGeoreference, hasStandardGeoreferencing, type GeorefMutationDataLike } from '../../lib/geo/effective-georef.js';
import { totalYupOffset } from '../../lib/geo/coordinate-frame.js';
import { buildSpatialAlignmentTransform, isIdentitySpatialTransform, type UnknownVerticalPolicy } from './federationSpatialTransform.js';
import { spatialReferenceFromIfc } from '../../lib/geo/ifc-spatial-reference.js';
import {
  affinePointMap,
  alignEntityWorldAabbs,
  applyAffineTransform,
  entityBoundsFor,
  extendEntityBounds,
  finishEntityBounds,
  toAbsoluteFrameMap,
  type AffineTransform3D,
  type EntityBoundsAccumulator,
} from './federationAlignAabb.js';
import { growBounds, type InstanceAlignmentPass } from '../../lib/geo/instance-alignment.js';
import { alignNormals } from './alignment-normals.js';
import { canonicalRendererPlacement } from './federationCanonicalReference.js';
import { captureInlineClouds, commitInlineClouds, restoreInlineClouds, stageInlineClouds } from './federationAlignClouds.js';
import { emptyBounds, updateBounds, zeroBounds, type FederatedGeometryResult, type ModelSpatialPlacement } from './federationBounds.js';

export type { ModelSpatialPlacement } from './federationBounds.js';

/**
 * The record a model keeps of the placement its geometry was re-baked into
 * (`FederatedModel.alignmentReference`). A copy: the placement handed to an
 * alignment shares the anchor's own frame objects, and a later in-place edit
 * of those must not move every model's record with it (#9229).
 */
export function alignmentReferenceRecord(reference: ModelSpatialPlacement): ModelSpatialPlacement {
  return structuredClone(reference);
}

export function extractModelSpatialPlacement(
  dataStore: IfcDataStore,
  coordinateInfo?: CoordinateInfo,
  mutations?: GeorefMutationDataLike,
): ModelSpatialPlacement | null {
  const georef = getEffectiveGeoreference(dataStore, coordinateInfo, mutations);
  // Only TRUE georeferencing (real IfcMapConversion + IfcProjectedCRS) may drive
  // federation alignment. A file with no IfcMapConversion gets a synthesised
  // `source: 'siteLocation'` georef (EPSG:4326 from IfcSite RefLatitude/Longitude/
  // Elevation) so it can still be pinned on the location map — but those are
  // geographic degrees plus a raw, un-unit-scaled site elevation, not a projected
  // metric frame. The neutral placement resolver assumes projected eastings/
  // northings/height in metres, so feeding it site data places the second model
  // kilometres away: the BIMcollab ARC/STR pair share a site GUID but carry
  // RefElevation 0 vs 20000 mm, and the height term lands ARC ~20 km below STR.
  // Such models have no real georef relationship, so leave them in their own local
  // frames where they overlay correctly. hasStandardGeoreferencing() excludes
  // 'siteLocation' (see effective-georef.test.ts). (Regression from #658.)
  if (!hasStandardGeoreferencing(georef) || !georef?.mapConversion || !georef.projectedCRS) {
    return null;
  }
  return {
    coordinateInfo,
    spatialReference: spatialReferenceFromIfc({
      mapConversion: georef.mapConversion,
      projectedCRS: georef.projectedCRS,
      lengthUnitScale: georef.lengthUnitScale,
      coordinateInfo,
    }),
  };
}

function applyAlignmentTransformAndUpdateBounds(
  geometry: FederatedGeometryResult,
  transform: AffineTransform3D,
  sourceInfo?: CoordinateInfo,
  referenceInfo?: CoordinateInfo,
  instances?: InstanceAlignmentPass,
): boolean {
  // Same-CRS alignment is just as destructive as a proj4 hop.  Stage the
  // entire result before publishing it: a NaN, f32 overflow, or an exception
  // while updating dependent bounds must never leave half a model aligned.
  const originalPositions = geometry.meshes.map((mesh) => copyLiftedPositions(mesh.positions));
  const originalOrigins = geometry.meshes.map((mesh) => mesh.origin ? [...mesh.origin] as [number, number, number] : undefined);
  const originalNormals: Array<Float32Array<ArrayBufferLike>> = geometry.meshes
    .map((mesh) => new Float32Array(mesh.normals));
  const originalAabbs = geometry.meshes.map((mesh) => mesh.geometryAabb ? structuredClone(mesh.geometryAabb) : undefined);
  const originalCoordinateInfo = structuredClone(geometry.coordinateInfo);
  const originalInstancedAabbs = geometry.instancedGeometryAabbs
    ? new Map(geometry.instancedGeometryAabbs)
    : undefined;
  const originalClouds = captureInlineClouds(geometry.pointClouds);
  const restoreSourceFrame = () => {
    restoreInlineClouds(geometry.pointClouds, originalClouds);
    for (let index = 0; index < geometry.meshes.length; index++) {
      const mesh = geometry.meshes[index];
      replacePositions(mesh, originalPositions[index]);
      mesh.origin = originalOrigins[index];
      mesh.normals = originalNormals[index]!;
      if (originalAabbs[index]) mesh.geometryAabb = structuredClone(originalAabbs[index]);
      else delete mesh.geometryAabb;
    }
    geometry.coordinateInfo = structuredClone(originalCoordinateInfo);
    geometry.instancedGeometryAabbs = originalInstancedAabbs
      ? new Map(originalInstancedAabbs)
      : undefined;
  };
  const bounds = emptyBounds();
  let found = false;
  // Per-entity running bounds of the ALIGNED vertices — the re-measured world
  // box each meshed entity ends up with (see federationAlignAabb.ts for why
  // it is measured rather than corner-transformed). Only entities that
  // arrived with a box are accumulated; the rest are not given one.
  const entityBounds = new Map<number, EntityBoundsAccumulator>();

  const stagedMeshes: Array<{
    positions: Float32Array;
    origin: [number, number, number];
    normals: Float32Array<ArrayBufferLike>;
  }> = [];
  for (const mesh of geometry.meshes) {
    // Without the Exploded lift, which a vertical scale would stretch; the next upload adds it (#14935).
    const { positions } = atLoadedHeight(mesh);
    // Keep each mesh's local frame local.  Folding a million-metre origin into
    // f32 positions destroys centimetre detail; affine linear terms apply to
    // residual positions while the translated origin stays a f64 tuple.
    const o = mesh.origin;
    const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;
    const transformedOrigin = applyAffineTransform(transform, ox, oy, oz);
    if (!transformedOrigin.every(Number.isFinite)) {
      restoreSourceFrame();
      console.warn('[ifc-lite] Same-CRS alignment refused: mesh origin is non-finite.');
      return false;
    }
    const staged = new Float32Array(positions.length);
    const entityBox = mesh.geometryAabb ? entityBoundsFor(entityBounds, mesh.expressId) : null;
    for (let i = 0; i < positions.length; i += 3) {
      const localX = positions[i];
      const localY = positions[i + 1];
      const localZ = positions[i + 2];
      if (!Number.isFinite(localX) || !Number.isFinite(localY) || !Number.isFinite(localZ)) {
        restoreSourceFrame();
        console.warn('[ifc-lite] Same-CRS alignment refused: source contains a non-finite vertex.');
        return false;
      }

      // Transform the WORLD vertex, then subtract a separately transformed
      // local origin. Applying the affine to `position` alone cancels the
      // source origin (and loses the exact 2.6Mm+centimetre scan case).
      const x = localX + ox, y = localY + oy, z = localZ + oz;
      const alignedX = transform.m00 * x + transform.m01 * y + transform.m02 * z + transform.tx;
      const alignedY = transform.m10 * x + transform.m11 * y + transform.m12 * z + transform.ty;
      const alignedZ = transform.m20 * x + transform.m21 * y + transform.m22 * z + transform.tz;
      const residualX = Math.fround(alignedX - transformedOrigin[0]);
      const residualY = Math.fround(alignedY - transformedOrigin[1]);
      const residualZ = Math.fround(alignedZ - transformedOrigin[2]);
      if (!Number.isFinite(residualX) || !Number.isFinite(residualY) || !Number.isFinite(residualZ)) {
        restoreSourceFrame();
        console.warn('[ifc-lite] Same-CRS alignment refused: f32 output would overflow.');
        return false;
      }
      staged[i] = residualX;
      staged[i + 1] = residualY;
      staged[i + 2] = residualZ;
      found = updateBounds(
        bounds,
        transformedOrigin[0] + staged[i],
        transformedOrigin[1] + staged[i + 1],
        transformedOrigin[2] + staged[i + 2],
      ) || found;
      // Read the staged f32 residual back with its f64 origin, so bounds match
      // the actual mesh representation rather than ideal arithmetic.
      if (entityBox) extendEntityBounds(entityBox,
        transformedOrigin[0] + staged[i],
        transformedOrigin[1] + staged[i + 1],
        transformedOrigin[2] + staged[i + 2]);
    }

    const normals = mesh.normals;
    const stagedNormals: Float32Array<ArrayBufferLike> = new Float32Array(normals);
    if (normals.length >= 3) {
      alignNormals(stagedNormals, transform);
      if (![...stagedNormals].every(Number.isFinite)) {
        restoreSourceFrame();
        console.warn('[ifc-lite] Same-CRS alignment refused: normal transform produced a non-finite value.');
        return false;
      }
    }
    stagedMeshes.push({ positions: staged, origin: [transformedOrigin[0], transformedOrigin[1], transformedOrigin[2]], normals: stagedNormals });
  }

  // The per-entity world boxes (#1891) describe the vertices just rewritten, so
  // they take the same trip: meshed entities are re-measured from those very
  // vertices, and the instanced-only channel is corner-transformed. Both land
  // ABSOLUTE in the reference frame — the loop above works in viewer-local
  // coords, hence the offset strip/re-apply, and the reference offset is the
  // one the model now carries (set on `coordinateInfo` below).
  const referenceOffset = totalYupOffset(referenceInfo);
  const stagedClouds = stageInlineClouds(geometry.pointClouds, transform,
    (x, y, z) => { found = updateBounds(bounds, x, y, z) || found; });
  if (!stagedClouds) {
    restoreSourceFrame();
    console.warn('[ifc-lite] Same-CRS alignment refused: an inline point cloud could not be aligned.');
    return false;
  }
  const instanced = instances?.stage(affinePointMap(transform), sourceInfo ?? originalCoordinateInfo);
  if (instanced === null) {
    restoreSourceFrame();
    console.warn('[ifc-lite] Same-CRS alignment refused: a repeated part could not be aligned.');
    return false;
  }
  if (instanced) found = growBounds(bounds, instanced) || found;
  try {
    for (const [index, mesh] of geometry.meshes.entries()) {
      const staged = stagedMeshes[index];
      replacePositions(mesh, staged.positions);
      mesh.origin = staged.origin;
      mesh.normals = staged.normals;
    }
    commitInlineClouds(stagedClouds);
    alignEntityWorldAabbs(
      geometry,
      toAbsoluteFrameMap(
        (x, y, z) => applyAffineTransform(transform, x, y, z),
        totalYupOffset(sourceInfo),
        referenceOffset,
      ),
      finishEntityBounds(entityBounds, referenceOffset),
    );

    // These vertices have been re-baked into a new affine frame. Preserve the
    // legacy offsets needed to interpret them, but deliberately drop
    // `wasmRtcFrame`: it describes the source bytes' mesh-parse frame and would
    // be false provenance for overlays parsed after this mutation.
    geometry.coordinateInfo = {
      originShift: referenceInfo?.originShift ?? { x: 0, y: 0, z: 0 },
      originalBounds: found ? bounds : zeroBounds(),
      shiftedBounds: found ? bounds : zeroBounds(),
      hasLargeCoordinates: referenceInfo?.hasLargeCoordinates ?? false,
      wasmRtcOffset: referenceInfo?.wasmRtcOffset,
      buildingRotation: referenceInfo?.buildingRotation,
    };
    return true;
  } catch (error) {
    restoreSourceFrame();
    console.warn('[ifc-lite] Same-CRS alignment aborted; restored the complete source frame.', error);
    return false;
  }
}

export type FederationAlignmentStatus = 'same-crs' | 'reprojected' | 'identity' | 'failed';

/**
 * Route alignment to the right strategy based on whether the source and
 * reference share a projected CRS. Returns a status describing how the model
 * was placed in the federation, suitable for surfacing in the UI.
 */
export async function alignGeometryToReference(
  geometry: FederatedGeometryResult,
  source: ModelSpatialPlacement,
  reference: ModelSpatialPlacement,
  /** `instances`: the model's repeated parts, which have no mesh here and move with a record of their own (#14862).
   * `unknownVertical`: fail-closed unless the user assumed a shared vertical datum for this model. */
  options: { allowEmptyGeometry?: boolean; unknownVertical?: UnknownVerticalPolicy; instances?: InstanceAlignmentPass } = {},
): Promise<FederationAlignmentStatus> {
  const unknownVertical = options.unknownVertical ?? 'refuse';
  // Placement applies to the viewport channel as well. Keep the combined
  // mesh array within the placement operation, outside model state.
  const target = geometry.displayOnlyMeshes?.length
    ? { ...geometry, meshes: [...geometry.meshes, ...geometry.displayOnlyMeshes] }
    : geometry;
  const commitFrame = () => {
    geometry.coordinateInfo = target.coordinateInfo;
    geometry.instancedGeometryAabbs = target.instancedGeometryAabbs;
  };
  if (source.spatialReference.horizontal?.id === reference.spatialReference.horizontal?.id) {
    const transform = buildSpatialAlignmentTransform(source, reference, unknownVertical);
    if (!transform) return 'failed';
    if (isIdentitySpatialTransform(transform)) return 'identity';
    const applied = applyAlignmentTransformAndUpdateBounds(
      target,
      transform,
      source.coordinateInfo,
      reference.coordinateInfo,
      options.instances,
    );
    if (applied) commitFrame();
    return applied ? 'same-crs' : 'failed';
  }
  // Like a projection that cannot be downloaded, a failed load rejects before the geometry is read or written.
  const { alignGeometryAcrossCrs } = await import('./federationAlignCrossCrs.js');
  const ok = await alignGeometryAcrossCrs(target, source, reference, options.allowEmptyGeometry === true, unknownVertical, options.instances);
  if (ok) commitFrame();
  return ok ? 'reprojected' : 'failed';
}

/**
 * Select the federation anchor model.
 *
 * Resolution order:
 *   1. `anchorModelIdOverride` from the store, if it points to a loaded model
 *      with a valid georeference.
 *   2. Earliest `loadedAt` model with a valid georeference (the default — gives
 *      a stable anchor across loads while letting the user override when they
 *      want a different model to drive the world frame).
 */
export function findReferenceSpatialModel(
  state: Pick<ViewerState, 'models' | 'anchorModelIdOverride' | 'georefMutations'> = useViewerStore.getState(),
): { modelId: string; placement: ModelSpatialPlacement } | null {
  const override = state.anchorModelIdOverride;
  if (override) {
    const model = state.models.get(override) as FederatedModel | undefined;
    if (model?.spatialReference && model.geometryResult
      && model.spatialReference.horizontal && model.spatialReference.vertical) {
      return { modelId: override, placement: canonicalRendererPlacement({ spatialReference: model.spatialReference, coordinateInfo: model.geometryResult.coordinateInfo }) };
    }
    if (model?.ifcDataStore && model.geometryResult) {
      const placement = extractModelSpatialPlacement(
        model.ifcDataStore,
        model.geometryResult.coordinateInfo,
        state.georefMutations.get(override),
      );
      if (placement?.spatialReference.horizontal?.id) return { modelId: override, placement: canonicalRendererPlacement(placement) };
    }
    // Fall through if the override no longer resolves — keeps loads
    // recoverable even if the user removed the anchor they had pinned.
  }

  const modelEntries = Array.from(state.models.entries()) as Array<[string, FederatedModel]>;
  const sorted = [...modelEntries].sort(([, a], [, b]) => (a.loadedAt ?? 0) - (b.loadedAt ?? 0));
  for (const [modelId, model] of sorted) {
    if (model.spatialReference && model.geometryResult
      && model.spatialReference.horizontal && model.spatialReference.vertical) {
      return { modelId, placement: canonicalRendererPlacement({ spatialReference: model.spatialReference, coordinateInfo: model.geometryResult.coordinateInfo }) };
    }
    if (!model.ifcDataStore || !model.geometryResult) continue;
    const placement = extractModelSpatialPlacement(
      model.ifcDataStore,
      model.geometryResult.coordinateInfo,
      state.georefMutations.get(modelId),
    );
    if (placement?.spatialReference.horizontal?.id) return { modelId, placement: canonicalRendererPlacement(placement) };
  }
  return null;
}
