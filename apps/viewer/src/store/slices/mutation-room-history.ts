/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo publish to the collab room exactly what the forward edit published (#10695).
 *
 * The store's own property and attribute actions mirror each edit into the room; commands that write through a
 * draft editor (modelling, roofs) publish on their own terms, or not at all. So history replay cannot mirror every
 * step it applies: it would republish writes a command never shared, and bypass a command's own rollback. Instead
 * the forward action records what it published, with the value types the room needs, and an undo or redo of that
 * mutation publishes its inverse in kind. A mutation with no record replays locally, as before. An attribute undo
 * needs the prior value the edit recorded; without one it replays locally and the user gets the room notice. A move
 * records its element and delta, since its mutation is the placement point's.
 */

import { PropertyValueType } from '@ifc-lite/data';
import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import { findPropertyInSets } from '@ifc-lite/query';
import type { LocalPlacement } from '@ifc-lite/collab';
import type { ViewerState } from '../index.js';
import { resolve as translate } from '@/i18n/registry';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { normalizedUnit, PROPERTY_TYPE_NAMES, toScalar } from '@/lib/collab/quantity-set-send.js';
import { roomSlotFor, roomStoreFor } from '@/lib/collab/room-model-target.js';
import { hasRoomPropertyApi, roomPropertyApi } from '@/lib/collab/room-property-api.js';
import type { RoomTreeEdgeMove } from '@/lib/collab/room-tree-moves.js';
import { noteOrigin } from '@/lib/collab/sent-edits.js';

interface ValueTypes { type: PropertyValueType; dataType?: string }
type Session = NonNullable<ViewerState['collabSession']>;
interface PublishedEdit {
  /** The session the edit went to: after leaving it (even to rejoin the same room), its undo is local only. A token,
   * so history never keeps a left session's document alive. */
  session: symbol;
  /** The value types the forward edit published, which a redo publishes again. */
  forward?: ValueTypes;
  /** The property's types before the edit, which an undo restores. Absent when it did not exist or was not loaded. */
  inverse?: ValueTypes;
  /** Room declarations that differ from the local rows a whole-set undo restores. */
  setBefore?: ReadonlyMap<string, ValueTypes>;
  /** The attribute's value before the edit, which an undo publishes: null when it was unset. Absent when the caller
   * did not know it. */
  attributePrior?: string | null;
  /** The element of a move or a turn, its IFC-frame delta (metres) and its turn about Z (radians), which an undo
   * publishes reversed and a redo again. `applied` tracks whether the room currently holds this delta so a failed
   * undo (or role flap) followed by redo never publishes the move twice. `places`: the element's placement in the room
   * before and after, which is all that a rebuilt model has of the move (#14874). */
  placement?: { entityId: number; delta: readonly [number, number, number]; yaw: number; applied?: boolean; places?: { before: LocalPlacement; after: LocalPlacement } };
}

const published = new WeakMap<Mutation, PublishedEdit>();
const movedEntities = new WeakMap<Mutation, number>();
const publishedMoves = new WeakMap<Mutation, { session: symbol; moves: readonly RoomTreeEdgeMove[] }>();
const unmirrored = new WeakSet<Mutation>();
const sessionTokens = new WeakMap<Session, symbol>();

/** Mark mutations whose forward commit stayed local (`mirror = false`), so undo/redo never leaks them to the room. */
export function markUnmirrored(mutations: readonly Mutation[]): void {
  for (const mutation of mutations) unmirrored.add(mutation);
}

export function isUnmirroredMutation(mutation: Mutation): boolean {
  return unmirrored.has(mutation);
}
function tokenOf(session: Session): symbol {
  let token = sessionTokens.get(session);
  if (!token) sessionTokens.set(session, token = Symbol('collab-session'));
  return token;
}

/** The live session `modelId`'s edits are mirrored to, or null when they stay local. */
export function mirroredSession(state: ViewerState, modelId: string): Session | null {
  return state.collabRoomId && state.collabSession && roomSlotFor(state, modelId) ? state.collabSession : null;
}

/** The effective property row before an edit, for the types its undo must restore. */
export function propertyBefore(view: MutablePropertyView, entityId: number, psetName: string, propName: string): ValueTypes | undefined {
  // Several sets can share a name; the property sits in whichever of them holds it.
  const row = findPropertyInSets(view.getForEntity(entityId), psetName, propName);
  return row && { type: row.type, dataType: row.dataType };
}

/** The types the room has for the value that `mutation` replaced, asked for before the edit is sent. `types` are those of
 * the view, which shows the type of the file where an earlier edit was sent without one (#14874). They stay when the room
 * has another value. */
export function sharedTypesBefore(state: ViewerState, session: Session, modelId: string, mutation: Mutation, types: ValueTypes | undefined): ValueTypes | undefined {
  const { entityId, psetName, propName, oldValue } = mutation, store = roomStoreFor(state, modelId);
  const path = store && pathForEntity(store, entityId);
  if (!types || !path || !psetName || !propName || !hasRoomPropertyApi()) return types;
  const there = roomPropertyApi().getPropertyValue(session.doc, path, psetName, propName);
  if (!there || there.value !== toScalar(oldValue)) return types;
  // Sent without a declared type, and an undo sends it that way again.
  return { type: types.type, dataType: there.type === PROPERTY_TYPE_NAMES[types.type] ? undefined : there.type };
}

/** A panel can publish IfcText while the file-backed view still shows IfcLabel (#14874).
 * Read the matching room members before replacing the set, while they still exist. */
export function sharedSetTypesBefore(
  state: ViewerState, modelId: string, view: MutablePropertyView, entityId: number, set: string,
): ReadonlyMap<string, ValueTypes> | undefined {
  const session = mirroredSession(state, modelId);
  if (!session?.doc || !hasRoomPropertyApi()) return undefined;
  const store = roomStoreFor(state, modelId), path = store && pathForEntity(store, entityId);
  if (!path) return undefined;
  const types = new Map<string, ValueTypes>();
  for (const { properties } of view.getForEntity(entityId, undefined, { asked: (name) => name === set })) {
    for (const { name, value, type, dataType, unit } of properties) {
      const held = roomPropertyApi().getPropertyValue(session.doc, path, set, name);
      if (!held || typeof held.type !== 'string' || held.value !== toScalar(value)) continue;
      if (normalizedUnit(held.unit) !== normalizedUnit(unit)) continue;
      const implicit = PROPERTY_TYPE_NAMES[type] ?? 'IfcLabel';
      if (held.type.toUpperCase() !== (dataType ?? implicit).toUpperCase()) {
        types.set(name, { type, dataType: held.type === implicit ? undefined : held.type });
      }
    }
  }
  return types.size ? types : undefined;
}

/** The element a recorded move moved, whose mutation is its placement point's: a peer edit of it must clear the move. */
export function movedEntityOf(mutation: Mutation): number | undefined {
  return movedEntities.get(mutation) ?? published.get(mutation)?.placement?.entityId;
}

/** Record that `mutation` was mirrored into `session`, so its undo and redo are too. */
export function rememberPublishedEdit(mutation: Mutation, session: Session, types: Omit<PublishedEdit, 'session'> = {}): void {
  published.set(mutation, { session: tokenOf(session), ...types });
}

export function publishedInSession(mutation: Mutation, session: Session): boolean {
  return publishedEdit(mutation, session) !== undefined;
}

/** What `session` was told of `mutation`; undefined when it did not get it. */
export function publishedEdit(mutation: Mutation, session: Session): Omit<PublishedEdit, 'session'> | undefined {
  const edit = published.get(mutation);
  return edit?.session === tokenOf(session) ? edit : undefined;
}

/** Remember the room tree edge moves that a forward action published into `session` (#14874). */
export function rememberTreeMoves(mutations: readonly Mutation[], session: Session, moves: readonly RoomTreeEdgeMove[]): void {
  if (moves.length === 0) return;
  const entry = { session: tokenOf(session), moves: [...moves] };
  for (const mutation of mutations) publishedMoves.set(mutation, entry);
}

/** Room tree edge moves recorded for `mutation` in `session`, if any. */
export function publishedTreeMoves(mutation: Mutation, session: Session): readonly RoomTreeEdgeMove[] | undefined {
  const entry = publishedMoves.get(mutation);
  return entry?.session === tokenOf(session) ? entry.moves : undefined;
}

/** Each commit shares one move array among its mutations. A batch can span
 * several commits, but a rebuilt step sees only the two ends of each path. */
export function batchTreeMoves(forward: readonly Mutation[], session: Session, previous: readonly RoomTreeEdgeMove[] = []): RoomTreeEdgeMove[] | null {
  const seen = new Set<readonly RoomTreeEdgeMove[]>();
  const byChild = new Map(previous.map(move => [move.child, move]));
  for (const mutation of forward) {
    const moves = publishedTreeMoves(mutation, session);
    if (!moves || seen.has(moves)) continue;
    seen.add(moves);
    for (const move of moves) {
      const prior = byChild.get(move.child);
      // A discontinuity may belong to a peer. Never bridge it on undo or redo.
      if (prior && prior.to !== move.from) return null;
      byChild.set(move.child, prior ? { ...move, from: prior.from } : move);
    }
  }
  return [...byChild.values()];
}

export const PLACEMENT_RECORD_TYPES: ReadonlySet<string> = new Set([
  'IFCLOCALPLACEMENT',
  'IFCAXIS2PLACEMENT2D',
  'IFCAXIS2PLACEMENT3D',
  'IFCCARTESIANPOINT',
  'IFCDIRECTION',
]);

/** Note a move the room took. Marks only the successful operation's own placement mutations
 * (positional updates and cloned placement records created by copy-on-write, never real elements
 * or earlier unsent operations that happened to share `batchId`). */
export function noteMove(
  state: ViewerState, modelId: string, mutation: Mutation | null | undefined, sent: boolean | void,
  operationMutationIds?: readonly string[],
): void {
  const view = state.getMutationView(modelId);
  if (!sent || !mutation || !view) return;
  const opIds = operationMutationIds ? new Set(operationMutationIds) : null;
  const batch = opIds ? undefined : state.mutationBatchTags.get(mutation.id);
  const mates = !opIds && batch === undefined ? [] : (state.undoStacks.get(modelId) ?? []).filter((entry) => {
    if (opIds ? !opIds.has(entry.id) : state.mutationBatchTags.get(entry.id) !== batch) return false;
    if (entry.type === 'UPDATE_POSITIONAL_ATTRIBUTE') return true;
    if (entry.type !== 'CREATE_ENTITY') return false;
    const createdType = (entry.attributeName ?? view.getNewEntity(entry.entityId)?.type ?? '').toUpperCase();
    return PLACEMENT_RECORD_TYPES.has(createdType);
  });
  noteOrigin(view, [mutation, ...mates].map(({ id }) => id), 'sent');
}

function mirrorPlacement(state: ViewerState, modelId: string, entityId: number, delta: [number, number, number], yaw: number): boolean | void {
  return yaw === 0 ? state.mirrorPlacementEdit(modelId, entityId, delta) : state.mirrorPlacementEdit(modelId, entityId, delta, yaw);
}

/** Null outside a room, and in a store without the collab actions. */
const placeInRoom = (state: Partial<ViewerState>, modelId: string, entityId: number): LocalPlacement | null =>
  state.readCollabPlacement?.(modelId, entityId) ?? null;

/** Mirror a move or a turn into the room and record it against its mutation, so its undo and redo reach the room's copy too. */
export function publishMove(
  state: ViewerState, modelId: string, mutation: Mutation | null | undefined,
  entityId: number, delta: readonly [number, number, number], yaw = 0, operationMutationIds?: readonly string[],
): void {
  const before = placeInRoom(state, modelId, entityId);
  const sent = mirrorPlacement(state, modelId, entityId, [delta[0], delta[1], delta[2]], yaw);
  noteMove(state, modelId, mutation, sent, operationMutationIds);
  const session = mirroredSession(state, modelId);
  if (!session || !mutation) return;
  // History holds the committed copy of an atomic edit's mutation, so the record goes on that one, found by id from
  // the stack's end, where a move just landed.
  const stack = state.undoStacks.get(modelId) ?? [];
  let committed = mutation;
  for (let index = stack.length - 1; index >= 0; index--) {
    if (stack[index].id === mutation.id) { committed = stack[index]; break; }
  }
  // Track history invalidation separately from publication: a failed mirror (`false`) must never send an inverse on undo.
  movedEntities.set(committed, entityId);
  if (sent === false) return;
  const after = placeInRoom(state, modelId, entityId);
  // A copy of the delta: the caller's array may be reused, as a drag's per-frame one is.
  rememberPublishedEdit(committed, session, { placement: {
    entityId, delta: [delta[0], delta[1], delta[2]], yaw, applied: true, ...(before && after && { places: structuredClone({ before, after }) }),
  } });
}

/** Send what an undo or redo step left, if it left anything; false when the room cannot be given the prior value. */
function publishStep(state: ViewerState, modelId: string, mutation: Mutation, edit: PublishedEdit, direction: 'undo' | 'redo'): boolean {
  const { entityId, psetName, propName, attributeName } = mutation;
  // A move's record sits on one mutation of its batch, whatever that mutation's own type.
  if (edit.placement) {
    const wantApplied = direction === 'redo';
    if (edit.placement.applied === wantApplied) return true;
    const sign = direction === 'undo' ? -1 : 1, [x, y, z] = edit.placement.delta;
    const ok = mirrorPlacement(state, modelId, edit.placement.entityId, [sign * x, sign * y, sign * z], sign * edit.placement.yaw) !== false;
    if (ok) edit.placement.applied = wantApplied;
    return ok;
  }
  if (mutation.type === 'UPDATE_ATTRIBUTE') {
    if (!attributeName) return true;
    if (direction === 'redo') {
      if (mutation.newValue !== undefined) state.mirrorAttributeEdit(modelId, entityId, attributeName, mutation.newValue === null ? '$' : String(mutation.newValue));
      return true;
    }
    // Undo restores the same positional value that the local history applied.
    // The canonical room key keeps a typed literal or a real/reference value intact.
    const displaced = mutation.displacedAttribute;
    if (displaced && 'index' in displaced) {
      return state.mirrorAttributeEdit(modelId, entityId, `bsi::ifc::prop::${attributeName}`, displaced.value) !== false;
    }
    // Otherwise an undefined prior was never recorded. An unset prior publishes the clear sentinel.
    if (edit.attributePrior === undefined) return false;
    // A literal '$' from the file is NOT the clear sentinel: publish `{ literal: '$' }` under the canonical room key so `roomAttributeEdit` keeps it as literal '$' rather than null (#14996, #14568).
    const isPropertyAttr = !attributeName.includes('::') || attributeName.startsWith('bsi::ifc::prop::');
    const literalFileDollar = mutation.oldFromFile === true && edit.attributePrior === '$' && isPropertyAttr;
    state.mirrorAttributeEdit(
      modelId,
      entityId,
      literalFileDollar && !attributeName.includes('::') ? `bsi::ifc::prop::${attributeName}` : attributeName,
      literalFileDollar ? { literal: '$' } : (edit.attributePrior ?? '$'),
    );
    return true;
  }
  if (mutation.setOverlay && psetName && propName && mutation.setOverlay.before.kind === 'property') {
    // A unit edit uses a whole-set mask locally. Publish only its member, never carried siblings.
    const property = state.getMutationView(modelId)?.getForEntity(entityId, undefined, { asked: name => name === psetName })
      .flatMap(set => set.properties).find(p => p.name === propName);
    if (!property) return state.mirrorPropertyDelete(modelId, entityId, psetName, propName) !== false;
    const types = direction === 'undo' ? edit.inverse : edit.forward;
    return state.mirrorPropertyEdit(modelId, entityId, psetName, propName, property.value,
      types?.type ?? property.type, types?.dataType ?? property.dataType) !== false;
  }
  if (mutation.type === 'CREATE_PROPERTY_SET' || mutation.type === 'DELETE_PROPERTY_SET') {
    if (psetName && direction === 'undo' && edit.setBefore) state.mirrorPropertySet(modelId, entityId, psetName, edit.setBefore);
    else if (psetName) state.mirrorPropertySet(modelId, entityId, psetName);
    return true;
  }
  if (!psetName || !propName) return true;
  if (direction === 'undo' ? mutation.type === 'CREATE_PROPERTY' : mutation.type === 'DELETE_PROPERTY') {
    state.mirrorPropertyDelete(modelId, entityId, psetName, propName);
    return true;
  }
  const value = direction === 'undo' ? mutation.oldValue : mutation.newValue;
  if (value === undefined) return true;
  const types = direction === 'undo' ? edit.inverse ?? edit.forward : edit.forward;
  state.mirrorPropertyEdit(modelId, entityId, psetName, propName, value, types?.type ?? PropertyValueType.String, types?.dataType);
  return true;
}

/**
 * Publish what an applied undo or redo step left, for a mutation the forward edit published to this same session.
 * Gated like the forward edit on the collab role. The local step has already happened, so a publication failure
 * (a value the room's type rejects) becomes a room notice, never an error thrown into the history replay.
 */
export function mirrorHistoryStep(get: () => ViewerState, set: (patch: Partial<ViewerState>) => void,
  modelId: string, mutation: Mutation, direction: 'undo' | 'redo'): void {
  const edit = published.get(mutation), state = get();
  if (!edit || !state.collabSession || edit.session !== tokenOf(state.collabSession) || !state.canCollabEdit()) return;
  let shared: boolean;
  try { shared = publishStep(state, modelId, mutation, edit, direction); }
  catch (error) {
    console.error(`[collab] ${direction} of #${mutation.entityId} was not published to the room`, error);
    shared = false;
  }
  if (!shared) set({ collabGeometryNotice: translate(direction === 'undo' ? 'notices.collab.undoNotShared' : 'notices.collab.redoNotShared') });
}
