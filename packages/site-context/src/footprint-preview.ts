/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation, type CrsEngine } from '@ifc-lite/geo';
import { contextSnapshotFromCityModel, decoderIssues, type CityModelData, type CityModelSource } from './city-model.js';
import { validateContextSnapshot } from './snapshot-validate.js';
import {
  decodeWkbPolygons,
  extractExplicitPolygons,
  extractMeshBoundaryPolygons,
  samplePolygonGroundElevation,
  type Polygon2D,
} from './footprint-rings.js';
import { describePreview, extrudeBatch, mergeExtrudedParts, type RustMassingMesh } from './footprint-massing.js';
import { createFootprintHierarchy } from './footprint-hierarchy.js';
import { createHeightMeasurer, creditMeasuredHeights, MEASURED_HEIGHT, type MeasuredSurface } from './measured-heights.js';
import { SiteContextFormatError } from './glb-validation.js';
import { array, object, string, finite, jsonObject, requireCondition as check } from './snapshot-validation-data.js';

/** Admit only the bounded server-prepared planar intermediate, never arbitrary CityModel JSON. */
function admit(value: unknown): CityModelData {
  const model = object(value, 'footprint intermediate');
  const features = array(model.features, 'features', 50_000);
  jsonObject(value, 'footprint intermediate', { remaining: 64 * 1024 * 1024, of: 'footprint intermediate' });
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
    if (entry.count !== undefined) { finite(entry.count, 'diagnostic.count'); check(Number.isSafeInteger(entry.count) && entry.count >= 0, 'Invalid diagnostic count'); }
  }
  let scalars = 0;
  for (const value of features) {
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

/** Used only for buildings with a storey count but no height, and marked as estimated. */
const STOREY_METRES = 3.2;

export interface FootprintMassingOptions {
  /** 'planar' keeps Z=0 footprints; 'source-heights' extrudes features carrying source_height;
   * 'estimated' also extrudes missing-height features using estimatedHeightMetres and tags them visibly. */
  mode: 'planar' | 'source-heights' | 'estimated';
  estimatedHeightMetres?: number;
  /** Optional ground elevation sampler in target projected metres `(x, y) -> z | null`. */
  sampleGroundElevation?: (x: number, y: number) => number | null;
  /** Optional downward skirt below sampled ground elevation so buildings on slopes never float (metres). */
  foundationDepthMetres?: number;
  /** 'estimated' only: measure a missing height here, and estimate it where that gives none. Needs `sampleGroundElevation` in the same height system. */
  surface?: MeasuredSurface;
  /** Shared Rust `extrude_context_massing` bridge (JSON in -> JSON out, sync or async). */
  extrude?: (inputJson: string) => Promise<string> | string;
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

/**
 * Explicit visualization projection. Ground placement is never inferred; massing is strictly opt-in.
 * A target whose datum shift needs a grid (RD New, British National Grid) is refused unless `engine` can load it.
 */
export async function contextSnapshotFromFootprintIntermediate(
  value: unknown, source: Pick<CityModelSource, 'id' | 'name'>, targetCrs: string,
  massing?: FootprintMassingOptions, engine?: CrsEngine,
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
    requestedToleranceMetres: 1, accuracyPolicy: 'allow-unestablished',
    verticalPolicy: 'context-preview-unconverted',
  }, engine);
  if (operation.kind !== 'supported') {
    throw new SiteContextFormatError(operation.reason === 'required-grid-unavailable'
      ? `The datum grid that ${targetCrs} needs is not available, so the building footprints cannot be placed.`
      : `Footprint preview projection refused: ${operation.reason}`);
  }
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
  const replacedByParts = new Set<string>();
  const expectedParts = new Map<number, number>();
  const MAX_MASSING_PARTS = 50_000;
  const MAX_MASSING_RING_VERTICES = 2_000_000;
  let totalMassingVertices = 0;
  type ExtrudeRequest = {
    featureIndex: number;
    groundZ: number | null;
    foundationDepth: number;
    measured: boolean;
    input: Record<string, unknown>;
  };
  type FeatureExtrusionPlan = {
    featureIndex: number;
    featureId: string;
    selectedChildren: string[];
    requests: ExtrudeRequest[];
    ringVertices: number;
    unplacedGroundParts: number;
  };
  const extrusionPlans = new Map<string, FeatureExtrusionPlan>();
  const surface = massingMode === 'estimated' && massing?.sampleGroundElevation ? massing.surface : undefined;
  /** Put on what is drawn only: a building drawn by its parts has no height of its own. */
  const heightEvidence = new Map<number, Record<string, string | number>>();
  const measureHeight = surface && createHeightMeasurer(surface.grid);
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
    const floors = typeof attrs.source_num_floors === 'number' && Number.isFinite(attrs.source_num_floors) && attrs.source_num_floors > 0 && attrs.source_num_floors <= 300
      ? attrs.source_num_floors : null;
    const selectedChildren = massingMode !== 'planar' ? feature.children.filter(child => ids.has(child)) : [];
    let unplacedGroundParts = 0;
    const requests: ExtrudeRequest[] = [];
    let ringVertices = 0;
    const hasOutline = positions.length >= 9 || (typeof attrs.source_wkb_hex === 'string' && attrs.source_wkb_hex.length > 0);
    if (massingMode !== 'planar' && massing?.extrude && hasOutline) {
      const stated = srcHeight !== null && srcHeight > srcMin;
      if (stated || massingMode === 'estimated') {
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
          const measurement = stated ? undefined
            : measureHeight?.(validPolys.map((rings, index) => ({ rings, ground: partGrounds[index]! })), srcMin);
          const isMeasured = measurement !== undefined && 'heightMetres' in measurement;
          if (measurement) heightEvidence.set(featureIndex, isMeasured
            ? { measured_height_m: measurement.heightMetres, measured_height_samples: measurement.samples }
            : { height_not_measured: measurement.reason });
          // The massing engine knows given and estimated heights. A measured one is given; the result says where it is from.
          const given = stated ? srcHeight : isMeasured ? measurement.heightMetres : null;
          const heightSpec = given !== null ? { kind: 'source-attribute', height_m: given, min_height_m: srcMin }
            : { kind: 'estimated', height_m: floors ? floors * STOREY_METRES : estHeight };
          for (let partIndex = 0; partIndex < validPolys.length; partIndex++) {
            const rings = validPolys[partIndex];
            for (const ring of rings) ringVertices += ring.length;
            // Source WKB and feature attributes stay once on the feature; pass only geometry, height and compact part ID.
            const compactId = validPolys.length === 1 && feature.id.length <= 64
              ? feature.id
              : `f${featureIndex}#${partIndex}`;
            requests.push({
              featureIndex,
              groundZ: partGrounds[partIndex]!,
              foundationDepth: srcMin === 0 ? foundationDepth : 0,
              measured: isMeasured,
              input: {
                id: compactId,
                rings,
                height: heightSpec,
                source_wkb_hex: '',
                attributes: null,
              },
            });
          }
        }
      }
    }
    extrusionPlans.set(feature.id, { featureIndex, featureId: feature.id, selectedChildren, requests, ringVertices, unplacedGroundParts });
    return { ...feature, origin, parents: feature.parents.filter(parent => ids.has(parent)), children: feature.children.filter(child => ids.has(child)),
      attributes: { source: feature.attributes, source_parents: feature.parents, source_children: feature.children,
        massing_mode: massingMode, estimated_height: false,
        ...(unplacedGroundParts > 0 ? { unplaced_ground_parts: unplacedGroundParts } : {}),
        // The source outline stays in source_wkb_hex; the flat mesh is repeated only where it is drawn.
        ...(massingMode === 'planar' ? { source_coordinates: { crs: 'OGC:CRS84', origin: feature.origin, positions: feature.mesh.positions } } : {}) },
      mesh: { ...feature.mesh, positions, normals } };
  });
  let totalPartsQueued = 0;
  const enqueuePlan = (plan: FeatureExtrusionPlan, queue: ExtrudeRequest[]): void => {
    if (plan.requests.length === 0) return;
    if (totalPartsQueued + plan.requests.length > MAX_MASSING_PARTS) {
      throw new SiteContextFormatError(`Footprint massing exceeds finite part budget (${MAX_MASSING_PARTS})`);
    }
    if (totalMassingVertices + plan.ringVertices > MAX_MASSING_RING_VERTICES) {
      throw new SiteContextFormatError(`Footprint massing exceeds finite vertex budget (${MAX_MASSING_RING_VERTICES})`);
    }
    totalPartsQueued += plan.requests.length;
    totalMassingVertices += plan.ringVertices;
    expectedParts.set(plan.featureIndex, plan.requests.length);
    for (const req of plan.requests) queue.push(req);
  };
  const hierarchy = createFootprintHierarchy(new Map(
    [...extrusionPlans.values()].map(plan => [plan.featureId, {
      featureIndex: plan.featureIndex,
      featureId: plan.featureId,
      selectedChildren: plan.selectedChildren,
      hasRequests: plan.requests.length > 0,
    }]),
  ));
  const extrudeRequests: ExtrudeRequest[] = [];
  for (const plan of extrusionPlans.values()) {
    // Defer a parent only when every selected child can extrude or be replaced by descendants.
    if (!hierarchy.deferrableParents.has(plan.featureId)) enqueuePlan(plan, extrudeRequests);
  }
  type MergedExtrusion = ReturnType<typeof mergeExtrudedParts>;
  const extrudedResults = new Map<string, { featureIndex: number; merged: MergedExtrusion }>();
  const refusals: CityModelData['diagnostics'] = [];
  const applyExtrusionBatch = async (batch: ExtrudeRequest[], allowAllRefused: boolean): Promise<unknown> => {
    if (batch.length === 0 || !massing?.extrude) return undefined;
    const { results, allRefusedError } = await extrudeBatch(batch.map(request => request.input), massing.extrude);
    if (allRefusedError !== undefined && !allowAllRefused) throw allRefusedError;
    const grouped = new Map<number, Array<{ mesh: RustMassingMesh; groundZ: number | null; foundationDepth: number }>>();
    for (let i = 0; i < batch.length; i++) {
      const result = results[i];
      if ('refused' in result) {
        const feature = features[batch[i].featureIndex];
        refusals.push({ code: 'footprint-massing-refused', object_id: feature.id, message: result.refused });
        const attributes = feature.attributes as Record<string, unknown>;
        attributes.refused_massing_parts = Number(attributes.refused_massing_parts ?? 0) + 1;
        continue;
      }
      const req = batch[i];
      const extruded = req.measured ? { ...result.mesh, height_provenance: MEASURED_HEIGHT } : result.mesh;
      let list = grouped.get(req.featureIndex);
      if (!list) { list = []; grouped.set(req.featureIndex, list); }
      list.push({ mesh: extruded, groundZ: req.groundZ, foundationDepth: req.foundationDepth });
    }
    for (const [featureIndex, entries] of grouped) {
      const targetFeature = features[featureIndex];
      const expectedCount = expectedParts.get(featureIndex) ?? entries.length;
      // A building with a refused part keeps its flat outline instead of a partial body.
      if (entries.length !== expectedCount) continue;
      const merged = mergeExtrudedParts(entries);
      extrudedResults.set(targetFeature.id, { featureIndex, merged });
    }
    return allRefusedError;
  };
  const hasDeferredParents = [...hierarchy.deferrableParents].some(id => (extrusionPlans.get(id)?.requests.length ?? 0) > 0);
  let recoverableAllRefusedError = await applyExtrusionBatch(extrudeRequests, hasDeferredParents);
  // Resolve replacement bottom-up incrementally in O(V + E) cumulative work across all waves.
  let readyIds = hierarchy.settleInitial(extrudedResults);
  while (readyIds.length > 0) {
    const waveRequests: ExtrudeRequest[] = [];
    for (const id of readyIds) enqueuePlan(extrusionPlans.get(id)!, waveRequests);
    const waveAllRefusedError = await applyExtrusionBatch(waveRequests, true);
    if (waveAllRefusedError !== undefined && recoverableAllRefusedError === undefined) {
      recoverableAllRefusedError = waveAllRefusedError;
    }
    readyIds = hierarchy.settleWave(readyIds, extrudedResults);
  }
  for (const id of hierarchy.collectSuppressed(extrudedResults)) {
    replacedByParts.add(id);
  }
  let estimatedCount = 0, extrudedCount = 0, groundedCount = 0, measuredCount = 0;
  for (const [featureId, { featureIndex, merged }] of extrudedResults) {
    if (replacedByParts.has(featureId)) continue;
    const targetFeature = features[featureIndex];
    targetFeature.origin = merged.origin;
    targetFeature.mesh = merged.mesh;
    const targetAttrs = targetFeature.attributes as Record<string, unknown>;
    targetAttrs.estimated_height = merged.estimated;
    targetAttrs.height_provenance = merged.heightProvenance;
    Object.assign(targetAttrs, heightEvidence.get(featureIndex));
    if (merged.groundElevation !== null) {
      targetAttrs.ground_elevation_m = merged.groundElevation;
      groundedCount++;
    }
    extrudedCount++;
    if (merged.estimated) estimatedCount++;
    if (merged.heightProvenance === MEASURED_HEIGHT) measuredCount++;
  }
  if (extrudedCount === 0) {
    if (recoverableAllRefusedError !== undefined) throw recoverableAllRefusedError;
    if (expectedParts.size >= 2 && refusals.length > 0) throw new Error(refusals[0].message);
  }
  const warning = describePreview({ extruded: extrudedCount, measured: measuredCount, estimated: estimatedCount, grounded: groundedCount });
  const attribution = typeof model.metadata.attribution === 'string' && model.metadata.attribution
    ? [{ datasetId: source.id, text: model.metadata.attribution,
      licence: typeof model.metadata.license === 'string' ? model.metadata.license : '',
      termsUrl: typeof model.metadata.terms_url === 'string' ? model.metadata.terms_url : '',
      restrictions: ['Prepared artifact usage rights require independent review.'], termsVerifiedOn: null }] : [];
  const snapshot = await contextSnapshotFromCityModel({ ...model, metadata: { ...model.metadata, referenceSystem: targetCrs }, features,
    diagnostics: [...model.diagnostics, ...refusals, ...(externalParents ? [{ code: 'footprint-parent-outside-selection', object_id: null,
      message: 'Some source parents lie outside this selection; exact references are preserved in source_parents, without fabricating parent geometry.' }] : []), { code: 'footprint-visualization-plane-only', object_id: null, message: warning }] }, {
    ...source, format: 'FootprintPreview',
    release: typeof model.metadata.release === 'string' ? model.metadata.release : null,
    attribution,
    originalFrame: { crs: 'EPSG:4326', verticalCrs: null, horizontalUnitToMetres: null, verticalUnitToMetres: null, axes: ['east', 'north', 'up'] },
    operation: { kind: 'converted', description: `${operation.operation.description}; ${warning}`, accuracyMetres: null },
    provenance: { originalMetadata: model.metadata, transformOperation: JSON.parse(JSON.stringify(operation.operation)) },
  });
  let originReason = warning;
  if (snapshot.layers.length === 0) {
    const emptyIssues = decoderIssues(model.diagnostics);
    if (!emptyIssues.length) emptyIssues.push({ code: 'footprint-buildings-empty', severity: 'info', message: 'No building footprints in this area.' });
    originReason = emptyIssues[0].message;
    snapshot.layers.push({
      kind: 'buildings', complete: false, attribution, features: [],
      issues: [{ code: 'source-terms-unknown', severity: 'warning', message: 'The source declaration does not establish all usage rights. Check the original source terms.' }, ...emptyIssues],
      coverage: { status: 'unknown', requestedExtent: null, receivedExtent: null, reasons: emptyIssues.map(issue => issue.message) },
    });
  }
  for (const layer of snapshot.layers) for (const feature of layer.features) {
    if (replacedByParts.has(feature.sourceObjectId ?? '')) feature.mesh = null;
  }
  for (const layer of snapshot.layers) {
    layer.issues.push({ code: 'context-heights-approximate', severity: 'warning', message: 'Buildings stand on context terrain, not on surveyed ground.' });
  }
  if (surface) creditMeasuredHeights(snapshot, surface, measuredCount, estimatedCount);
  snapshot.originHeight = { terrainHeight: null, reason: originReason };
  if (features.length === 0) validateContextSnapshot(snapshot);
  return snapshot;
}
