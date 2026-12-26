/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { recordsInEffect, type Mutation } from '@ifc-lite/mutations';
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

export interface PostDeletePropertyEdits {
  removed: Set<string>;
  replaced: boolean;
}

export interface EmptyPropertySetDeletions {
  attachments: SetAttachments;
  restoredSource: SetAttachments;
  deletedSourceIds: Map<number, Set<number>>;
  editsAfterDelete: Map<number, Map<string, PostDeletePropertyEdits>>;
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
  const result: EmptyPropertySetDeletions = {
    attachments: new Map(), restoredSource: new Map(), deletedSourceIds: new Map(),
    editsAfterDelete: new Map(), emptyOnly: new Map(),
  };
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

  for (const id of ctx.dataStore.entityIndex.byType.get(RELATION) ?? []) {
    const relation = readRelation(entityLineText(ctx, id));
    for (const owner of relation?.related ?? []) related.get(owner)?.add(id);
  }
  function attachCreatedRelation(id: number): void {
    const record = read(id);
    if (record?.type !== RELATION) return;
    for (const owner of slotReferences(record.slots[MEMBERS])) related.get(owner)?.add(id);
  }
  // Legacy restored bodies without a creation row are present at the start.
  for (const [id, entity] of made) {
    if (pending.get(id) == null && entity.type.toUpperCase() === RELATION) attachCreatedRelation(id);
  }

  function restoreAttachments(owner: number, rel: number | undefined, ids: readonly number[]): void {
    const names = result.editsAfterDelete.get(owner);
    if (!names) return;
    const empty = result.attachments.get(owner)?.get(rel);
    for (const setId of ids) {
      empty?.delete(setId);
      const set = read(setId);
      if (set?.type !== PROPERTY_SET || !ctx.dataStore.entityIndex.byId.has(setId)) continue;
      const name = stepName(set.slots[NAME]);
      const members = unwrapReferenceListSlot(set.slots[MEMBERS] ?? '');
      if (name !== null && names.has(name) && members) {
        addAttachment(result.restoredSource, owner, rel, setId);
      }
    }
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
      let names = result.editsAfterDelete.get(id);
      if (!names) result.editsAfterDelete.set(id, names = new Map());
      names.set(name, { removed: new Set(), replaced: false });
      let deletedSourceIds = result.deletedSourceIds.get(id);
      if (!deletedSourceIds) result.deletedSourceIds.set(id, deletedSourceIds = new Set());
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

      const emptyOnly = result.emptyOnly.get(id) ?? new Set<string>();
      let empty = false;
      let other = false;
      for (const [setId, relations] of candidates) {
        const set = read(setId);
        if (set?.type !== PROPERTY_SET || stepName(set.slots[NAME]) !== name) continue;
        if (ctx.dataStore.entityIndex.byId.has(setId)) deletedSourceIds.add(setId);
        const sourceEmpty = fileEmpty.get(setId) ?? hasEmptySourceMembers(ctx, setId, PROPERTY_SET);
        fileEmpty.set(setId, sourceEmpty);
        const members = unwrapReferenceListSlot(set.slots[MEMBERS] ?? '');
        if (sourceEmpty && members && withoutComments(members.body).trim() === '') {
          for (const rel of relations) addAttachment(result.attachments, id, rel, setId);
          empty = true;
        } else {
          other = true;
        }
        for (const rel of relations) result.restoredSource.get(id)?.get(rel)?.delete(setId);
      }
      if (empty && !other) emptyOnly.add(name);
      else emptyOnly.delete(name);
      result.emptyOnly.set(id, emptyOnly);
      continue;
    }

    if (row.psetName !== undefined && row.setGlobalId === undefined) {
      const edits = result.editsAfterDelete.get(id)?.get(row.psetName);
      if (edits && row.type === 'DELETE_PROPERTY' && row.propName !== undefined) edits.removed.add(row.propName);
      if (edits && row.type === 'CREATE_PROPERTY_SET') edits.replaced = true;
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
    if (record.type === RELATION) {
      for (const owner of slotReferences(record.slots[MEMBERS])) related.get(owner)?.delete(id);
    }
    record.type = type;
    if (takesSlot) {
      const value = row.newValue ?? null;
      // Named reference edits carry the STEP token. Positional edits carry its native value.
      try {
        if (slot === DEFINITIONS && isTypeClass(record.type)) {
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
  }
  return result;
}
