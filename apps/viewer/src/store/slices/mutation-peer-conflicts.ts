/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';
import { overlap, plainName, type EditPlace } from '@/lib/collab/sent-edits.js';
import { replayedRecord } from './mutation-quantity-alone.js';
import { elementStepOf } from './mutation-room-element-replay.js';
import { movedEntityOf } from './mutation-room-history.js';

/** The slot in which a relationship lists its children. An element has one place in the tree, so it is in one list. */
const CHILD_LISTS: ReadonlyMap<string, string> = new Map([
  ['IFCRELCONTAINEDINSPATIALSTRUCTURE', '@4'],
  ['IFCRELAGGREGATES', '@5'],
  ['IFCRELNESTS', '@5'],
]);

const VALUE_EDITS: ReadonlySet<Mutation['type']> = new Set([
  'CREATE_PROPERTY', 'UPDATE_PROPERTY', 'DELETE_PROPERTY', 'CREATE_PROPERTY_SET', 'DELETE_PROPERTY_SET',
  'CREATE_QUANTITY', 'UPDATE_QUANTITY', 'DELETE_QUANTITY', 'DELETE_QUANTITY_SET', 'UPDATE_ATTRIBUTE',
]);

/**
 * The named value or set an edit writes and replays on its own; null for one that reaches further, as a rename does.
 * A rebuilt unit edit masks a set but writes only its named property. A quantity deletion can shed its snapshot in `peerChangedSet`.
 */
function ownPlace(mutation: Mutation): EditPlace | null {
  const { type, psetName: set, propName: name, attributeName } = mutation;
  if (type === 'SESSION_EDIT' && movedEntityOf(mutation) !== undefined) return { group: 'placement' };
  if (!VALUE_EDITS.has(type) || mutation.renamedPath || mutation.propertyRename || mutation.renameRemoval || mutation.rows) return null;
  if (type.includes('QUANTITY')) return { group: 'quantity', set, name: replayedRecord(mutation).setOverlay ? undefined : name };
  if (type !== 'UPDATE_ATTRIBUTE') return { group: 'property', set, name };
  return attributeName && attributeName[0] !== '@' ? { group: 'attribute', name: plainName(attributeName) } : null;
}

/**
 * The history a peer's edit of `entityId` ends. Stacks replay from their end.
 *
 * A batch goes as a whole, not only the records the peer touched, when half of it would break the model:
 * - a recorded move: its regenerated rooms or refits would revert and leave the element moved (#10810);
 * - one that adds or deletes records: undoing what is left of an add would take the placement and shape out from
 *   under the element the peer changed (#14700);
 * - one that writes a list of children: an element taken from one storey's list and put in another's would end up
 *   in both, or in neither (#15350).
 * Any other batch keeps the members the peer did not touch.
 *
 * Each list edit holds the full list, so a step fits only once every step above it was replayed. When one goes, the
 * steps beneath it that write the same list go too: they would bring back an element that has moved on since.
 * When the step that adds or deletes the relationship goes, so does everything beneath it on that relationship: it
 * would run on a record that is not there, and only the other half of the move would take effect. The one step that a
 * rebuilt model has for new or deleted elements counts for each record it names (#14874).
 *
 * With `place`, the peer changed that one value only. A step that writes another value of the element stays (#14874),
 * unless its other records on the element clash: half an action on one element is not taken back.
 */
export function historyEndedByPeer(
  stacks: ReadonlyArray<readonly Mutation[]>, tags: ReadonlyMap<string, string>, entityId: number,
  typeOf: (entityId: number) => string | undefined, place?: EditPlace,
): ReadonlySet<Mutation> {
  const ended = new Set<Mutation>();
  const onElement = (m: Mutation) => m.entityId === entityId || movedEntityOf(m) === entityId || [...elementStepOf(m)?.ids.values() ?? []].includes(entityId);
  if (!stacks.some((stack) => stack.some(onElement))) return ended;

  const listSlots = new Map<number, string | undefined>();
  const listSlotOf = (id: number) => {
    if (!listSlots.has(id)) listSlots.set(id, CHILD_LISTS.get(typeOf(id)?.toUpperCase() ?? ''));
    return listSlots.get(id);
  };
  // Named edits and positional edits replace the same complete list, including across history steps.
  const writesList = ({ type, attributeName, entityId }: Mutation) => {
    if (type === 'UPDATE_ATTRIBUTE') {
      return (attributeName === 'RelatedElements' && listSlotOf(entityId) === '@4')
        || (attributeName === 'RelatedObjects' && listSlotOf(entityId) === '@5');
    }
    return type === 'UPDATE_POSITIONAL_ATTRIBUTE'
      && (attributeName === '@4' || attributeName === '@5') && listSlotOf(entityId) === attributeName;
  };
  const addsOrDeletes = (m: Mutation) => m.type === 'CREATE_ENTITY' || m.type === 'DELETE_ENTITY';
  const relationsOf = (m: Mutation) => [...elementStepOf(m)?.relations ?? []];
  const whole = new Set<string>();
  for (const m of stacks.flat()) {
    const tag = tags.get(m.id);
    if (tag !== undefined && (addsOrDeletes(m) || elementStepOf(m) !== undefined || movedEntityOf(m) !== undefined || writesList(m))) whole.add(tag);
  }

  const clashes = (m: Mutation) => {
    if (!onElement(m)) return false;
    const own = place && (m.type === 'SESSION_EDIT' || movedEntityOf(m) === undefined) && !writesList(m) ? ownPlace(m) : null;
    return !own || !place || overlap(own, place);
  };
  const clashing = new Set(stacks.flat().filter(clashes).map((m) => tags.get(m.id) ?? m.id));
  const hit = (m: Mutation) => onElement(m) && clashing.has(tags.get(m.id) ?? m.id);

  const endedBatches = new Set<string>();
  // Ending a batch can end members above the one that caused it, whose lists reach further steps: repeat until settled.
  for (let before = -1; before !== ended.size;) {
    before = ended.size;
    for (const stack of stacks) {
      const lists = new Set<number>(), absent = new Set<number>();
      for (let i = stack.length - 1; i >= 0; i--) {
        const m = stack[i], tag = tags.get(m.id);
        const stale = absent.has(m.entityId) || (lists.has(m.entityId) && (addsOrDeletes(m) || writesList(m)))
          || relationsOf(m).some((id) => absent.has(id) || lists.has(id));
        if (!hit(m) && !stale && (tag === undefined || !endedBatches.has(tag))) continue;
        ended.add(m);
        if (tag !== undefined && whole.has(tag)) endedBatches.add(tag);
        for (const id of relationsOf(m)) absent.add(id);
        if (writesList(m)) lists.add(m.entityId);
        else if (addsOrDeletes(m) && listSlotOf(m.entityId) !== undefined) absent.add(m.entityId);
      }
    }
  }
  return ended;
}
