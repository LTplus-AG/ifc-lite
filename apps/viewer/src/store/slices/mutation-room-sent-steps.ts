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
 * Kept are edits of a property, an attribute that is no reference, and a whole property set. New and deleted elements,
 * moves, renames, quantities and raw edits are not.
 */

import { PropertyValueType } from '@ifc-lite/data';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { attributeNamesForStore, referenceAttributeSlotsForStore, roomAttributeEntityType } from '@/lib/collab/schema-attribute-names.js';
import { overlap, placeOf, plainName, sentByUs, type EditPlace } from '@/lib/collab/sent-edits.js';
import { structuredValuesEqual } from '@/lib/collab/remote-structured-noop.js';
import { operationLike } from '@/lib/model-placement/operation-order.js';
import type { ViewerState } from '../index.js';
import { gapLike } from './mutation-history-gap.js';
import { fileLike } from './mutation-history-record.js';
import type { ModelEditTarget } from './mutation-modelling-records.js';
import { publishedEdit, rememberPublishedEdit } from './mutation-room-history.js';

type Side = 'before' | 'after';
type Member = ReturnType<MutablePropertyView['getForEntity']>[number]['properties'][number];
type Members = Map<string, unknown>;
type SetSnapshot = NonNullable<Mutation['setOverlay']>['before'];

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
}

interface Rebuild {
  old: MutablePropertyView;
  from: IfcDataStore;
  target: ModelEditTarget;
  idOf(id: number): number | null;
  session: ViewerState['collabSession'];
}

/** `next` stands for `mutation` in a stack from now on. */
export function standFor(next: Mutation | undefined, mutation: Mutation): void {
  if (!next) return;
  fileLike(next, mutation);
  gapLike(next, mutation);
  operationLike(next, mutation);
}

/** The properties of a set, or null when it is one that cannot be written as it stands. */
function membersIn(view: MutablePropertyView, id: number, set: string): Member[] | null {
  const sets = view.getForEntity(id).filter(({ name }) => name === set);
  return sets.some(({ predefined }) => predefined) ? null : sets.flatMap(({ properties }) => properties);
}

const valuesOf = (members: readonly Member[]): Members => new Map(members.map(({ name, value }) => [name, value]));

const sameMembers = (a: Members, b: Members): boolean => a.size === b.size
  && [...a].every(([name, value]) => b.has(name) && structuredValuesEqual(b.get(name), value));

/** The values of the rebuilt model, as the steps gone through so far leave them. */
class RoomValues {
  private readonly sets = new Map<string, Members | null>();
  readonly attributes = new Map<string, unknown>();
  constructor(private readonly view: MutablePropertyView) {}

  set(id: number, name: string): Members | null {
    const key = `${id}:${name}`;
    let members = this.sets.get(key);
    if (members === undefined) {
      const found = membersIn(this.view, id, name);
      this.sets.set(key, members = found && valuesOf(found));
    }
    return members;
  }
}

/** An edit without the notes on a file value: the rebuilt model has the edited value in that place. */
function onElement({ oldFromFile: _file, ...edit }: Mutation, entityId: number): Mutation {
  return { ...edit, entityId };
}

function propertyChange(mutation: Mutation, id: number, values: RoomValues): Change | null {
  const { type, psetName, propName, oldValue, newValue } = mutation;
  if (!psetName || !propName) return null;
  const members = values.set(id, psetName);
  // Undefined stands for a property that is not there.
  const sides = { before: type === 'CREATE_PROPERTY' ? undefined : oldValue, after: type === 'DELETE_PROPERTY' ? undefined : newValue };
  if (!members || (type !== 'CREATE_PROPERTY' && oldValue === undefined) || (type !== 'DELETE_PROPERTY' && newValue === undefined)) return null;
  return {
    holds: (side) => sides[side] === undefined ? !members.has(propName)
      : members.has(propName) && structuredValuesEqual(members.get(propName), sides[side]),
    put: (side) => { if (sides[side] === undefined) members.delete(propName); else members.set(propName, sides[side]); },
    step: () => onElement(mutation, id),
  };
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

/** What `view` would hold of a set with these properties. Tried on a draft that is thrown away. */
function snapshotWith(view: MutablePropertyView, id: number, set: string, members: readonly Member[]): SetSnapshot {
  return view.prepareAtomic((draft) => {
    const now = membersIn(draft, id, set), cleared = draft.deletePropertySet(id, set).setOverlay!;
    if (now && sameMembers(valuesOf(now), valuesOf(members))) return cleared.before;
    if (members.length === 0) return cleared.after;
    return draft.createPropertySet(id, set, members.map(({ name, value, type, dataType }) => ({ name, value, type, dataType }))).setOverlay!.after;
  }).result;
}

function setChange(mutation: Mutation, id: number, values: RoomValues, { old, target }: Rebuild): Change | null {
  const { psetName, setOverlay, entityId } = mutation;
  if (!psetName || !setOverlay || setOverlay.before.kind !== 'property' || mutation.setGlobalId || mutation.besidePredefined) return null;
  const read = (side: Side) => old.prepareAtomic((draft) => {
    draft.restoreSetOverlay(setOverlay[side]);
    return membersIn(draft, entityId, psetName);
  }).result;
  const now = values.set(id, psetName), before = read('before'), after = read('after');
  // The set is written anew from its properties, which would make a unit or a list that the file gives them their own.
  const plain = ({ unit, structure, type }: Member) => unit === undefined && structure === undefined && type !== PropertyValueType.List;
  if (!now || !before?.every(plain) || !after?.every(plain)) return null;
  const sides = { before, after };
  return {
    holds: (side) => sameMembers(now, valuesOf(sides[side])),
    put: (side) => { now.clear(); for (const [name, value] of valuesOf(sides[side])) now.set(name, value); },
    step: () => ({
      ...onElement(mutation, id),
      setOverlay: { before: snapshotWith(target.view, id, psetName, before), after: snapshotWith(target.view, id, psetName, after) },
    }),
  };
}

function changeOf(mutation: Mutation, id: number, values: RoomValues, prior: string | null | undefined, rebuild: Rebuild): Change | null {
  if (mutation.renamedPath || mutation.propertyRename || mutation.renameRemoval || mutation.rows) return null;
  switch (mutation.type) {
    case 'CREATE_PROPERTY': case 'UPDATE_PROPERTY': case 'DELETE_PROPERTY': return propertyChange(mutation, id, values);
    case 'CREATE_PROPERTY_SET': case 'DELETE_PROPERTY_SET': return setChange(mutation, id, values, rebuild);
    case 'UPDATE_ATTRIBUTE': return attributeChange(mutation, id, values, prior, rebuild);
    default: return null;
  }
}

/** The new step of a sent edit, or null when it can no longer be replayed. Moves `values` on past it. */
function stepOf(mutation: Mutation, side: Side, values: RoomValues, rebuild: Rebuild): Mutation | null {
  const { session } = rebuild, id = rebuild.idOf(mutation.entityId);
  const shared = session ? publishedEdit(mutation, session) : undefined;
  if (id === null || !session || !shared || shared.placement) return null;
  try {
    const change = changeOf(mutation, id, values, shared.attributePrior, rebuild);
    if (!change?.holds(side)) return null;
    const step = change.step();
    change.put(side === 'after' ? 'before' : 'after');
    rememberPublishedEdit(step, session, { forward: shared.forward, inverse: shared.inverse, attributePrior: shared.attributePrior });
    standFor(step, mutation);
    return step;
  } catch (error) {
    console.warn('[collab] the undo step of a shared edit could not be kept over a rebuild:', error);
    return null;
  }
}

/** Go through both stacks from their tops. Call it before the unsent edits are written into the rebuilt model. */
export function sentSteps(undo: readonly Mutation[], redo: readonly Mutation[], rebuild: Rebuild): SentSteps {
  const steps = new Map<string, Mutation>(), covered = new Set<string>();
  for (const [stack, side] of [[undo, 'after'], [redo, 'before']] as const) {
    const values = new RoomValues(rebuild.target.view);
    const above = new Map<number, Array<{ place: EditPlace; sent: boolean }>>();
    for (let index = stack.length - 1; index >= 0; index--) {
      const mutation = stack[index], sent = sentByUs(rebuild.old, mutation.id);
      const place = placeOf(mutation, rebuild.old, rebuild.from), own = above.get(mutation.entityId) ?? [];
      const under = (kind: boolean) => own.some((each) => each.sent === kind && overlap(each.place, place));
      if (!sent && under(true)) covered.add(mutation.id);
      // A redo of the unsent edit above comes first, and the rebuilt model does not have its value yet.
      const step = sent && !(side === 'before' && under(false)) ? stepOf(mutation, side, values, rebuild) : null;
      if (step) steps.set(mutation.id, step);
      own.push({ place, sent });
      above.set(mutation.entityId, own);
    }
  }
  return { steps, covered };
}
