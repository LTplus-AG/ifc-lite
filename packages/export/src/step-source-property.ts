// SPDX-License-Identifier: MPL-2.0

import { escapeStepString, RelationshipType, safeUtf8Decode } from '@ifc-lite/data';
import { decodeIfcString, stepStringLiteralEnd } from '@ifc-lite/encoding';
import type { IfcDataStore, IfcSourceBytes } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { serializeNominalValue } from './declared-property-type.js';
import { getCompleteEntityIndex } from './entity-iteration.js';
import { createSourceRefReader } from './source-ref-bounds.js';
import { readStepSlots } from './step-argument-parser.js';
import { skipStepComment, withoutComments } from './step-comment-skip.js';
import { skipStepTrivia } from './step-slot-grammar.js';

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
 * its property, set and relationship identities, updating only FILE_NAME's
 * timestamp and the property's NominalValue. Other edits use the common
 * exporter, including copy-on-write for any shared set or member. */
export function patchSourceProperty(
  store: IfcDataStore,
  source: IfcSourceBytes,
  view: MutablePropertyView,
  timeStamp?: string,
): Uint8Array | undefined {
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
    const tsPatch = headerTimestampPatch(original, timeStamp);
    if (!tsPatch || tsPatch.offset + tsPatch.length > patch.offset) return undefined;
    const content = new Uint8Array(
      original.length - tsPatch.length + tsPatch.bytes.length - patch.length + patch.bytes.length,
    );
    let dst = 0;
    content.set(original.subarray(0, tsPatch.offset), dst);
    dst += tsPatch.offset;
    content.set(tsPatch.bytes, dst);
    dst += tsPatch.bytes.length;
    const middle = original.subarray(tsPatch.offset + tsPatch.length, patch.offset);
    content.set(middle, dst);
    dst += middle.length;
    content.set(patch.bytes, dst);
    dst += patch.bytes.length;
    content.set(original.subarray(patch.offset + patch.length), dst);
    return content;
  });
}

function headerTimestampPatch(original: Uint8Array, timeStamp?: string): PropertyPatch | undefined {
  const startByte = original[0] === 0xef && original[1] === 0xbb && original[2] === 0xbf ? 3 : 0;
  const text = safeUtf8Decode(original, startByte, Math.min(original.length, startByte + 65_536));
  const statements: Array<[number, number]> = [];
  let cursor = 0;
  while (cursor < text.length) {
    while (cursor < text.length) {
      if (/\s/.test(text[cursor])) { cursor++; continue; }
      if (text[cursor] === '/' && text[cursor + 1] === '*') {
        const next = skipStepComment(text, cursor);
        if (next <= cursor) return undefined;
        cursor = next;
        continue;
      }
      break;
    }
    const stmtStart = cursor;
    let stmtEnd = -1;
    while (cursor < text.length) {
      const ch = text[cursor];
      if (ch === '/' && text[cursor + 1] === '*') {
        const next = skipStepComment(text, cursor);
        if (next <= cursor) return undefined;
        cursor = next;
      } else if (ch === "'") {
        const next = stepStringLiteralEnd(text, cursor);
        if (next < 0) return undefined;
        cursor = next;
      } else if (ch === ';') {
        stmtEnd = ++cursor;
        break;
      } else {
        cursor++;
      }
    }
    if (stmtEnd < 0) return undefined;
    statements.push([stmtStart, stmtEnd]);
    if (statements.length >= 3 && withoutComments(text.slice(stmtStart, stmtEnd)).toUpperCase() === 'ENDSEC;') break;
  }
  if (statements.length < 4) return undefined;
  if (withoutComments(text.slice(statements[0][0], statements[0][1])).toUpperCase() !== 'ISO-10303-21;') return undefined;
  if (withoutComments(text.slice(statements[1][0], statements[1][1])).toUpperCase() !== 'HEADER;') return undefined;
  const last = statements[statements.length - 1];
  if (withoutComments(text.slice(last[0], last[1])).toUpperCase() !== 'ENDSEC;') return undefined;

  let fileName: { start: number; record: NonNullable<ReturnType<typeof readStepSlots>> } | undefined;
  for (const [stmtStart, stmtEnd] of statements.slice(2, -1)) {
    const stmt = text.slice(stmtStart, stmtEnd);
    const record = readStepSlots(`#1=${stmt}`);
    if (record?.type !== 'FILE_NAME') continue;
    if (fileName || record.slots.length !== 7) return undefined;
    fileName = { start: stmtStart, record };
  }
  if (!fileName) return undefined;
  const slot1 = fileName.record.slots[1];
  const open = skipStepTrivia(slot1, 0);
  if (open < 0 || slot1[open] !== "'") return undefined;
  const endQuote = stepStringLiteralEnd(slot1, open);
  if (endQuote < 0 || skipStepTrivia(slot1, endQuote) !== slot1.length) return undefined;

  const encoder = new TextEncoder();
  const beforeTs = text.slice(0, fileName.start) + fileName.record.prefix.slice(3)
    + fileName.record.slots[0] + ',' + slot1.slice(0, open);
  const beforeBytes = encoder.encode(beforeTs);
  const oldTsBytes = encoder.encode(slot1.slice(open, endQuote));
  const tsOffset = startByte + beforeBytes.length;
  if (tsOffset + oldTsBytes.length > original.length) return undefined;
  for (let i = 0; i < beforeBytes.length; i++) if (original[startByte + i] !== beforeBytes[i]) return undefined;
  for (let i = 0; i < oldTsBytes.length; i++) if (original[tsOffset + i] !== oldTsBytes[i]) return undefined;

  const stamp = timeStamp ?? new Date().toISOString().replace(/\.\d{3}Z$/, '');
  return {
    offset: tsOffset,
    length: oldTsBytes.length,
    bytes: encoder.encode(`'${escapeStepString(stamp)}'`),
  };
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
  const lead = skipStepTrivia(oldSlot, 0);
  if (lead < 0) return undefined;
  prefix += oldSlot.slice(0, lead);
  oldSlot = oldSlot.slice(lead);
  // Preserve casing, spacing and comments around a scalar select (and surrounding comments on type/unset changes).
  const typeMatch = /^(\w+)/.exec(oldSlot);
  const openParen = typeMatch ? skipStepTrivia(oldSlot, typeMatch[0].length) : -1;
  const argStart = openParen >= 0 && oldSlot[openParen] === '(' ? skipStepTrivia(oldSlot, openParen + 1) : -1;
  if (typeMatch && argStart >= 0) {
    const scalarMatch = oldSlot[argStart] === "'" ? null : /^([+-]?\d+(?:\.\d*(?:[Ee][+-]?\d+)?)?|\.[A-Za-z0-9_]+\.)/.exec(oldSlot.slice(argStart));
    const argEnd = oldSlot[argStart] === "'" ? stepStringLiteralEnd(oldSlot, argStart) : scalarMatch ? argStart + scalarMatch[0].length : -1;
    const closeParen = argEnd >= 0 ? skipStepTrivia(oldSlot, argEnd) : -1;
    if (closeParen >= 0 && oldSlot[closeParen] === ')' && skipStepTrivia(oldSlot, closeParen + 1) === oldSlot.length) {
      const newStart = /^(\w+)\(([^]*)\)$/.exec(newSlot);
      if (newStart && typeMatch[1].toUpperCase() === newStart[1]) {
        prefix += oldSlot.slice(0, argStart);
        oldSlot = oldSlot.slice(argStart, argEnd);
        newSlot = newStart[2];
      } else {
        oldSlot = oldSlot.slice(0, closeParen + 1);
      }
    }
  } else if (oldSlot[0] === '$' && skipStepTrivia(oldSlot, 1) === oldSlot.length) {
    oldSlot = '$';
  }
  return {
    offset: ref.byteOffset + encoder.encode(prefix).length,
    length: encoder.encode(oldSlot).length,
    bytes: encoder.encode(newSlot),
  };
}
