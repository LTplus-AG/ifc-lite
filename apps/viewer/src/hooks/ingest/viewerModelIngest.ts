/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { loadedSources } from '../../lib/param-draft/loaded-source.js';
import { sourceWatermark } from '../../utils/source-watermark.js';
import { buildIfcxDataStore, createSyntheticDataStore, type IfcDataStore, type PointCloudExtraction } from '@ifc-lite/parser';
import type { IfcxParseResult } from '@ifc-lite/ifcx';
import { type GeometryResult, type MeshData, type PointCloudAsset } from '@ifc-lite/geometry';
import { convergeGeometryOntoRtcAnchor } from '@ifc-lite/geometry/rtc-rebase';
import { viewerToIfcAxes } from '@ifc-lite/geometry/world-frame';
import { safeUtf8Decode } from '@ifc-lite/data';
import { parseGLB, parseGLBToMeshData, parseGLBImageResources } from '@ifc-lite/cache';
import type { SchemaVersion } from '../../store/types.js';
import type { IfcxDataStore } from './federatedIfcxComposition.js';
import type { ContainerVisibilityPlan } from '../../lib/container-visibility.js';
import { calculateMeshBounds, createCoordinateInfo, expandBoundsForPointClouds, MAX_VALID_COORD, normalizeColor, updateBoundsFromPositions } from '../../utils/localParsingUtils.js';
import { withIfcxParamEvaluation, type ParamOptions } from './ifcxParamEvaluation.js';
import { loadPhase, type LoadPhaseKey } from '@/lib/file-opening-text';

export { buildIfcxDataStore };

interface RawIfcxMesh {
  origin?: [number, number, number];
  expressId?: number;
  express_id?: number;
  id?: number;
  positions: Float32Array | number[];
  indices: Uint32Array | number[];
  normals: Float32Array | number[];
  color?: [number, number, number, number] | [number, number, number];
  ifcType?: string;
  ifc_type?: string;
  uvs?: Float32Array;
  texture?: MeshData['texture'];
}

export interface ViewerModelPayload {
  dataStore: IfcDataStore;
  geometryResult: GeometryResult;
  schemaVersion: SchemaVersion;
  /** Encoded GLB base-colour images, retained through the canonical load owner. */
  originalResources?: Map<string, Uint8Array>;
  /** IFCX path ↔ expressId maps (only present for IFCX-parsed models). */
  pathToId?: Map<string, number>;
  idToPath?: Map<number, string>;
  /**
   * Model-local express ids the source file states are hidden. Nothing here
   * applies them: the format's own `loadFile` branch does, through
   * `applyInitialHiddenState`, once `finalizeModel` has registered the model
   * and its express id range. A format whose file says nothing about
   * visibility leaves this out. Only the `.3dm` branch sets it today; a second
   * format setting it would have to call the same helper.
   */
  hiddenExpressIds?: number[];
  /** How the source's container rows hide and show their subtree; the `.3dm` branch puts it on the model after `finalizeModel`. */
  containerVisibility?: ContainerVisibilityPlan;
}

export interface ParseIfcxOptions {
  /**
   * Allow reconstructing a model from IFCX that carries entities but no inline
   * geometry (used by collab recipients, whose geometry arrives via blobs).
   * Without this, geometry-less IFCX throws `overlay-only-ifcx`.
   */
  allowEmptyGeometry?: boolean;
  /**
   * Re-evaluate stale parametric occurrences (default true). Collab turns it off for the
   * seed and every reconstruct, so a room holds the file's stored bakes; parametric
   * collab is M1c (#13035).
   */
  paramEvaluation?: boolean;
  /** The ids entities of an earlier version of this document have (`IfcxParseOptions.knownIds`). */
  knownIds?: ReadonlyMap<string, number>;
  /** False once the load is no longer wanted (a newer load replaced it). */
  isCurrent?: () => boolean;
}

export function getViewerSchemaVersion(dataStore: IfcDataStore | null): SchemaVersion {
  if (!dataStore) return 'IFC4';
  if (dataStore.schemaVersion === 'IFC4X3') return 'IFC4X3';
  if (dataStore.schemaVersion === 'IFC4') return 'IFC4';
  if (dataStore.schemaVersion === 'IFC5') return 'IFC5';
  return 'IFC2X3';
}

export function convertIfcxMeshes(rawMeshes: RawIfcxMesh[]): MeshData[] {
  return rawMeshes.map((mesh) => {
    const positions = mesh.positions instanceof Float32Array ? mesh.positions : new Float32Array(mesh.positions || []);
    const indices = mesh.indices instanceof Uint32Array ? mesh.indices : new Uint32Array(mesh.indices || []);
    const normals = mesh.normals instanceof Float32Array ? mesh.normals : new Float32Array(mesh.normals || []);

    return {
      ...(mesh.origin ? { origin: mesh.origin } : {}),
      expressId: mesh.expressId ?? mesh.express_id ?? mesh.id ?? 0,
      positions,
      indices,
      normals,
      uvs: mesh.uvs,
      texture: mesh.texture,
      color: normalizeColor(mesh.color),
      ifcType: mesh.ifcType ?? mesh.ifc_type ?? 'IfcProduct',
    };
  }).filter((mesh) => mesh.positions.length > 0 && mesh.indices.length > 0);
}

export function createMinimalGlbDataStore(buffer: ArrayBuffer, meshCount: number): IfcDataStore {
  // A GLB carries renderable meshes but no IFC entities. Build a typed,
  // entity-less store via the shared factory so the full `IfcDataStore`
  // contract (including the lazy `getEntity` / `getProperties` accessors the
  // query path calls) is compiler-enforced instead of cast away (#1004).
  return createSyntheticDataStore({
    schemaVersion: 'IFC4',
    fileSize: buffer.byteLength,
    entityCount: meshCount,
  });
}

/**
 * The highest express id a model owns, the bound its federation id range is registered with. `instancedOnly`
 * is `GeometryResult.instancedGeometryAabbs`: entities drawn only through GPU instances have no flat mesh, and a
 * server-processed model registers before its properties (the data store) arrive, so without them an instanced
 * entity above the highest flat id would fall outside the range and collide with the next model's ids.
 */
export function getMaxExpressId(
  dataStore: IfcDataStore | null,
  meshes: MeshData[],
  pointClouds: readonly Pick<PointCloudAsset, 'expressId'>[] = [],
  instancedOnly?: ReadonlyMap<number, unknown> | null,
): number {
  const maxExpressIdFromMeshes = meshes.reduce((max, mesh) => Math.max(max, mesh.expressId), 0);
  // Same rule as the allocator floor, so the ownership bound and the floor cannot diverge.
  const maxExpressIdFromEntities = sourceWatermark(dataStore);
  const maxExpressIdFromPoints = pointClouds.reduce((max, asset) => Math.max(max, asset.expressId), 0);
  let maxExpressIdFromInstances = 0;
  for (const id of instancedOnly?.keys() ?? []) if (id > maxExpressIdFromInstances) maxExpressIdFromInstances = id;
  return Math.max(maxExpressIdFromMeshes, maxExpressIdFromEntities, maxExpressIdFromPoints, maxExpressIdFromInstances);
}

export async function parseIfcxViewerModel(
  buffer: ArrayBuffer,
  onProgress?: (progress: { phase: string; percent: number }) => void,
  opts?: ParseIfcxOptions,
): Promise<ViewerModelPayload> {
  // Dynamic: the IFCX parser carries the generated imported-geometry kernel
  // (~600 KB). Importing it on demand keeps it out of the eager startup chunks.
  const { parseIfcx } = await import('@ifc-lite/ifcx');
  const parse = (param?: ParamOptions) => parseIfcx(buffer, {
    ...param, useMeshOrigins: true, retainDraftSource: param?.retainParametric,
    knownIds: opts?.knownIds, onProgress: ifcxLoadProgress(onProgress),
  });
  const ifcxResult = opts?.paramEvaluation === false
    ? await parse()
    : await withIfcxParamEvaluation(parse, { isCurrent: opts?.isCurrent });
  const payload = ifcxViewerPayload(ifcxResult, buffer, opts);
  if (ifcxResult.draftSource) loadedSources.set(payload.dataStore, { kind: 'single', files: [ifcxResult.draftSource] });
  return payload;
}

/** Maps IFCX parser progress into the load's 10-90% band. */
export function ifcxLoadProgress(onProgress?: (progress: { phase: string; percent: number }) => void) {
  return ({ phase, percent }: { phase: string; percent: number }) => {
    // A stack reports `compose-<step>`: `phase` keeps the step for scripts, the user reads that the layers are put together.
    const step = IFCX_STEPS.get(phase.split('-')[0]);
    onProgress?.({ ...(step && loadPhase(step)), phase: `IFCX ${phase}`, percent: 10 + (percent * 0.8) });
  };
}
const IFCX_STEPS: ReadonlyMap<string, LoadPhaseKey> = new Map([
  ['parse', 'ifcxParse'], ['compose', 'ifcxCompose'], ['entities', 'ifcxEntities'], ['properties', 'ifcxProperties'],
  ['geometry', 'ifcxGeometry'], ['hierarchy', 'ifcxHierarchy'], ['relationships', 'ifcxRelationships'],
]);

/** Whether an IFCX file states anything. One that only changes values of another file has no entity to count. */
function statesNodes(buffer: ArrayBuffer): boolean {
  const { data } = JSON.parse(safeUtf8Decode(new Uint8Array(buffer))) as { data?: unknown[] };
  return (data?.length ?? 0) > 0;
}

/**
 * The viewer model of a parsed IFCX result, single file or composed layers:
 * one mesh conversion, bounds and coordinate info for both. `buffer` becomes
 * the store's source.
 */
export function ifcxViewerPayload(ifcxResult: IfcxParseResult, buffer: ArrayBuffer, opts?: ParseIfcxOptions): ViewerModelPayload {
  const meshes = convertIfcxMeshes(ifcxResult.meshes);
  const displayOnlyMeshes = ifcxResult.displayOnlyMeshes ? convertIfcxMeshes(ifcxResult.displayOnlyMeshes) : [];
  const pointClouds = convertIfcxPointClouds(ifcxResult.pointClouds ?? []);
  // Treat as overlay-only ONLY when neither meshes nor pointclouds were extracted.
  // Files that carry just point cloud assets (the buildingSMART Point_Cloud
  // samples) still represent a renderable model on their own.
  if (
    !opts?.allowEmptyGeometry &&
    meshes.length === 0 &&
    displayOnlyMeshes.length === 0 &&
    pointClouds.length === 0 &&
    (ifcxResult.entityCount > 0 || statesNodes(buffer))
  ) {
    throw new Error('overlay-only-ifcx');
  }

  const { bounds, stats } = calculateMeshBounds(meshes);
  // Fit every visible mesh without counting rejected bakes in model statistics.
  for (const mesh of displayOnlyMeshes) updateBoundsFromPositions(bounds, mesh.positions, undefined, mesh.origin);
  // Empty geometry (e.g. a collab recipient reconstructing before blob hydration
  // with `allowEmptyGeometry`): calculateMeshBounds returns ±Infinity sentinels,
  // which make coordinateInfo invalid. Collapse to a zero box; real bounds arrive
  // once meshes hydrate.
  if (meshes.length === 0 && displayOnlyMeshes.length === 0 && pointClouds.length === 0) {
    bounds.min = { x: 0, y: 0, z: 0 };
    bounds.max = { x: 0, y: 0, z: 0 };
  }
  expandBoundsForPointClouds(bounds, pointClouds);
  const dataStore = buildIfcxDataStore(ifcxResult, buffer);
  if (ifcxResult.parametric) Object.assign(dataStore, { parametric: ifcxResult.parametric } satisfies Partial<IfcxDataStore>);
  // Only the small, development-only pilot needs a retained path map on single-file loads.
  if (import.meta.env?.DEV && buffer.byteLength <= 262144 && ifcxResult.pathToId?.size <= 16) {
    Object.assign(dataStore, { productPaths: ifcxResult.pathToId });
  }
  const geometryResult: GeometryResult = {
    meshes,
    ...(displayOnlyMeshes.length ? { displayOnlyMeshes } : {}),
    pointClouds,
    totalVertices: stats.totalVertices,
    totalTriangles: stats.totalTriangles,
    coordinateInfo: createCoordinateInfo(bounds),
  };
  // Use the ordinary IFC render frame for all visible geometry (#16156).
  // Do not move two widely separated sites to a midpoint where neither
  // would pass the viewer's fit and selection coordinate filter.
  const { min, max } = bounds;
  const extent = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
  const distance = Math.max(-min.x, -min.y, -min.z, max.x, max.y, max.z);
  if (distance >= 256 && Number.isFinite(distance) && extent < 2 * MAX_VALID_COORD) {
    const anchor = viewerToIfcAxes({
      x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2,
    });
    convergeGeometryOntoRtcAnchor([geometryResult], anchor);
  }
  return {
    dataStore,
    geometryResult,
    schemaVersion: 'IFC5',
    pathToId: ifcxResult.pathToId,
    idToPath: ifcxResult.idToPath,
  };
}

export function convertIfcxPointClouds(extractions: PointCloudExtraction[]): PointCloudAsset[] {
  return extractions.map((pc) => ({
    expressId: pc.expressId,
    ifcType: pc.ifcType,
    chunk: {
      positions: pc.positions,
      colors: pc.colors,
      pointCount: pc.pointCount,
      bbox: pc.bbox,
    },
  }));
}

export async function parseGlbViewerModel(buffer: ArrayBuffer): Promise<ViewerModelPayload> {
  const { json, bin } = parseGLB(new Uint8Array(buffer));
  if (!bin) throw new Error('GLB has no binary buffer');
  const meshes = parseGLBToMeshData(json, bin);
  const originalResources = parseGLBImageResources(json, bin);
  if (meshes.length === 0) {
    throw new Error('glb-empty');
  }

  const { bounds, stats } = calculateMeshBounds(meshes);
  return {
    originalResources,
    dataStore: createMinimalGlbDataStore(buffer, meshes.length),
    geometryResult: {
      meshes,
      totalVertices: stats.totalVertices,
      totalTriangles: stats.totalTriangles,
      coordinateInfo: createCoordinateInfo(bounds),
    },
    schemaVersion: 'IFC4',
  };
}
