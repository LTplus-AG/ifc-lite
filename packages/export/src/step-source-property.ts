// SPDX-License-Identifier: MPL-2.0

import { RelationshipType } from '@ifc-lite/data';
import { decodeIfcString, stepStringLiteralEnd } from '@ifc-lite/encoding';
import type { IfcDataStore, IfcSourceBytes } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { serializeNominalValue } from './declared-property-type.js';
import { getCompleteEntityIndex } from './entity-iteration.js';
import { createSourceRefReader } from './source-ref-bounds.js';
import { readStepSlots } from './step-argument-parser.js';
import { withoutComments } from './step-comment-skip.js';

interface PropertyPatch {
  offset: number;
  length: number;
  bytes: Uint8Array;
}

function literalValue(slot: string): string | undefined {
  const text = withoutComments(slot);
  if (!text.startsWith("'") || stepStringLiteralEnd(text, 0) !== text.length) return undefined;
  return decodeIfcString(text.slice(1, -1).replace(/''/g, "'"));
}

function references(slot: string): number[] | undefined {
  const text = withoutComments(slot);
  if (!/^\(\s*#\d+(?:\s*,\s*#\d+)*\s*\)$/.test(text)) return undefined;
  return [...text.matchAll(/#(\d+)/g)].map((match) => Number(match[1]));
}

/** The relation and set must each resolve one owner, and the atom may only
 * be named by that set. Counting every raw occurrence (even in trivia)
 * makes a missed relationship, earlier duplicate assignment, or an
 * unfamiliar reference-bearing class a reason to use copy-on-write. */
function privateSourceRecords(bytes: Uint8Array, setId: number, propertyId: number): boolean {
  let setOccurrences = 0;
  let propertyOccurrences = 0;
  for (let offset = bytes.indexOf(0x23); offset !== -1; offset = bytes.indexOf(0x23, offset + 1)) {
    let value = 0;
    let next = offset + 1;
    for (let digit = bytes[next] - 0x30; digit >= 0 && digit <= 9; digit = bytes[++next] - 0x30) {
      value = value * 10 + digit;
    }
    if (next === offset + 1) continue;
    if (value === setId && ++setOccurrences > 2) return false;
    if (value === propertyId && ++propertyOccurrences > 2) return false;
  }
  return setOccurrences === 2 && propertyOccurrences === 2;
}

/** A single live SET of an existing private IfcPropertySingleValue can keep
 * its property, set and relationship identities. Other edits use the common
 * exporter, including copy-on-write for any shared set or member. */
export function patchSourceProperty(store: IfcDataStore, source: IfcSourceBytes, view: MutablePropertyView): Uint8Array | undefined {
  // The display-oriented effective diff can hide a second mutation whose
  // value string stayed the same while its IFC type changed. Check the
  // stored overlay groups before using the diff to locate the property.
  if (view.getPendingWriteGroupCount?.() !== 1) return undefined;
  const changes = view.getEffectiveChanges?.();
  if (changes?.length !== 1) return undefined;
  const [{ entityId, kind, name, setName, deleted }] = changes;
  if (kind !== 'property' || deleted || !name || !setName || view.resolveBaseEntityId(entityId) !== entityId) return undefined;
  const mutation = view.getPropertyMutation?.(entityId, setName, name);
  if (mutation?.operation !== 'SET' || mutation.unit !== undefined || mutation.dataType !== undefined) return undefined;

  const sets = view.getForEntity(entityId).filter((set) => set.name === setName);
  const properties = sets.length === 1 ? sets[0].properties.filter((property) => property.name === name) : [];
  if (properties.length !== 1) return undefined;
  const [property] = properties;
  const replacement = serializeNominalValue(property.value, property.type, property.dataType);
  if (replacement.startsWith('(')) return undefined;

  const index = getCompleteEntityIndex(store);
  const readable = createSourceRefReader(source);
  const read = (id: number) => {
    const ref = index.get(id);
    if (!ref || !readable(ref)) return undefined;
    const text = source.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength);
    const record = readStepSlots(text);
    return record ? { ref, text, record } : undefined;
  };

  const definedSets = store.relationships.inverse.getEdges(entityId, RelationshipType.DefinesByProperties)
    .map((edge) => ({ edge, set: read(edge.target) }));
  if (definedSets.some(({ set }) => !set)) return undefined;
  const namedSets = definedSets.flatMap(({ edge, set }) => (
    set?.record.type === 'IFCPROPERTYSET' && set.record.slots.length === 5
      && literalValue(set.record.slots[2]) === setName ? [{ edge, set }] : []
  ));
  if (namedSets.length !== 1 || namedSets[0].edge.shadowedRelationshipIds?.length) return undefined;
  const [{ edge, set }] = namedSets;
  if (literalValue(set.record.slots[0]) !== sets[0].globalId) return undefined;
  const relation = read(edge.relationshipId)?.record;
  if (relation?.type !== 'IFCRELDEFINESBYPROPERTIES' || relation.slots.length !== 6) return undefined;
  const owners = references(relation.slots[4]);
  if (owners?.length !== 1 || owners[0] !== entityId || !/^#\d+$/.test(withoutComments(relation.slots[5]))
    || Number(withoutComments(relation.slots[5]).slice(1)) !== edge.target) return undefined;

  const members = references(set.record.slots[4]);
  if (!members) return undefined;
  const propertiesInSet = members.map((id) => ({ id, member: read(id) }));
  if (propertiesInSet.some(({ member }) => !member)) return undefined;
  const matches = propertiesInSet.flatMap(({ id, member }) => (
    member?.record.slots[0] && literalValue(member.record.slots[0]) === name ? [{ id, member }] : []
  ));
  if (matches.length !== 1) return undefined;
  const [{ id, member }] = matches;
  if (member.record.type !== 'IFCPROPERTYSINGLEVALUE' || member.record.slots.length !== 4) return undefined;

  const patch = propertyPatch(source, member, replacement);
  if (!patch) return undefined;
  return source.withMaterialized((original) => {
    if (!privateSourceRecords(original, edge.target, id)) return undefined;
    const content = new Uint8Array(original.length - patch.length + patch.bytes.length);
    content.set(original.subarray(0, patch.offset));
    content.set(patch.bytes, patch.offset);
    content.set(original.subarray(patch.offset + patch.length), patch.offset + patch.bytes.length);
    return content;
  });
}

function propertyPatch(
  source: IfcSourceBytes,
  member: { ref: { byteOffset: number; byteLength: number }; text: string; record: NonNullable<ReturnType<typeof readStepSlots>> },
  replacement: string,
): PropertyPatch | undefined {
  const { ref, text, record } = member;
  const encoder = new TextEncoder();
  const raw = source.slice(ref.byteOffset, ref.byteOffset + ref.byteLength);
  const encoded = encoder.encode(text);
  if (encoded.length !== raw.length || encoded.some((byte, i) => byte !== raw[i])) return undefined;

  let [oldSlot, newSlot] = [record.slots[2], replacement];
  let prefix = record.prefix + record.slots.slice(0, 2).join(',') + ',';
  // Preserve casing/spacing of a scalar select when its type does not change.
  const oldStart = /^\s*(\w+)\s*\(\s*'/.exec(oldSlot);
  const newStart = /^(\w+)\('/.exec(newSlot);
  if (oldStart && newStart && oldStart[1].toUpperCase() === newStart[1]) {
    const open = oldStart[0].length - 1;
    const end = stepStringLiteralEnd(oldSlot, open);
    if (end < 0 || withoutComments(oldSlot.slice(end)) !== ')') return undefined;
    prefix += oldSlot.slice(0, open);
    oldSlot = oldSlot.slice(open, end);
    newSlot = newSlot.slice(newStart[0].length - 1, -1);
  } else {
    const oldScalar = /^(\s*(\w+)\s*\(\s*)([+-]?\d+(?:\.\d*(?:[Ee][+-]?\d+)?)?|\.[A-Za-z0-9_]+\.)(\s*\))/.exec(oldSlot);
    const newScalar = /^(\w+)\(([^'()\s]+)\)$/.exec(newSlot);
    if (oldScalar && newScalar && oldScalar[2].toUpperCase() === newScalar[1] && withoutComments(oldSlot.slice(oldScalar[0].length)) === '') {
      prefix += oldScalar[1];
      oldSlot = oldScalar[3];
      newSlot = newScalar[2];
    }
  }
  return {
    offset: ref.byteOffset + encoder.encode(prefix).length,
    length: encoder.encode(oldSlot).length,
    bytes: encoder.encode(newSlot),
  };
}
