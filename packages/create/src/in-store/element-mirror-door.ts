// SPDX-License-Identifier: MPL-2.0
import { generateIfcGuid } from '@ifc-lite/encoding';
import type { StoreEditor } from '@ifc-lite/mutations';
import { relatingValue, type IfcDataStore } from '@ifc-lite/parser';
import type { AuthoringGuidOptions } from './anchor.js';
import { AnchorEntityReader } from './resolve-anchor.js';
import { liveEntityConforms } from './resolve-relations.js';
import { refId } from './host-geometry-frame.js';
import { refToken } from './copy-frame.js';
import { refList } from './style-entity-reader.js';
import { recordAttributes, withUnsetSlots } from './schema-attributes.js';

/** Occurrence operation plus an independent style/type for mirrored doors.
 * A shared IfcDoorStyle (IFC2X3) or IfcDoorType must keep unselected users' hand. */
export function mirrorDoorHandedness(
  store: IfcDataStore, editor: StoreEditor, products: ReadonlySet<number>,
  referencing: (id: number) => readonly number[],
  options: AuthoringGuidOptions = {},
): void {
  const view = editor.getMutationView(), reader = new AnchorEntityReader(store, view);
  const doors = new Set([...products].filter(id => liveEntityConforms(store, id, 'IfcDoor', view)));
  if (!doors.size) return;
  for (const id of doors) {
    const door = reader.entity(id)!;
    const slot = door.names.indexOf('OperationType');
    const operation = flipped(door.attributes[slot]);
    if (slot >= 0 && operation !== null) editor.setPositionalAttribute(id, slot, operation);
  }
  const clones = new Map<number, number>();
  // Snapshot membership before emitting relationships of the same class.
  for (const id of [...reader.ids('IFCRELDEFINESBYTYPE')]) {
    const rel = reader.entity(id)!;
    const related = rel.attributes[4], typeId = refId(relatingValue(store, id, rel.attributes[5], view));
    if (!Array.isArray(related) || typeId === null) continue;
    const selected = related.filter(value => doors.has(refId(value) ?? -1));
    if (!selected.length) continue;
    if (related.some(value => refId(value) === null)) throw new Error(`Mirror door type relationship #${id} is unreadable`);
    if (!liveEntityConforms(store, typeId, 'IfcDoorStyle', view)
      && !liveEntityConforms(store, typeId, 'IfcDoorType', view)) continue;
    const type = reader.entity(typeId)!;
    const slot = type.names.indexOf('OperationType');
    const operation = flipped(type.attributes[slot]);
    if (slot < 0 || operation === null) continue;
    let clone = clones.get(typeId);
    if (clone === undefined) {
      const attributes = withUnsetSlots(view, typeId, withReferences(type));
      attributes[type.names.indexOf('GlobalId')] = generateIfcGuid(options.guidRandom);
      const nameSlot = type.names.indexOf('Name');
      if (nameSlot >= 0 && typeof attributes[nameSlot] === 'string') attributes[nameSlot] += ' (mirrored)';
      attributes[slot] = operation;
      clone = editor.addEntity(type.type, recordAttributes(type.type, attributes, store.schemaVersion)).expressId;
      clones.set(typeId, clone);
    }
    const remaining = related.filter(value => !doors.has(refId(value) ?? -1)).map(value => `#${refId(value)}`);
    if (remaining.length) editor.setPositionalAttribute(id, 4, remaining);
    else editor.removeEntity(id);
    const attributes = withReferences(rel);
    attributes[rel.names.indexOf('GlobalId')] = generateIfcGuid(options.guidRandom);
    attributes[4] = selected.map(value => refToken(refId(value)));
    attributes[5] = `#${clone}`;
    editor.addEntity(rel.type, recordAttributes(rel.type, attributes, store.schemaVersion));
  }
  carryTypeAssociations(store, editor, reader, clones, referencing);
}

/** The attributes for a new record. References read from the file are plain numbers, which a
 * new record would save as numbers, so the slots that hold references get reference tokens. */
function withReferences(entity: { readonly attributes: readonly unknown[]; readonly names: readonly string[] }): unknown[] {
  const attributes = [...structuredClone(entity.attributes)];
  const owner = entity.names.indexOf('OwnerHistory');
  if (owner >= 0) attributes[owner] = refToken(refId(attributes[owner]));
  for (const name of ['HasPropertySets', 'RepresentationMaps']) {
    const slot = entity.names.indexOf(name);
    if (slot >= 0 && Array.isArray(attributes[slot])) attributes[slot] = refList(attributes[slot]).map(refToken);
  }
  return attributes;
}

function flipped(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const result = value.replace(/LEFT|RIGHT/g, side => side === 'LEFT' ? 'RIGHT' : 'LEFT');
  return result === value ? null : result;
}

/** Retain inherited material/classification and declaration links. Batch each
 * relationship once even when many mirrored types share its object list. */
function carryTypeAssociations(
  store: IfcDataStore, editor: StoreEditor, reader: AnchorEntityReader,
  clones: ReadonlyMap<number, number>, referencing: (id: number) => readonly number[],
): void {
  const view = editor.getMutationView(), relations = new Set<number>();
  for (const original of clones.keys()) for (const id of referencing(original)) relations.add(id);
  for (const id of relations) {
    const key = liveEntityConforms(store, id, 'IfcRelAssociates', view) ? 'RelatedObjects'
      : liveEntityConforms(store, id, 'IfcRelDeclares', view) ? 'RelatedDefinitions' : null;
    if (key === null) continue;
    const rel = reader.entity(id)!;
    const slot = rel.names.indexOf(key), related = rel.attributes[slot];
    if (!Array.isArray(related)) throw new Error(`Mirror type association #${id} is unreadable`);
    const ids = related.map(refId);
    const added = ids.flatMap(original => original === null || !clones.has(original) ? [] : [clones.get(original)!]);
    if (!added.length) continue;
    if (ids.includes(null)) throw new Error(`Mirror type association #${id} has unreadable objects`);
    editor.setPositionalAttribute(id, slot, [...new Set([...ids, ...added])].map(value => `#${value}`));
  }
}
