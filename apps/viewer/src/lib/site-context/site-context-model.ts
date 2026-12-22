/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One site-context category (terrain, parcel, later buildings) as a viewer
 * model: a populated tabular data store, `MeshData[]` in the viewer's Y-up
 * frame, and the format-neutral spatial reference federation places it by.
 *
 * Frame. The document states a local site frame: origin `[E0, N0, H0]` in
 * EPSG:2056 / EPSG:5728, identity axes, scale 1. That is exactly a
 * `LocalProjectedOperation` with `xAxisAbscissa = 1`, so federation places the
 * category against the anchor model through `resolveSpatialPlacement` (same
 * CRS) or the cross-CRS point map, like any other georeferenced model. Each
 * feature keeps its own f64 origin: `MeshData.origin` is the feature origin
 * minus the document origin, in viewer axes, and the float32 positions are
 * the feature's own offsets, swapped from (east, north, up) to
 * (east, up, south). Nothing is rebased per vertex in f64 here.
 *
 * Semantics. One entity per feature, typed as the core says (`IfcSite` for a
 * parcel, `IfcGeographicElement` for terrain), under an `IfcProject` root so
 * the hierarchy panel shows the category like any model. Nested attribute
 * objects become property sets under their own name (the parcel's
 * `Pset_LandRegistration`); scalar attributes go to `IfcLite_SiteContext`
 * and provenance to `IfcLite_SiteContextProvenance`.
 */

import {
  EntityTableBuilder,
  PropertyTableBuilder,
  PropertyValueType,
  QuantityTableBuilder,
  RelationshipGraphBuilder,
  RelationshipType,
  StringTable,
} from '@ifc-lite/data';
import { uuidFromSeed, uuidToIfcGuid } from '@ifc-lite/encoding';
import type { MeshData, ModelSpatialReference } from '@ifc-lite/geometry';
import type { ContextSnapshot, JsonValue, SiteContextFeature, SiteContextLayer, SiteContextLayerKind } from '@ifc-lite/site-context';
import type { ViewerModelPayload } from '@/hooks/ingest/viewerModelIngest';
import { buildTabularDataStore } from '@ifc-lite/parser';
import { calculateMeshBounds, createCoordinateInfo } from '@/utils/localParsingUtils';
import { rebuildSpatialHierarchy } from '@/utils/spatialHierarchy';
import type { ViewerContextFrame } from './site-context-snapshot';
import { partMaterial, surfaceColour } from './context-materials';
import { parcelCasing, parcelDisplayWidth, widenParcelRibbon } from './parcel-outline';
import {
  buildingLuminanceScale,
  hypsometricBandMeshes,
  hypsometricTerrainColor,
  meanFeatureElevation,
  NEIGHBOUR_TONES,
  resolveContextPalette,
  scaleRgbaLuminance,
  SITE_CONTEXT_MATERIALS,
  terrainElevationRange,
  type ContextVisualPalette,
  type ContextVisualStyle,
  type SiteContextMeshMaterial,
} from './context-lookdev';

/** The property set scalar attributes go to; the IFC prefix `Pset_` is reserved for buildingSMART sets. */
export const SITE_CONTEXT_PSET = 'IfcLite_SiteContext';
export const SITE_CONTEXT_PROVENANCE_PSET = 'IfcLite_SiteContextProvenance';

export { NEIGHBOUR_TONES };

/** The model name a category shows in the hierarchy. */
export function siteContextModelName(kind: SiteContextLayerKind): string {
  return `Site context · ${kind[0].toUpperCase()}${kind.slice(1)}`;
}

/** Issue code a source sets when its heights are only good enough for a backdrop. */
export const APPROXIMATE_HEIGHTS = 'context-heights-approximate';

/** The document's declared metre frame, converted to the viewer's axes without changing its CRS. */
export function siteContextSpatialReference(doc: ViewerContextFrame, kind: SiteContextLayerKind, generic = false, approximateHeights = false): ModelSpatialReference {
  const [e0, n0, h0] = doc.origin;
  return Object.freeze({
    source: Object.freeze({ axes: ['east', 'up', 'south'], horizontalUnitToMetres: 1, verticalUnitToMetres: 1 } as const),
    ...(doc.crs ? { horizontal: Object.freeze({ id: doc.crs, provenance: Object.freeze({ source: 'site-context document' }) }) } : {}),
    // Approximate heights claim no datum, so they are never compared with a declared one.
    ...(doc.verticalCrs && !approximateHeights ? { vertical: Object.freeze({ id: doc.verticalCrs, provenance: Object.freeze({ source: 'site-context document' }) }) } : {}),
    localToProjected: Object.freeze({
      kind: 'local-projected-affine', eastings: e0, northings: n0, orthogonalHeight: h0,
      xAxisAbscissa: 1, xAxisOrdinate: 0, scaleX: 1, scaleY: 1, scaleZ: 1,
    } as const),
    confidence: 'declared',
    sourceMetadata: Object.freeze({ format: generic ? 'context-snapshot' : 'site-context', category: kind, ...(approximateHeights ? { heights: 'approximate' } : {}) }),
  });
}

/** True for a feature mesh the core marks as the terrain skirt. */
function isSkirt(feature: SiteContextFeature): boolean {
  return feature.id === 'terrain:skirt';
}

function colourOf(
  kind: SiteContextLayerKind,
  feature: SiteContextFeature,
  palette: ContextVisualPalette,
): [number, number, number, number] {
  const colour = kind === 'terrain' && isSkirt(feature) ? palette.skirt : palette[kind];
  return [colour[0], colour[1], colour[2], colour[3]];
}

/** Site frame (east, north, up) → viewer (east, up, south). Exact: only a swap and a negation. */
function toViewerAxes(source: Float32Array): Float32Array {
  const out = new Float32Array(source.length);
  for (let i = 0; i < source.length; i += 3) {
    out[i] = source[i];
    out[i + 1] = source[i + 2];
    out[i + 2] = -source[i + 1];
  }
  return out;
}

const expressIdOf = (featureIndex: number): number => featureIndex + 1;

/** Options for how a category is drawn (not what it is). */
export interface SiteContextDrawOptions {
  /** Drawn parcel line width in metres; defaults to the width for a 300 m site. */
  parcelWidth?: number;
  /** Architectural look-dev preset; defaults to `architectural-clay`. */
  style?: ContextVisualStyle;
}

function materialOf(kind: SiteContextLayerKind, feature: SiteContextFeature): MeshData['material'] {
  let mat: SiteContextMeshMaterial | undefined;
  if (kind === 'terrain') mat = isSkirt(feature) ? SITE_CONTEXT_MATERIALS.skirt : SITE_CONTEXT_MATERIALS.terrain;
  return mat ? { ...mat } : undefined;
}

/** Feature meshes in viewer axes, each with its f64 origin relative to the document origin. */
export function siteContextMeshes(doc: Pick<ViewerContextFrame, 'origin'>, layer: SiteContextLayer, draw: SiteContextDrawOptions = {}): MeshData[] {
  const [e0, n0, h0] = doc.origin;
  const parcelWidth = draw.parcelWidth ?? parcelDisplayWidth(300);
  const palette = resolveContextPalette(draw.style);
  const useHypsometric = layer.kind === 'terrain' && draw.style === 'topographic-elevation';
  const elevRange = useHypsometric ? terrainElevationRange(layer, isSkirt) : null;
  const meshes: MeshData[] = [];
  layer.features.forEach((feature, index) => {
    if (!feature.mesh || feature.mesh.indices.length === 0) return;
    const [e, n, h] = feature.origin;
    const origin: [number, number, number] = [e - e0, h - h0, -(n - n0)];
    const isParcel = layer.kind === 'parcel';
    const isBuilding = layer.kind === 'buildings';
    const bldgScale = isBuilding ? buildingLuminanceScale(feature.id, index) : 1;
    const terrainUvs = feature.mesh.uvs && !isSkirt(feature) ? feature.mesh.uvs : undefined;
    const parts = feature.mesh.parts;
    if (parts && parts.length > 0) {
      // One renderer mesh per part (roof, wall), each with its own colour; the
      // vertex arrays are shared and the entity is the same, so the building
      // still selects, hides and sections as one.
      const positions = toViewerAxes(feature.mesh.positions);
      const normals = toViewerAxes(feature.mesh.normals);
      for (const part of parts) {
        if (part.indexCount <= 0) continue;
        const base = isBuilding && part.name === 'roof' ? palette.buildingRoof : palette[layer.kind];
        const color: [number, number, number, number] = useHypsometric && !isSkirt(feature) && elevRange
          ? hypsometricTerrainColor(meanFeatureElevation(feature), elevRange.minH, elevRange.maxH)
          : isBuilding
            ? scaleRgbaLuminance(base, bldgScale)
            : [base[0], base[1], base[2], base[3]];
        const partFinish = partMaterial(layer.kind, part.name, bldgScale);
        const material = partFinish ?? materialOf(layer.kind, feature);
        const surface = surfaceColour(partFinish, palette);
        meshes.push({
          expressId: expressIdOf(index), ifcType: feature.ifcType, positions, normals,
          indices: feature.mesh.indices.slice(part.firstIndex, part.firstIndex + part.indexCount),
          origin, color: surface ?? color,
          ...(material ? { material } : {}),
          ...(terrainUvs && !surface ? { uvs: terrainUvs } : {}),
        });
      }
      return;
    }
    const positions = toViewerAxes(isParcel ? widenParcelRibbon(feature.mesh.positions, parcelWidth) : feature.mesh.positions);
    const normals = toViewerAxes(feature.mesh.normals);
    const material = partMaterial(layer.kind, '', bldgScale) ?? materialOf(layer.kind, feature);
    if (
      useHypsometric && !isSkirt(feature) && elevRange
      && elevRange.nonSkirtCount === 1
      && elevRange.maxH - elevRange.minH > 1.0
      && feature.mesh.indices.length >= 36
    ) {
      meshes.push(...hypsometricBandMeshes(
        feature, expressIdOf(index), origin, positions, normals, feature.mesh.indices, elevRange.minH, elevRange.maxH, material,
      ));
      return;
    }
    const color = useHypsometric && !isSkirt(feature) && elevRange
      ? hypsometricTerrainColor(meanFeatureElevation(feature), elevRange.minH, elevRange.maxH)
      : isBuilding
        ? scaleRgbaLuminance(palette.buildings, bldgScale)
        : colourOf(layer.kind, feature, palette);
    meshes.push({
      expressId: expressIdOf(index),
      ifcType: feature.ifcType,
      positions,
      normals,
      indices: feature.mesh.indices,
      origin,
      color,
      ...(material ? { material } : {}),
      // The core's terrain UVs (u east, v south over the terrain box). The
      // renderer textures only a mesh with UVs AND an image, so they wait
      // here, untouched by alignment, for the aerial drape.
      ...(terrainUvs ? { uvs: terrainUvs } : {}),
    });
    if (isParcel) {
      // The dark casing: a second mesh of the same entity, so it selects,
      // hides and sections with the line.
      const casing = parcelCasing(feature.mesh.positions, feature.mesh.indices, parcelWidth);
      const c = palette.parcelCasing;
      meshes.push({
        expressId: expressIdOf(index), ifcType: feature.ifcType,
        positions: toViewerAxes(casing.positions), normals: toViewerAxes(casing.normals), indices: casing.indices,
        origin, color: [c[0], c[1], c[2], c[3]],
      });
    }
  });
  return meshes;
}

/**
 * The terrain's plan box `[minE, minN, maxE, maxN]` in EPSG:2056: the box the
 * core's UVs span (u = 0 at minE, v = 0 at maxN). `null` without UV features.
 */
export function terrainPlanBox(layer: SiteContextLayer): [number, number, number, number] | null {
  let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
  for (const feature of layer.features) {
    if (!feature.mesh?.uvs) continue;
    const [e, n] = feature.origin;
    const p = feature.mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      const x = e + p[i], y = n + p[i + 1];
      if (x < minE) minE = x;
      if (x > maxE) maxE = x;
      if (y < minN) minN = y;
      if (y > maxN) maxN = y;
    }
  }
  return minE < maxE && minN < maxN ? [minE, minN, maxE, maxN] : null;
}

/** The source's own outline, as the footprint preview keeps it; not something to read, and the layer's file still holds it. */
const RAW_GEOMETRY = new Set(['source_wkb_hex', 'source_coordinates']);

/** One source value as the properties a person reads: objects by their members, a list as text, an empty list not at all. */
function readableProperties(name: string, value: JsonValue): { name: string; type: PropertyValueType; value: string | number | boolean }[] {
  if (value === null) return [];
  if (typeof value === 'number') return [{ name, type: PropertyValueType.Real, value }];
  if (typeof value === 'boolean') return [{ name, type: PropertyValueType.Boolean, value }];
  if (typeof value === 'string') return [{ name, type: PropertyValueType.Label, value }];
  if (!Array.isArray(value)) return Object.entries(value).flatMap(([key, inner]) => (RAW_GEOMETRY.has(key) ? [] : readableProperties(`${name}.${key}`, inner)));
  if (value.length === 0) return [];
  if (value.every((item) => typeof item === 'object' && !Array.isArray(item))) return value.flatMap((item, index) => readableProperties(`${name}.${index + 1}`, item));
  return [{ name, type: PropertyValueType.Text, value: value.some((item) => typeof item === 'object') ? JSON.stringify(value) : value.join(', ') }];
}

const UUID = /^\{?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\}?$/i;

type PropertySink = (expressId: number, pset: string, name: string, value: JsonValue) => void;

function addAttributes(expressId: number, attributes: SiteContextFeature['attributes'], add: PropertySink): void {
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null) continue;
    if (typeof value === 'object' && !Array.isArray(value)) {
      // A nested object is a property set the core laid out for a writer (Pset_LandRegistration, CityJSON).
      for (const [prop, inner] of Object.entries(value)) {
        if (inner === null) continue;
        if (prop === 'Attributes' && typeof inner === 'object' && !Array.isArray(inner)) {
          for (const [attrKey, attrVal] of Object.entries(inner)) {
            if (attrVal === null || RAW_GEOMETRY.has(attrKey)) continue;
            add(expressId, key, Object.hasOwn(value, attrKey) ? `Attribute.${attrKey}` : attrKey, attrVal);
          }
        } else {
          add(expressId, key, prop, inner);
        }
      }
    } else {
      add(expressId, SITE_CONTEXT_PSET, key, value);
    }
  }
}

/** Entities, properties and the IfcProject root for one category. */
function buildTables(layer: SiteContextLayer, modelName: string, snapshot?: ContextSnapshot) {
  const strings = new StringTable();
  const featureCount = layer.features.length;
  const rootId = featureCount + 1;
  // Terrain chunks are geographic elements; IFC places those in a site. The
  // parcel is itself an IfcSite and is aggregated by the project directly.
  const containerId = layer.kind === 'parcel' ? null : featureCount + 2;
  const entities = new EntityTableBuilder(featureCount + 2, strings);
  const properties = new PropertyTableBuilder(strings);
  const relationships = new RelationshipGraphBuilder();
  // A source may name one member `a.b` and also hold `b` within `a`. A lookup by name finds only the first of
  // two equal names, so the second gets a number. Entities are added one after the other.
  let named = { entityId: 0, names: new Set<string>() };
  const add: PropertySink = (entityId, psetName, propName, raw) => {
    if (named.entityId !== entityId) named = { entityId, names: new Set() };
    for (const { name, type, value } of readableProperties(propName, raw)) {
      let free = name;
      for (let n = 2; named.names.has(`${psetName}\0${free}`); n++) free = `${name} (${n})`;
      named.names.add(`${psetName}\0${free}`);
      properties.add({ entityId, psetName, psetGlobalId: '', propName: free, propType: type, value });
    }
  };

  const snapshotLayer = snapshot?.layers.find((entry) => entry === layer);
  layer.features.forEach((feature, index) => {
    const expressId = expressIdOf(index);
    const sourceFeature = snapshotLayer?.features[index];
    const hasGeometry = feature.mesh !== null && feature.mesh.indices.length > 0;
    entities.add(expressId, feature.ifcType, uuidToIfcGuid(uuidFromSeed(sourceFeature ? `context-snapshot:${JSON.stringify([sourceFeature.sourceId, sourceFeature.sourceObjectId])}` : `site-context:${feature.id}`)), UUID.test(feature.name) ? '' : feature.name, '', '', hasGeometry);
    add(expressId, SITE_CONTEXT_PSET, 'Id', feature.id);
    addAttributes(expressId, feature.attributes, add);
    for (const [key, value] of Object.entries(feature.provenance)) {
      // `surfaces` is the source's table of every face, not something to read; the layer's own file keeps it.
      if (key !== 'surfaces') add(expressId, SITE_CONTEXT_PROVENANCE_PSET, key, value);
    }
    if (sourceFeature) {
      add(expressId, SITE_CONTEXT_PROVENANCE_PSET, 'SourceId', sourceFeature.sourceId);
      add(expressId, SITE_CONTEXT_PROVENANCE_PSET, 'SourceObjectId', sourceFeature.sourceObjectId);
    }
  });
  entities.add(rootId, 'IfcProject', uuidToIfcGuid(uuidFromSeed(`site-context:project:${layer.kind}`)), modelName, '', '', false);
  if (containerId !== null) {
    entities.add(containerId, 'IfcSite', uuidToIfcGuid(uuidFromSeed(`site-context:site:${layer.kind}`)), modelName, '', '', false);
  }
  // Attribution and completeness on the root, where the metadata panel reads a project's own data.
  add(rootId, SITE_CONTEXT_PSET, 'Category', layer.kind);
  add(rootId, SITE_CONTEXT_PSET, 'Complete', layer.complete);
  add(rootId, SITE_CONTEXT_PSET, 'Attribution', layer.attribution.map((a) => a.text).join('; '));

  let relationshipId = rootId + 2;
  if (containerId !== null) {
    relationships.addEdge(rootId, containerId, RelationshipType.Aggregates, relationshipId++);
    const sourceIds = new Map(snapshotLayer?.features.map((feature, index) => [JSON.stringify([feature.sourceId, feature.sourceObjectId]), expressIdOf(index)]));
    layer.features.forEach((_, index) => {
      const feature = snapshotLayer?.features[index];
      const parents = feature?.parentSourceObjectIds?.flatMap(id => {
        const parent = sourceIds.get(JSON.stringify([feature.sourceId, id]));
        return parent === undefined ? [] : [parent];
      }) ?? [];
      if (!parents.length) relationships.addEdge(containerId, expressIdOf(index), RelationshipType.ContainsElements, relationshipId++);
      else for (const parent of parents) relationships.addEdge(parent, expressIdOf(index), RelationshipType.Aggregates, relationshipId++);
    });
  } else {
    layer.features.forEach((_, index) => {
      relationships.addEdge(rootId, expressIdOf(index), RelationshipType.Aggregates, relationshipId++);
    });
  }
  const entityTable = entities.build();
  const relationshipGraph = relationships.build();
  return {
    strings,
    entities: entityTable,
    properties: properties.build(),
    quantities: new QuantityTableBuilder(strings).build(),
    relationships: relationshipGraph,
    spatialHierarchy: rebuildSpatialHierarchy(entityTable, relationshipGraph),
  };
}

export interface SiteContextModelPayload extends ViewerModelPayload {
  spatialReference: ModelSpatialReference;
}

/**
 * The viewer payload for one category of a decoded document. `source` is the
 * category's own GLB bytes, kept as the store's `source` like every format.
 */
export function siteContextViewerModel(
  doc: ViewerContextFrame,
  layer: SiteContextLayer,
  source: ArrayBuffer,
  parseTime: number,
  draw: SiteContextDrawOptions = {},
  snapshot?: ContextSnapshot,
): SiteContextModelPayload {
  const meshes = siteContextMeshes(doc, layer, draw);
  const { bounds, stats } = calculateMeshBounds(meshes);
  const modelName = siteContextModelName(layer.kind);
  const dataStore = buildTabularDataStore(buildTables(layer, modelName, snapshot), {
    schemaVersion: 'IFC4',
    source,
    fileSize: source.byteLength,
    parseTime,
    lengthUnitScale: 1,
    lengthUnitSource: 'declared',
  });
  return {
    dataStore,
    geometryResult: {
      meshes,
      totalVertices: stats.totalVertices,
      totalTriangles: stats.totalTriangles,
      coordinateInfo: createCoordinateInfo(bounds),
    },
    schemaVersion: 'IFC4',
    spatialReference: siteContextSpatialReference(doc, layer.kind, snapshot !== undefined, layer.issues.some((issue) => issue.code === APPROXIMATE_HEIGHTS)),
  };
}
