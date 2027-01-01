/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A storey's candidate rooms for the Room tool (charter #6232 M4, decision
 * D4): derived on demand from the storey's walls, never persisted.
 *
 *   1. wall footprint rectangles from the rendered meshes
 *      (`wallRectsFromMeshes`, the room frame), so file walls and authored
 *      walls — re-meshed through wasm since #6391 — count alike;
 *   2. each rectangle's corners into the session workplane's storey-local
 *      frame, the frame `addSpace` writes and the plan draws in: room frame →
 *      render (pre-placement) → the model's workspace placement →
 *      `Workplane.renderToLocal`, which undoes placement, federation
 *      alignment and the storey chain in one place;
 *   3. the storey's room layout (`room-layout.ts`): the wasm DCEL over those
 *      rectangles, as the tool's Edit mode last left it at this undo step.
 *
 * A face whose interior point already lies in an IfcSpace on the storey is
 * `taken` (`room-occupancy.ts`): Auto skips it and a click on it is refused,
 * so running the tool twice never stacks two rooms. A taken face that IS a
 * room (its outline, `linkFaces`) carries that room, which Edit mode reshapes.
 */

import { CoordinateHandler, type MeshData } from '@ifc-lite/geometry';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { iterateEffectiveEntityIds } from '@ifc-lite/mutations';
import { liveStoreyMembers } from '@/lib/visibility/storey-context';
import { existingSpaceFootprintEntriesByStorey, liveEntityConforms, type SpaceFootprint } from '@ifc-lite/create';
import type { ViewerState } from '@/store';
import { roomFramePlanOffsets, wallRectsFromMeshes } from '@/lib/wall-rects-from-meshes';
import { spaceWasmLoaded } from '@/lib/rooms/space-wasm';
import { type Pt } from '@/lib/rooms/plate-geometry';
import { occupancyTest, spaceMeshTriangles } from './room-occupancy';
import { clearRoomLayouts, DEFAULT_MIN_AREA, DEFAULT_WELD, layoutFaces, layoutVersion, undoHead } from './room-layout';
import { floorToFloorHeight } from './floor-height';
import { modelStoreys, storeyHeight } from '@/lib/commands/modeling/workspace-storeys';
import { displayedTranslation, placementFor } from '@/lib/model-placement/state';
import { isZeroRotation, modelPointToWorkspacePoint } from '@/lib/model-placement/rotation';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { fromRenderTranslation, toRenderTranslation } from '@/lib/model-placement/translation';
import { storedFlatElements } from '@/lib/geometry-backing/stored-flat-evidence';
import { appearancePreviewEnds } from '@/lib/appearance/preview-end';
import { instancedPartMissing } from '@/store/instancedShardQueue';
import type { CommandContext, Workplane } from '@/lib/commands/modeling/types';
import { clearStoredRoomMeshesCache, resolveStoredRoomMeshes, storedRoomMeshesRevision } from './stored-room-meshes';

export type { Pt };
import { roomCandidatesFromFaces, type RoomCandidate } from '../../../../../packages/create/src/in-store/room-candidates.js';
export { roomAt, interiorPoint, roomOutline, roomCandidatesFromFaces, type RoomCandidate, type RoomBoundary } from '../../../../../packages/create/src/in-store/room-candidates.js';

/** A storey's wall, storey-local: its footprint rectangle, axis and thickness. */
export interface LocalWall {
  corners: Pt[];
  centreline: [Pt, Pt];
  thickness: number;
}

export type StoreyRooms =
  | { status: 'ready'; rooms: RoomCandidate[]; walls: number }
  | { status: 'loading' }
  | { status: 'unavailable'; reason: string }
  | { status: 'noWalls' };

const WALL_TYPES = new Set(['IfcWall', 'IfcWallStandardCase']);
/** Inset of a storey's height band, as `wallRectsFromMeshes` insets its own. */
const BAND_MARGIN = 0.2;

/**
 * Room-frame plan points → the workplane's storey-local plan. The room frame
 * is render + origin shift (`roomFramePlanOffsets`), before the model's
 * workspace placement; the workplane expects displayed render points.
 */
function roomFrameToLocal(s: ViewerState, modelId: string, plane: Workplane, meshesCoord: Parameters<typeof roomFramePlanOffsets>[0]) {
  const { cx, cy } = roomFramePlanOffsets(meshesCoord);
  const placement = { translation: displayedTranslation(s.modelPlacement, modelId), rotation: placementFor(s.modelPlacement, modelId).rotation };
  return ([x, y]: Pt): Pt => {
    const render = { x: x - cx, y: 0, z: cy - y };
    const shown = toRenderTranslation(modelPointToWorkspacePoint(fromRenderTranslation(render), placement));
    const local = plane.renderToLocal(shown);
    return [local[0], local[1]];
  };
}

/** A mesh in the room frame. A turned model's own meshes hold its turn already, which {@link roomFrameToLocal} applies as well (#14787). */
function inRoomFrame(s: ViewerState, modelId: string): (mesh: MeshData) => MeshData {
  return isZeroRotation(placementFor(s.modelPlacement, modelId).rotation) ? (mesh) => mesh : (mesh) => modelRotationBaker.inModelFrame(mesh);
}

/** Whether `mesh` belongs to an element that is still in the model. */
function liveMesh(s: ViewerState, modelId: string): (mesh: MeshData) => boolean {
  const view = s.mutationViews.get(modelId);
  return (mesh) => {
    const local = s.resolveGlobalIdFromModels(mesh.expressId);
    const store = s.models.get(modelId)?.ifcDataStore;
    return !!local && local.modelId === modelId && !!store && !view?.isDeleted(local.expressId)
      && (!mesh.ifcType || liveEntityConforms(store, local.expressId, mesh.ifcType, view));
  };
}

/** What deriving a storey's rooms needs: its height band and the map into its storey-local plan. */
function storeyPlan(s: ViewerState, modelId: string, storeyId: number, plane: Workplane, meshesOverride?: readonly MeshData[]) {
  const model = s.models.get(modelId);
  const coord = model?.geometryResult?.coordinateInfo;
  const storeys = modelStoreys(s, modelId);
  const storey = storeys.find((st) => st.expressId === storeyId);
  if (!storey) return null;
  const floorToFloor = floorToFloorHeight(storeys.map((st) => ({ id: st.expressId, elev: storeyHeight(st) })), storeyId);
  // The floor the plane draws on (#15348), before the model's workspace move: the meshes do not hold that move.
  const offset = plane.spec.kind === 'storey' ? plane.spec.offset : 0;
  const floorY = plane.localToRender([0, 0, -offset])[1] - displayedTranslation(s.modelPlacement, modelId)[2];
  return {
    meshes: meshesOverride ?? model?.geometryResult?.meshes ?? [],
    coord,
    /** The floor in the room frame, render + origin shift. */
    elevation: floorY + (coord?.originShift?.y ?? 0),
    floorToFloor,
    /** Render-Y band of the storey, inset like the wall band. */
    band: { lo: floorY + BAND_MARGIN, hi: floorY + floorToFloor - BAND_MARGIN },
    toLocal: roomFrameToLocal(s, modelId, plane, coord),
  };
}

/** Refresh contained products plus spanning geometry the same height-band readers use. */
export function storeyRoomGeometryIds(s: ViewerState, modelId: string, storeyId: number, plane: Workplane): number[] {
  const store = s.models.get(modelId)?.ifcDataStore, at = storeyPlan(s, modelId, storeyId, plane);
  if (!store || !at) return [];
  const view = s.mutationViews.get(modelId), ids = new Set<number>();
  const contained = new Set(liveStoreyMembers(store, view, [storeyId]).get(storeyId) ?? []);
  const candidates = new Set<number>();
  for (const { expressId } of iterateEffectiveEntityIds(store, view, ['IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCSPACE'])) {
    candidates.add(expressId);
    if (contained.has(expressId)) ids.add(expressId);
  }
  const coordinates = new CoordinateHandler(), live = liveMesh(s, modelId);
  for (const mesh of at.meshes) {
    if ((!mesh.ifcType || !WALL_TYPES.has(mesh.ifcType)) && mesh.ifcType !== 'IfcSpace') continue;
    if (!live(mesh)) continue;
    const bounds = coordinates.calculateBounds([mesh], Infinity);
    if (!(bounds.max.y > at.band.lo && bounds.min.y < at.band.hi)) continue;
    const local = s.resolveGlobalIdFromModels(mesh.expressId);
    if (local?.modelId === modelId) ids.add(local.expressId);
  }
  // Instanced and stored boxes are absolute Y-up. Restore both shifts to
  // the render band, keeping workspace placement out of the comparison.
  const shiftY = totalYupOffset(at.coord).y;
  const model = s.models.get(modelId);
  for (const [globalId, bounds] of model?.geometryResult?.instancedGeometryAabbs ?? []) {
    if (!(bounds.max[1] > at.band.lo + shiftY && bounds.min[1] < at.band.hi + shiftY)) continue;
    const local = s.resolveGlobalIdFromModels(globalId);
    if (local?.modelId === modelId && candidates.has(local.expressId)) ids.add(local.expressId);
  }
  // Reopened models keep flat meshes in OPFS; their boxes live in flatEvidence (#14770).
  if (model) {
    for (const { globalId, worldBox } of storedFlatElements(s, model)) {
      if (!worldBox || !(worldBox.max[1] > at.band.lo + shiftY && worldBox.min[1] < at.band.hi + shiftY)) continue;
      const local = s.resolveGlobalIdFromModels(globalId);
      if (local?.modelId === modelId && candidates.has(local.expressId)) ids.add(local.expressId);
    }
  }
  return [...ids];
}

let wallsCache: {
  modelId: string; store: unknown; view: unknown; revision: number | undefined;
  meshes: unknown; count: number; coord: unknown; alignment: unknown; version: number;
  storedRev: number; placementRev: number; previewRev: number; instancedMissing: boolean;
  plane: Workplane; storeyId: number; walls: LocalWall[];
} | null = null;

/** The storey's walls in its storey-local frame (the last storey's are kept: a layer asks every frame). */
export function storeyWalls(s: ViewerState, modelId: string, storeyId: number, plane: Workplane, meshesOverride?: readonly MeshData[]): LocalWall[] {
  if (meshesOverride) return deriveStoreyWalls(s, modelId, storeyId, plane, meshesOverride);
  const model = s.models.get(modelId);
  const residentMeshes = model?.geometryResult?.meshes;
  const coord = model?.geometryResult?.coordinateInfo;
  const store = model?.ifcDataStore, view = s.mutationViews.get(modelId), revision = view?.getMutationRevision();
  const storedRev = storedRoomMeshesRevision(), placementRev = s.modelPlacement.revision;
  const previewRev = appearancePreviewEnds(), instancedMissing = instancedPartMissing(modelId);
  const c = wallsCache;
  if (c && c.modelId === modelId && c.store === store && c.view === view && c.revision === revision
    && c.storedRev === storedRev && c.placementRev === placementRev && c.previewRev === previewRev && c.instancedMissing === instancedMissing
    && c.meshes === residentMeshes && c.count === (residentMeshes?.length ?? 0) && c.coord === coord && c.alignment === model?.instanceAlignment
    && c.version === s.mutationVersion && c.plane === plane && c.storeyId === storeyId) {
    return c.walls;
  }
  const stored = resolveStoredRoomMeshes(s, modelId);
  const walls = stored.status === 'loading' || stored.status === 'unavailable'
    ? []
    : deriveStoreyWalls(s, modelId, storeyId, plane, stored.status === 'ready' ? stored.meshes : residentMeshes);
  wallsCache = {
    modelId, store, view, revision, storedRev, placementRev, previewRev, instancedMissing,
    meshes: residentMeshes, count: residentMeshes?.length ?? 0, coord, alignment: model?.instanceAlignment, version: s.mutationVersion, plane, storeyId, walls,
  };
  return walls;
}

function deriveStoreyWalls(s: ViewerState, modelId: string, storeyId: number, plane: Workplane, meshesOverride?: readonly MeshData[]): LocalWall[] {
  const at = storeyPlan(s, modelId, storeyId, plane, meshesOverride);
  if (!at) return [];
  const live = liveMesh(s, modelId);
  const walls = at.meshes.filter((m) => m.ifcType !== undefined && WALL_TYPES.has(m.ifcType) && live(m)).map(inRoomFrame(s, modelId));
  return wallRectsFromMeshes(walls, at.coord, at.elevation, at.floorToFloor).map((rect) => ({
    corners: rect.corners.map(at.toLocal),
    centreline: [at.toLocal(rect.centreline[0]), at.toLocal(rect.centreline[1])],
    thickness: rect.thickness,
  }));
}

/** The storey's wall rectangles in its storey-local frame. */
export function storeyWallRects(s: ViewerState, modelId: string, storeyId: number, plane: Workplane, meshesOverride?: readonly MeshData[]): Pt[][] {
  return storeyWalls(s, modelId, storeyId, plane, meshesOverride).map((w) => w.corners);
}

/** Whether a storey-local plan point already lies in a room of the storey. */
export function storeyOccupancy(s: ViewerState, modelId: string, storeyId: number, plane: Workplane, meshesOverride?: readonly MeshData[]): (p: Pt) => boolean {
  let meshes = meshesOverride;
  if (!meshes) {
    const stored = resolveStoredRoomMeshes(s, modelId);
    if (stored.status === 'ready') meshes = stored.meshes;
  }
  const at = storeyPlan(s, modelId, storeyId, plane, meshes);
  if (!at) return () => false;
  const { cx, cy } = roomFramePlanOffsets(at.coord);
  const spaces = at.meshes.filter((mesh) => mesh.ifcType === 'IfcSpace').map(inRoomFrame(s, modelId));
  const triangles = spaceMeshTriangles(spaces, at.band, (x, _y, z) => at.toLocal([x + cx, cy - z]), liveMesh(s, modelId));
  return occupancyTest(storeySpaceFootprints(s, modelId, storeyId), triangles);
}

let footprintCache: { store: unknown; view: unknown; revision: number | undefined; version: number; byStorey: Map<number, SpaceFootprint[]> } | null = null;

/** Existing IfcSpaces on the storey with their footprint rings, storey-local. */
export function storeySpaces(s: ViewerState, modelId: string, storeyId: number): SpaceFootprint[] {
  const store = s.models.get(modelId)?.ifcDataStore;
  if (!store) return [];
  const view = s.mutationViews.get(modelId), revision = view?.getMutationRevision();
  if (footprintCache?.store !== store || footprintCache.view !== view || footprintCache.revision !== revision || footprintCache.version !== s.mutationVersion) {
    footprintCache = { store, view, revision, version: s.mutationVersion, byStorey: existingSpaceFootprintEntriesByStorey(store, view) };
  }
  return footprintCache.byStorey.get(storeyId) ?? [];
}

/** Existing IfcSpace footprints on the storey, storey-local. */
export function storeySpaceFootprints(s: ViewerState, modelId: string, storeyId: number): Pt[][] {
  return storeySpaces(s, modelId, storeyId).map((e) => e.footprint as Pt[]);
}

interface CacheEntry {
  store: unknown;
  view: unknown;
  revision: number | undefined;
  storedRev: number;
  placementRev: number;
  previewRev: number;
  instancedMissing: boolean;
  meshes: readonly MeshData[] | undefined;
  meshCount: number;
  coord: unknown;
  alignment: unknown;
  mutationVersion: number;
  head: string;
  layouts: number;
  plane: Workplane;
  storeyId: number;
  modelId: string;
  weld: number;
  minArea: number;
  result: StoreyRooms;
}

/** One entry: the tool works one storey at a time, and a hover asks every frame. */
let cached: CacheEntry | null = null;

/**
 * The storey's candidate rooms, derived once per wall geometry / edit /
 * workplane / weld and then served from cache. `loading` until the space
 * wasm is initialised (`ensureSpaceWasm`) and, on a reopened model, its
 * stored wall/space meshes are read back.
 */
export function storeyRooms(s: ViewerState, modelId: string, storeyId: number, plane: Workplane, weld = DEFAULT_WELD, minArea = DEFAULT_MIN_AREA): StoreyRooms {
  if (!spaceWasmLoaded()) return { status: 'loading' };
  const model = s.models.get(modelId);
  const meshes = model?.geometryResult?.meshes;
  const coord = model?.geometryResult?.coordinateInfo;
  const head = undoHead(s, modelId);
  const store = model?.ifcDataStore, view = s.mutationViews.get(modelId), revision = view?.getMutationRevision();
  const storedRev = storedRoomMeshesRevision(), placementRev = s.modelPlacement.revision;
  const previewRev = appearancePreviewEnds(), instancedMissing = instancedPartMissing(modelId);
  const c = cached;
  if (c && c.store === store && c.view === view && c.revision === revision && c.storedRev === storedRev && c.placementRev === placementRev
    && c.previewRev === previewRev && c.instancedMissing === instancedMissing && c.meshes === meshes && c.meshCount === (meshes?.length ?? 0)
    && c.coord === coord && c.alignment === model?.instanceAlignment && c.mutationVersion === s.mutationVersion
    && c.head === head && c.layouts === layoutVersion() && c.plane === plane && c.storeyId === storeyId && c.modelId === modelId && c.weld === weld && c.minArea === minArea) {
    return c.result;
  }
  const stored = resolveStoredRoomMeshes(s, modelId);
  let result: StoreyRooms;
  if (stored.status === 'loading') {
    result = { status: 'loading' };
  } else if (stored.status === 'unavailable') {
    result = { status: 'unavailable', reason: stored.reason };
  } else {
    const sourceMeshes = stored.status === 'ready' ? stored.meshes : undefined;
    const rects = storeyWallRects(s, modelId, storeyId, plane, sourceMeshes);
    result = rects.length === 0
      ? { status: 'noWalls' }
      : {
        status: 'ready',
        rooms: roomCandidatesFromFaces(layoutFaces(s, modelId, storeyId, weld, rects, minArea), storeyOccupancy(s, modelId, storeyId, plane, sourceMeshes), storeySpaces(s, modelId, storeyId)),
        walls: rects.length,
      };
  }
  cached = { store, view, revision, storedRev, placementRev, previewRev, instancedMissing, meshes, meshCount: meshes?.length ?? 0, coord, alignment: model?.instanceAlignment, mutationVersion: s.mutationVersion, head, layouts: layoutVersion(), plane, storeyId, modelId, weld, minArea, result };
  return result;
}

/** A command session's storey rooms, or null while it has no plane to derive them on. */
export function sessionRooms(ctx: Pick<CommandContext, 'get' | 'modelId' | 'storeyId' | 'workplane'>, weld = DEFAULT_WELD, minArea = DEFAULT_MIN_AREA): StoreyRooms | null {
  if (!ctx.workplane || ctx.storeyId === null) return null;
  return storeyRooms(ctx.get(), ctx.modelId, ctx.storeyId, ctx.workplane, weld, minArea);
}

/** Forget the cached storey and every filed room layout (tests; a reloaded model). */
export function clearStoreyRoomsCache(): void {
  clearRoomLayouts();
  clearStoredRoomMeshesCache();
  cached = null;
  footprintCache = null;
  wallsCache = null;
}
