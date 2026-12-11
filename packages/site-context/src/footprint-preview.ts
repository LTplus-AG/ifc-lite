/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation } from '@ifc-lite/geo';
import { contextSnapshotFromCityModel, type CityModelData, type CityModelSource } from './city-model.js';
import {
  decodeWkbPolygons,
  extractExplicitPolygons,
  extractMeshBoundaryPolygons,
  samplePolygonGroundElevation,
  type Polygon2D,
} from './footprint-rings.js';
import { SiteContextFormatError } from './glb-validation.js';
import { array, object, string, finite, jsonObject, requireCondition as check } from './snapshot-validation-data.js';

/** Admit only the bounded server-prepared planar intermediate, never arbitrary CityModel JSON. */
function admit(value: unknown): CityModelData {
  jsonObject(value, 'footprint intermediate', { remaining: 64 * 1024 * 1024 });
  const model = object(value, 'footprint intermediate');
  const metadata = object(model.metadata, 'metadata');
  check(metadata.artifact_kind === 'context-footprint-intermediate-v1'
    && metadata.horizontal_crs === 'OGC:CRS84' && metadata.height_reference === 'unknown'
    && metadata.massing === 'disabled' && metadata.trusted_placement === false,
  'Expected an explicitly untrusted context-footprint-intermediate-v1 with unknown heights and massing disabled');
  string(model.version, 'version');
  check(model.complete === true, 'Incomplete footprint intermediates are refused');
  const diagnostics = array(model.diagnostics, 'diagnostics');
  for (const diagnostic of diagnostics) {
    const entry = object(diagnostic, 'diagnostic');
    string(entry.code, 'diagnostic.code'); string(entry.message, 'diagnostic.message');
    if (entry.object_id !== null) string(entry.object_id, 'diagnostic.object_id');
  }
  let scalars = 0;
  for (const value of array(model.features, 'features', 50_000)) {
    const feature = object(value, 'feature');
    string(feature.id, 'feature.id');
    check(feature.object_type === 'Building' || feature.object_type === 'BuildingPart', 'Only building footprints are admitted');
    for (const key of ['parents', 'children']) for (const id of array(feature[key], key)) string(id, key);
    const attributes = object(feature.attributes, 'attributes');
    string(attributes.source_wkb_hex, 'source_wkb_hex');
    check(/^(?:[a-f0-9]{2})+$/i.test(attributes.source_wkb_hex), 'source_wkb_hex must retain source WKB');
    check(Object.hasOwn(attributes, 'source_height') && Object.hasOwn(attributes, 'source_min_height'), 'Source height declarations must be retained');
    const origin = array(feature.origin, 'origin', 3);
    check(origin.length === 3, 'origin must have three coordinates');
    for (const coordinate of origin) finite(coordinate, 'origin');
    check(origin[2] === 0, 'Footprint origin must use unmeasured visualization-plane Z=0');
    const mesh = object(feature.mesh, 'mesh');
    for (const key of ['positions', 'normals', 'indices']) {
      const values = array(mesh[key], key, 32 * 1024 * 1024);
      scalars += values.length;
      check(scalars <= 8 * 1024 * 1024, 'Footprint geometry exceeds preview budget');
      for (const coordinate of values) finite(coordinate, key);
    }
    const positions = mesh.positions as number[];
    check(positions.length % 3 === 0 && (mesh.normals as number[]).length === positions.length, 'Invalid footprint vertex arrays');
    for (let index = 0; index < positions.length; index += 3) {
      const lon = (origin[0] as number) + positions[index];
      const lat = (origin[1] as number) + positions[index + 1];
      check(lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90 && positions[index + 2] === 0, 'Invalid longitude/latitude or non-planar footprint');
    }
    const indices = mesh.indices as number[];
    check(indices.length % 3 === 0 && indices.every(index => Number.isInteger(index) && index >= 0 && index < positions.length / 3), 'Invalid footprint indices');
    for (const value of array(mesh.parts, 'parts')) {
      const part = object(value, 'part'); string(part.name, 'part.name');
      for (const key of ['first_index', 'index_count', 'geometry_index', 'surface_index']) {
        finite(part[key], key); check(Number.isSafeInteger(part[key]) && part[key] >= 0, 'Invalid footprint part');
      }
      check((part.first_index as number) + (part.index_count as number) <= indices.length, 'Footprint part exceeds indices');
      for (const index of array(part.boundary_path, 'boundary_path')) check(Number.isSafeInteger(index) && (index as number) >= 0, 'Invalid boundary path');
      if (part.lod !== null) string(part.lod, 'lod');
      check(Object.hasOwn(part, 'semantic'), 'Missing surface semantic');
    }
  }
  return value as CityModelData;
}

export interface FootprintMassingOptions {
  /** 'planar' keeps Z=0 footprints; 'source-heights' extrudes features carrying source_height;
   * 'estimated' also extrudes missing-height features using estimatedHeightMetres and tags them visibly. */
  mode: 'planar' | 'source-heights' | 'estimated';
  estimatedHeightMetres?: number;
  /** Optional ground elevation sampler in target projected metres `(x, y) -> z | null`. */
  sampleGroundElevation?: (x: number, y: number) => number | null;
  /** Optional downward skirt below sampled ground elevation so buildings on slopes never float (metres). */
  foundationDepthMetres?: number;
  /** Shared Rust `extrude_context_massing` bridge (JSON in -> JSON out, sync or async). */
  extrude?: (inputJson: string) => Promise<string> | string;
}

interface RustMassingPart {
  name: string;
  first_index?: number;
  index_count?: number;
  firstIndex?: number;
  indexCount?: number;
}

interface RustMassingMesh {
  id: string;
  origin: [number, number, number];
  positions: number[];
  normals: number[];
  indices: number[];
  parts?: RustMassingPart[];
  estimated: boolean;
  height_provenance: string;
  height_m: number;
  min_height_m: number;
}

interface ResolvedPartRange {
  name: string;
  firstIndex: number;
  indexCount: number;
}

function resolveMassingPartRanges(mesh: RustMassingMesh): ResolvedPartRange[] {
  if (Array.isArray(mesh.parts) && mesh.parts.length > 0) {
    const ranges: ResolvedPartRange[] = [];
    let cursor = 0;
    let valid = true;
    for (const part of mesh.parts) {
      const firstIndex = part.first_index ?? part.firstIndex;
      const indexCount = part.index_count ?? part.indexCount;
      if (typeof firstIndex !== 'number' || typeof indexCount !== 'number' || !Number.isSafeInteger(firstIndex) || !Number.isSafeInteger(indexCount) || indexCount < 0 || indexCount % 3 !== 0 || firstIndex !== cursor) {
        valid = false;
        break;
      }
      if (indexCount > 0) ranges.push({ name: part.name, firstIndex, indexCount });
      cursor += indexCount;
    }
    if (valid && cursor === mesh.indices.length && ranges.length > 0) return ranges;
  }
  return [{
    name: mesh.estimated ? 'estimated-massing' : 'source-height-massing',
    firstIndex: 0,
    indexCount: mesh.indices.length,
  }];
}

function mergeExtrudedParts(
  entries: Array<{ mesh: RustMassingMesh; groundZ: number | null; foundationDepth: number }>,
): {
  origin: [number, number, number];
  mesh: CityModelData['features'][number]['mesh'];
  estimated: boolean;
  heightProvenance: string;
  groundElevation: number | null;
} {
  const allGrounded = entries.every((e) => typeof e.groundZ === 'number' && Number.isFinite(e.groundZ));
  const anyGrounded = entries.some((e) => typeof e.groundZ === 'number' && Number.isFinite(e.groundZ));
  if (anyGrounded && !allGrounded) {
    throw new Error('Cannot merge grounded and ungrounded multipart footprint parts');
  }
  const groundElevation = allGrounded ? Math.min(...entries.map((e) => e.groundZ as number)) : null;
  const first = entries[0];
  const baseOrigin: [number, number, number] = [
    first.mesh.origin[0],
    first.mesh.origin[1],
    first.mesh.origin[2] + (first.groundZ ?? 0),
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const partBuckets = new Map<string, number[]>();

  for (const { mesh, groundZ, foundationDepth } of entries) {
    const partOriginZ = mesh.origin[2] + (groundZ ?? 0);
    const dx = mesh.origin[0] - baseOrigin[0];
    const dy = mesh.origin[1] - baseOrigin[1];
    const dz = partOriginZ - baseOrigin[2];
    const applySkirt = groundZ !== null && foundationDepth > 0;
    const vBase = positions.length / 3;

    for (let i = 0; i < mesh.positions.length; i += 3) {
      let z = mesh.positions[i + 2];
      if (applySkirt && Math.abs(z - mesh.min_height_m) < 1e-4) z -= foundationDepth;
      positions.push(mesh.positions[i] + dx, mesh.positions[i + 1] + dy, z + dz);
      normals.push(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]);
    }
    for (const range of resolveMassingPartRanges(mesh)) {
      let bucket = partBuckets.get(range.name);
      if (!bucket) { bucket = []; partBuckets.set(range.name, bucket); }
      const end = range.firstIndex + range.indexCount;
      for (let k = range.firstIndex; k < end; k++) bucket.push(mesh.indices[k] + vBase);
    }
  }

  const orderedNames = [...partBuckets.keys()].sort((a, b) => {
    const rank = (name: string) => (name === 'roof' ? 0 : name === 'wall' ? 1 : 2);
    return rank(a) - rank(b);
  });
  const indices: number[] = [];
  const parts: CityModelData['features'][number]['mesh']['parts'] = [];
  const semanticBase = { type: 'Building', estimated: first.mesh.estimated, height_provenance: first.mesh.height_provenance };
  for (let i = 0; i < orderedNames.length; i++) {
    const name = orderedNames[i];
    const bucket = partBuckets.get(name)!;
    if (bucket.length === 0) continue;
    const firstIndex = indices.length;
    for (const idx of bucket) indices.push(idx);
    parts.push({
      name,
      first_index: firstIndex,
      index_count: bucket.length,
      geometry_index: 0,
      surface_index: i,
      boundary_path: [],
      lod: '1',
      semantic: { ...semanticBase, surface: name },
    });
  }

  return {
    origin: baseOrigin,
    mesh: { positions, normals, indices, parts },
    estimated: entries.some((entry) => entry.mesh.estimated),
    heightProvenance: first.mesh.height_provenance,
    groundElevation,
  };
}

function projectPolygons(
  polygons: Polygon2D[],
  project: (coordinates: [number, number, number]) => [number, number, number],
): Polygon2D[] {
  return polygons.map((polygon) =>
    polygon.map((ring) => {
      const projected: Array<[number, number]> = ring.map(([lon, lat]) => {
        const pt = project([lon, lat, 0]);
        return [pt[0], pt[1]];
      });
      if (projected.length >= 2) {
        projected[projected.length - 1] = [projected[0][0], projected[0][1]];
      }
      return projected;
    }),
  );
}

/** Explicit visualization projection. Ground placement is never inferred; massing is strictly opt-in. */
export async function contextSnapshotFromFootprintIntermediate(
  value: unknown, source: Pick<CityModelSource, 'id' | 'name'>, targetCrs: string,
  massing?: FootprintMassingOptions,
) {
  const model = admit(value);
  if (!/^EPSG:[1-9]\d{0,8}$/.test(targetCrs)) throw new SiteContextFormatError('Footprint preview requires an explicit target EPSG projected metre CRS');
  const foundationDepth = massing?.foundationDepthMetres ?? 0;
  if (!Number.isFinite(foundationDepth) || foundationDepth < 0 || foundationDepth > 100) {
    throw new SiteContextFormatError('foundationDepthMetres must be finite and in [0, 100] metres');
  }
  const operation = await resolveTransformOperation({
    source: { crs: { name: 'EPSG:4326' }, axisOrder: 'east-north' },
    target: { crs: { name: targetCrs }, axisOrder: 'east-north' },
    requestedToleranceMetres: 1, accuracyPolicy: 'allow-unestablished', allowApproximate: true,
    verticalPolicy: 'context-preview-unconverted',
  });
  if (operation.kind !== 'supported') throw new SiteContextFormatError(`Footprint preview projection refused: ${operation.reason}`);
  const target = operation.operation.target;
  if (target.horizontalKind !== 'projected' || target.nativeUnitToMetres !== 1 || target.verticalCrsId !== null) {
    throw new SiteContextFormatError('Footprint preview target must be a projected metre CRS without an asserted vertical datum');
  }
  const project = (coordinates: [number, number, number]): [number, number, number] => {
    const point = operation.transform(coordinates);
    if (!point) throw new SiteContextFormatError('Footprint lies outside the admitted projection area');
    return [point[0], point[1], 0];
  };
  const ids = new Set(model.features.map(feature => feature.id));
  const externalParents = model.features.some(feature => feature.parents.some(parent => !ids.has(parent)));
  const massingMode = massing?.mode ?? 'planar';
  const estHeight = massing?.estimatedHeightMetres ?? 9;
  const expectedParts = new Map<number, number>();
  const extrudeRequests: Array<{
    featureIndex: number;
    groundZ: number | null;
    foundationDepth: number;
    input: Record<string, unknown>;
  }> = [];
  const features = model.features.map((feature, featureIndex) => {
    const origin = project(feature.origin);
    const positions: number[] = [];
    for (let index = 0; index < feature.mesh.positions.length; index += 3) {
      const point = project([feature.origin[0] + feature.mesh.positions[index], feature.origin[1] + feature.mesh.positions[index + 1], 0]);
      positions.push(point[0] - origin[0], point[1] - origin[1], 0);
    }
    const normals: number[] = positions.map((_, index) => (index % 3 === 2 ? 1 : 0));
    const attrs = feature.attributes as Record<string, unknown>;
    const srcHeight = typeof attrs.source_height === 'number' && Number.isFinite(attrs.source_height) ? attrs.source_height : null;
    const srcMin = typeof attrs.source_min_height === 'number' && Number.isFinite(attrs.source_min_height) ? attrs.source_min_height : 0;
    let unplacedGroundParts = 0;
    if (massingMode !== 'planar' && massing?.extrude && positions.length >= 9) {
      const heightSpec = srcHeight !== null && srcHeight > srcMin
        ? { kind: 'source-attribute', height_m: srcHeight, min_height_m: srcMin }
        : massingMode === 'estimated'
          ? { kind: 'estimated', height_m: estHeight }
          : null;
      if (heightSpec) {
        const explicitPolys = extractExplicitPolygons(feature, attrs);
        const wkbPolys = explicitPolys ? null : decodeWkbPolygons(attrs.source_wkb_hex as string);
        const projectedPolys = explicitPolys
          ? projectPolygons(explicitPolys, project)
          : wkbPolys
            ? projectPolygons(wkbPolys, project)
            : extractMeshBoundaryPolygons(origin, positions, feature.mesh.indices);
        const validPolys = projectedPolys.filter((poly) => poly.length > 0 && poly[0].length >= 4);
        const partGrounds = massing.sampleGroundElevation
          ? validPolys.map((poly) => samplePolygonGroundElevation(poly[0], massing.sampleGroundElevation!))
          : validPolys.map(() => null);
        const missingGround = massing.sampleGroundElevation
          ? partGrounds.filter((z) => z === null || !Number.isFinite(z)).length
          : 0;
        if (missingGround > 0) {
          unplacedGroundParts = missingGround;
        } else if (validPolys.length > 0) {
          expectedParts.set(featureIndex, validPolys.length);
          for (let partIndex = 0; partIndex < validPolys.length; partIndex++) {
            extrudeRequests.push({
              featureIndex,
              groundZ: partGrounds[partIndex]!,
              foundationDepth: srcMin === 0 ? foundationDepth : 0,
              input: {
                id: validPolys.length === 1 ? feature.id : `${feature.id}#${partIndex}`,
                rings: validPolys[partIndex],
                height: heightSpec,
                source_wkb_hex: attrs.source_wkb_hex,
                attributes: attrs,
              },
            });
          }
        }
      }
    }
    return { ...feature, origin, parents: feature.parents.filter(parent => ids.has(parent)), children: feature.children.filter(child => ids.has(child)),
      attributes: { source: feature.attributes, source_parents: feature.parents, source_children: feature.children,
        massing_mode: massingMode, estimated_height: false,
        ...(unplacedGroundParts > 0 ? { unplaced_ground_parts: unplacedGroundParts } : {}),
        source_coordinates: { crs: 'OGC:CRS84', origin: feature.origin, positions: feature.mesh.positions } },
      mesh: { ...feature.mesh, positions, normals } };
  });
  let estimatedCount = 0;
  let extrudedCount = 0;
  let groundedCount = 0;
  if (extrudeRequests.length > 0 && massing?.extrude) {
    const meshes = JSON.parse(await massing.extrude(JSON.stringify(extrudeRequests.map((r) => r.input)))) as RustMassingMesh[];
    const grouped = new Map<number, Array<{ mesh: RustMassingMesh; groundZ: number | null; foundationDepth: number }>>();
    for (let i = 0; i < extrudeRequests.length; i++) {
      const extruded = meshes[i];
      if (!extruded) continue;
      const req = extrudeRequests[i];
      let list = grouped.get(req.featureIndex);
      if (!list) { list = []; grouped.set(req.featureIndex, list); }
      list.push({ mesh: extruded, groundZ: req.groundZ, foundationDepth: req.foundationDepth });
    }
    for (const [featureIndex, entries] of grouped) {
      const targetFeature = features[featureIndex];
      const expectedCount = expectedParts.get(featureIndex) ?? entries.length;
      if (entries.length !== expectedCount) {
        (targetFeature.attributes as Record<string, unknown>).unplaced_ground_parts = expectedCount - entries.length;
        continue;
      }
      const merged = mergeExtrudedParts(entries);
      targetFeature.origin = merged.origin;
      targetFeature.mesh = merged.mesh;
      const targetAttrs = targetFeature.attributes as Record<string, unknown>;
      targetAttrs.estimated_height = merged.estimated;
      targetAttrs.height_provenance = merged.heightProvenance;
      if (merged.groundElevation !== null) {
        targetAttrs.ground_elevation_m = merged.groundElevation;
        groundedCount++;
      }
      extrudedCount++;
      if (merged.estimated) estimatedCount++;
    }
  }
  const warning = extrudedCount > 0
    ? groundedCount > 0
      ? `OPT-IN MASSING PREVIEW (${extrudedCount} extruded, ${estimatedCount} visibly estimated, ${groundedCount} seated on sampled terrain): Missing heights remain unmeasured; horizontal conversion accuracy is unestablished.`
      : `OPT-IN MASSING PREVIEW (${extrudedCount} extruded, ${estimatedCount} visibly estimated): Z=0 base plane is not measured ground elevation. Missing heights remain unmeasured; horizontal conversion accuracy is unestablished.`
    : 'VISUALIZATION PLANE ONLY: Z=0 is not ground height or measured elevation. Vertical CRS and source heights are unknown; no extrusion or trusted analysis placement. Horizontal conversion accuracy is unestablished.';
  const snapshot = await contextSnapshotFromCityModel({ ...model, metadata: { ...model.metadata, referenceSystem: targetCrs }, features,
    diagnostics: [...model.diagnostics, ...(externalParents ? [{ code: 'footprint-parent-outside-selection', object_id: null,
      message: 'Some source parents lie outside this selection; exact references are preserved in source_parents, without fabricating parent geometry.' }] : []), { code: 'footprint-visualization-plane-only', object_id: null, message: warning }] }, {
    ...source, format: 'FootprintPreview',
    release: typeof model.metadata.release === 'string' ? model.metadata.release : null,
    attribution: typeof model.metadata.attribution === 'string' && model.metadata.attribution
      ? [{ datasetId: source.id, text: model.metadata.attribution,
        licence: typeof model.metadata.license === 'string' ? model.metadata.license : '',
        termsUrl: typeof model.metadata.terms_url === 'string' ? model.metadata.terms_url : '',
        restrictions: ['Prepared artifact usage rights require independent review.'], termsVerifiedOn: null }] : [],
    originalFrame: { crs: 'EPSG:4326', verticalCrs: null, horizontalUnitToMetres: null, verticalUnitToMetres: null, axes: ['east', 'north', 'up'] },
    operation: { kind: 'converted', description: `${operation.operation.description}; ${warning}`, accuracyMetres: null },
    provenance: { originalMetadata: model.metadata, transformOperation: JSON.parse(JSON.stringify(operation.operation)) },
  });
  snapshot.originHeight = { terrainHeight: null, reason: warning };
  return snapshot;
}
