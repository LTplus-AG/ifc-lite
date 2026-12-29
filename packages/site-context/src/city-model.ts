/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation } from '@ifc-lite/geo';
import type { SiteContextAttribution } from './attribution.js';
import type { ContextUsePolicy, ContextSnapshot, ContextSnapshotFeature, ContextSnapshotLayer } from './snapshot-types.js';
import type { JsonValue, SiteContextIssue } from './types.js';
import { SiteContextFormatError } from './glb-validation.js';
import { validateContextSnapshot, validateSnapshotProjection } from './snapshot-validate.js';

/** Serialized output of ifc_lite_city_model. Geometry is decoded/tessellated only in Rust. */
export interface CityModelData {
  version: string;
  metadata: { [key: string]: JsonValue };
  complete: boolean;
  /** For CityGML at most 1,000 per file. A last entry `diagnostics_not_listed` then has the number of the others in `count`. */
  diagnostics: Array<{ code: string; object_id: string | null; message: string; count?: number }>;
  features: Array<{
    id: string; object_type: string; parents: string[]; children: string[];
    attributes: JsonValue; origin: [number, number, number];
    mesh: {
      positions: number[]; normals: number[]; uvs?: number[]; indices: number[];
      parts: Array<{ name: string; first_index: number; index_count: number; geometry_index: number; surface_index: number; boundary_path: number[]; lod: string | null; semantic: JsonValue }>;
    };
  }>;
}

/** Trusted host adapter declarations, separate from file attributes. Defaults establish no rights. */
export interface CityModelSource {
  id: string;
  name: string;
  format?: 'CityJSON' | 'CityGML' | 'HeightGrid' | 'FootprintPreview';
  /** Prepared grid only: numerical projection happened in the shared geo engine. */
  outputFrame?: Pick<ContextSnapshot['frame'], 'crs' | 'verticalCrs'>;
  originalFrame?: ContextSnapshot['sources'][number]['frame'];
  operation?: ContextSnapshot['sources'][number]['operation'];
  providerId?: string;
  datasetId?: string;
  release?: string | null;
  rights?: ContextUsePolicy;
  attribution?: SiteContextAttribution[];
  provenance?: { [key: string]: JsonValue };
}

/** Declared source coordinates, never a guessed local CRS or vertical conversion. */
async function cityFrame(model: CityModelData) {
  const reference = model.metadata.referenceSystem;
  if (reference === undefined || reference === null || reference === '') return { crs: null, verticalCrs: null };
  if (typeof reference !== 'string') throw new SiteContextFormatError('City model referenceSystem must be a declared CRS identifier');
  const operation = await resolveTransformOperation({
    source: { crs: { name: reference }, axisOrder: 'east-north' },
    target: { crs: { name: reference }, axisOrder: 'east-north' },
    requestedToleranceMetres: 0.001, verticalPolicy: 'context-preview-unconverted',
  });
  if (operation.kind !== 'supported') throw new SiteContextFormatError(`City model CRS admission refused: ${operation.reason}`);
  const source = operation.operation.source;
  if (source.horizontalKind !== 'projected' || !source.horizontalCrsId || source.nativeUnitToMetres !== 1 || source.verticalUnitToMetres !== 1) {
    throw new SiteContextFormatError('City model import currently requires declared projected metre coordinates; no coordinate conversion was performed');
  }
  return { crs: source.horizontalCrsId, verticalCrs: source.verticalCrsId };
}

function kindFor(type: string): 'buildings' | 'terrain' {
  if (type === 'Building' || type === 'BuildingPart') return 'buildings';
  if (type === 'TINRelief') return 'terrain';
  throw new SiteContextFormatError(`City object type "${type}" has no supported context category; only Building, BuildingPart and TINRelief are admitted`);
}

/** Coalesce adjacent equal display styles; source surface membership stays in provenance. */
function displayParts(parts: CityModelData['features'][number]['mesh']['parts']) {
  const ranges: Array<{ name: string; firstIndex: number; indexCount: number }> = [];
  for (const part of parts) {
    const name = part.name === 'RoofSurface' || part.name === 'roof'
      ? 'roof'
      : part.name === 'WallSurface' || part.name === 'wall'
        ? 'wall'
        : 'context';
    const previous = ranges.at(-1);
    if (previous && previous.name === name && previous.firstIndex + previous.indexCount === part.first_index) previous.indexCount += part.index_count;
    else ranges.push({ name, firstIndex: part.first_index, indexCount: part.index_count });
  }
  return ranges;
}

/** Notes on geometry that is in the model. A crowded area has hundreds, so each kind is one line for all objects. */
const DECODER_NOTES: Record<string, (count: number) => string> = {
  surface_quantization_accepted: count => `${count} surfaces are slightly bent by the rounding of their coordinates and were kept.`,
  parent_footprint_suppressed: count => `${count} ground outlines were left out because the building has detailed surfaces.`,
};

/** One issue per remark that needs a look, then one per kind of routine note, then the number of remarks left out. */
export function decoderIssues(diagnostics: CityModelData['diagnostics'], limit = Infinity): SiteContextIssue[] {
  const issues: SiteContextIssue[] = [];
  const notes = new Map<string, number>();
  let unlisted = 0;
  for (const { code, object_id: id, message, count } of diagnostics) {
    if (code === 'diagnostics_not_listed') unlisted += count ?? 1;
    else if (Object.hasOwn(DECODER_NOTES, code)) notes.set(code, (notes.get(code) ?? 0) + 1);
    else if (issues.length >= limit) unlisted++;
    else issues.push({ code, severity: 'warning', message: `${id ? `${id}: ` : ''}${message}`, ...(count !== undefined ? { count } : {}) });
  }
  for (const [code, count] of notes) issues.push({ code, severity: 'info', message: DECODER_NOTES[code](count), count });
  if (unlisted) issues.push({ code: 'diagnostics_not_listed', severity: 'warning', message: `${unlisted} further decoder remarks are not listed.`, count: unlisted });
  return issues;
}

/**
 * Host-side admission adapter, not another parser. Source arrays originate in
 * shared Rust; this only uploads typed arrays and preserves its semantic records.
 */
export async function contextSnapshotFromCityModel(
  model: CityModelData,
  source: CityModelSource,
): Promise<ContextSnapshot> {
  if (!Array.isArray(model.features) || model.features.length > 50_000) throw new SiteContextFormatError('City model snapshot exceeds 50,000 objects');
  let scalars = 0;
  for (const feature of model.features) {
    kindFor(feature.object_type);
    scalars += feature.mesh.positions.length + feature.mesh.normals.length + (feature.mesh.uvs?.length ?? 0) + feature.mesh.indices.length;
    if (scalars > 32 * 1024 * 1024) throw new SiteContextFormatError('City model snapshot exceeds the decoded geometry budget');
  }
  if (source.outputFrame && source.format !== 'HeightGrid') throw new SiteContextFormatError('A file CRS cannot be overridden by the host');
  const frame = source.outputFrame ?? await cityFrame(model);
  const format = source.format ?? 'CityJSON';
  const origin: [number, number, number] = [...(model.features.find(f => f.mesh.indices.length)?.origin ?? [0, 0, 0])];
  const layers = new Map<'buildings' | 'terrain', ContextSnapshotLayer>();
  for (const feature of model.features) {
    const kind = kindFor(feature.object_type);
    let layer = layers.get(kind);
    if (!layer) {
      layer = { kind, complete: model.complete, attribution: source.attribution?.map(a => ({ ...a, restrictions: [...a.restrictions] })) ?? [], issues: [], features: [],
        coverage: { status: 'unknown', requestedExtent: null, receivedExtent: null, reasons: ['A local file does not certify completeness of real-world coverage.'] } };
      layers.set(kind, layer);
    }
    const mesh = feature.mesh;
    const entry: ContextSnapshotFeature = {
      id: feature.id, sourceId: source.id, sourceObjectId: feature.id, parentSourceObjectIds: feature.parents,
      ifcType: kind === 'buildings' ? 'IfcBuildingElementProxy' : 'IfcGeographicElement', name: feature.id,
      origin: [...feature.origin],
      attributes: { [format]: { Type: feature.object_type, Attributes: feature.attributes, Parents: feature.parents, Children: feature.children } },
      provenance: { format, version: model.version, surfaces: {
        columns: ['name', 'geometryIndex', 'surfaceIndex', 'boundaryPath', 'lod', 'semantic'],
        rows: feature.mesh.parts.map(part => [part.name, part.geometry_index, part.surface_index, part.boundary_path, part.lod, part.semantic]),
      } },
      mesh: mesh.indices.length ? {
        positions: Float32Array.from(mesh.positions), normals: Float32Array.from(mesh.normals),
        ...(mesh.uvs && mesh.uvs.length > 0 ? { uvs: Float32Array.from(mesh.uvs) } : {}),
        indices: Uint32Array.from(mesh.indices),
        parts: displayParts(mesh.parts),
      } : null,
    };
    layer.features.push(entry);
  }
  const hasDeclaredFrame = frame.crs !== null;
  const snapshot: ContextSnapshot = {
    frame: { ...frame, origin, axes: 'east-north-up', unit: 'metre' },
    requiredCapabilities: ['source-provenance', 'usage-policy', 'source-hierarchy'],
    sources: [{
      id: source.id, providerId: source.providerId ?? 'local-file', datasetId: source.datasetId ?? source.id, release: source.release ?? null,
      frame: source.originalFrame ?? (hasDeclaredFrame
        ? { ...frame, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] }
        : { ...frame, horizontalUnitToMetres: null, verticalUnitToMetres: null, axes: null }),
      operation: source.operation ?? (hasDeclaredFrame
        ? { kind: 'identity', description: 'Decoded source coordinates retained; no horizontal or vertical transformation.', accuracyMetres: 0 }
        : { kind: 'unknown', description: 'Source CRS, linear units and axes were not declared; raw local coordinates retained without conversion or placement.', accuracyMetres: null }),
      rights: source.rights ? { ...source.rights } : { display: 'unknown', analysis: 'unknown', export: 'unknown', offline: 'unknown', cache: 'unknown' },
      provenance: { format, version: model.version, name: source.name, metadata: model.metadata, sourceAccuracyMetres: null, ...(source.provenance ? { provider: source.provenance } : {}) },
    }],
    layers: [...layers.values()],
  };
  for (const layer of snapshot.layers) {
    if (!hasDeclaredFrame && !source.originalFrame) {
      layer.issues.push({ code: 'source-frame-undeclared', severity: 'warning', message: 'Source CRS, linear units and axes were not declared; container coordinates retain raw local values without unit or axis conversion.' });
    }
    if (!source.rights || Object.values(source.rights).includes('unknown')) {
      layer.issues.push({ code: 'source-terms-unknown', severity: 'warning', message: 'The source declaration does not establish all usage rights. Check the original source terms.' });
    }
    layer.issues.push(...decoderIssues(model.diagnostics));
  }
  validateContextSnapshot(snapshot);
  await validateSnapshotProjection(snapshot);
  return snapshot;
}
