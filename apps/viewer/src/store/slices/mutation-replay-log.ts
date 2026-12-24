/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The record that an undo or redo leaves in the edit view of a rebuilt shared model (#14874).
 *
 * An undo writes without a record, as the edit's own record already names the element. A step that came over a rebuild
 * has no such record in the new view: its edit is part of the model. Whoever goes by the records, as the STEP export
 * and the IDS check do, would then still see the value from before the undo. So the undo gets a record of its own.
 *
 * It is a record of a replay, not an edit: it is noted as 'again', so it is not sent, not carried over the next
 * rebuild, not listed as a change and no undo step. The step itself is all of that.
 */

import { replayQuantityMutation, type IfcAttributeValue, type Mutation, type MutablePropertyView } from '@ifc-lite/mutations';
import { referencedExpressIds } from '@/lib/collab/entity-reference-wire.js';
import { noteOrigin, wasSent } from '@/lib/collab/sent-edits.js';
import type { Direction } from './mutation-history-gone.js';

type Snapshot = NonNullable<Mutation['setOverlay']>['before'];

/** Steps the edit view of their model has no record of. */
const unrecorded = new WeakSet<Mutation>();
export const noteUnrecorded = (step: Mutation): void => { unrecorded.add(step); };

/** Whether one of `steps`, which are in effect, is an edit the room does not hold and the view has no record of. */
export const holdsUnsentStep = (view: MutablePropertyView, steps: readonly Mutation[]): boolean =>
  steps.some((step) => unrecorded.has(step) && !wasSent(view, step.id));

/** Write set `snapshot.setName` as `from` has it on `snapshot.entityId` to `entityId` of `to`. Gives the last record. */
export function writeSetAgain(from: MutablePropertyView, { kind, entityId: source, setName }: Pick<Snapshot, 'kind' | 'entityId' | 'setName'>,
  to: MutablePropertyView, entityId: number): Mutation {
  if (kind === 'property') {
    const sets = from.getForEntity(source).filter(({ name }) => name === setName), gone = to.deletePropertySet(entityId, setName);
    return sets.length > 0 ? to.createPropertySet(entityId, setName, sets.flatMap(({ properties }) => properties)) : gone;
  }
  const sets = from.getQuantitiesForEntity(source).filter(({ name }) => name === setName);
  const rows = sets.flatMap(({ quantities }) => quantities.map(({ name, value, type, unit, explicitUnit, explicitUnitUnresolved }) => {
    // The bare number would pass for one in the unit of the file.
    if (explicitUnitUnresolved) throw new Error(`"${setName}.${name}" has a unit that is not known`);
    return { name, value, quantityType: type, unit: unit ?? explicitUnit };
  }));
  const gone = to.deleteQuantitySet(entityId, setName);
  return sets.length > 0 ? to.createQuantitySet(entityId, setName, rows) : gone;
}

function writeRecorded(view: MutablePropertyView, step: Mutation, direction: Direction): void {
  const { type, entityId, psetName: set, propName: name, attributeName } = step, undo = direction === 'undo';
  if (step.setOverlay) {
    const snapshot = undo ? step.setOverlay.before : step.setOverlay.after;
    view.restoreSetOverlay(snapshot);
    writeSetAgain(view, snapshot, view, entityId);
    return;
  }
  const value = undo ? step.oldValue : step.newValue, gone = type.startsWith(undo ? 'CREATE_' : 'DELETE_');
  if (type.endsWith('_PROPERTY') && set && name) {
    const removed = type === 'DELETE_PROPERTY';
    if (gone) view.deleteProperty(entityId, set, name);
    else if (value !== undefined) {
      view.setProperty(entityId, set, name, value, step.valueType, removed ? step.unit : undefined, false, undo && !removed ? step.oldDataType : step.dataType);
    }
  } else if (type.endsWith('_QUANTITY') && set && name) {
    if (gone) view.deleteQuantity(entityId, set, name);
    else replayQuantityMutation(view, step, direction);
  } else if (type === 'UPDATE_ATTRIBUTE' && attributeName) {
    if (value !== undefined && value !== null) view.setAttribute(entityId, attributeName, String(value));
  } else if (type === 'UPDATE_POSITIONAL_ATTRIBUTE' && attributeName) {
    // The export takes a record's references for numbers of the file, which these are not.
    if (referencedExpressIds([step.oldValue, step.newValue], true).size > 0) return;
    view.setPositionalAttribute(entityId, Number(attributeName.slice(1)), (value ?? null) as IfcAttributeValue);
  } else if (type === 'UPDATE_ENTITY_TYPE' && value) {
    view.setEntityType(entityId, String(value));
  }
}

/** Before an undo or redo of `step`, which then writes the same without a record: leave one if the view has none. */
export function recordReplay(view: MutablePropertyView, step: Mutation, direction: Direction): void {
  if (!unrecorded.has(step)) return;
  const from = view.getMutationCount();
  try { writeRecorded(view, step, direction); }
  finally { noteOrigin(view, view.getMutations(from).map(({ id }) => id), 'again'); }
}
