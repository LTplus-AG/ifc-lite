/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { recordsInEffect, type Mutation, type NewEntity } from '@ifc-lite/mutations';
import { decodeIfcString } from '@ifc-lite/encoding';
import { serializeStringSlot } from './attribute-slot-types.js';
import { serializeNamedAttribute, serializePositionalOverride } from './step-attribute-serializers.js';
import { readStepSlots } from './step-argument-parser.js';
import { readRelation } from './step-property-set-index.js';
import { entityLineText, hasEmptySourceMembers, type PropertySetContext } from './step-property-set-readers.js';
import { withoutComments } from './step-comment-skip.js';
import { slotReferences, unwrapReferenceListSlot } from './step-reference-list-slot.js';
import { serializeStepValue } from './step-serialization.js';
import { isTypeClass } from './type-owned-psets.js';

const RELATION = 'IFCRELDEFINESBYPROPERTIES';
const PROPERTY_SET = 'IFCPROPERTYSET';
const NAME = 2;
const MEMBERS = 4;
const DEFINITIONS = 5;

interface RecordSlots {
  type: string;
  slots: string[];
  positional?: Set<number>;
  namedSource?: readonly string[];
}
export interface EmptyPropertySetDeletions {
  attachments: Map<number, Map<number | undefined, Set<number>>>;
  emptyOnly: Map<number, Set<string>>;
  /** Attachments written after a deletion of the name their set has (#15365). */
  reattached: Map<number, Map<number | undefined, Set<number>>>;
}

function deletionName(row: Mutation): string | undefined {
  return row.type === 'DELETE_PROPERTY_SET' && row.setGlobalId === undefined ? row.psetName : undefined;
}

/** The row that created `body`: the one its token names. An older payload without
 * a token takes the only creation row of its id, unless that row records another
 * class. A body with no such row existed before the journal. */
function creationRow(body: NewEntity | undefined, rows: readonly Mutation[]): Mutation | undefined {
  if (!body) return undefined;
  if (body.creationId) return rows.find(row => row.id === body.creationId);
  const [row] = rows;
  return rows.length === 1 && (row.attributeName ?? body.type).trim().toUpperCase() === body.type.trim().toUpperCase() ? row : undefined;
}

function editedSlot(record: RecordSlots, row: Mutation): number {
  const name = row.attributeName;
  if (row.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && name && /^@\d+$/.test(name)) return Number(name.slice(1));
  if (row.type !== 'UPDATE_ATTRIBUTE') return -1;
  if (record.type === PROPERTY_SET) return name === 'Name' ? NAME : name === 'HasProperties' ? MEMBERS : -1;
  if (record.type === RELATION) return name === 'RelatedObjects' ? MEMBERS : name === 'RelatingPropertyDefinition' ? DEFINITIONS : -1;
  return name === 'HasPropertySets' && isTypeClass(record.type) ? DEFINITIONS : -1;
}

function stepName(slot: string | undefined): string | null {
  const text = withoutComments(slot ?? '').trim();
  if (!text.startsWith("'") || !text.endsWith("'")) return null;
  return decodeIfcString(text.slice(1, -1).replaceAll("''", "'"));
}

/** Replay native ownership and member-slot changes just for the owners with a
 * name-wide delete. Capture the source attachments that exist at the delete row. */
export function* emptyPropertySetDeletions(ctx: PropertySetContext, mutations: Mutation[]): Generator<void, EmptyPropertySetDeletions> {
  let processed = 0;
  const result: EmptyPropertySetDeletions = { attachments: new Map(), emptyOnly: new Map(), reattached: new Map() };
  if (!mutations.some(row => !row.undone && deletionName(row) !== undefined)) return result;
  const active = recordsInEffect(mutations);
  const related = new Map<number, Set<number>>();
  for (const row of active) if (deletionName(row) !== undefined && !related.has(row.entityId)) related.set(row.entityId, new Set());

  const made = new Map((ctx.mutationView?.getNewEntities?.() ?? []).map(entity => [entity.expressId, entity]));
  const pending = new Map<number, string>();
  const creations = new Map<number, Mutation[]>();
  for (const row of active) {
    if (row.type !== 'CREATE_ENTITY') continue;
    const rows = creations.get(row.entityId);
    if (rows) rows.push(row);
    else creations.set(row.entityId, [row]);
  }
  for (const [id, rows] of creations) {
    const row = creationRow(made.get(id), rows);
    if (row) pending.set(id, row.id);
  }
  const deletedAt = new Map<number, Map<string, number>>();
  const restoredAt = new Map<number, Map<number | undefined, Map<number, number>>>();
  let clock = 0;
  const changed = new Map<number, RecordSlots>();
  const schema = ctx.dataStore.schemaVersion;
  const sourceSchema = schema === 'IFC2X3' || schema === 'IFC4X3' || schema === 'IFC5' ? schema : 'IFC4';
  const realSlots = new Set<number>(); // Ownership slots contain references.

  // A later explicit write restores just the listed attachments. Keep
  // the deletion for other owners, other relationships and unlisted sets.
  // Match each set against its final Name once the log has finished replaying (#15377).
  function restore(owner: number, relation: number | undefined, sets: readonly number[]): void {
    if (!deletedAt.has(owner)) return;
    const deleted = result.attachments.get(owner)?.get(relation);
    const relations = restoredAt.get(owner) ?? new Map<number | undefined, Map<number, number>>();
    const times = relations.get(relation) ?? new Map<number, number>();
    for (const id of sets) {
      deleted?.delete(id);
      times.set(id, ++clock);
    }
    if (times.size) {
      relations.set(relation, times);
      restoredAt.set(owner, relations);
    }
  }

  function updateLink(id: number, record: RecordSlots, slot: number, row: Mutation): void {
    const positional = row.type === 'UPDATE_POSITIONAL_ATTRIBUTE';
    // The writer applies only the last named edit to the original token. A
    // superseded string must not make the next reference a quoted string.
    const context = positional ? record.slots : (record.namedSource ??= record.slots.slice());
    const previous = context[slot];
    if (previous === undefined) return;
    const value = row.newValue ?? null;
    const written = positional
      ? serializePositionalOverride(record.type, slot, value, previous, realSlots, sourceSchema, undefined, ctx.countSchema)
      : serializeNamedAttribute(record.type, slot, String(value), previous, realSlots, sourceSchema, undefined, ctx.countSchema);
    if (written === null) return;
    if (positional) (record.positional ??= new Set()).add(slot);
    record.slots[slot] = written;

    if (record.type === RELATION && slot === DEFINITIONS) {
      // RelatingPropertyDefinition can name one set or a list of sets.
      const sets = slotReferences(written);
      for (const owner of slotReferences(record.slots[MEMBERS])) restore(owner, id, sets);
    } else {
      // A positional array or a named list such as '(#31)'. An array with an entry that is
      // no reference restores nothing; the named writer has refused such a list above.
      const ids = slotReferences(written);
      if (positional && (!Array.isArray(value) || ids.length !== value.length)) return;
      if (record.type === RELATION) {
        const sets = slotReferences(record.slots[DEFINITIONS]);
        for (const owner of ids) restore(owner, id, sets);
      } else {
        restore(id, undefined, ids);
      }
    }
  }

  function read(id: number): RecordSlots | undefined {
    const existing = changed.get(id);
    if (existing) return existing;
    const authored = made.get(id);
    if (authored && !pending.has(id)) {
      return { type: authored.type.toUpperCase(), slots: authored.attributes.map(value => serializeStepValue(value)) };
    }
    const source = entityLineText(ctx, id);
    const record = source === null ? null : readStepSlots(source);
    return record ? { type: record.type, slots: [...record.slots] } : undefined;
  }

  // @raw-entity-enumeration-ok seed pre-edit relationships from the source; journal rows replay authored links, edits, and deletions in order.
  for (const id of ctx.dataStore.entityIndex.byType.get(RELATION) ?? []) {
    if ((++processed & 63) === 0) yield;
    const relation = readRelation(entityLineText(ctx, id));
    for (const owner of relation?.related ?? []) related.get(owner)?.add(id);
  }
  function attachCreatedRelation(id: number): void {
    const record = read(id);
    if (record?.type !== RELATION) return;
    const sets = slotReferences(record.slots[DEFINITIONS]);
    for (const owner of slotReferences(record.slots[MEMBERS])) {
      related.get(owner)?.add(id);
      restore(owner, id, sets);
    }
  }
  // Legacy restored bodies without a known creation row are present at the start.
  for (const [id, entity] of made) {
    if (!pending.has(id) && entity.type.toUpperCase() === RELATION) attachCreatedRelation(id);
  }

  const fileEmpty = new Map<number, boolean>();
  for (const row of active) {
    if ((++processed & 63) === 0) yield;
    const id = row.entityId;
    if (row.type === 'CREATE_ENTITY' && pending.get(id) === row.id) {
      pending.delete(id);
      attachCreatedRelation(id);
      continue;
    }
    const name = deletionName(row);
    if (name !== undefined) {
      const owner = read(id);
      if (owner?.type === '') continue;
      const candidates = new Map<number, Set<number | undefined>>();
      const add = (setIds: number[], rel?: number) => {
        for (const setId of setIds) {
          const relations = candidates.get(setId) ?? new Set<number | undefined>();
          relations.add(rel);
          candidates.set(setId, relations);
        }
      };
      if (isTypeClass(owner?.type ?? '')) add(slotReferences(owner?.slots[DEFINITIONS]));
      for (const rel of related.get(id) ?? []) add(slotReferences(read(rel)?.slots[DEFINITIONS]), rel);

      const deletedNames = deletedAt.get(id) ?? new Map<string, number>();
      deletedNames.set(name, ++clock);
      deletedAt.set(id, deletedNames);
      const emptyOnly = result.emptyOnly.get(id) ?? new Set<string>();
      const attachments = result.attachments.get(id) ?? new Map<number | undefined, Set<number>>();
      let empty = false;
      let other = false;
      for (const [setId, relations] of candidates) {
        const set = read(setId);
        if (set?.type !== PROPERTY_SET || stepName(set.slots[NAME]) !== name) continue;
        const sourceEmpty = fileEmpty.get(setId) ?? hasEmptySourceMembers(ctx, setId, PROPERTY_SET);
        fileEmpty.set(setId, sourceEmpty);
        const members = unwrapReferenceListSlot(set.slots[MEMBERS] ?? '');
        if (sourceEmpty && members && withoutComments(members.body).trim() === '') {
          for (const rel of relations) {
            const sets = attachments.get(rel) ?? new Set<number>();
            sets.add(setId);
            attachments.set(rel, sets);
          }
          empty = true;
        } else {
          other = true;
        }
      }
      if (empty && !other) emptyOnly.add(name);
      else emptyOnly.delete(name);
      result.emptyOnly.set(id, emptyOnly);
      result.attachments.set(id, attachments);
      continue;
    }

    if (row.type !== 'UPDATE_POSITIONAL_ATTRIBUTE' && row.type !== 'UPDATE_ATTRIBUTE'
      && row.type !== 'UPDATE_ENTITY_TYPE' && row.type !== 'DELETE_ENTITY') continue;
    const record = read(id);
    if (!record) continue;
    const slot = editedSlot(record, row);
    const type = row.type === 'DELETE_ENTITY' ? ''
      : row.type === 'UPDATE_ENTITY_TYPE' ? (row.entityType ?? String(row.newValue ?? record.type)).toUpperCase()
      : record.type;
    const takesSlot = record.type === PROPERTY_SET ? (slot === NAME || slot === MEMBERS)
      : record.type === RELATION ? (slot === MEMBERS || slot === DEFINITIONS)
      : isTypeClass(record.type) && slot === DEFINITIONS;
    if (type === record.type && !takesSlot) continue;
    // The writer applies positional edits after named edits. A shadowed
    // named reference cannot restore an attachment deleted in between.
    // One that replaced the positional edit is what the writer saves.
    if (row.type === 'UPDATE_ATTRIBUTE' && record.positional?.has(slot)) {
      const displaced = row.displacedAttribute;
      if (!displaced || !('index' in displaced) || displaced.index !== slot) continue;
      record.positional.delete(slot);
    }
    if (record.type === RELATION) {
      for (const owner of slotReferences(record.slots[MEMBERS])) related.get(owner)?.delete(id);
    }
    record.type = type;
    if (takesSlot) {
      const value = row.newValue ?? null;
      try {
        if (record.type !== PROPERTY_SET) {
          updateLink(id, record, slot, row);
        } else if (slot === NAME && row.type === 'UPDATE_ATTRIBUTE') {
          if (typeof value === 'string') record.slots[slot] = serializeStringSlot(value);
        } else {
          record.slots[slot] = row.type === 'UPDATE_ATTRIBUTE' && typeof value === 'string' ? value : serializeStepValue(value);
          if (slot === NAME) (record.positional ??= new Set()).add(slot);
        }
      } catch {
        // swallow-ok: the normal mutation writer reports unreadable values at emission.
      }
    }
    if (record.type === RELATION) {
      for (const owner of slotReferences(record.slots[MEMBERS])) related.get(owner)?.add(id);
    }
    changed.set(id, record);
  }
  for (const [owner, relations] of restoredAt) {
    const names = deletedAt.get(owner);
    if (!names) continue;
    for (const [relation, sets] of relations) {
      for (const [setId, attached] of sets) {
        const set = read(setId);
        const name = set?.type === PROPERTY_SET ? stepName(set.slots[NAME]) : null;
        const deleted = name === null ? undefined : names.get(name);
        if (deleted === undefined || attached <= deleted) continue;
        const out = result.reattached.get(owner) ?? new Map<number | undefined, Set<number>>();
        out.set(relation, (out.get(relation) ?? new Set<number>()).add(setId));
        result.reattached.set(owner, out);
      }
    }
  }
  return result;
}
