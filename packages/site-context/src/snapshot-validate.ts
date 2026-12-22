/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { validateSnapshotHierarchy } from './snapshot-hierarchy.js';
import { createCrsEngine } from '@ifc-lite/geo';
import { finiteTriplet, SiteContextFormatError } from './glb-frame.js';
import type { ContextSnapshot } from './snapshot-types.js';
import { array, epsg, finite, jsonObject, object, requireCondition as check, spend, string, SNAPSHOT_METADATA_WORK_LIMIT, type ValidationBudget } from './snapshot-validation-data.js';

// Isolated engine: caller-installed definition/grid loaders cannot introduce network I/O.
const projectionEngine = createCrsEngine();

export async function validateSnapshotProjection(snapshot: ContextSnapshot): Promise<void> {
  if (snapshot.frame.crs === null) return;
  const crs = await projectionEngine.resolveCrs({ epsg: snapshot.frame.crs });
  if (!crs || crs.kind !== 'projected' || crs.linearUnit?.toMetres !== 1) {
    throw new SiteContextFormatError('snapshot target CRS must resolve offline as a projected CRS in metres');
  }
}

function strings(value: unknown, name: string): string[] {
  const values = array(value, name);
  for (const item of values) string(item, name);
  return values as string[];
}

function extent(value: unknown, name: string): void {
  if (value === null) return;
  const values = array(value, name, 4);
  check(values.length === 4, `${name} must contain four coordinates`);
  for (const item of values) finite(item, name);
  const numbers = values as number[];
  check(numbers[0] <= numbers[2] && numbers[1] <= numbers[3], `${name} has reversed bounds`);
}

function originHeight(value: unknown): void {
  if (value === undefined) return;
  const height = object(value, 'originHeight');
  if (height.terrainHeight === null) string(height.reason, 'originHeight.reason');
  else {
    finite(height.terrainHeight, 'originHeight.terrainHeight');
    check(height.reason === undefined, 'originHeight.reason requires null terrainHeight');
  }
}

function source(value: unknown, frame: Record<string, unknown>, ids: Set<string>, budget: ValidationBudget): void {
  const entry = object(value, 'source');
  string(entry.id, 'source.id');
  check(!ids.has(entry.id), 'source IDs must be unique');
  ids.add(entry.id);
  string(entry.providerId, 'source.providerId');
  string(entry.datasetId, 'source.datasetId');
  if (entry.release !== null) string(entry.release, 'source.release');
  const original = object(entry.frame, 'source.frame');
  epsg(original.crs, 'source.frame.crs');
  epsg(original.verticalCrs, 'source.frame.verticalCrs');
  for (const key of ['horizontalUnitToMetres', 'verticalUnitToMetres']) {
    if (original[key] !== null) {
      finite(original[key], `source.frame.${key}`);
      check(original[key] > 0, `source.frame.${key} must be positive or null`);
    }
  }
  if (original.axes !== null) {
    const axes = array(original.axes, 'source.frame.axes', 3);
    check(axes.length === 3 && axes[0] === 'east' && ((axes[1] === 'north' && axes[2] === 'up') || (axes[1] === 'up' && axes[2] === 'south')), 'unsupported source frame axes');
  }
  const operation = object(entry.operation, 'source.operation');
  check(operation.kind === 'identity' || operation.kind === 'converted' || operation.kind === 'assumed' || operation.kind === 'unknown', 'unsupported source operation');
  string(operation.description, 'source.operation.description');
  if (operation.accuracyMetres !== null) {
    finite(operation.accuracyMetres, 'source.operation.accuracyMetres');
    check(operation.accuracyMetres >= 0, 'source operation accuracy must be nonnegative');
    check(operation.kind !== 'assumed' && operation.kind !== 'unknown', 'assumed or unknown operation cannot declare numerical accuracy');
  }
  if (operation.kind === 'identity') {
    const axes = original.axes;
    check(original.crs === frame.crs && original.verticalCrs === frame.verticalCrs && original.horizontalUnitToMetres === 1 && original.verticalUnitToMetres === 1 && Array.isArray(axes) && axes[0] === 'east' && axes[1] === 'north' && axes[2] === 'up', 'identity operation must agree with target CRS, vertical CRS, units and axes');
  }
  const rights = object(entry.rights, 'source.rights');
  for (const key of ['display', 'analysis', 'export', 'offline', 'cache']) {
    check(rights[key] === 'allow' || rights[key] === 'deny' || rights[key] === 'unknown', `source.rights.${key} must be allow, deny or unknown`);
  }
  jsonObject(entry.provenance, 'source.provenance', budget);
}

function mesh(value: unknown, featureOrigin: number[], geometryBudget: ValidationBudget): void {
  if (value === null) return;
  const entry = object(value, 'feature.mesh');
  check(entry.positions instanceof Float32Array && entry.normals instanceof Float32Array && entry.indices instanceof Uint32Array, 'mesh requires Float32 positions/normals and Uint32 indices');
  const positions = entry.positions;
  const normals = entry.normals;
  const indices = entry.indices;
  spend(geometryBudget, positions.length + normals.length + indices.length);
  check(positions.length > 0 && indices.length > 0 && positions.length % 3 === 0 && normals.length === positions.length && indices.length % 3 === 0, 'mesh position, normal or triangle counts disagree (use null for no geometry)');
  const vertexCount = positions.length / 3;
  for (let i = 0; i < positions.length; i++) {
    finite(positions[i], 'mesh position');
    finite(normals[i], 'mesh normal');
    finite(featureOrigin[i % 3] + positions[i], 'mesh world position');
  }
  for (const index of indices) check(index < vertexCount, 'mesh index exceeds vertex count');
  if (entry.uvs !== undefined) {
    check(entry.uvs instanceof Float32Array && entry.uvs.length === vertexCount * 2, 'mesh UV count must match vertices');
    spend(geometryBudget, entry.uvs.length);
    for (const uv of entry.uvs) finite(uv, 'mesh UV');
  }
  if (entry.parts !== undefined) {
    let cursor = 0;
    for (const value of array(entry.parts, 'mesh.parts')) {
      const part = object(value, 'mesh part');
      string(part.name, 'mesh part name');
      check(part.firstIndex === cursor && Number.isSafeInteger(part.indexCount) && typeof part.indexCount === 'number' && part.indexCount >= 0 && part.indexCount % 3 === 0, 'mesh parts must be contiguous triangle ranges');
      cursor += part.indexCount;
      check(cursor <= indices.length, 'mesh part exceeds index count');
    }
    check(cursor === indices.length, 'mesh parts must cover all indices');
  }
}

function attribution(value: unknown): void {
  const entry = object(value, 'attribution');
  for (const key of ['datasetId', 'text', 'licence', 'termsUrl']) string(entry[key], `attribution.${key}`, false);
  strings(entry.restrictions, 'attribution.restrictions');
  if (entry.termsVerifiedOn !== null) {
    string(entry.termsVerifiedOn, 'attribution.termsVerifiedOn');
    const date = new Date(entry.termsVerifiedOn);
    check(/^\d{4}-\d{2}-\d{2}$/.test(entry.termsVerifiedOn) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === entry.termsVerifiedOn, 'attribution terms review date must be an ISO date or null');
  }
}

function issue(value: unknown): void {
  const entry = object(value, 'issue');
  string(entry.code, 'issue.code');
  string(entry.message, 'issue.message');
  check(entry.severity === 'info' || entry.severity === 'warning' || entry.severity === 'error', 'unsupported issue severity');
  if (entry.count !== undefined) check(typeof entry.count === 'number' && Number.isSafeInteger(entry.count) && entry.count >= 0, 'issue count must be a nonnegative safe integer');
}

/** Validate declarations and representability; this does not verify source rights or coordinates. */
export function validateContextSnapshot(value: unknown): asserts value is ContextSnapshot {
  const snapshot = object(value, 'snapshot');
  const frame = object(snapshot.frame, 'snapshot.frame');
  epsg(frame.crs, 'snapshot.frame.crs');
  epsg(frame.verticalCrs, 'snapshot.frame.verticalCrs');
  finiteTriplet(frame.origin, 'snapshot origin');
  const targetOrigin = frame.origin;
  check(frame.axes === 'east-north-up' && frame.unit === 'metre', 'snapshot target frame must use east-north-up axes in metres');
  originHeight(snapshot.originHeight);
  const capabilities = strings(snapshot.requiredCapabilities, 'requiredCapabilities');
  const uniqueCapabilities = new Set<string>();
  for (const capability of capabilities) {
    check(capability === 'source-provenance' || capability === 'usage-policy' || capability === 'source-hierarchy', `unsupported required capability: ${capability}`);
    check(!uniqueCapabilities.has(capability), 'required capabilities must be unique');
    uniqueCapabilities.add(capability);
  }
  // Every feature brings its own outline and source records, so a dense city earns a larger allowance.
  const features = (Array.isArray(snapshot.layers) ? snapshot.layers : [])
    .reduce((count: number, layer: { features?: unknown } | null) => count + (Array.isArray(layer?.features) ? layer.features.length : 0), 0);
  const budget = { remaining: Math.min(64_000_000, SNAPSHOT_METADATA_WORK_LIMIT + 4_000 * features) };
  // Across all meshes: at most 32 Mi scalar elements before allocating encoded buffers.
  const geometryBudget = { remaining: 32 * 1024 * 1024 };
  const sourceIds = new Set<string>();
  for (const value of array(snapshot.sources, 'snapshot.sources', 10_000)) source(value, frame, sourceIds, budget);
  const layerKinds = new Set<string>();
  const featureIds = new Set<string>();
  for (const value of array(snapshot.layers, 'snapshot.layers', 4)) {
    const layer = object(value, 'layer');
    check(layer.kind === 'terrain' || layer.kind === 'parcel' || layer.kind === 'buildings' || layer.kind === 'vegetation', 'unsupported layer kind');
    check(!layerKinds.has(layer.kind), 'layer kinds must be unique');
    layerKinds.add(layer.kind);
    check(typeof layer.complete === 'boolean', 'layer.complete must be boolean');
    const coverage = object(layer.coverage, 'layer.coverage');
    check(coverage.status === 'complete' || coverage.status === 'partial' || coverage.status === 'unknown', 'unsupported coverage status');
    extent(coverage.requestedExtent, 'coverage.requestedExtent');
    extent(coverage.receivedExtent, 'coverage.receivedExtent');
    const reasons = strings(coverage.reasons, 'coverage.reasons');
    if (coverage.status === 'complete') {
      check(coverage.requestedExtent !== null && coverage.receivedExtent !== null && reasons.length === 0, 'complete coverage requires known extents and no incompleteness reasons');
      const requested = coverage.requestedExtent as number[];
      const received = coverage.receivedExtent as number[];
      check(received[0] <= requested[0] && received[1] <= requested[1] && received[2] >= requested[2] && received[3] >= requested[3], 'complete coverage must contain the requested extent');
    } else {
      check(reasons.length > 0, 'partial or unknown coverage requires reasons');
    }
    for (const entry of array(layer.attribution, 'layer.attribution')) attribution(entry);
    for (const entry of array(layer.issues, 'layer.issues')) issue(entry);
    if (layer.provenance !== undefined) jsonObject(layer.provenance, 'layer.provenance', budget);
    for (const value of array(layer.features, 'layer.features')) {
      spend(budget, 1);
      const feature = object(value, 'feature');
      string(feature.id, 'feature.id');
      check(!featureIds.has(feature.id), 'feature IDs must be unique');
      featureIds.add(feature.id);
      string(feature.sourceId, 'feature.sourceId');
      check(sourceIds.has(feature.sourceId), 'feature references an undeclared source');
      string(feature.sourceObjectId, 'feature.sourceObjectId');
      string(feature.ifcType, 'feature.ifcType');
      check(/^Ifc[A-Z][A-Za-z0-9]*$/.test(feature.ifcType), 'feature.ifcType must use an IFC EXPRESS type name');
      string(feature.name, 'feature.name', false);
      finiteTriplet(feature.origin, 'feature.origin');
      finiteTriplet(feature.origin.map((coordinate, i) => coordinate - targetOrigin[i]), 'feature translation');
      check(feature.subject === undefined || feature.subject === true, 'feature.subject must be true when present');
      mesh(feature.mesh, feature.origin, geometryBudget);
      jsonObject(feature.attributes, 'feature.attributes', budget);
      jsonObject(feature.provenance, 'feature.provenance', budget);
    }
  }
  validateSnapshotHierarchy(value as ContextSnapshot);
}
