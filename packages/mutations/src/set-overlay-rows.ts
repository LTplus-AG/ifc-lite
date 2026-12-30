/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reads the overlay state a whole-set record carries. It comes back from a
 * change file and goes into the model, so every row is rebuilt from checked
 * fields. One malformed row makes the whole state unusable: the rows only
 * describe the edit together (#13382, #14584).
 */

import { PropertyValueType, type Property } from '@ifc-lite/data';
import { hasValidPropertySiUnits } from './property-replay.js';
import { propertyRows, quantityRows } from './set-history-rows.js';
import type { PropertyMutation, QuantityMutation, SetOverlaySnapshot } from './types.js';

type Kind = SetOverlaySnapshot['kind'];
type Fields = Record<string, unknown>;

/** One side of a record's `setOverlay`, or null when any part of it cannot be read. */
export function readSetOverlay(value: unknown, kind: Kind, setName: string | undefined): SetOverlaySnapshot | null {
  if (!isRecord(value) || setName === undefined || value.kind !== kind || value.setName !== setName) return null;
  const { entityId, masked, entries, created } = value;
  if (typeof entityId !== 'number' || !Number.isSafeInteger(entityId) || typeof masked !== 'boolean' || !Array.isArray(entries)) return null;
  const members: unknown = created === null ? [] : isRecord(created) ? created[kind === 'property' ? 'properties' : 'quantities'] : undefined;
  if (!Array.isArray(members)) return null;
  const prefix = `${entityId}:${setName}:`;
  const rows = <M>(read: (row: Fields, name: string) => M | undefined, from: unknown[] = entries): Array<[string, M]> => from.flatMap(entry => {
    const [name, row] = namedRow(entry, prefix) ?? [];
    const parsed = name !== undefined && row ? read(row, name) : undefined;
    return parsed === undefined ? [] : [[prefix + name, parsed] as [string, M]];
  });
  const deletedRecordIds = value.deletedRecordIds === undefined ? undefined
    : Array.isArray(value.deletedRecordIds) && value.deletedRecordIds.every(isId) ? [...value.deletedRecordIds] : null;
  if (deletedRecordIds === null) return null;
  // A mark that cannot be read counts as none.
  const base = { entityId, setName, masked, ...(value.ownRows === true && { ownRows: true as const }), ...(deletedRecordIds?.length && { deletedRecordIds }) };
  const id = isRecord(created) && typeof created.globalId === 'string' ? created.globalId : undefined;
  let side: SetOverlaySnapshot, read: number;
  if (kind === 'property') {
    // propertyRows skips malformed rows. Pair by index only when every member was read.
    const parsed = propertyRows(members, setName);
    const validUnits = members.every((member): member is Fields => isRecord(member) && hasValidPropertySiUnits(member));
    const properties = validUnits && parsed.length === members.length
      ? parsed.map((row, i) => ({ ...row, type: row.type ?? PropertyValueType.String, ...propertySiUnits(members[i]) }))
      : [];
    read = properties.length;
    const blindSet = isRecord(created) && created.blindRename === true;
    const blindCreated = isRecord(created) && created.blindCreated === true;
    const blindDetached = (blindSet || blindCreated) && Array.isArray(created.blindDetached) && created.blindDetached.every(item => typeof item === 'string')
      ? created.blindDetached as string[] : undefined;
    side = { ...base, kind, entries: rows((row, name) => propertyEdit(row, name, setName)),
      created: created === null ? null : { name: setName, globalId: id ?? '', properties,
        ...(blindSet && { blindRename: true as const }), ...(blindCreated && { blindCreated: true as const }),
        ...(blindSet && typeof created.renamedFrom === 'string' && { renamedFrom: created.renamedFrom }),
        ...(blindDetached?.length && { blindDetached }) } };
  } else {
    const quantities = quantityRows(members.map(row => isRecord(row) ? { ...row, quantityType: row.type } : row), setName)
      .map(({ quantityType, ...row }) => ({ ...row, type: quantityType }));
    read = quantities.length;
    // One that cannot be read is left out: its row then counts as one of this set.
    const otherSets = rows((row, name) => quantityEdit(row, name, setName), Array.isArray(value.otherSets) ? value.otherSets : []);
    side = { ...base, kind, entries: rows((row, name) => quantityEdit(row, name, setName)), ...(otherSets.length > 0 && { otherSets }),
      created: created === null ? null : { name: setName, ...(id !== undefined && { globalId: id }), quantities } };
  }
  if (side.entries.length === entries.length && read === members.length) return side;
  console.warn(`[applyMutations] Ignored the recorded state of set "${setName}": a row or member is malformed`);
  return null;
}

/** The member name and the fields of an entry whose key starts with `prefix`, or null for any other. */
function namedRow(entry: unknown, prefix: string): [name: string, row: Fields] | null {
  const [key, row]: unknown[] = Array.isArray(entry) ? entry : [];
  return typeof key === 'string' && key.startsWith(prefix) && isRecord(row) ? [key.slice(prefix.length), row] : null;
}

function quantityEdit(row: Fields, name: string, setName: string): QuantityMutation | undefined {
  if (row.operation === 'DELETE') return { operation: 'DELETE' };
  if (row.operation !== 'SET') return undefined;
  const [read] = quantityRows([{ ...row, name }], setName);
  if (!read) return undefined;
  const { value, quantityType, unit } = read;
  return {
    operation: 'SET', value, quantityType, ...(unit !== undefined && { unit }),
    ...(typeof row.unitRemoved === 'boolean' && { unitRemoved: row.unitRemoved }),
  };
}

function propertyEdit(row: Fields, name: string, setName: string): PropertyMutation | undefined {
  if (row.operation !== 'SET' && row.operation !== 'DELETE') return undefined;
  // How a rename hides and names records of the file: all of it is right, or the row is not used.
  const { removedId, removedIds } = row;
  const renameRemoval = (['member', 'vacated'] as const).find(known => known === row.renameRemoval);
  if (row.renameRemoval !== undefined && !renameRemoval) return undefined;
  if (removedId !== undefined && !isId(removedId)) return undefined;
  if (removedIds !== undefined && !(Array.isArray(removedIds) && removedIds.every(isId))) return undefined;
  const origin = row.renamedFrom === undefined ? undefined : renameOrigin(row.renamedFrom, setName);
  if (row.renamedFrom !== undefined && !origin) return undefined;
  const blindFrom = row.blindFrom === undefined ? undefined
    : Array.isArray(row.blindFrom) && row.blindFrom.length === 2 && typeof row.blindFrom[0] === 'string' && typeof row.blindFrom[1] === 'string'
      ? [row.blindFrom[0], row.blindFrom[1]] as const : null;
  if (blindFrom === null) return undefined;
  const blindDetached = row.blindDetached === undefined ? undefined
    : Array.isArray(row.blindDetached) && row.blindDetached.every(item => typeof item === 'string') ? row.blindDetached as string[] : null;
  if (blindDetached === null) return undefined;
  const rename = {
    ...(renameRemoval && { renameRemoval }),
    ...(removedId !== undefined && { removedId }),
    ...(removedIds !== undefined && { removedIds: removedIds as number[] }),
    ...(row.deleteAll === true && { deleteAll: true as const }),
    ...(row.renameDestination === true && { renameDestination: true as const }),
    ...(row.blindRename === true && { blindRename: true as const }),
    ...(blindFrom && { blindFrom }), ...(blindDetached?.length && { blindDetached }),
    ...(origin && { renamedFrom: origin }),
  };
  if (row.operation === 'DELETE') return { operation: 'DELETE', ...rename, ...(row.laterSet === true && { laterSet: true as const }) };
  const [read] = propertyRows([{ ...row, name, type: row.valueType }], setName);
  if (!read) return undefined;
  const { value, type, unit, dataType } = read;
  return {
    operation: 'SET', ...rename, value, ...(type !== undefined && { valueType: type }),
    ...(unit !== undefined && { unit }), ...(dataType !== undefined && { dataType }),
  };
}

function propertySiUnits({ unitSiScale, unitSiOffset }: Fields) {
  return {
    ...(typeof unitSiScale === 'number' && { unitSiScale }),
    ...(typeof unitSiOffset === 'number' && { unitSiOffset }),
  };
}

const STRUCTURES: ReadonlyArray<Property['structure']> = ['enumerated', 'bounded', 'list', 'table', 'reference', 'complex'];

function renameOrigin(value: unknown, setName: string): PropertyMutation['renamedFrom'] | undefined {
  if (!isRecord(value) || typeof value.psetName !== 'string' || !isRecord(value.property)) return undefined;
  const { sourceId, property } = value;
  if (sourceId !== undefined && !isId(sourceId)) return undefined;
  const [read] = propertyRows([property], setName);
  if (!read) return undefined;
  const { values } = property;
  if (!hasValidPropertySiUnits(property)) return undefined;
  const structure = STRUCTURES.find(known => known === property.structure);
  return {
    psetName: value.psetName,
    ...(sourceId !== undefined && { sourceId }),
    property: {
      ...read,
      type: read.type ?? PropertyValueType.String,
      ...(Array.isArray(values) && values.every(item => typeof item === 'string') && { values }),
      ...propertySiUnits(property),
      ...(property.dataTypeMixed === true && { dataTypeMixed: true as const }),
      ...(structure !== undefined && { structure }),
    },
    ...(value.edited === true && { edited: true }),
    ...(value.unitChanged === true && { unitChanged: true }),
  };
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
