/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Canonical atomic Room graph writes over the native DCEL's candidates (#6232 D5). */
import { editOwnershipRefusal } from '@ifc-lite/export';
import { getSchemaRegistryForVersion, type IfcDataStore } from '@ifc-lite/parser';
import { recordSessionMutation, type StoreEditor } from '@ifc-lite/mutations';
import { addSpaceToStore, buildSpaceInStore } from './space.js';
import { GENERATED_SPACE_OBJECTTYPE } from './generate-spaces.js';
import type { AuthoringGuidOptions } from './anchor.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { resolveSplitTarget, type SlabSplitChain } from './edit/split-target.js';
import { getModelLengthUnitScale } from './edit/length-unit-scale.js';
import { writableLengthUnitScale } from './project-measure-scales.js';
import { effectiveStoreyId } from './edit/effective-storey.js';
import { emitClippedProfile } from './element-split-slab.js';
import { readSplitSource, withSplitProductAttributes } from './split-identity.js';
import { cloneElementMetadata } from './edit/metadata-clone.js';
import { attachSavedSpaceCommon, carrySpaceCommonProperties, savedSpaceCommonSets, setSpaceAreasInStore, type SpaceAreas } from './edit/space-areas.js';
import { rehomeSpaceContents } from './edit/space-contents.js';
import { moveSpaceBoundaries, type MergedArea } from './edit/space-boundaries.js';
import { moveSpaceMemberships, roomContents } from './edit/space-memberships.js';
import { joinSplitMemberships } from './edit/split-memberships.js';
import { deriveSplitGlobalId, globalIdTakenIn, keepsFirstPiece, type GlobalIdScope } from './edit/split-guid.js';
import { polygonPerimeter } from './base-quantities-measure.js';
import { polygonArea as polyArea, pointInPolygon as pointInPoly } from './polygon-2d.js';
import { roomAt, interiorPoint, roomOutline, type RoomBoundary, type RoomCandidate, type RoomLink } from './room-candidates.js';
import type { LayoutFace, Pt } from './room-layout-core.js';

export interface NewRoom {
  outline: Pt[];
  height: number;
  z: number;
  Name: string;
  PredefinedType?: string;
  ObjectType?: string;
  grossPerimeter?: number;
  netPerimeter?: number;
  grossArea: number;
  netArea: number;
  derived: boolean;
}
export type RoomChain = SlabSplitChain;
export type RoomRewrite = { ok: true; storeyId: number; chain: RoomChain } | { ok: false; reason: 'shape' | 'storey' };
export type RoomUpdate = { ok: true; outline: Pt[] } | { ok: false; reason: 'shape' | 'storey' | 'noRoom' };
export interface LayoutSync { created: number[]; deleted: number[]; remesh: number[] }

/** Source and overlay use the exact same supported extrusion predicate. */
export function roomChainInStore(store: IfcDataStore, editor: StoreEditor, id: number): RoomRewrite {
  const view = editor.getMutationView();
  const target = resolveSplitTarget(store, view, editor, id, getModelLengthUnitScale(store));
  if (!target.ok) return { ok: false, reason: target.code === 'storey' || target.code === 'container' ? 'storey' : 'shape' };
  if (target.kind !== 'slab' || target.chain.elementType !== 'IfcSpace') return { ok: false, reason: 'shape' };
  const storeyId = effectiveStoreyId(store, view, id);
  return storeyId === undefined ? { ok: false, reason: 'storey' } : { ok: true, storeyId, chain: target.chain };
}

/** Auto/pick/draw commit their supplied native outlines together as one operation. */
export function createRoomsInStore(store: IfcDataStore, editor: StoreEditor, storeyId: number, rooms: readonly NewRoom[], options: AuthoringGuidOptions = {}): number[] {
  if (rooms.length > 10000) throw new Error('Room batch exceeds 10000 rooms');
  return editor.runAtomic(draft => {
    const anchor = { ...resolveSpatialAnchor(store, storeyId, draft.getMutationView()), guidRandom: options.guidRandom };
    return rooms.map(room => addSpaceToStore(draft, anchor, {
      Profile: 'polygon', OuterCurve: room.outline, Position: [0, 0, room.z], Height: room.height, Name: room.Name,
      ...(room.PredefinedType !== undefined ? { PredefinedType: room.PredefinedType } : {}),
      ...(room.ObjectType ? { ObjectType: room.ObjectType } : room.derived ? { ObjectType: GENERATED_SPACE_OBJECTTYPE } : {}),
      grossFloorArea: room.grossArea, netFloorArea: room.netArea, grossPerimeter: room.grossPerimeter, netPerimeter: room.netPerimeter,
    }).spaceId);
  });
}

/** Preserve root identity, placement, metadata and links while replacing only its profile. */
export function rewriteRoomOutlineInStore(store: IfcDataStore, editor: StoreEditor, id: number, chain: RoomChain, outline: readonly Pt[], areas: SpaceAreas): void {
  const ownership = editOwnershipRefusal(store, editor.getMutationView(), [chain.extrudedSolidId], new Set([id]));
  if (ownership) throw new Error(ownership);
  // Refuse a length unit that cannot be read: the scale below falls back to metres for it.
  writableLengthUnitScale(store, 'rewriteRoomOutline');
  const origin = chain.placementOrigin;
  const emitted = emitClippedProfile(editor, outline, origin, chain.baseElevation - origin[2], getModelLengthUnitScale(store));
  editor.setPositionalAttribute(chain.extrudedSolidId, 0, `#${emitted.profile}`);
  editor.setPositionalAttribute(chain.extrudedSolidId, 1, `#${emitted.solidPosition}`);
  editor.setPositionalAttribute(chain.extrudedSolidId, 2, `#${emitted.direction}`);
  setSpaceAreasInStore(store, editor, id, areas, chain.thickness);
}

export function updateRoomOutlineInStore(store: IfcDataStore, editor: StoreEditor, id: number, boundary: RoomBoundary, roomsOn: (storeyId: number) => readonly RoomCandidate[]): RoomUpdate {
  return editor.runAtomic(draft => {
    const target = roomChainInStore(store, draft, id);
    if (!target.ok) return target;
    const room = roomAt(roomsOn(target.storeyId), interiorPoint(target.chain.footprint));
    if (!room) return { ok: false, reason: 'noRoom' };
    const outline = roomOutline(room, boundary);
    rewriteRoomOutlineInStore(store, draft, id, target.chain, outline, { ...room, grossPerimeter: polygonPerimeter(room.centre), netPerimeter: polygonPerimeter(room.inner) });
    return { ok: true, outline };
  });
}

function dropCollinear(ring: readonly Pt[]): Pt[] {
  const out = ring.filter((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length];
    const cross = (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]);
    return Math.abs(cross) > 1e-9 * Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]));
  });
  return out.length >= 3 ? out : [...ring];
}
const outlineOf = (face: LayoutFace, link: RoomLink) => dropCollinear(roomOutline(face, link.boundary));
const ringKey = (ring: readonly Pt[]) => ring.map(p => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join(';');
const areasOf = (face: LayoutFace) => ({ grossArea: polyArea(face.centre), netArea: polyArea(face.inner), grossPerimeter: polygonPerimeter(face.centre), netPerimeter: polygonPerimeter(face.inner) });
function faceHolding<F extends LayoutFace>(faces: readonly F[], p: Pt): F | null {
  let hit: F | null = null;
  for (const face of faces) if (pointInPoly(p[0], p[1], face.centre) && (!hit || polyArea(face.centre) < polyArea(hit.centre))) hit = face;
  return hit;
}

/** A room the edit touched, and the layout faces its area lies in now. */
interface TouchedRoom { link: RoomLink; faces: LayoutFace[] }
interface RoomPlan extends TouchedRoom { chain: RoomChain; storeyId: number; cut: LayoutFace[] }

/**
 * Every room the edit touched, those whose own face survives first. Its faces
 * are its own one (or, when that is gone, the one now holding its interior),
 * then each new face cut from it in layout order. A room no face holds any
 * more is left out, and so stays as it is.
 */
function touchedRooms(before: readonly RoomCandidate[], after: readonly LayoutFace[]): TouchedRoom[] {
  const pre = new Set(before.map(c => c.face)), post = new Map(after.map(f => [f.face, f]));
  const cuts = new Map<number, LayoutFace[]>();
  for (const face of after) {
    if (pre.has(face.face)) continue;
    const parent = faceHolding(before, interiorPoint(face.inner.length >= 3 ? face.inner : face.centre));
    if (!parent) continue;
    const siblings = cuts.get(parent.face);
    if (siblings) siblings.push(face); else cuts.set(parent.face, [face]);
  }
  const removed = before.filter(c => !post.has(c.face)).map(room => ({ room, home: faceHolding(after, room.interior) }));
  const grown = new Set(removed.map(({ home }) => home?.face));
  const surviving = before.flatMap(room => { const home = post.get(room.face); return home ? [{ room, home }] : []; });
  return [...surviving, ...removed].flatMap(({ room, home }) => {
    if (!room.room) return [];
    const faces = [...new Set([...(home ? [home] : []), ...(cuts.get(room.face) ?? [])])];
    const untouched = faces.length === 1 && faces[0].face === room.face && !grown.has(room.face) && ringKey(room.centre) === ringKey(faces[0].centre);
    return faces.length === 0 || untouched ? [] : [{ link: room.room, faces }];
  });
}

/**
 * Which room keeps which face. Larger rooms choose first, and each keeps its
 * largest face still free, so a split keeps the largest piece and a merge the
 * larger room. The faces nobody kept become new rooms (`cut`), each from the
 * largest room it lies in. A room left without a face was merged away.
 */
function planRooms(store: IfcDataStore, editor: StoreEditor, touched: readonly TouchedRoom[]): { keepers: Map<number, RoomPlan>; merged: RoomPlan[] } {
  const plans = touched.map((room): RoomPlan => {
    const target = roomChainInStore(store, editor, room.link.expressId);
    if (!target.ok) throw new Error(`Room layout refuses unsupported ${target.reason} for #${room.link.expressId}`);
    return { ...room, chain: target.chain, storeyId: target.storeyId, cut: [] };
  }).sort((x, y) => polyArea(y.chain.footprint) - polyArea(x.chain.footprint));
  const keepers = new Map<number, RoomPlan>(), merged: RoomPlan[] = [];
  for (const plan of plans) {
    const area = (face: LayoutFace) => polyArea(outlineOf(face, plan.link));
    let kept: LayoutFace | null = null;
    for (const face of plan.faces) {
      if (!keepers.has(face.face) && (!kept || !keepsFirstPiece(area(kept), area(face)))) kept = face;
    }
    if (kept) keepers.set(kept.face, plan); else merged.push(plan);
  }
  const assigned = new Set(keepers.keys());
  for (const plan of plans) for (const face of plan.faces) {
    if (assigned.has(face.face)) continue;
    assigned.add(face.face);
    plan.cut.push(face);
  }
  return { keepers, merged };
}

/** The area that each merged room is part of now, with every room of the layout that became part of it. */
function mergedAreas(before: readonly RoomCandidate[], after: readonly LayoutFace[], keepers: ReadonlyMap<number, RoomPlan>, merged: readonly RoomPlan[]): Map<number, MergedArea> {
  const stayed = new Set(after.map(({ face }) => face)), areas = new Map<number, MergedArea>();
  for (const { faces: [home] } of merged) if (!areas.has(home.face)) {
    const { link, storeyId } = keepers.get(home.face)!;
    const parts = before.filter(room => (stayed.has(room.face) ? room.face === home.face : faceHolding(after, room.interior) === home));
    areas.set(home.face, { storeyId, into: link.expressId, before: parts.map(({ centre }) => centre), after: home.centre });
  }
  return new Map(merged.map(({ link, faces: [home] }) => [link.expressId, areas.get(home.face)!]));
}

/** Redraw a room as `kept` and give each of its cut faces a room of its own, still without the room's metadata. */
function splitRoomInStore(store: IfcDataStore, draft: StoreEditor, plan: RoomPlan, kept: LayoutFace, globalIdScopes: readonly GlobalIdScope[], options: AuthoringGuidOptions): number[] {
  const { link, chain, cut } = plan, view = draft.getMutationView();
  const source = readSplitSource(store, draft, link.expressId);
  if (!source) throw new Error('Room layout refuses unreadable source attributes');
  const attrs = source.attributes, classification = attrs[9];
  if (classification != null && typeof classification !== 'string') throw new Error('Room layout refuses invalid classification');
  const schema = store.schemaVersion;
  const registry = getSchemaRegistryForVersion(schema === 'IFC2X3' || schema === 'IFC4X3' ? schema : 'IFC4');
  if (classification == null && !registry.entities.IfcSpace.allAttributes![9].optional) throw new Error('Room layout requires source classification');
  const anchor = { ...resolveSpatialAnchor(store, plan.storeyId, view), guidRandom: options.guidRandom };
  const savedCommon = savedSpaceCommonSets(store, draft, link.expressId, classification === '.EXTERNAL.');
  const added = cut.map(face => withSplitProductAttributes(draft, source, patched => buildSpaceInStore(patched, anchor, {
    Profile: 'polygon', Position: [0, 0, chain.baseElevation], OuterCurve: outlineOf(face, link), Height: chain.thickness,
    ...source.identity,
    ...(typeof classification === 'string' ? { PredefinedType: classification.replace(/^\.|\.$/g, '') } : {}),
    // Read the ids in use again for each piece: they include the piece before it.
    GlobalId: deriveSplitGlobalId(typeof attrs[0] === 'string' ? attrs[0] : String(link.expressId), globalIdTakenIn([{ dataStore: store, view }, ...globalIdScopes])),
  }, { omitCommonPset: savedCommon.length > 0 }).spaceId));
  attachSavedSpaceCommon(draft, anchor.ownerHistoryId, added, savedCommon, options.guidRandom);
  rewriteRoomOutlineInStore(store, draft, link.expressId, chain, outlineOf(kept, link), areasOf(kept));
  return added;
}

/** Give the rooms cut from `plan` its metadata, except the areas, which are their own. */
function carryRoomMetadata(store: IfcDataStore, draft: StoreEditor, { link, chain, cut }: RoomPlan, added: readonly number[], options: AuthoringGuidOptions): void {
  const external = readSplitSource(store, draft, link.expressId)?.attributes[9] === '.EXTERNAL.';
  const hasSavedCommon = savedSpaceCommonSets(store, draft, link.expressId, external).length > 0;
  cloneElementMetadata(store, draft.getMutationView(), draft, link.expressId, [...added], options.guidRandom);
  carrySpaceCommonProperties(store, draft, link.expressId, added, external, hasSavedCommon, options.guidRandom);
  added.forEach((id, i) => setSpaceAreasInStore(store, draft, id, areasOf(cut[i]), chain.thickness, true));
}

/** Native layout edit keeps the larger split/merged room identity and its metadata; every other piece of a split room becomes a room (#14642). */
export function syncRoomLayoutInStore(store: IfcDataStore, editor: StoreEditor, before: readonly RoomCandidate[], after: readonly LayoutFace[], globalIdScopes: readonly GlobalIdScope[] = [], editedStoreyId?: number, options: AuthoringGuidOptions = {}): LayoutSync {
  return editor.runAtomic(draft => {
    const out: LayoutSync = { created: [], deleted: [], remesh: [] }, view = draft.getMutationView();
    const seen = new Set(view.getMutations().map(mutation => mutation.id));
    const { keepers, merged } = planRooms(store, draft, touchedRooms(before, after));
    const splits: { plan: RoomPlan; added: number[] }[] = [];
    for (const face of after) {
      const plan = keepers.get(face.face);
      if (!plan?.cut.length) continue;
      const added = splitRoomInStore(store, draft, plan, face, globalIdScopes, options);
      // Before the merges: what the room takes over from a merged one is not for its pieces.
      joinSplitMemberships(store, draft, plan.link.expressId, added, options);
      splits.push({ plan, added });
      out.created.push(...added); out.remesh.push(plan.link.expressId, ...added);
    }
    for (const face of after) {
      const plan = keepers.get(face.face);
      if (!plan || plan.cut.length) continue;
      rewriteRoomOutlineInStore(store, draft, plan.link.expressId, plan.chain, outlineOf(face, plan.link), areasOf(face));
      out.remesh.push(plan.link.expressId);
    }
    // A room without a face was merged into the room that keeps its first one.
    const into = new Map(merged.map(({ link, faces }) => [link.expressId, keepers.get(faces[0].face)!.link.expressId]));
    const contents = roomContents(store, draft, new Set(into.values()));
    rehomeSpaceContents(store, draft, into);
    moveSpaceMemberships(store, draft, into, contents);
    moveSpaceBoundaries(store, draft, mergedAreas(before, after, keepers, merged));
    for (const { link } of merged) {
      if (!draft.removeEntity(link.expressId)) throw new Error('Room layout could not remove merged room');
      out.deleted.push(link.expressId);
    }
    // After the merges: a new room must not join a parent this edit removes, or it leaves the file without one (#14636).
    for (const { plan, added } of splits) carryRoomMetadata(store, draft, plan, added, options);
    // Native callers pass the storey after a changed layout operation.
    if (editedStoreyId !== undefined && !view.getMutations().some(mutation => !seen.has(mutation.id))) {
      recordSessionMutation(view, editedStoreyId, 'room-layout');
    }
    return out;
  });
}
