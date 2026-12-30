/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Mutation } from './types.js';
import type { OverlaySnapshotHistory, OverlaySnapshotV1 } from './overlay-snapshot-types.js';
import { checkDetachedFields } from './detached-sets.js';
import { validatePropertySiUnits, validatePropertyUnitMarks } from './property-replay.js';

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected an overlay snapshot record.');
  return value as Record<string, unknown>;
}
function list(value: unknown): unknown[] { if (!Array.isArray(value)) throw new TypeError('Expected snapshot rows.'); return value; }
function text(value: unknown): asserts value is string { if (typeof value !== 'string') throw new TypeError('Expected a snapshot string.'); }
function id(value: unknown, minimum = 1): void { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw new TypeError('Invalid snapshot EXPRESS ID or index.'); }
function tuple(value: unknown, length: number): unknown[] { const row = list(value); if (row.length !== length) throw new TypeError('Invalid snapshot row length.'); return row; }
function optionalText(value: unknown): void { if (value !== undefined) text(value); }
function optionalEnum(value: unknown): void { if (value !== undefined) id(value, 0); }
function optionalFlag(value: unknown): void { if (value !== undefined && typeof value !== 'boolean') throw new TypeError('Invalid snapshot flag.'); }
function detached(value: unknown): void {
  const row = record(value);
  text(row.name); text(row.globalId);
  if (row.expressId !== undefined) id(row.expressId);
  if (!row.globalId.trim() || (row.kind !== 'property' && row.kind !== 'quantity')) throw new TypeError('Invalid detached set.');
}
function edit(value: unknown): void {
  const row = record(value);
  if (row.operation !== 'SET' && row.operation !== 'DELETE') throw new TypeError('Invalid snapshot mutation operation.');
  optionalText(row.unit); optionalText(row.dataType); optionalEnum(row.valueType); optionalEnum(row.quantityType);
  optionalFlag(row.unitRemoved); optionalFlag(row.blindRename); optionalFlag(row.laterSet);
  if (row.blindFrom !== undefined) { const pair = tuple(row.blindFrom, 2); text(pair[0]); text(pair[1]); }
  if (row.blindDetached !== undefined) for (const item of list(row.blindDetached)) text(item);
  if (row.unitSiScale !== undefined && !(typeof row.unitSiScale === 'number' && Number.isFinite(row.unitSiScale))) {
    throw new TypeError('Invalid snapshot mutation unit size.');
  }
  if (row.pendingUnit !== undefined) {
    const pending = record(row.pendingUnit);
    if (pending.symbol !== undefined && pending.symbol !== null) text(pending.symbol);
    if (pending.siScale !== undefined && !(typeof pending.siScale === 'number' && Number.isFinite(pending.siScale))) {
      throw new TypeError('Invalid snapshot recorded unit size.');
    }
    optionalFlag(pending.named);
  }
}
function propertyValue(value: unknown): void {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (Array.isArray(item)) { for (const child of item) pending.push(child); }
    else if (item !== null && !['string', 'number', 'boolean'].includes(typeof item)) throw new TypeError('Invalid snapshot property value.');
  }
}
/** An overlay row that a record keeps for undo, with the source of a renamed property. */
function historyRow(value: unknown): void {
  edit(value);
  const row = record(value);
  if (row.operation === 'SET') propertyValue(row.value);
  if (row.renamedFrom === undefined) return;
  const origin = record(row.renamedFrom), property = record(origin.property);
  text(origin.psetName); optionalFlag(origin.edited); optionalFlag(origin.unitChanged);
  if (origin.sourceId !== undefined) id(origin.sourceId);
  text(property.name); optionalEnum(property.type); optionalText(property.unit); optionalText(property.dataType); propertyValue(property.value);
  validatePropertySiUnits(property);
  if (row.operation === 'SET' && row.unit !== undefined && row.unit !== property.unit) {
    throw new TypeError('Renamed property overlay row unit conflicts with its origin.');
  }
}
export function validateAttributeValue(value: unknown): void {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (Array.isArray(item)) { for (const child of item) pending.push(child); continue; }
    if (item === null || ['string', 'number', 'boolean'].includes(typeof item)) continue;
    const marker = record(item), keys = Object.keys(marker);
    if (keys.length === 1 && typeof marker.literal === 'string') continue;
    if (keys.length === 1 && typeof marker.real === 'number') continue;
    const typed = keys.length === 1 && marker.typed ? record(marker.typed) : null;
    if (!typed || typeof typed.type !== 'string') throw new TypeError('Invalid snapshot IFC attribute.');
    if (Array.isArray(typed.value)) { for (const number of typed.value) if (typeof number !== 'number') throw new TypeError('Invalid typed index.'); }
    else if (!['string', 'number', 'boolean'].includes(typeof typed.value)) throw new TypeError('Invalid typed value.');
  }
}
function entity(value: unknown): void { const row = record(value); id(row.expressId); text(row.type); for (const item of list(row.attributes)) validateAttributeValue(item); }
function sets(value: unknown, kind: 'property' | 'quantity'): void {
  const row = record(value); text(row.name); optionalText(row.globalId); optionalFlag(row.blindRename); optionalFlag(row.blindCreated);
  if (row.blindDetached !== undefined) for (const item of list(row.blindDetached)) text(item);
  for (const item of list(row[kind === 'property' ? 'properties' : 'quantities'])) {
    const member = record(item); text(member.name); optionalEnum(member.type); optionalText(member.unit);
    if (kind === 'property') validatePropertySiUnits(member);
    if (kind === 'quantity' && typeof member.value !== 'number') throw new TypeError('Invalid snapshot quantity member.');
    propertyValue(member.value);
  }
}
function validateListOrder(value: unknown) {
  if (value === undefined) return;
  const candidates = list(value);
  if (candidates.length > 4) throw new TypeError('Invalid list edit count.');
  for (const [i, item] of candidates.entries()) {
    if (typeof item === 'string') continue;
    if (i !== candidates.length - 1) throw new TypeError('Invalid list edit order.');
    if (item !== null) validateAttributeValue(list(item));
  }
}
function attributes(value: unknown, entityId?: number): void {
  for (const item of list(value)) {
    const row = tuple(item, 3); id(row[0]); text(row[1]);
    const edit = record(row[2]); text(edit.attribute); text(edit.value); optionalText(edit.oldValue);
    validateListOrder(edit.earlierLists);
    if (edit.attribute !== row[1] || (entityId !== undefined && row[0] !== entityId)) throw new TypeError('Mismatched snapshot attribute target.');
  }
}
function members(value: unknown, entityId?: number, quantity = false): void {
  for (const item of list(value)) {
    const row = tuple(item, 4); id(row[0]); text(row[1]); text(row[2]);
    if (quantity) edit(row[3]); else historyRow(row[3]);
    const mutation = record(row[3]);
    if (mutation.operation === 'SET') {
      if (quantity && typeof mutation.value !== 'number') throw new TypeError('Invalid snapshot quantity.');
      propertyValue(mutation.value);
    }
    if (entityId !== undefined && row[0] !== entityId) throw new TypeError('Mismatched forgotten row target.');
  }
}
function setOverlaySide(side: unknown): void {
  const sideRecord = record(side);
  const { otherSets, ownRows } = sideRecord;
  if (ownRows !== undefined && ownRows !== true) throw new TypeError('Invalid snapshot journal row mark.');
  checkDetachedFields(sideRecord);
  if (sideRecord.kind === 'property') {
    if (sideRecord.entries !== undefined) {
      for (const item of list(sideRecord.entries)) { const entry = tuple(item, 2); text(entry[0]); historyRow(entry[1]); }
    }
    if (sideRecord.created !== null && sideRecord.created !== undefined) sets(sideRecord.created, 'property');
  } else if (sideRecord.kind === 'quantity' && sideRecord.created !== null && sideRecord.created !== undefined) {
    sets(sideRecord.created, 'quantity');
  }
  for (const item of otherSets === undefined ? [] : list(otherSets)) { const row = tuple(item, 2); text(row[0]); edit(row[1]); }
}
function journal(value: unknown): void {
  const ids = new Set<string>();
  for (const item of list(value)) {
    const row = record(item); text(row.id); text(row.type); text(row.modelId); id(row.entityId);
    validateListOrder(row.earlierLists);
    optionalText(row.psetName); optionalText(row.propName);
    optionalText(row.entityType);
    if (row.predefinedType !== null) optionalText(row.predefinedType);
    if (row.predefinedBefore !== undefined) {
      const before = record(row.predefinedBefore);
      if (before.type !== null) {
        const type = record(before.type);
        text(type.newType); optionalText(type.oldType);
        if (type.predefinedType !== null) optionalText(type.predefinedType);
      }
      if (before.named !== null) attributes([[row.entityId, 'PredefinedType', before.named]]);
      if (before.positional !== undefined) {
        const pos = record(before.positional);
        id(pos.index, 0);
        validateAttributeValue(pos.value);
      }
    }
    if (row.setExpressId !== undefined) id(row.setExpressId);
    if (row.undone !== undefined && row.undone !== true) throw new TypeError('Invalid snapshot journal undo mark.');
    if (row.besidePredefined !== undefined && (row.besidePredefined !== true
      || (row.type !== 'CREATE_PROPERTY_SET' && row.type !== 'DELETE_PROPERTY_SET'))) {
      throw new TypeError('Invalid snapshot predefined set mark.');
    }
    if (row.blind !== undefined && row.blind !== true) throw new TypeError('Invalid snapshot journal blind mark.');
    if (row.oldFromFile !== undefined && row.oldFromFile !== true) throw new TypeError('Invalid snapshot journal file mark.');
    if (row.oldDeleted !== undefined && row.oldDeleted !== true) throw new TypeError('Invalid snapshot journal deletion mark.');
    for (const mark of [row.oldUnitFromFile, row.unitFromFile]) if (mark !== undefined && mark !== true && mark !== 'unused') throw new TypeError('Invalid snapshot journal unit mark.');
    for (const size of [row.oldUnitSiScale, row.unitSiScale, row.unitSiOffset]) if (size !== undefined && !(typeof size === 'number' && Number.isFinite(size))) throw new TypeError('Invalid snapshot journal unit size.');
    if (row.oldUnitRemoved !== undefined && row.oldUnitRemoved !== true) throw new TypeError('Invalid snapshot journal unit removal.');
    validatePropertyUnitMarks(row);
    optionalFlag(row.unitRemoved); optionalEnum(row.oldValueType); optionalEnum(row.oldQuantityType); optionalText(row.oldDataType);
    if (row.oldUnit !== null) optionalText(row.oldUnit);
    if (row.rows !== undefined) for (const side of [record(row.rows).before, record(row.rows).after]) if (side !== null) historyRow(side);
    // Undo and redo restore these sides (#13912).
    if (row.setOverlay !== undefined) {
      const overlay = record(row.setOverlay);
      for (const side of [overlay.before, overlay.after]) if (side !== undefined) setOverlaySide(side);
      if (overlay.recorded !== undefined) {
        const recorded = record(overlay.recorded);
        for (const side of [recorded.before, recorded.after]) if (side !== undefined) setOverlaySide(side);
      }
    }
    if (!row.id || ids.has(row.id) || typeof row.timestamp !== 'number' || !Number.isFinite(row.timestamp)) throw new TypeError('Invalid snapshot journal identity or timestamp.');
    ids.add(row.id);
  }
}

/** JSON data only; bound depth/work and reject cycles before serializing live rows. */
export function validateJsonGraph(root: unknown): void {
  const path = new WeakSet<object>();
  const stack: Array<{ value: unknown; depth: number; leave?: boolean }> = [{ value: root, depth: 0 }];
  let work = 0;
  while (stack.length) {
    const { value, depth, leave } = stack.pop()!;
    if (leave) { if (value && typeof value === 'object') path.delete(value); continue; }
    if (++work > 2_000_000 || depth > 256) throw new RangeError('Snapshot exceeds the depth/work limit.');
    if (!value || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') throw new TypeError('Snapshot values must be JSON data.');
      continue;
    }
    if (path.has(value)) throw new TypeError('Cannot serialize cyclic snapshot data.');
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError('Snapshot values must be plain records.');
    path.add(value); stack.push({ value, depth, leave: true });
    const children = Array.isArray(value) ? value : Object.values(value);
    if (children.length + stack.length + work > 2_000_000) throw new RangeError('Snapshot exceeds the depth/work limit.');
    for (const child of children) stack.push({ value: child, depth: depth + 1 });
  }
}

/** One place per added record, live or deleted, and the saved list follows them. */
function creationPositions(state: Record<string, unknown>, nextExpressId: number): void {
  if (state.creationPositions === undefined) return;
  const live = list(state.createdEntities).map(item => record(item).expressId as number);
  const places = new Map([...live, ...list(state.forgotten).map(item => record(item).expressId as number)].map(expressId => [expressId, expressId]));
  const listed = new Set<number>();
  for (const item of list(state.creationPositions)) {
    const [expressId, position] = tuple(item, 2) as [number, number]; id(expressId);
    // A position at or above the next id would place records created later before this one.
    if (typeof position !== 'number' || !(position >= Number.MIN_SAFE_INTEGER && position < nextExpressId)
      || !places.has(expressId) || listed.has(expressId)) throw new TypeError('Invalid snapshot creation position.');
    listed.add(expressId); places.set(expressId, position);
  }
  if (new Set(places.values()).size !== places.size) throw new TypeError('Two records share a snapshot creation position.');
  for (let i = 1; i < live.length; i++) {
    if (places.get(live[i - 1])! > places.get(live[i])!) throw new TypeError('Snapshot records do not follow their creation positions.');
  }
}

export function validateSnapshot(value: unknown): asserts value is OverlaySnapshotV1 {
  validateJsonGraph(value);
  const dto = record(value);
  if (dto.format !== 'ifc-lite/overlay-snapshot') throw new TypeError('Unknown overlay snapshot format.');
  if (dto.version !== 1) throw new TypeError('Unsupported overlay snapshot version ' + String(dto.version) + '; reader supports version 1.');
  const source = record(dto.source); text(source.contentHash);
  if (!source.contentHash) throw new TypeError('A full source-content hash is required.');
  if (source.schema !== undefined) text(source.schema);
  text(dto.createdAt); if (!Number.isFinite(Date.parse(dto.createdAt))) throw new TypeError('Invalid snapshot creation timestamp.');
  id(dto.nextExpressId); journal(dto.journal);
  const state = record(dto.state);
  if (state.attributeRows !== undefined && state.attributeRows !== 'effective') throw new TypeError('Invalid snapshot attribute row mode.');
  if (state.propertyRows !== undefined && state.propertyRows !== 'aligned') throw new TypeError('Invalid snapshot property row mode.');
  members(state.properties); members(state.quantities, undefined, true); attributes(state.attributes);
  for (const item of list(state.positional)) { const row = tuple(item, 3); id(row[0]); id(row[1], 0); validateAttributeValue(row[2]); }
  for (const item of list(state.retypes)) { const row = tuple(item, 2); id(row[0]); text(record(row[1]).newType); }
  const created = record(state.createdSets), deleted = record(state.deletedSets);
  for (const kind of ['property', 'quantity'] as const) {
    for (const item of list(created[kind])) { const row = tuple(item, 2); id(row[0]); sets(row[1], kind); }
    for (const item of list(deleted[kind])) { const row = tuple(item, 2); id(row[0]); text(row[1]); }
  }
  if (state.deletedSetRecords !== undefined) {
    const bound = record(state.deletedSetRecords);
    for (const kind of ['property', 'quantity'] as const) {
      for (const item of list(bound[kind])) { const row = tuple(item, 3); id(row[0]); text(row[1]); for (const rec of list(row[2])) id(rec); }
    }
  }
  for (const item of list(state.detachedSets ?? [])) { const row = tuple(item, 2); id(row[0]); detached(row[1]); }
  for (const item of list(state.createdEntities)) entity(item);
  for (const item of list(state.tombstones)) id(item);
  for (const item of list(state.blindPropertyEntities ?? [])) id(item);
  for (const item of list(state.aliases)) { const row = tuple(item, 2); id(row[0]); id(row[1]); }
  for (const item of list(state.forgotten)) {
    const forgotten = record(item); id(forgotten.expressId);
    if (forgotten.rows === null) continue;
    const rows = record(forgotten.rows), target = forgotten.expressId as number;
    members(rows.properties, target); members(rows.quantities, target, true); attributes(rows.attributes, target);
    for (const item of list(rows.positional)) { const row = tuple(item, 2); id(row[0], 0); validateAttributeValue(row[1]); }
    if (rows.retype !== null) text(record(rows.retype).newType);
    const created = record(rows.createdSets), deleted = record(rows.deletedSets);
    for (const kind of ['property', 'quantity'] as const) {
      for (const item of list(created[kind])) sets(item, kind);
      for (const item of list(deleted[kind])) text(item);
    }
    for (const row of list(rows.detachedSets ?? [])) detached(row);
    if (rows.createdEntity !== undefined) {
      entity(rows.createdEntity);
      if ((rows.createdEntity as { expressId: number }).expressId !== target) throw new TypeError('Mismatched forgotten entity target.');
    }
    journal(rows.journal);
  }
  creationPositions(state, dto.nextExpressId as number);
}

const replayableTypes = new Set(['CREATE_PROPERTY', 'UPDATE_PROPERTY', 'DELETE_PROPERTY', 'CREATE_PROPERTY_SET', 'DELETE_PROPERTY_SET', 'DETACH_PROPERTY_SET', 'DETACH_QUANTITY_SET', 'CREATE_QUANTITY', 'UPDATE_QUANTITY', 'DELETE_QUANTITY', 'DELETE_QUANTITY_SET', 'UPDATE_ATTRIBUTE', 'UPDATE_POSITIONAL_ATTRIBUTE', 'UPDATE_ENTITY_TYPE', 'CREATE_ENTITY', 'DELETE_ENTITY']);

/** Host-only or unknown records drop the whole undo history; edits remain valid. */
export function validateHistory(value: unknown, dto: OverlaySnapshotV1): OverlaySnapshotHistory {
  const history = record(value), records = new Map<string, Mutation>();
  const creations = new Map<number, number>();
  const journals = [dto.journal, ...dto.state.forgotten.flatMap(row => row.rows ? [row.rows.journal] : [])];
  for (const journal of journals) for (const row of journal) {
    if (records.has(row.id)) throw new TypeError('Ambiguous duplicate mutation ID across snapshot journals.');
    records.set(row.id, row);
    if (row.type === 'CREATE_ENTITY') creations.set(row.entityId, (creations.get(row.entityId) ?? 0) + 1);
  }
  const used = new Set<string>();
  for (const item of [...list(history.undo), ...list(history.redo)]) {
    text(item); const row = records.get(item);
    if (!row || !replayableTypes.has(row.type) || used.has(item)) throw new TypeError('Undo/redo references a missing, host-only or duplicate mutation.');
    used.add(item);
  }
  const groups = new Set<string>();
  for (const item of list(history.groups)) {
    const row = tuple(item, 2); text(row[0]); text(row[1]);
    if (!records.has(row[0]) || groups.has(row[0])) throw new TypeError('Invalid snapshot history group.');
    groups.add(row[0]);
  }
  const parked = new Set<number>();
  for (const item of list(history.parked)) {
    entity(item); const expressId = record(item).expressId as number;
    if (creations.get(expressId) !== 1 || parked.has(expressId)) throw new TypeError('Parked history entity has no unique create record.');
    parked.add(expressId);
  }
  return value as OverlaySnapshotHistory;
}
