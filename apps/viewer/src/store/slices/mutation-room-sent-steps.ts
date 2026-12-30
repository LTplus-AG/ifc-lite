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
 * Kept are edits of properties, quantities and their sets with units and lists, renames, attributes that are no
 * reference, and moves. New and deleted elements, a set taken out by its record, another class and raw edits are not.
 */

import { PropertyValueType } from '@ifc-lite/data';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { LocalPlacement } from '@ifc-lite/collab';
import { attributeNamesForStore, referenceAttributeSlotsForStore, roomAttributeEntityType } from '@/lib/collab/schema-attribute-names.js';
import { overlap, plainName, sentByUs, type EditPlace } from '@/lib/collab/sent-edits.js';
import { operationLike } from '@/lib/model-placement/operation-order.js';
import type { ViewerState } from '../index.js';
import { gapLike } from './mutation-history-gap.js';
import { fileLike } from './mutation-history-record.js';
import type { ModelEditTarget } from './mutation-modelling-records.js';
import { publishedMetadataNames, rememberPublishedMetadata } from '@/sdk/adapters/store-adapter-metadata.js';
import { publishedEdit, rememberPublishedEdit, PLACEMENT_RECORD_TYPES } from './mutation-room-history.js';
import { targetOf } from './mutation-room-kept-steps.js';
import { MetadataSteps } from './mutation-room-metadata-steps.js';
import { roomMoveStep, samePlacement } from './mutation-room-move.js';

type Side = 'before' | 'after';

/** One edit against the values of the rebuilt model. */
interface Change {
  /** Whether the model now has what the edit had on this side. */
  holds(side: Side): boolean;
  /** Go on as if the edit had this side in effect. */
  put(side: Side): void;
  step(): Mutation;
}

export interface SentSteps {
  /** The new step of each old one that is kept, by the id of the old one. */
  steps: ReadonlyMap<string, Mutation>;
  /** Unsent edits whose step can no longer be offered: a sent one of the same value is replayed before them. */
  covered: ReadonlySet<string>;
  /** Records of a move for which its one new step stands. */
  absorbed: ReadonlySet<string>;
  /** Steps that are gone because someone else changed the value. */
  changed: ReadonlySet<string>;
}

interface Rebuild {
  old: MutablePropertyView;
  from: IfcDataStore;
  target: ModelEditTarget;
  idOf(id: number): number | null;
  session: ViewerState['collabSession'];
  tags: ReadonlyMap<string, string>;
  /** Where the room has an element of the rebuilt model. */
  placeOf(id: number): LocalPlacement | null;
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
  constructor({ old, from, target }: Rebuild) {
    this.metadata = new MetadataSteps(old, from, target);
  }
}

/** An edit without the notes on a file value: the rebuilt model has the edited value in that place. */
function onElement({ oldFromFile: _file, ...edit }: Mutation, entityId: number): Mutation {
  return { ...edit, entityId };
}

/** An attribute edit is text, and `$` clears it. An empty one is compared as if it were cleared. */
const attributeText = (value: unknown): string | null => value === null || value === '$' || value === '' ? null : String(value);
const sameAttribute = (held: unknown, text: string | null): boolean => held === null || text === null ? held === text
  : typeof held === 'number' ? text.trim() !== '' && Number(text) === held : String(held) === text;

function attributeChange(mutation: Mutation, id: number, values: RoomValues, prior: string | null | undefined, { from, old, target }: Rebuild): Change | null {
  const { attributeName, entityId, newValue } = mutation;
  if (!attributeName || attributeName[0] === '@' || prior === undefined || newValue === undefined || mutation.displacedAttribute) return null;
  if (mutation.oldFromFile && prior === '$') return null; // The text `$` of the file, which is not the cleared value.
  const name = plainName(attributeName), oldType = roomAttributeEntityType(from, old, entityId);
  if (referenceAttributeSlotsForStore(from, oldType)[attributeNamesForStore(from, oldType).indexOf(name)]) return null;
  const slot = attributeNamesForStore(target.dataStore, roomAttributeEntityType(target.dataStore, target.view, id)).indexOf(name);
  const entity = slot < 0 ? null : target.dataStore.getEntity(id);
  if (!entity) return null;
  const key = `${id}:${name}`, sides = { before: attributeText(prior), after: attributeText(newValue) };
  if (!values.attributes.has(key)) values.attributes.set(key, entity.attributes[slot] === '' ? null : entity.attributes[slot] ?? null);
  return {
    holds: (side) => sameAttribute(values.attributes.get(key), sides[side]),
    put: (side) => { values.attributes.set(key, sides[side]); },
    step: () => ({ ...onElement(mutation, id), oldValue: prior ?? '$' }),
  };
}

/** One step for all records of a move, from where the room had the element to where the move left it. */
function moveStep(mutation: Mutation, side: Side, values: RoomValues, { idOf, placeOf, session }: Rebuild): Mutation | 'changed' | null {
  const placement = session ? publishedEdit(mutation, session)?.placement : undefined, places = placement?.places;
  if (!session || !placement || !places) return null;
  const id = idOf(placement.entityId), now = id === null ? null : values.places.get(id) ?? placeOf(id);
  if (id === null || !now || !samePlacement(now, places[side])) return 'changed';
  values.places.set(id, places[side === 'after' ? 'before' : 'after']);
  const step = roomMoveStep(mutation, id);
  rememberPublishedEdit(step, session, { placement: { ...placement, entityId: id } });
  return step;
}

/** The new step of a sent edit, `changed` when someone else changed its value, or null when it cannot be replayed for
 * another reason. Moves `values` on past it. */
function stepOf(mutation: Mutation, side: Side, values: RoomValues, rebuild: Rebuild): Mutation | 'changed' | null {
  const { session } = rebuild, shared = session ? publishedEdit(mutation, session) : undefined;
  const names = session ? publishedMetadataNames(mutation, session) : undefined;
  if (!session || (!shared && !names)) return null;
  try {
    if (shared?.placement) return moveStep(mutation, side, values, rebuild);
    const id = rebuild.idOf(mutation.entityId);
    if (id === null) return mutation.type === 'CREATE_ENTITY' || mutation.type === 'DELETE_ENTITY' ? null : 'changed';
    let step: Mutation | 'changed' | null;
    if (mutation.type === 'UPDATE_ATTRIBUTE') {
      const change = shared ? attributeChange(mutation, id, values, shared.attributePrior, rebuild) : null;
      step = change && (change.holds(side) ? change.step() : 'changed');
      if (step && step !== 'changed') change!.put(side === 'after' ? 'before' : 'after');
    } else {
      // What a panel sent went with the types it named, and an undo sends the earlier ones: see `publishStep`.
      const types = shared && !names ? { after: shared.forward, before: shared.inverse ?? shared.forward ?? { type: PropertyValueType.String } } : undefined;
      step = values.metadata.step(mutation, id, side, types);
    }
    if (!step || step === 'changed') return step;
    if (shared) rememberPublishedEdit(step, session, { forward: shared.forward, inverse: shared.inverse, attributePrior: shared.attributePrior });
    if (names) rememberPublishedMetadata(step, session, names);
    return step;
  } catch (error) {
    console.warn('[collab] the undo step of a shared edit could not be kept over a rebuild:', error);
    return null;
  }
}

/** The records that the moves of a stack wrote beside the one that is noted as the move. The rebuilt model has none of them. */
function recordsOfMoves(stack: readonly Mutation[], { old, from, session, tags }: Rebuild): Set<string> {
  const noted = (mutation: Mutation) => session !== null && publishedEdit(mutation, session)?.placement !== undefined;
  const moves = new Set(stack.filter(noted).map(({ id }) => tags.get(id)));
  moves.delete(undefined);
  const own = moves.size === 0 ? [] : stack.filter((mutation) => moves.has(tags.get(mutation.id)) && !noted(mutation) && sentByUs(old, mutation.id));
  const placement = (type: string | undefined) => type !== undefined && PLACEMENT_RECORD_TYPES.has(type.toUpperCase());
  // An undone record is not in the view any more. Its creation still names the class.
  const made = new Map(own.filter(({ type }) => type === 'CREATE_ENTITY').map(({ entityId, attributeName }) => [entityId, attributeName]));
  return new Set(own.filter(({ type, entityId }) => (type === 'CREATE_ENTITY' || type === 'UPDATE_POSITIONAL_ATTRIBUTE')
    && placement(made.get(entityId) ?? roomAttributeEntityType(from, old, entityId))).map(({ id }) => id));
}

/** Go through both stacks from their tops. Call it before the unsent edits are written into the rebuilt model. */
export function sentSteps(undo: readonly Mutation[], redo: readonly Mutation[], rebuild: Rebuild): SentSteps {
  const steps = new Map<string, Mutation>(), covered = new Set<string>(), absorbed = new Set<string>(), changed = new Set<string>();
  for (const [stack, side] of [[undo, 'after'], [redo, 'before']] as const) {
    const values = new RoomValues(rebuild), records = recordsOfMoves(stack, rebuild);
    for (const id of records) absorbed.add(id);
    const above = new Map<number, Array<{ place: EditPlace; sent: boolean }>>();
    for (let index = stack.length - 1; index >= 0; index--) {
      const mutation = stack[index], sent = sentByUs(rebuild.old, mutation.id);
      if (records.has(mutation.id)) continue;
      const { entityId, place } = targetOf(mutation, rebuild.old, rebuild.from), own = above.get(entityId) ?? [];
      const under = (kind: boolean) => own.some((each) => each.sent === kind && overlap(each.place, place));
      if (!sent && under(true)) covered.add(mutation.id);
      // A redo of the unsent edit above comes first, and the rebuilt model does not have its value yet.
      const step = sent && !(side === 'before' && under(false)) ? stepOf(mutation, side, values, rebuild) : null;
      if (step === 'changed') changed.add(mutation.id);
      else if (step) { standFor(step, mutation); steps.set(mutation.id, step); }
      own.push({ place, sent });
      above.set(entityId, own);
    }
  }
  return { steps, covered, absorbed, changed };
}
