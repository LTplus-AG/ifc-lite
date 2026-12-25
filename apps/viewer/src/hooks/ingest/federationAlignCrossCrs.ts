/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cross-CRS reprojection alignment and shared bounds helpers for federation.
 */

import type { CoordinateInfo, ModelSpatialReference } from '@ifc-lite/geometry';
import type { FederatedModel } from '../../store/index.js';
import { atLoadedHeight, copyLiftedPositions, replacePositions } from '../../lib/held-lift.js';
import { totalYupOffset } from '../../lib/geo/coordinate-frame.js';
import { alignNormals, linearMapAt } from './alignment-normals.js';
import { buildCrossCrsPointMap, type UnknownVerticalPolicy } from './federationSpatialTransform.js';
import {
  alignEntityWorldAabbs,
  entityBoundsFor,
  extendEntityBounds,
  finishEntityBounds,
  toAbsoluteFrameMap,
  type EntityBoundsAccumulator,
} from './federationAlignAabb.js';
import { growBounds, type InstanceAlignmentPass } from '../../lib/geo/instance-alignment.js';
import { emptyAlignedCoordinateInfo } from './federationEmptyFrame.js';
import {
  captureInlineClouds,
  commitInlineClouds,
  restoreInlineClouds,
  stageInlineClouds,
} from './federationAlignClouds.js';

export type FederatedGeometryResult = NonNullable<FederatedModel['geometryResult']>;

/** One format-neutral model placement record used by every federation path. */
export interface ModelSpatialPlacement {
  spatialReference: ModelSpatialReference;
  coordinateInfo?: CoordinateInfo;
}

export function emptyBounds() {
  return {
    min: { x: Infinity, y: Infinity, z: Infinity },
    max: { x: -Infinity, y: -Infinity, z: -Infinity },
  };
}

export function zeroBounds() {
  return {
    min: { x: 0, y: 0, z: 0 },
    max: { x: 0, y: 0, z: 0 },
  };
}

export function updateBounds(bounds: ReturnType<typeof emptyBounds>, x: number, y: number, z: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
  bounds.min.x = Math.min(bounds.min.x, x);
  bounds.min.y = Math.min(bounds.min.y, y);
  bounds.min.z = Math.min(bounds.min.z, z);
  bounds.max.x = Math.max(bounds.max.x, x);
  bounds.max.y = Math.max(bounds.max.y, y);
  bounds.max.z = Math.max(bounds.max.z, z);
  return true;
}

/**
 * Reproject every vertex from a source model's georeference into the reference
 * model's viewer-space frame using proj4 between the two projected CRSs.
 *
 * Used for federated loads where models declare different IfcProjectedCRSs
 * (e.g. EPSG:28992 + EPSG:7415 mixed RD/NAP Dutch sets, or EPSG:25831 UTM +
 * EPSG:28992 mixed). The pipeline per vertex:
 *
 *   viewer(Yup)  ──(source RTC/shift, axis swap)──▶  IFC(Zup, source)
 *   IFC(source)  ──(source MapConversion)──────────▶  source projected (eS,nS,hS)
 *   projected    ──(proj4: srcDef → refDef)────────▶  reference projected (eR,nR)
 *   projected    ──(reference MapConversion inverse)▶  IFC(Zup, reference)
 *   IFC(ref)     ──(axis swap, reference RTC/shift)─▶  viewer(Yup, reference frame)
 *
 * Vertical: height passes through unchanged only after the caller proves both
 * references declare the same vertical CRS. Browser-side proj4 has no vertical
 * datum transforms (no NTv2/gtx grids), so unknown or mismatched vertical
 * references are refused for explicit manual placement instead.
 *
 * Normals take the inverse transpose of the map around the mesh (#14914). The two
 * coordinate systems are turned against each other by less than a degree, but the
 * models' own axes (XAxisAbscissa / XAxisOrdinate) by anything up to 180.
 */
export async function alignGeometryAcrossCrs(geometry: FederatedGeometryResult, source: ModelSpatialPlacement,
  reference: ModelSpatialPlacement, allowEmptyGeometry: boolean, unknownVertical: UnknownVerticalPolicy,
  instances?: InstanceAlignmentPass): Promise<boolean> {
  // Before anything is read: during this wait a switch to Exploded can move the vertices (#14935).
  const pointMap = await buildCrossCrsPointMap(source, reference, unknownVertical);
  if (!pointMap) return false;
  // Reprojection is all-or-nothing.  Publishing a mesh with even one source
  // vertex left in its old CRS creates geometry that no later re-alignment can
  // repair: its pre-alignment snapshot contains one object in two frames.
  // Keep the originals until every vertex has a target coordinate.
  const originalPositions = geometry.meshes.map((mesh) => copyLiftedPositions(mesh.positions));
  const originalNormals = geometry.meshes.map((mesh) => mesh.normals);
  const originalOrigins = geometry.meshes.map((mesh) => mesh.origin ? [...mesh.origin] as [number, number, number] : undefined);
  const originalAabbs = geometry.meshes.map((mesh) => mesh.geometryAabb ? structuredClone(mesh.geometryAabb) : undefined);
  const originalCoordinateInfo = structuredClone(geometry.coordinateInfo);
  const originalInstancedAabbs = geometry.instancedGeometryAabbs
    ? new Map(geometry.instancedGeometryAabbs)
    : undefined;
  const originalClouds = captureInlineClouds(geometry.pointClouds);
  const restoreSourceFrame = () => {
    restoreInlineClouds(geometry.pointClouds, originalClouds);
    for (let index = 0; index < geometry.meshes.length; index++) {
      replacePositions(geometry.meshes[index], originalPositions[index]);
      geometry.meshes[index].normals = originalNormals[index];
      geometry.meshes[index].origin = originalOrigins[index];
      const aabb = originalAabbs[index];
      if (aabb) geometry.meshes[index].geometryAabb = structuredClone(aabb);
      else delete geometry.meshes[index].geometryAabb;
    }
    geometry.coordinateInfo = structuredClone(originalCoordinateInfo);
    geometry.instancedGeometryAabbs = originalInstancedAabbs
      ? new Map(originalInstancedAabbs)
      : undefined;
  };
  const sourceCrs = source.spatialReference.horizontal?.id;
  const referenceCrs = reference.spatialReference.horizontal?.id;
  const sourceOffset = totalYupOffset(source.coordinateInfo);
  const refOffset = totalYupOffset(reference.coordinateInfo);

  const bounds = emptyBounds();
  let found = false;
  let projFailures = 0;
  let attempts = 0;
  // Per-entity running bounds of the reprojected vertices — see the same-CRS
  // path above and federationAlignAabb.ts.
  const entityBounds = new Map<number, EntityBoundsAccumulator>();
  const toReferenceFrame = pointMap.map;

  const stagedMeshes: Array<{ positions: Float32Array; normals: Float32Array; origin: [number, number, number] } | undefined> = new Array(geometry.meshes.length);
  for (const [meshIndex, mesh] of geometry.meshes.entries()) {
    const { positions } = atLoadedHeight(mesh); // the next upload adds the current Exploded lift
    // Fold the per-element local-frame origin into the world coord before the
    // reprojection (proj4 is nonlinear, so it must run on the absolute world
    // vertex). Output is absolute reference-frame coords; the stale origin is
    // cleared below. No-op when origin is absent/[0,0,0].
    const o = mesh.origin;
    const oox = o ? o[0] : 0, ooy = o ? o[1] : 0, ooz = o ? o[2] : 0;
    const entityBox = mesh.geometryAabb ? entityBoundsFor(entityBounds, mesh.expressId) : null;
    const alignedVertices: Array<readonly [number, number, number]> = [];
    for (let i = 0; i < positions.length; i += 3) {
      const vx = positions[i] + oox;
      const vy = positions[i + 1] + ooy;
      const vz = positions[i + 2] + ooz;
      if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) {
        restoreSourceFrame();
        console.warn('[ifc-lite] Cross-CRS alignment refused: source contains a non-finite vertex.');
        return false;
      }

      attempts += 1;
      const aligned = toReferenceFrame(vx, vy, vz);
      if (!aligned) {
        projFailures += 1;
        restoreSourceFrame();
        console.warn(
          `[ifc-lite] Cross-CRS alignment refused: ${projFailures}/${attempts} vertex transforms failed; `
          + 'the model remains wholly in its source frame.',
          pointMap.firstError(),
        );
        return false;
      }
      const [alignedX, alignedY, alignedZ] = aligned;
      found = updateBounds(bounds, alignedX, alignedY, alignedZ) || found;
      alignedVertices.push(aligned);
      if (entityBox) extendEntityBounds(entityBox, alignedX, alignedY, alignedZ);
    }
    if (alignedVertices.length === 0) continue;

    // Keep the derived frame local: writing absolute ~million-metre positions
    // to f32 loses centimetres. Transform the source origin when it exists;
    // otherwise seed the local frame at the first transformed vertex.
    const transformedOrigin = o
      ? toReferenceFrame(oox, ooy, ooz)
      : alignedVertices[0];
    if (!transformedOrigin) {
      restoreSourceFrame();
      console.warn('[ifc-lite] Cross-CRS alignment refused: mesh origin could not be transformed.');
      return false;
    }
    const staged = new Float32Array(positions.length);
    for (let index = 0; index < alignedVertices.length; index += 1) {
      const vertex = alignedVertices[index];
      const x = vertex[0] - transformedOrigin[0];
      const y = vertex[1] - transformedOrigin[1];
      const z = vertex[2] - transformedOrigin[2];
      const nx = Math.fround(x), ny = Math.fround(y), nz = Math.fround(z);
      if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
        restoreSourceFrame();
        console.warn('[ifc-lite] Cross-CRS alignment refused: f32 output would overflow.');
        return false;
      }
      const base = index * 3;
      staged[base] = nx; staged[base + 1] = ny; staged[base + 2] = nz;
    }
    const normals = new Float32Array(mesh.normals);
    if (normals.length >= 3) {
      const linear = linearMapAt(toReferenceFrame, positions[0] + oox, positions[1] + ooy, positions[2] + ooz);
      if (!linear) {
        restoreSourceFrame();
        console.warn('[ifc-lite] Cross-CRS alignment refused: mesh normals could not be transformed.');
        return false;
      }
      alignNormals(normals, linear);
    }
    stagedMeshes[meshIndex] = { positions: staged, normals, origin: [transformedOrigin[0], transformedOrigin[1], transformedOrigin[2]] };
  }

  const stagedClouds = stageInlineClouds(geometry.pointClouds, toReferenceFrame,
    (x, y, z) => { found = updateBounds(bounds, x, y, z) || found; },
    (succeeded) => { attempts += 1; if (!succeeded) projFailures += 1; });
  if (!stagedClouds) {
    restoreSourceFrame();
    console.warn(`[ifc-lite] Cross-CRS alignment refused: an inline point cloud's origin or a point could not be reprojected, or its f32 residual would overflow (${projFailures}/${attempts} vertex transforms failed).`, pointMap.firstError());
    return false;
  }
  // A repeated part has no vertices here: it is measured under the same map and moves with the
  // model's instance frame. A model may consist of nothing else.
  const instanced = instances?.stage(toReferenceFrame, source.coordinateInfo ?? originalCoordinateInfo);
  if (instanced === null) {
    restoreSourceFrame();
    console.warn('[ifc-lite] Cross-CRS alignment refused: a repeated part could not be reprojected.', pointMap.firstError());
    return false;
  }
  if (instanced) found = growBounds(bounds, instanced) || found;
  if (!found) {
    if (allowEmptyGeometry && attempts === 0) {
      geometry.coordinateInfo = emptyAlignedCoordinateInfo(originalCoordinateInfo, reference.coordinateInfo);
      return true;
    }
    restoreSourceFrame();
    console.warn(
      `[ifc-lite] Cross-CRS alignment failed: ${projFailures}/${attempts} `
      + `vertex transforms failed for ${sourceCrs} → ${referenceCrs}; `
      + 'no vertices were successfully reprojected. Leaving geometry untouched.',
      pointMap.firstError(),
    );
    return false;
  }

  if (projFailures > 0) {
    restoreSourceFrame();
    console.warn(
      `[ifc-lite] Cross-CRS alignment refused: ${projFailures}/${attempts} vertex transforms failed; `
      + 'the model remains wholly in its source frame.',
      pointMap.firstError(),
    );
    return false;
  }

  // Nothing has been published yet. Commit the complete staged vertex result
  // before updating dependent boxes/frame metadata; any exception below rolls
  // every touched field back through `restoreSourceFrame`.
  try {
    for (const [index, mesh] of geometry.meshes.entries()) {
      const staged = stagedMeshes[index];
      if (!staged) continue;
      replacePositions(mesh, staged.positions);
      mesh.normals = staged.normals;
      mesh.origin = staged.origin;
    }
    commitInlineClouds(stagedClouds);

  // Same trip for the per-entity world boxes (#1891): meshed entities re-measured
  // from the reprojected vertices, the instanced-only channel corner-transformed
  // (proj4 is nonlinear, so those eight corners are reprojected individually and
  // the AABB re-derived from the results) — see federationAlignAabb.ts.
  alignEntityWorldAabbs(
    geometry,
    toAbsoluteFrameMap(toReferenceFrame, sourceOffset, refOffset),
    finishEntityBounds(entityBounds, refOffset),
  );

  // A CRS reprojection also creates a derived vertex frame, so it must not
  // manufacture source-byte `wasmRtcFrame` provenance. Identity alignment
  // returns before this assignment and therefore preserves the exact frame.
  geometry.coordinateInfo = {
    originShift: reference.coordinateInfo?.originShift ?? { x: 0, y: 0, z: 0 },
    originalBounds: bounds,
    shiftedBounds: bounds,
    hasLargeCoordinates: reference.coordinateInfo?.hasLargeCoordinates ?? false,
    wasmRtcOffset: reference.coordinateInfo?.wasmRtcOffset,
    buildingRotation: reference.coordinateInfo?.buildingRotation,
  };

    return true;
  } catch (error) {
    restoreSourceFrame();
    console.warn('[ifc-lite] Cross-CRS alignment aborted; restored the complete source frame.', error);
    return false;
  }
}
