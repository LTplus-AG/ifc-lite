/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The undo and redo steps of edits the room holds, for a model that was built again from it (#14874).
 *
 * The rebuilt model already shows such an edit, so it is not written again: only its step is made anew, on the element's
 * new number. The value before it is now one the model does not have, so the step names it in full.
 *
 * A step is kept only while the room still has what the edit left there. Going down the stack, each step has to meet the
 * value that the ones above it give back. When someone else changed the value or removed the element, it is not kept.
 * Kept are edits of properties, quantities and their sets with units and lists, renames, attributes, the slots that the
 * modelling tools write in a record, moves, and new and deleted elements. A set taken out by its record is not.
 */

import { PropertyValueType } from '@ifc-lite/data';
import type { MutablePropertyView, Mutation, NewEntity } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { LocalPlacement } from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import { referencedExpressIds, withStepReferences } from '@/lib/collab/entity-reference-wire.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore, roomAttributeEntityType } from '@/lib/collab/schema-attribute-names.js';
import { overlap, plainName, sentByUs, type EditPlace } from '@/lib/collab/sent-edits.js';
import { operationLike } from '@/lib/model-placement/operation-order.js';
import type { ViewerState } from '../index.js';
import { gapLike } from './mutation-history-gap.js';
import { fileLike } from './mutation-history-record.js';
import type { ModelEditTarget } from './mutation-modelling-records.js';
import { classIn, parentSlotOf } from './mutation-room-element-replay.js';
import { attributeIn, elementActions, elementChange, RoomElements } from './mutation-room-element-step.js';
import { publishedMetadataNames, rememberPublishedMetadata } from '@/sdk/adapters/store-adapter-metadata.js';
import { publishedEdit, rememberPublishedEdit, PLACEMENT_RECORD_TYPES } from './mutation-room-history.js';
import { targetOf } from './mutation-room-kept-steps.js';
import { MetadataSteps } from './mutation-room-metadata-steps.js';
import { roomMoveStep, samePlacement } from './mutation-room-move.js';
import { sameAttribute, slotChange, typeIn, writesSlot, type Change, type Side, type SlotOwner } from './mutation-room-slot-steps.js';
import { StepElements } from './mutation-room-waiting-steps.js';

export interface SentSteps {
  /** The new step of each old one that is kept, by the id of the old one. */
  steps: ReadonlyMap<string, Mutation>;
  /** Unsent edits whose step can no longer be offered: a sent one of the same value is replayed before them. */
  covered: ReadonlySet<string>;
  /** Records of a move, or of new and deleted elements, for which their one new step stands. */
  absorbed: ReadonlySet<string>;
  /** Steps that are gone because someone else changed the value. */
  changed: ReadonlySet<string>;
}

interface Rebuild {
  old: MutablePropertyView;
  from: IfcDataStore;
  target: ModelEditTarget;
  session: ViewerState['collabSession'];
  tags: ReadonlyMap<string, string>;
  /** Where the room has an element of the rebuilt model. */
  placeOf(id: number): LocalPlacement | null;
  /** The shapes of an element that was taken out here. */
  meshesOf(id: number): MeshData[] | undefined;
  /** A record added here that is not in the old model any more. */
  removedOf(id: number): NewEntity | undefined;
}

/** `next` stands for `mutation` in a stack from now on. */
export function standFor(next: Mutation | undefined, mutation: Mutation): void {
  if (!next) return;
  fileLike(next, mutation);
  gapLike(next, mutation);
  operationLike(next, mutation);
}

/** The values of the rebuilt model, as the steps gone through so far leave them. */
class RoomValues {
  readonly attributes = new Map<string, unknown>();
  readonly places = new Map<number, LocalPlacement>();
  readonly metadata: MetadataSteps;
  readonly elements: RoomElements;
  constructor({ old, from, target, session }: Rebuild) {
    this.metadata = new MetadataSteps(old, from, target);
    this.elements = new RoomElements(session);
  }
}

/** An edit without the notes on a file value: the rebuilt model has the edited value in that place. */
function onElement({ oldFromFile: _file, ...edit }: Mutation, entityId: number): Mutation {
  return { ...edit, entityId };
}

/** An attribute edit is text, and `$` clears it. An empty one is compared as if it were cleared. */
const attributeText = (value: unknown): string | null => value === null || value === '$' || value === '' ? null : String(value);

function attributeChange(mutation: Mutation, { id, read, absent }: SlotOwner, values: RoomValues, prior: string | null | undefined, { target }: Rebuild): Change | null {
  const { attributeName, newValue } = mutation;
  if (!attributeName || attributeName[0] === '@' || prior === undefined || newValue === undefined) return null;
  if (mutation.oldFromFile && prior === '$') return null; // The text `$` of the file, which is not the cleared value.
  const name = plainName(attributeName);
  const slot = attributeNamesForStore(target.dataStore, roomAttributeEntityType(target.dataStore, target.view, id)).indexOf(name);
  const entity = slot < 0 ? null : target.dataStore.getEntity(id);
  if (absent ? !read : !entity) return null;
  const key = `${id}:${name}`, sides = { before: attributeText(prior), after: attributeText(newValue) };
  if (!values.attributes.has(key)) values.attributes.set(key, entity ? (entity.attributes[slot] === '' ? null : entity.attributes[slot] ?? null) : read?.(name));
  return {
    holds: (side) => sameAttribute(values.attributes.get(key), sides[side]),
    put: (side, held = values.attributes) => { held.set(key, sides[side]); },
    step: () => ({ ...onElement(mutation, id), oldValue: prior ?? '$' }),
  };
}

/** One step for all records of a move, from where the room had the element to where the move left it. */
function moveStep(mutation: Mutation, side: Side, values: RoomValues, of: StepElements, { placeOf, session }: Rebuild): Mutation | 'changed' | null {
  const placement = session ? publishedEdit(mutation, session)?.placement : undefined, places = placement?.places;
  if (!session || !placement || !places) return null;
  const path = of.pathOf(placement.entityId), id = path && of.at(path), now = id ? values.places.get(id) ?? (of.waits ? places[side] : placeOf(id)) : null;
  if (!id || !now || !samePlacement(now, places[side])) return 'changed';
  values.places.set(id, places[side === 'after' ? 'before' : 'after']);
  const step = roomMoveStep(mutation, id);
  rememberPublishedEdit(step, session, { placement: { ...placement, entityId: id } });
  return step;
}

/** The new step of a sent edit, `changed` when someone else changed its value, or null when it cannot be replayed for
 * another reason. Moves `values` on past it. */
function stepOf(
  mutation: Mutation,
  side: Side,
  values: RoomValues,
  rebuild: Rebuild,
  priorTypes?: ReadonlyMap<string, { type: PropertyValueType; dataType?: string }>,
): Mutation | 'changed' | null {
  const { session } = rebuild, shared = session ? publishedEdit(mutation, session) : undefined;
  const names = session ? publishedMetadataNames(mutation, session) : undefined;
  if (!session || (!shared && !names)) return null;
  const { elements, attributes: held } = values, of = new StepElements(mutation, rebuild.from, rebuild.target.dataStore, elements);
  try {
    if (shared?.placement) {
      const move = moveStep(mutation, side, values, of, rebuild);
      if (move && move !== 'changed') of.note(move);
      return move;
    }
    const path = of.pathOf(mutation.entityId), id = path && of.at(path);
    if (!path || !id) return 'changed';
    const known = elements.attributes(path);
    const owner: SlotOwner = { id, absent: of.waits, read: known && ((name) => attributeIn(known, name)), at: (each) => of.at(each) };
    let step = of.unread(side, held), put: Change['put'] | undefined;
    if (step === 'changed') return step;
    if (!step && (mutation.type === 'UPDATE_ATTRIBUTE' || mutation.type === 'UPDATE_POSITIONAL_ATTRIBUTE')) {
      const change = !shared ? null : writesSlot(mutation, rebuild) ? slotChange(mutation, owner, held, { ...rebuild, session })
        : attributeChange(mutation, owner, values, shared.attributePrior, rebuild);
      if (!change || change === 'changed') return change;
      if (!change.holds(side)) return 'changed';
      step = change.step();
      change.put(side === 'after' ? 'before' : 'after');
      if (writesSlot(mutation, rebuild)) put = change.put;
    } else if (!step) {
      // What a panel sent went with the types it named, and an undo sends the earlier ones: see `publishStep`.
      const types = shared && !names ? { after: shared.forward, before: shared.inverse ?? shared.forward ?? { type: PropertyValueType.String } } : undefined;
      step = values.metadata.step(mutation, id, side, types, of.waits, priorTypes);
    }
    if (!step || step === 'changed') return step;
    if (mutation.type === 'UPDATE_ATTRIBUTE' || mutation.type === 'UPDATE_POSITIONAL_ATTRIBUTE') {
      const parentSlot = parentSlotOf(classIn(known));
      if (parentSlot && held.has(`${id}:${parentSlot}`)) elements.setRelationParent(path, held.get(`${id}:${parentSlot}`));
    }
    if (shared) rememberPublishedEdit(step, session, {
      forward: shared.forward, inverse: shared.inverse, setBefore: shared.setBefore, attributePrior: shared.attributePrior,
    });
    if (names) rememberPublishedMetadata(step, session, names);
    of.note(step, put);
    return step;
  } catch (error) {
    console.warn('[collab] the undo step of a shared edit could not be kept over a rebuild:', error);
    return null;
  }
}

function elementStep(action: readonly Mutation[], side: Side, { elements, attributes: held }: RoomValues,
  rebuild: Rebuild & { session: NonNullable<Rebuild['session']> }): Mutation | 'changed' | null {
  try { return elementChange(action, side, { ...rebuild, elements, held }); }
  catch (error) {
    console.warn('[collab] the undo step of new or deleted elements could not be kept over a rebuild:', error);
    return null;
  }
}

/** Records transitively referenced by non-placement created/deleted entities in a batch: those belong to the element step. */
function ownedByElements(group: readonly Mutation[], rebuild: Rebuild): Set<number> {
  const { old, from, removedOf } = rebuild;
  const placement = (type: string | undefined) => type !== undefined && PLACEMENT_RECORD_TYPES.has(type.toUpperCase());
  const roots = group.filter(({ type, entityId }) => (type === 'CREATE_ENTITY' || type === 'DELETE_ENTITY')
    && !placement(typeIn(rebuild, entityId))).map(({ entityId }) => entityId);
  const owned = new Set<number>(roots);
  if (roots.length === 0) return owned;
  const queue = [...roots];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const record = old.readNewEntity(id) ?? removedOf(id) ?? from.getEntity?.(id);
    if (!record) continue;
    const refSlots = referenceAttributeSlotsForStore(from, record.type), edited = old.getPositionalMutationsForEntity(id);
    for (let slot = 0; slot < Math.max(record.attributes.length, refSlots.length); slot++) {
      if (!refSlots[slot]) continue;
      const raw = edited?.has(slot) ? edited.get(slot) : record.attributes[slot];
      for (const refId of referencedExpressIds(withStepReferences(raw, true), true)) {
        if (!owned.has(refId)) { owned.add(refId); queue.push(refId); }
      }
    }
  }
  return owned;
}

/** The records that the moves of a stack wrote beside the one that is noted as the move. The rebuilt model has none of them. */
function recordsOfMoves(stack: readonly Mutation[], rebuild: Rebuild): Set<string> {
  const { old, session, tags } = rebuild;
  const noted = (mutation: Mutation) => session !== null && publishedEdit(mutation, session)?.placement !== undefined;
  const moves = new Set(stack.filter(noted).map(({ id }) => tags.get(id)));
  moves.delete(undefined);
  if (moves.size === 0) return new Set();
  const ownedByBatch = new Map<string, Set<number>>();
  for (const tag of moves) ownedByBatch.set(tag!, ownedByElements(stack.filter(({ id }) => tags.get(id) === tag), rebuild));
  const own = stack.filter((mutation) => moves.has(tags.get(mutation.id)) && !noted(mutation) && sentByUs(old, mutation.id));
  const placement = (type: string | undefined) => type !== undefined && PLACEMENT_RECORD_TYPES.has(type.toUpperCase());
  return new Set(own.filter(({ id, type, entityId }) => (type === 'CREATE_ENTITY' || type === 'UPDATE_POSITIONAL_ATTRIBUTE')
    && placement(typeIn(rebuild, entityId)) && !ownedByBatch.get(tags.get(id)!)?.has(entityId)).map(({ id }) => id));
}

/** Panel-written property types in effect on `(entityId, psetName)` immediately before a whole-set edit ran (#14874). */
function priorPanelTypes(
  stack: readonly Mutation[],
  undo: readonly Mutation[],
  index: number,
  side: Side,
  session: Rebuild['session'],
): ReadonlyMap<string, { type: PropertyValueType; dataType?: string }> | undefined {
  const target = stack[index];
  if (!session || !target.psetName || target.propName !== undefined
    || (target.type !== 'DELETE_PROPERTY_SET' && target.type !== 'CREATE_PROPERTY_SET')) return undefined;
  // Panel actions capture the room declarations before the set disappears. For edits
  // made through a draft, infer them from the earlier published member steps.
  const captured = publishedEdit(target, session)?.setBefore;
  if (captured) return captured;
  const earlier: Mutation[] = side === 'after'
    ? stack.slice(0, index).reverse()
    : [...stack.slice(index + 1), ...[...undo].reverse()];
  const seen = new Set<string>(), found = new Map<string, { type: PropertyValueType; dataType?: string }>();
  for (const prev of earlier) {
    if (prev.entityId !== target.entityId || prev.psetName !== target.psetName) continue;
    if (prev.propName === undefined) break;
    if (seen.has(prev.propName)) continue;
    seen.add(prev.propName);
    if (prev.type === 'CREATE_PROPERTY' || prev.type === 'UPDATE_PROPERTY') {
      const shared = publishedEdit(prev, session), names = publishedMetadataNames(prev, session);
      if (shared?.forward && !names) found.set(prev.propName, shared.forward);
    }
  }
  return found.size > 0 ? found : undefined;
}

/** Go through both stacks from their tops. Call it before the unsent edits are written into the rebuilt model. */
export function sentSteps(undo: readonly Mutation[], redo: readonly Mutation[], rebuild: Rebuild): SentSteps {
  const steps = new Map<string, Mutation>(), covered = new Set<string>(), absorbed = new Set<string>(), changed = new Set<string>();
  for (const [stack, side] of [[undo, 'after'], [redo, 'before']] as const) {
    const values = new RoomValues(rebuild), records = recordsOfMoves(stack, rebuild);
    const actions = elementActions(stack, rebuild.tags, rebuild, records);
    for (const id of records) absorbed.add(id);
    const above = new Map<number, Array<{ place: EditPlace; sent: boolean }>>();
    for (let index = stack.length - 1; index >= 0; index--) {
      const mutation = stack[index], sent = sentByUs(rebuild.old, mutation.id);
      if (records.has(mutation.id)) continue;
      const { entityId, place } = targetOf(mutation, rebuild.old, rebuild.from), own = above.get(entityId) ?? [];
      const under = (kind: boolean) => own.some((each) => each.sent === kind && overlap(each.place, place));
      if (!sent && under(true)) covered.add(mutation.id);
      // A redo of the unsent edit above comes first, and the rebuilt model does not have its value yet.
      const action = actions.get(mutation), { session } = rebuild;
      const step = action && session
        ? action[0] === mutation ? elementStep(action, side, values, { ...rebuild, session }) : null
        : sent && !(side === 'before' && under(false))
          ? stepOf(mutation, side, values, rebuild, priorPanelTypes(stack, undo, index, side, session))
          : null;
      if (action && step) for (const { id } of action) {
        if (step === 'changed') changed.add(id);
        else if (id !== mutation.id) absorbed.add(id);
      }
      if (step === 'changed') changed.add(mutation.id);
      else if (step) { standFor(step, mutation); steps.set(mutation.id, step); }
      own.push({ place, sent });
      above.set(entityId, own);
    }
  }
  return { steps, covered, absorbed, changed };
}
