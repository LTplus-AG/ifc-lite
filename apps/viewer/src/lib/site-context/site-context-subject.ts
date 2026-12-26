/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The model's own building, described so the core can find it among the
 * swissBUILDINGS3D neighbours (`subject` of `buildSiteContext`): its EGID
 * when the model states one, else its footprint in map coordinates.
 *
 * The footprint is the plan outline of the model's actual building geometry:
 * the convex outline of every product mesh except the ones that are not the
 * building (the site slab, spaces, grids, annotations, openings, geographic
 * elements), taken through the model's georeference. A box along the model's
 * own axes would not do: a building drawn at 30° to them fills only about
 * half of it (#14151). It stays cheap (see `buildingPlanOutline`) and is much
 * closer than element placements, which miss everything but the origins.
 */

import type { PropertySet } from '@ifc-lite/data';
import { localViewerToProjected, type MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { createPerPsetPropertyReader } from '@/lib/onDemandPsetReader';
import { useViewerStore, type FederatedModel } from '@/store';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import type { ModelSpatialPlacement } from '@/hooks/ingest/federationAlign';
import {
  assertBoundInPlace,
  bindStoredModels,
  keepsFlatMeshesStored,
  liveFlatMeshesForCpu,
  mergeStoredFlatMeshes,
  ModelShapesChangedError,
  readStoredFlatMeshes,
  whileBound,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneReadFor } from '@/lib/geometry-backing/stored-scene-read';

/** Types whose meshes are not the building's own envelope. */
const NOT_THE_BUILDING = new Set([
  'IfcSite', 'IfcSpace', 'IfcGrid', 'IfcAnnotation', 'IfcOpeningElement', 'IfcGeographicElement', 'IfcVirtualElement',
]);
/** Property names that carry the Swiss federal building identifier. */
const EGID_PROPERTY = /^(egid|gwr_?egid|egid_?gwr)$/i;

function hasRawPropertyRecordChanges(view: MutablePropertyView): boolean {
  if (view.getNewEntityCount() > 0 || view.getTombstones().size > 0 || view.getTypeMutations().size > 0) return true;
  if (view.getAttributeMutationsByEntity().size > 0) return true;
  for (const id of view.getEditedEntityIds()) {
    if (view.getPositionalMutationsForEntity(id)) return true;
  }
  return false;
}

/** The EGID an `IfcBuilding` of the model states in any property set, as a string of digits. */
export function modelEgid(
  dataStore: IfcDataStore | null | undefined,
  view?: MutablePropertyView | null,
): string | undefined {
  if (!dataStore) return undefined;
  const rawRecordEdits = view ? hasRawPropertyRecordChanges(view) : false;
  let readSource: ((id: number) => PropertySet[]) | null = null;
  const checkedSourceSets = new Set<PropertySet>();
  for (const building of dataStore.getEntitiesByType('IfcBuilding')) {
    if (view?.isDeleted(building.expressId)) continue;
    const useSourceCache = !view || (!rawRecordEdits && !view.hasChanges(building.expressId));
    const sets = useSourceCache
      ? (readSource ??= createPerPsetPropertyReader(dataStore))(building.expressId)
      : view.getForEntity(building.expressId);
    for (const set of sets) {
      if (useSourceCache) {
        if (checkedSourceSets.has(set)) continue;
        checkedSourceSets.add(set);
      }
      for (const property of set.properties) {
        if (!EGID_PROPERTY.test(property.name)) continue;
        const value = String(property.value ?? '').trim();
        if (/^\d+$/.test(value)) return value;
      }
    }
  }
  return undefined;
}

/** Strips across the building; in each one only the two outermost vertices are kept. */
const OUTLINE_STRIPS = 1024;
/** Directions the outline is taken in, so that it has at most as many corners. */
const OUTLINE_DIRECTIONS = 64;

/** Every vertex (viewer x and z) of the building's own meshes. */
function eachBuildingVertex(meshes: readonly MeshData[], visit: (x: number, z: number) => void): void {
  for (const mesh of meshes) {
    if (mesh.ifcType && NOT_THE_BUILDING.has(mesh.ifcType)) continue;
    const [ox, , oz] = mesh.origin ?? [0, 0, 0];
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) visit(ox + p[i], oz + p[i + 2]);
  }
}

/**
 * Convex plan outline (viewer x and z) of the building's own meshes, as at most 64 of their
 * vertices in order around the building; `null` when they cover no area. Two passes over the
 * vertices, whatever the model's size: the first finds the bounds, the second the outermost
 * vertices of each strip. A corner flatter than 6° can be cut off, by at most 2.5 % of the
 * length of the two walls that meet there.
 */
export function buildingPlanOutline(meshes: readonly MeshData[]): Array<[number, number]> | null {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  eachBuildingVertex(meshes, (x, z) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  });
  if (!(minX < maxX && minZ < maxZ)) return null;

  const lowX = new Float64Array(OUTLINE_STRIPS), lowZ = new Float64Array(OUTLINE_STRIPS).fill(Infinity);
  const highX = new Float64Array(OUTLINE_STRIPS), highZ = new Float64Array(OUTLINE_STRIPS).fill(-Infinity);
  const perStrip = OUTLINE_STRIPS / (maxX - minX);
  eachBuildingVertex(meshes, (x, z) => {
    const strip = Math.min(OUTLINE_STRIPS - 1, Math.floor((x - minX) * perStrip));
    if (z < lowZ[strip]) {
      lowZ[strip] = z;
      lowX[strip] = x;
    }
    if (z > highZ[strip]) {
      highZ[strip] = z;
      highX[strip] = x;
    }
  });
  const outer: Array<[number, number]> = [];
  for (let strip = 0; strip < OUTLINE_STRIPS; strip++) {
    if (lowZ[strip] <= highZ[strip]) outer.push([lowX[strip], lowZ[strip]], [highX[strip], highZ[strip]]);
  }

  const ring: Array<[number, number]> = [];
  for (let d = 0; d < OUTLINE_DIRECTIONS; d++) {
    const angle = (d * 2 * Math.PI) / OUTLINE_DIRECTIONS;
    const c = Math.cos(angle), s = Math.sin(angle);
    let farthest = outer[0];
    for (const point of outer) if (c * point[0] + s * point[1] > c * farthest[0] + s * farthest[1]) farthest = point;
    if (!ring.includes(farthest)) ring.push(farthest);
  }
  // All vertices on one line leave two corners; a match with such an outline finds no area.
  return ring.length >= 3 ? ring : null;
}

const pendingStoredReads = new WeakMap<IfcDataStore, Promise<MeshData[] | null>>();

function readStoredFlatMeshesShared(model: FederatedModel): Promise<MeshData[] | null> {
  const store = model.ifcDataStore;
  if (!store) return readStoredFlatMeshes(model);
  const existing = pendingStoredReads.get(store);
  if (existing) return existing;
  const run = readStoredFlatMeshes(model);
  pendingStoredReads.set(store, run);
  const forget = () => { if (pendingStoredReads.get(store) === run) pendingStoredReads.delete(store); };
  void run.then(forget, forget);
  return run;
}

async function buildingMeshesForFootprint(model: FederatedModel): Promise<readonly MeshData[]> {
  const unread = storedSceneReadFor(model.id);
  if (unread) await unread;
  const current = useViewerStore.getState().models.get(model.id);
  if (!current) throw new ModelShapesChangedError(model);
  const resident = current.geometryResult?.meshes ?? [];
  if (!keepsFlatMeshesStored(current)) return liveFlatMeshesForCpu(useViewerStore.getState(), current.id, resident);
  const bound = bindStoredModels([current.id]);
  return whileBound(bound, async () => {
    const stored = await readStoredFlatMeshesShared(current);
    assertBoundInPlace(bound);
    return stored ? mergeStoredFlatMeshes(useViewerStore.getState(), current.id, stored, resident) : resident;
  });
}

/**
 * The building's footprint as one ring in the frame's projected CRS (easting,
 * northing), corners in order. Heights are irrelevant to the match.
 */
export async function modelFootprint(model: FederatedModel, frame: ModelSpatialPlacement): Promise<Array<[number, number]> | null> {
  const outline = buildingPlanOutline(await buildingMeshesForFootprint(model));
  if (!outline) return null;
  const offset = totalYupOffset(frame.coordinateInfo);
  const corners: Array<[number, number]> = [];
  for (const [x, z] of outline) {
    const projected = localViewerToProjected(frame.spatialReference, [x, 0, z], offset);
    if (!projected) return null;
    corners.push([projected[0], projected[1]]);
  }
  return corners;
}
