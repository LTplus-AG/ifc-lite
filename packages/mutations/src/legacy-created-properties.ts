/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Repair two V1 writer omissions on the detached DTO, before indexing or publishing (#15349). */
import type { Property, PropertySet } from '@ifc-lite/data';
import { overlayRowKey, overlayRowPrefix } from './overlay-row-key.js';
import type { OverlaySnapshotV1, PropertySnapshotRow } from './overlay-snapshot-types.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { propertyKey, type Mutation, type PropertyMutation, type SetOverlaySnapshot } from './types.js';

function matches(prop: Property, row: PropertyMutation, mode: 'recoverRow' | 'restoreUnits' = 'recoverRow'): boolean {
  const origin = row.renamedFrom?.property;
  return row.operation === 'SET' && row.renameDestination === true && origin !== undefined
    // A copied row is keyed by its local name. Recovering a missing row still needs the original name.
    && (mode === 'restoreUnits' || prop.name === origin.name)
    && prop.type === row.valueType && prop.type === origin.type && prop.unit === row.unit && prop.unit === origin.unit
    && sameOverlayValue(prop.value, row.value) && sameOverlayValue(prop.value, origin.value);
}

// The old set reader stripped the pair from plain copied members, but kept it on the origin.
// Never overwrite either field or infer a scale from a unit symbol.
function restoreUnits(prop: Property, row: PropertyMutation): boolean {
  const origin = row.renamedFrom?.property;
  if (origin?.unitSiScale === undefined || prop.unitSiScale !== undefined || prop.unitSiOffset !== undefined
    || !matches(prop, row, 'restoreUnits')) return false;
  prop.unitSiScale = origin.unitSiScale;
  if (origin.unitSiOffset !== undefined) prop.unitSiOffset = origin.unitSiOffset;
  return true;
}

// A member added in the session has no file origin. Only an exact plain
// property can be explained by such a row. A move may change the local name.
function destinationMatches(prop: Property, row: PropertyMutation): boolean {
  const { value, valueType, unit, dataType, renamedFrom } = row;
  if (row.operation !== 'SET' || row.renameDestination !== true || prop.type !== valueType
    || !sameOverlayValue(prop.value, value) || (unit !== undefined && prop.unit !== unit)) return false;
  if (renamedFrom) return sameOverlayValue(prop, { ...renamedFrom.property, name: prop.name });
  return sameOverlayValue(prop, {
    name: prop.name, type: valueType, value,
    ...(unit !== undefined && { unit }), ...(dataType !== undefined && { dataType }),
  });
}

// A member move writes its destination immediately before removing the source.
// A reset could mark the write undone, but recordsInEffect still replays the pair.
function pairedMove(edit: Mutation, removal?: Mutation): boolean {
  const path = edit.renamedPath, row = edit.rows?.after;
  return edit.type === 'CREATE_PROPERTY' && edit.rows?.before === null && !!row && !!path?.operation
    && edit.propertyRename === true && edit.propName !== undefined && path.from?.propName !== undefined
    && path.to?.psetName === edit.psetName && path.to?.propName === edit.propName
    && removal?.type === 'DELETE_PROPERTY' && !removal.undone && removal.entityId === edit.entityId
    && path.from.psetName === removal.psetName && path.from.propName === removal.propName
    && sameOverlayValue(path, removal.renamedPath) && row.operation === 'SET' && row.renameDestination === true
    && row.valueType === edit.valueType && row.unit === edit.unit && row.dataType === edit.dataType
    && sameOverlayValue(row.value, edit.newValue) && sameOverlayValue(row.value, removal.oldValue);
}

// An edit of a renamed member retains the effective file metadata in rows.after.
// A later addition has no origin, so its plain write must explain the entire saved property.
function editedRow(prop: Property, edit: Mutation, initial?: PropertyMutation): PropertyMutation | undefined {
  if ((edit.type !== 'CREATE_PROPERTY' && edit.type !== 'UPDATE_PROPERTY') || edit.renamedPath
    || edit.newValue === undefined || prop.type !== edit.valueType || !sameOverlayValue(prop.value, edit.newValue)) return;
  const { newValue: value, valueType, unit, dataType } = edit;
  if (!initial && !edit.rows && !edit.propertyRename && !edit.unitFromFile) {
    const fields = { value, ...(unit !== undefined && { unit }), ...(dataType !== undefined && { dataType }) };
    if (sameOverlayValue(prop, { name: prop.name, type: valueType, ...fields })) {
      return { operation: 'SET', valueType, ...fields };
    }
    return;
  }
  const row = edit.rows?.after, origin = row?.renamedFrom, source = initial?.renamedFrom;
  if (!initial || !row || !destinationMatches(prop, row)
    || (source === undefined) !== (origin === undefined)
    || origin?.psetName !== source?.psetName || origin?.sourceId !== source?.sourceId
    || origin?.property.name !== source?.property.name || row.dataType !== dataType
    || (edit.unitFromFile ? prop.unit !== unit || row.unit !== undefined : row.unit !== unit)) return;
  return row;
}

function alignScope(
  sets: Array<[number, PropertySet]>, properties: PropertySnapshotRow[], journal: Mutation[],
): void {
  const live = new Map(properties.map(([id, set, name, row]) => [overlayRowKey(id, set, name), row]));
  const created = new Map(sets.map(([id, set]) => [overlayRowKey(id, set.name, set.globalId), set]));
  const copies = new Map<string, PropertyMutation>();

  function repairCopy(side: SetOverlaySnapshot | undefined): void {
    if (side?.kind !== 'property' || !side.ownRows || !side.created || 'renamedFrom' in side.created) return;
    const { entityId, setName, created: set } = side;
    if (!set.globalId || set.name !== setName) return;
    const entries = new Map(side.entries);
    if (entries.size !== side.entries.length) return;
    const current = created.get(overlayRowKey(entityId, setName, set.globalId));
    for (const prop of set.properties) {
      const row = entries.get(propertyKey(entityId, setName, prop.name));
      if (row && restoreUnits(prop, row) && current) copies.set(overlayRowKey(entityId, setName, prop.name), row);
    }
  }

  // A replacement or deletion ends the lifetime of that rename. Keep the latest
  // active write per member, including deletions, without rescanning the journal.
  const renames = new Map<string, { index: number; edits: Map<string, Mutation>; moves: Map<string, Mutation> }>();
  for (const [i, edit] of journal.entries()) {
    const overlay = edit.setOverlay;
    if (overlay) {
      repairCopy(overlay.before);
      repairCopy(overlay.after);
      repairCopy(overlay.recorded?.before);
      repairCopy(overlay.recorded?.after);
    }
    if (edit.psetName === undefined) continue;
    const key = overlayRowPrefix(edit.entityId, edit.psetName);
    const group = renames.get(key);
    if (group && edit.propName !== undefined && pairedMove(edit, journal[i + 1])) {
      group.moves.set(edit.propName, edit);
      group.edits.delete(edit.propName);
      continue;
    }
    if (edit.undone) {
      // The same reset also marked a following edit undone. Keep it as
      // evidence only if its before row is exactly the paired destination.
      if (group && edit.type === 'UPDATE_PROPERTY' && edit.propName !== undefined) {
        const move = group.moves.get(edit.propName);
        if (move?.undone && !group.edits.has(edit.propName)
          && sameOverlayValue(edit.rows?.before, move.rows?.after) && sameOverlayValue(edit.oldValue, move.newValue)) {
          group.edits.set(edit.propName, edit);
        }
      }
      continue;
    }
    if (edit.type === 'CREATE_PROPERTY_SET' && edit.renamedPath) {
      renames.set(key, { index: i, edits: new Map(), moves: new Map() });
    } else if (edit.type === 'DELETE_PROPERTY_SET' || edit.type === 'CREATE_PROPERTY_SET') {
      renames.delete(key);
    } else if (edit.propName !== undefined && (edit.type === 'CREATE_PROPERTY' || edit.type === 'UPDATE_PROPERTY' || edit.type === 'DELETE_PROPERTY')) {
      group?.edits.set(edit.propName, edit);
    }
  }

  for (const { index: i, edits, moves } of renames.values()) {
    const edit = journal[i];
    // removePropertyMutation used to forget the row alone. The saved set and the
    // forward journal still showed the member. Recover exactly the row they agree on.
    const side = edit.setOverlay?.after, path = edit.renamedPath, prior = journal[i - 1];
    if (!path?.operation || path.to?.propName !== undefined
      || prior?.type !== 'DELETE_PROPERTY_SET' || prior.undone || prior.entityId !== edit.entityId
      || !sameOverlayValue(prior.renamedPath, path) || path.from?.psetName !== prior.psetName
      || side?.kind !== 'property' || !side.ownRows || !side.created || side.entityId !== edit.entityId
      || side.setName !== edit.psetName || side.setName !== path.to?.psetName) continue;
    const { entityId, setName } = side;
    const original = side.created;
    if (!original.globalId || original.name !== setName || !('renamedFrom' in original) || typeof original.renamedFrom !== 'string') continue;
    const set = created.get(overlayRowKey(entityId, setName, original.globalId));
    if (!set?.globalId || !('renamedFrom' in set) || set.renamedFrom !== original.renamedFrom) continue;
    // A sibling may have changed since the rename. Require exact evidence for the missing member alone.
    const members = new Map(original.properties.map(prop => [prop.name, prop]));
    const entries = new Map(side.entries);
    if (entries.size !== side.entries.length || members.size !== original.properties.length) continue;
    for (const prop of set.properties) {
      const key = overlayRowKey(entityId, setName, prop.name);
      if (live.has(key)) continue;
      const initial = entries.get(propertyKey(entityId, setName, prop.name)), member = members.get(prop.name);
      if (member || initial) {
        if (!member || !initial || !destinationMatches(member, initial)
          || (initial.renamedFrom && !matches(member, initial))) continue;
      }
      const moved = moves.get(prop.name)?.rows?.after;
      const previous = moved ?? initial, latest = edits.get(prop.name);
      const updated = latest && editedRow(prop, latest, previous);
      if (latest && !latest.undone && !updated) continue;
      const row = updated ?? previous;
      if (!row || (!updated && !destinationMatches(prop, row))) continue;
      // recordsInEffect already replays the paired move. Only restore the
      // later edit when the saved member also proves its exact after row.
      if (updated && latest?.undone) delete latest.undone;
      const recovered = structuredClone(row);
      properties.push([entityId, setName, prop.name, recovered]);
      live.set(key, recovered);
    }
  }

  for (const [id, set] of sets) {
    for (const prop of set.properties) {
      const key = overlayRowKey(id, set.name, prop.name);
      const row = copies.get(key);
      if (row && sameOverlayValue(row, live.get(key))) restoreUnits(prop, row);
    }
  }
}

export function alignLegacyProperties({ state, journal }: OverlaySnapshotV1): void {
  alignScope(state.createdSets.property, state.properties, journal);
  for (const { expressId, rows } of state.forgotten) {
    if (rows) alignScope(rows.createdSets.property.map(set => [expressId, set]), rows.properties, rows.journal);
  }
}
