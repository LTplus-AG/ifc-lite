/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { AttachmentOwnership, recordsInEffect, type AttachmentEdge, type Mutation } from '@ifc-lite/mutations';
import { decodeIfcString } from '@ifc-lite/encoding';
import { serializeNamedAttribute, serializePositionalOverride } from './step-attribute-serializers.js';
import { readStepSlots } from './step-argument-parser.js';
import { readRelation } from './step-property-set-index.js';
import { entityLineText, hasEmptySourceMembers, type PropertySetContext } from './step-property-set-readers.js';
import { withoutComments } from './step-comment-skip.js';
import { slotReferences, unwrapReferenceListSlot } from './step-reference-list-slot.js';
import { serializeStepValue } from './step-serialization.js';
import { hasPropertySetsToken, isTypeClass, namedTypeOwnedPsetIds } from './type-owned-psets.js';

const RELATION = 'IFCRELDEFINESBYPROPERTIES';
const PROPERTY_SET = 'IFCPROPERTYSET';
const NAME = 2;
const MEMBERS = 4;
const DEFINITIONS = 5;

interface RecordSlots {
  type: string;
  slots: string[];
}
type SetAttachments = Map<number, Map<number | undefined, Set<number>>>;

export interface EmptyPropertySetDeletions {
  attachments: SetAttachments;
  ownership: Map<number, Map<string, AttachmentOwnership>>;
  emptyOnly: Map<number, Set<string>>;
}

function addAttachment(attachments: SetAttachments, owner: number, rel: number | undefined, setId: number): void {
  let edges = attachments.get(owner);
  if (!edges) attachments.set(owner, edges = new Map());
  let sets = edges.get(rel);
  if (!sets) edges.set(rel, sets = new Set());
  sets.add(setId);
}

function deletionName(row: Mutation): string | undefined {
  return row.type === 'DELETE_PROPERTY_SET' && row.setGlobalId === undefined ? row.psetName : undefined;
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
export function emptyPropertySetDeletions(ctx: PropertySetContext, mutations: Mutation[]): EmptyPropertySetDeletions {
  const result: EmptyPropertySetDeletions = { attachments: new Map(), ownership: new Map(), emptyOnly: new Map() };
  if (!mutations.some(row => !row.undone && deletionName(row) !== undefined)) return result;
  const active = recordsInEffect(mutations);
  const related = new Map<number, Set<number>>();
  for (const row of active) if (deletionName(row) !== undefined && !related.has(row.entityId)) related.set(row.entityId, new Set());

  const made = new Map((ctx.mutationView?.getNewEntities?.() ?? []).map(entity => [entity.expressId, entity]));
  const pending = new Map<number, string | null>();
  for (const row of active) {
    if (row.type !== 'CREATE_ENTITY') continue;
    const entity = made.get(row.entityId);
    if (!entity) continue;
    if (entity.creationId !== undefined) {
      if (entity.creationId === row.id) pending.set(row.entityId, row.id);
      continue;
    }
    // An older payload can use one matching relationship row for attachment
    // order. A second row makes that inference ambiguous.
    if (entity.type.toUpperCase() === RELATION) {
      const matches = !pending.has(row.entityId) && row.id && typeof row.attributeName === 'string'
        && row.attributeName.toUpperCase() === RELATION;
      pending.set(row.entityId, matches ? row.id : null);
    }
  }
  const changed = new Map<number, RecordSlots>();
  function read(id: number): RecordSlots | undefined {
    const existing = changed.get(id);
    if (existing) return existing;
    const authored = made.get(id);
    if (authored && pending.get(id) == null) {
      return { type: authored.type.toUpperCase(), slots: authored.attributes.map(value => serializeStepValue(value)) };
    }
    const source = entityLineText(ctx, id);
    const record = source === null ? null : readStepSlots(source);
    return record ? { type: record.type, slots: [...record.slots] } : undefined;
  }

  // @raw-entity-enumeration-ok seed pre-edit relationships from the source; journal rows replay authored links, edits, and deletions in order.
  for (const id of ctx.dataStore.entityIndex.byType.get(RELATION) ?? []) {
    const relation = readRelation(entityLineText(ctx, id));
    for (const owner of relation?.related ?? []) related.get(owner)?.add(id);
  }
  function currentAttachments(owner: number): AttachmentEdge[] {
    const record = read(owner);
    const edges: AttachmentEdge[] = isTypeClass(record?.type ?? '')
      ? slotReferences(record?.slots[DEFINITIONS]).map(set => [set, undefined]) : [];
    const relations = [...related.get(owner) ?? []].sort((a, b) => {
      // @raw-entity-enumeration-ok point lookups for source relationship order.
      const first = ctx.dataStore.entityIndex.byId.get(a)?.byteOffset ?? Infinity;
      // @raw-entity-enumeration-ok point lookups for source relationship order.
      const second = ctx.dataStore.entityIndex.byId.get(b)?.byteOffset ?? Infinity;
      return first === second ? a - b : first - second;
    });
    for (const rel of relations) {
      for (const set of slotReferences(read(rel)?.slots[DEFINITIONS])) edges.push([set, rel]);
    }
    // A type list can still reference a record deleted later in the log.
    // It must not claim the next member edit.
    return edges.filter(([set]) => changed.get(set)?.type !== '');
  }

  const affected = new Set<number>();
  function restoreAttachments(owner: number, rel: number | undefined, ids: readonly number[]): void {
    const names = result.ownership.get(owner);
    if (!names) return;
    const empty = result.attachments.get(owner)?.get(rel);
    for (const setId of ids) {
      empty?.delete(setId);
      const set = read(setId);
      if (set?.type !== PROPERTY_SET) continue;
      const name = stepName(set.slots[NAME]);
      const scope = name === null ? undefined : names.get(name);
      if (!scope || !unwrapReferenceListSlot(set.slots[MEMBERS] ?? '')) continue;
      const members = slotReferences(set.slots[MEMBERS]).flatMap(member => {
        const name = stepName(read(member)?.slots[0]);
        return name === null ? [] : [name];
      });
      scope.attach([setId, rel], new Set(members));
      affected.add(owner);
    }
  }

  function renameSet(setId: number, before: string, after: string): void {
    for (const [owner, names] of result.ownership) {
      const from = names.get(before);
      let to = names.get(after);
      // A deleted record stays hidden when renamed, even before the first
      // reattachment. A different record may move into the deleted name.
      // Leave a replacement alone until an explicit attachment takes it over.
      if (!from && (!to || (!to.enabled && to.replacement))) continue;
      const edges = currentAttachments(owner);
      const moved = edges.filter(([id]) => id === setId);
      if (!moved.length && !from?.attached.has(setId)) continue;
      if (!to) {
        names.set(after, to = new AttachmentOwnership());
        // The new name had no deletion. Carry all its other current sets forward.
        for (const [id, rel] of edges) {
          if (id !== setId && stepName(read(id)?.slots[NAME]) === after) restoreAttachments(owner, rel, [id]);
        }
      }
      to.enabled = true;
      if (from) {
        from.moveSet(setId, to);
      } else {
        for (const [, rel] of moved) restoreAttachments(owner, rel, [setId]);
      }
      affected.add(owner);
    }
  }

  function reconcileOwners(): void {
    for (const owner of affected) {
      const edges = currentAttachments(owner);
      for (const scope of result.ownership.get(owner)?.values() ?? []) {
        scope.applyPending(scope.reconcile(edges));
      }
    }
    affected.clear();
  }

  function attachCreatedRelation(id: number): void {
    const record = read(id);
    if (record?.type !== RELATION) return;
    for (const owner of slotReferences(record.slots[MEMBERS])) {
      related.get(owner)?.add(id);
      restoreAttachments(owner, id, slotReferences(record.slots[DEFINITIONS]));
    }
    reconcileOwners();
  }
  // Legacy restored bodies without a creation row are present at the start.
  for (const [id, entity] of made) {
    if (pending.get(id) == null && entity.type.toUpperCase() === RELATION) attachCreatedRelation(id);
  }

  const schema = ctx.dataStore.schemaVersion;
  const sourceSchema = schema === 'IFC2X3' || schema === 'IFC4X3' || schema === 'IFC5' ? schema : 'IFC4';
  const realSlots = new Set<number>();

  function updateRelationship(id: number, record: RecordSlots, slot: number, row: Mutation): void {
    const value = row.newValue ?? null;
    const previous = record.slots[slot] ?? '$';
    const positional = row.type === 'UPDATE_POSITIONAL_ATTRIBUTE';
    const written = positional
      ? serializePositionalOverride(RELATION, slot, value, previous, realSlots, sourceSchema)
      : serializeNamedAttribute(RELATION, slot, String(value), previous, realSlots, sourceSchema);
    if (written === null) return;
    record.slots[slot] = written;
    if (slot === MEMBERS && positional) {
      const owners = namedTypeOwnedPsetIds(written);
      if (owners?.length) {
        const sets = slotReferences(record.slots[DEFINITIONS]);
        for (const owner of owners) restoreAttachments(owner, id, sets);
      }
    } else if (slot === DEFINITIONS && typeof value === 'string' && /^#\d+$/.test(value.trim())) {
      const sets = slotReferences(written);
      if (sets.length) {
        for (const owner of slotReferences(record.slots[MEMBERS])) restoreAttachments(owner, id, sets);
      }
    }
  }

  const fileEmpty = new Map<number, boolean>();
  for (const row of active) {
    const id = row.entityId;
    if (row.type === 'CREATE_ENTITY' && typeof row.id === 'string' && pending.get(id) === row.id) {
      pending.delete(id);
      attachCreatedRelation(id);
      continue;
    }
    const name = deletionName(row);
    if (name !== undefined) {
      const owner = read(id);
      if (owner?.type === '') continue;
      let names = result.ownership.get(id);
      if (!names) result.ownership.set(id, names = new Map());
      let scope = names.get(name);
      if (!scope) names.set(name, scope = new AttachmentOwnership());
      scope.deleteSet();
      const candidates = currentAttachments(id);

      const emptyOnly = result.emptyOnly.get(id) ?? new Set<string>();
      let empty = false;
      let other = false;
      for (const [setId, rel] of candidates) {
        const set = read(setId);
        if (set?.type !== PROPERTY_SET || stepName(set.slots[NAME]) !== name) continue;
        const sourceEmpty = fileEmpty.get(setId) ?? hasEmptySourceMembers(ctx, setId, PROPERTY_SET);
        fileEmpty.set(setId, sourceEmpty);
        const members = unwrapReferenceListSlot(set.slots[MEMBERS] ?? '');
        if (sourceEmpty && members && withoutComments(members.body).trim() === '') {
          addAttachment(result.attachments, id, rel, setId);
          empty = true;
        } else {
          other = true;
        }
      }
      if (empty && !other) emptyOnly.add(name);
      else emptyOnly.delete(name);
      result.emptyOnly.set(id, emptyOnly);
      continue;
    }

    if (row.psetName !== undefined && row.setGlobalId === undefined) {
      const scope = result.ownership.get(id)?.get(row.psetName);
      if (scope && (row.type === 'CREATE_PROPERTY' || row.type === 'UPDATE_PROPERTY' || row.type === 'DELETE_PROPERTY')) {
        scope.edit(row, scope.reconcile(currentAttachments(id)));
      } else if (scope && row.type === 'CREATE_PROPERTY_SET') {
        scope.replaceSet(row);
      }
    }

    if (row.type !== 'UPDATE_POSITIONAL_ATTRIBUTE' && row.type !== 'UPDATE_ATTRIBUTE'
      && row.type !== 'UPDATE_ENTITY_TYPE' && row.type !== 'DELETE_ENTITY') continue;
    const record = read(id);
    if (!record) continue;
    const slot = editedSlot(record, row);
    const previousType = record.type;
    const previousName = record.type === PROPERTY_SET && slot === NAME ? stepName(record.slots[NAME]) : null;
    const type = row.type === 'DELETE_ENTITY' ? ''
      : row.type === 'UPDATE_ENTITY_TYPE' ? (row.entityType ?? String(row.newValue ?? record.type)).toUpperCase()
      : record.type;
    const takesSlot = record.type === PROPERTY_SET ? (slot === NAME || slot === MEMBERS)
      : record.type === RELATION ? (slot === MEMBERS || slot === DEFINITIONS)
      : isTypeClass(record.type) && slot === DEFINITIONS;
    if (type === record.type && !takesSlot) continue;
    if (record.type === RELATION) {
      for (const owner of slotReferences(record.slots[MEMBERS])) {
        related.get(owner)?.delete(id);
        if (result.ownership.has(owner)) affected.add(owner);
      }
    }
    record.type = type;
    if (takesSlot) {
      const value = row.newValue ?? null;
      // Named reference edits carry the STEP token. Positional edits carry its native value.
      try {
        if (slot === DEFINITIONS && isTypeClass(record.type)) {
          if (result.ownership.has(id)) affected.add(id);
          const ids = namedTypeOwnedPsetIds(row.type === 'UPDATE_ATTRIBUTE' && typeof value === 'string'
            ? value : serializeStepValue(value));
          record.slots[slot] = ids === null ? serializeStepValue(value) : hasPropertySetsToken(ids);
          // Only an explicit list supplied by this write restores direct links.
          if (ids !== null) restoreAttachments(id, undefined, ids);
        } else if (record.type === RELATION) {
          updateRelationship(id, record, slot, row);
        } else {
          record.slots[slot] = row.type === 'UPDATE_ATTRIBUTE' && slot !== NAME && typeof value === 'string'
            ? value : serializeStepValue(value);
        }
      } catch {
        // swallow-ok: the normal mutation writer reports unreadable values at emission.
      }
    }
    if (record.type === RELATION) {
      for (const owner of slotReferences(record.slots[MEMBERS])) related.get(owner)?.add(id);
    }
    changed.set(id, record);
    if (record.type === RELATION && previousType !== RELATION) {
      for (const owner of slotReferences(record.slots[MEMBERS])) {
        restoreAttachments(owner, id, slotReferences(record.slots[DEFINITIONS]));
      }
    }
    if (previousName !== null) {
      const name = stepName(record.slots[NAME]);
      if (name !== null && name !== previousName) renameSet(id, previousName, name);
    }
    reconcileOwners();
  }
  return result;
}
