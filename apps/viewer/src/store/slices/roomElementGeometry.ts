/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 3D shapes in a model rebuilt from a shared room (#14903). It has no IFC file,
 * so the wasm re-mesh refuses it. What is added there is drawn from its IFC
 * records instead, and drawn again when an edit changed them. The wall of a
 * door, window or opening gets the hole. The room receives both, so everyone in
 * it sees them.
 */

import { liveEntityConforms, readHostedFill } from '@ifc-lite/create';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { cutMesh, isTextured, reshaped, type CutBox } from '@/lib/authoring/cut-mesh.js';
import { boundsOf, sameBounds, sameShape, type Bounds } from '@/lib/authoring/mesh-shape.js';
import { RecordBodies } from '@/lib/authoring/record-bodies.js';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths.js';
import { buildFlatGhostMesh } from '@/lib/commands/modeling/ghost-shapes.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import { createModelMutationView } from '@/utils/model-mutation-view.js';
import { toGlobalIdFromModels } from '../globalId.js';
import type { ViewerState } from '../index.js';
import { recordFrames, type RoomModel } from './roomCarriedGeometry.js';

type Get = () => ViewerState;

/** By upper-case class; others are light grey. */
const COLORS: Readonly<Record<string, MeshData['color']>> = {
  IFCDOOR: [0.55, 0.35, 0.2, 1], IFCWINDOW: [0.45, 0.65, 0.85, 0.45], IFCPLATE: [0.55, 0.75, 0.85, 0.4],
  IFCMEMBER: [0.55, 0.55, 0.5, 1], IFCRAILING: [0.45, 0.45, 0.47, 1], IFCSPACE: [0.3, 0.85, 0.55, 0.18],
};
const GREY: MeshData['color'] = [0.78, 0.78, 0.78, 1];
const isWall = (type: string): boolean => /^IFCWALL(STANDARDCASE|ELEMENTEDCASE)?$/i.test(type);

/** A model rebuilt from a room, with what reads its records. Null for every other model. */
function roomModel(state: ViewerState, modelId: string, mode: 'draw' | 'preflight' = 'draw'): RoomModel | null {
  const model = state.models.get(modelId), store = model?.ifcDataStore;
  if (!model || !store?.sharedFile) return null;
  // The first fill must pass the same checks before the edit registers a live view.
  const view = state.mutationViews.get(modelId) ?? (mode === 'preflight' ? createModelMutationView(store, modelId) : null);
  if (!view) return null;
  return {
    model, store, view, meshes: model.geometryResult?.meshes ?? [],
    bodies: new RecordBodies(store, view, model.geometryResult?.coordinateInfo),
  };
}

function storeyOf(store: IfcDataStore, entityId: number): number | undefined {
  // @raw-entity-enumeration-ok lookup of one element that the caller found live; the tools register what they add here
  return store.spatialHierarchy?.elementToStorey.get(entityId);
}

/** Check the host before adding a fill. Once committed, its records are already shared. */
export function canPlaceRoomFill(state: ViewerState, modelId: string, hostId: number): boolean {
  const room = roomModel(state, modelId, 'preflight');
  if (!room) return true;
  const storey = storeyOf(room.store, hostId);
  return storey !== undefined && recordFrames(state, modelId, room, hostId, null, storey) !== null;
}

/** The wall or slab of a door, window or opening. */
const hostOf = ({ store, view }: RoomModel, id: number): number | undefined => readHostedFill(store, id, view)?.hostId;

/** Appending or replacing meshes can bake a local heading into their buffers
 * synchronously. Keep the unturned vertices for the asynchronous room upload. */
function forSharing(modelId: string, meshes: MeshData[]): MeshData[] {
  return modelRotationBaker.appliedRotation(modelId).angle
    ? meshes.map(mesh => modelRotationBaker.inModelFrame(mesh)) : meshes;
}

/** What is on screen of an element, in the frame of its records. Null when that cannot be replaced. */
function drawnShape(state: ViewerState, modelId: string, room: RoomModel, entityId: number, globalId: number) {
  const drawn = room.meshes.filter(({ expressId }) => expressId === globalId);
  if (drawn.length === 0 || room.model.preAlignment || drawn.some((mesh) => hostsOtherEntities(mesh) || isTextured(mesh))) return null;
  const frames = recordFrames(state, modelId, room, entityId, readHostedFill(room.store, entityId, room.view), storeyOf(room.store, entityId));
  if (!frames) return null;
  return {
    drawn: frames.toRecords(drawn.map(mesh => modelRotationBaker.inModelFrame(mesh))),
    replace(next: MeshData[]) {
      const here = frames.toLocal(next), shared = forSharing(modelId, frames.toRoom(next));
      state.replaceEntityMeshes(modelId, new Map([[globalId, here]]));
      state.mirrorEntityGeometry(modelId, entityId, shared, frames.placed ? 'room-baseline' : undefined);
    },
  };
}

/**
 * Draws a live element that has no mesh, and draws it again when its records have another shape than its mesh. An
 * opening is not drawn: it is seen as the hole in its wall. A wall, or a slab with openings, that has a mesh is left to
 * `cutWall`. A mesh that shows more than the records say here (a round or rolled section) stays.
 */
export function drawRoomElement(get: Get, modelId: string, entityId: number): boolean {
  const state = get(), room = roomModel(state, modelId), type = room?.bodies.typeOf(entityId);
  if (!room || !type || room.view.isDeleted(entityId)) return false;
  const { store, view, meshes, bodies } = room, globalId = toGlobalIdFromModels(state.models, modelId, entityId);
  const missing = !meshes.some(({ expressId }) => expressId === globalId);
  if (!missing && (isWall(type) || bodies.openingsOf(entityId).length > 0 || !bodies.isExact(entityId))) return false;
  if (!liveEntityConforms(store, entityId, 'IfcProduct', view) || liveEntityConforms(store, entityId, 'IfcFeatureElementSubtraction', view)) return false;
  const storeyId = storeyOf(store, entityId);
  const faces = storeyId === undefined ? null : bodies.faces(entityId, storeyId);
  if (!faces || storeyId === undefined) return false;
  const made: MeshData = {
    ...buildFlatGhostMesh(faces, globalId, COLORS[type.toUpperCase()] ?? GREY),
    ifcType: type, entityIds: new Uint32Array(faces.length * 3).fill(globalId),
  };
  if (missing) {
    const fill = readHostedFill(store, entityId, view);
    const frames = fill && recordFrames(state, modelId, room, entityId, fill, storeyId);
    if (fill && !frames) return false;
    const shared = forSharing(modelId, frames ? frames.toRoom([made]) : [made]);
    state.appendGeometryBatch(modelId, frames ? frames.toLocal([made]) : [made]);
    state.mirrorEntityGeometry(modelId, entityId, shared, frames?.placed ? 'room-baseline' : undefined);
    return true;
  }
  const shape = drawnShape(state, modelId, room, entityId, globalId);
  if (!shape || shape.drawn.length !== 1 || sameShape(shape.drawn, [made])) return false;
  shape.replace([reshaped(shape.drawn[0], made)]);
  return true;
}

/**
 * A wall whose body cannot be read, or that has an opening that cannot, before this person cut it. `baked` are the
 * openings that it had the holes of then, by room path.
 */
interface UncutWall { meshes: MeshData[]; bounds: Bounds; cutBounds: Bounds; baked: ReadonlyMap<string, string> }
/** Per session, the walls that were cut, by room path: the room model is built again after each edit. */
const cutWalls = new WeakMap<object, Map<string, UncutWall | null>>();

interface Hole { path: string; box: CutBox | null }
const keyOf = ({ box }: Hole): string => box === null ? 'unreadable'
  : [box.corner, ...box.edges].flat().map((value) => value.toFixed(4)).join();

/** Draws a wall or a slab as its records have it now, with the holes of its openings: after an addition, a change or an undo. */
function cutWall(get: Get, modelId: string, wallId: number, walls: Map<string, UncutWall | null>): void {
  const state = get(), room = roomModel(state, modelId), path = room && pathForEntity(room.store, wallId);
  const storeyId = room ? storeyOf(room.store, wallId) : undefined;
  if (!room || !path || storeyId === undefined || room.view.isDeleted(wallId)) return;
  const { store, view, bodies } = room, globalId = toGlobalIdFromModels(state.models, modelId, wallId), shape = drawnShape(state, modelId, room, wallId, globalId);
  if (!shape) return;
  const { drawn } = shape;
  const openings = bodies.openingsOf(wallId);
  const holes = openings.map((id): Hole => ({ path: pathForEntity(store, id) ?? `#${id}`, box: bodies.box(id, storeyId) }));
  const boxes = holes.flatMap(({ box }) => box ?? []), faces = bodies.isExact(wallId) ? bodies.faces(wallId, storeyId) : null;
  const body = faces && buildFlatGhostMesh(faces, globalId, GREY);
  let cut: MeshData[];
  if (body && drawn.length === 1 && boxes.length === holes.length) {
    // All of it is in the records, so no mesh from before is needed.
    cut = [cutMesh(reshaped(drawn[0], body), boxes)];
    walls.set(path, null);
  } else {
    const wall = uncut(walls.get(path) ?? null, drawn, holes);
    // Resized since it was drawn: its mesh stays as it is, with the holes that belong to it.
    if (body && !sameBounds(boundsOf([body]), wall.bounds)) return;
    cut = wall.meshes.map((mesh) => cutMesh(mesh, boxes));
    walls.set(path, { ...wall, cutBounds: boundsOf(cut) });
  }
  if (!sameShape(drawn, cut)) {
    // The wall can have another number than when its uncut mesh was kept. And turning the model rewrites the arrays of a
    // drawn mesh, so the kept ones are never drawn themselves.
    const next = cut.map((mesh) => reshaped({ ...mesh, expressId: globalId }, {
      positions: mesh.positions.slice(), normals: mesh.normals.slice(), indices: mesh.indices, origin: mesh.origin,
    }));
    shape.replace(next);
  }
  // Doors and windows move with their wall.
  for (const id of openings) {
    const fillingId = readHostedFill(store, id, view)?.fillingId;
    if (typeof fillingId === 'number') drawRoomElement(get, modelId, fillingId);
  }
}

/**
 * What to cut the holes out of. That is the wall as it was kept, unless someone resized it since, one of the holes it
 * had then changed or went, or an opening came that is only known as a hole in the mesh: then the wall as it is drawn.
 */
function uncut(kept: UncutWall | null, drawn: MeshData[], holes: readonly Hole[]): UncutWall {
  const bounds = boundsOf(drawn), now = new Map(holes.map((hole) => [hole.path, keyOf(hole)]));
  if (kept && (sameBounds(bounds, kept.bounds) || sameBounds(bounds, kept.cutBounds))
    && [...kept.baked].every(([path, key]) => now.get(path) === key)
    && holes.every(({ path, box }) => box !== null || kept.baked.has(path))) return kept;
  // A hole that takes nothing away is there already. One that cannot be read may be.
  const baked = holes.filter(({ box }) => box === null || drawn.every((mesh) => cutMesh(mesh, [box]) === mesh));
  const meshes = drawn.map((mesh) => ({ ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() }));
  return { meshes, bounds, cutBounds: bounds, baked: new Map(baked.map((hole) => [hole.path, keyOf(hole)])) };
}

/** Completes the 3D shapes after an edit, an undo or a redo that the re-mesh refused. */
export function completeRoomGeometry(get: Get, modelId: string, expressIds: readonly number[]): void {
  const state = get(), room = roomModel(state, modelId), session = state.collabSession;
  if (!room) return;
  for (const id of expressIds) drawRoomElement(get, modelId, id);
  if (!session) return;
  let walls = cutWalls.get(session);
  if (!walls) cutWalls.set(session, walls = new Map());
  const targets = new Set<number>();
  for (const path of walls.keys()) {
    const id = entityForPath(room.store, path);
    if (id !== null) targets.add(id);
  }
  for (const id of expressIds) {
    const type = room.bodies.typeOf(id), host = type && (isWall(type) || room.bodies.openingsOf(id).length > 0) ? id : hostOf(room, id);
    if (host !== undefined) targets.add(host);
  }
  for (const id of targets) cutWall(get, modelId, id, walls);
}
