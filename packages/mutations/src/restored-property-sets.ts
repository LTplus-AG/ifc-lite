/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, isEntityRef, safeUtf8Decode, type Property, type PropertySet } from '@ifc-lite/data';
import { AttachmentOwnership, type AttachmentEdge } from './attachment-ownership.js';
import { decodeIfcString, splitStepTopLevel } from '@ifc-lite/encoding';
import { hasTypeSetSlot, typeSetList } from './ownership-history.js';
import { inspectHistory, inspectRecords } from './indexed-mutation-history.js';
import type { Mutation, MutationStoreShape, NewEntity } from './types.js';

const RELATION = 'IFCRELDEFINESBYPROPERTIES';

function ref(value: unknown): number | undefined {
  if (isEntityRef(value)) return value.ref;
  const token = typeof value === 'string' ? value.trim() : '';
  return /^#\d+$/.test(token) ? Number(token.slice(1)) : undefined;
}

function refs(value: unknown): number[] {
  const token = typeof value === 'string' ? value.trim() : '';
  const list = /^IFCPROPERTYSETDEFINITIONSET\s*\((.*)\)$/is.exec(token)?.[1].trim() ?? token;
  const items = list.startsWith('(') && list.endsWith(')')
    ? splitStepTopLevel(list.slice(1, -1)) : value;
  if (!Array.isArray(items)) return [];
  return items.flatMap(item => {
    const id = ref(item);
    return id === undefined ? [] : [id];
  });
}

function sourceAttributes(store: MutationStoreShape | undefined, id: number): unknown[] {
  // @raw-entity-enumeration-ok a journal row specifies the relation to read.
  const record = store?.entityIndex.byId.get(id);
  if (!record || !store?.source) return [];
  const text = safeUtf8Decode(store.source.slice(record.byteOffset, record.byteOffset + record.byteLength));
  const start = text.indexOf('('), end = text.lastIndexOf(')');
  return start >= 0 && end > start ? splitStepTopLevel(text.slice(start + 1, end)) : [];
}

export function setRecord(set: object): number | undefined {
  return 'expressId' in set && typeof set.expressId === 'number' ? set.expressId : undefined;
}

export function recordNameEdit(row: Mutation): string | undefined {
  if (!(row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'Name') &&
      !(row.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && row.attributeName === '@2')) return undefined;
  const value = row.newValue;
  return typeof value === 'string' ? value
    : value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string' ? value.literal : undefined;
}

function rawName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text.startsWith("'") ? decodeIfcString(text.slice(1, -1).replaceAll("''", "'")) : text;
}

// Only relationship edits can change ownership from outside the owner or
// its sets. Index those edges once per revision, including the former owners
// of links that lost an element. Reading a draft must not clone its journal.
const changedLinks = new WeakMap<Mutation[], {
  revision: number; length: number; store?: MutationStoreShape; byOwner: Map<number, Set<number>>;
}>();

function relationshipEdits(
  history: Mutation[], revision: number, owner: number, store: MutationStoreShape | undefined,
  created: (id: number) => NewEntity | null,
): Set<number> | undefined {
  const cached = changedLinks.get(history);
  if (cached && cached.revision === revision && cached.length === history.length && cached.store === store) {
    return cached.byOwner.get(owner);
  }
  const byOwner = new Map<number, Set<number>>();
  const seen = new Set<number>();
  const add = (id: number, ids: number[]) => {
    for (const key of ids) {
      const links = byOwner.get(key);
      if (links) links.add(id);
      else byOwner.set(key, new Set([id]));
    }
  };
  // Redo can notify readers before it clears the undone flag. Index
  // candidate links unconditionally and check that flag during replay.
  for (const row of inspectHistory(history)) {
    const slot = row.attributeName;
    if (slot !== '@4' && slot !== '@5' && slot !== 'RelatingPropertyDefinition' &&
        row.type !== 'CREATE_ENTITY' && row.type !== 'DELETE_ENTITY') continue;
    const id = row.entityId;
    const made = created(id);
    // @raw-entity-enumeration-ok look up a single journal record by id.
    const type = made?.type ?? store?.entityIndex.byId.get(id)?.type;
    if (type?.toUpperCase() !== RELATION) continue;
    if (!seen.has(id)) {
      seen.add(id);
      add(id, refs((made?.attributes ?? sourceAttributes(store, id))[4]));
    }
    if (slot === '@4') add(id, refs(row.newValue));
  }
  changedLinks.set(history, { revision, length: history.length, store, byOwner });
  return byOwner.get(owner);
}

/** Apply each edit to the record that owns it at that point in the journal.
 * Read only records named by this owner's sets or by a changed relationship.
 * In particular the final order of sets cannot move an earlier edit. */
export function restoredPropertySets(
  owner: number, base: readonly PropertySet[], original: () => readonly PropertySet[],
  history: Mutation[], store: MutationStoreShape | undefined, created: (id: number) => NewEntity | null,
  revision = 0, layout?: () => readonly string[] | undefined,
) {
  const own = inspectRecords(history, new Set([owner]));
  if (!own.some(row => !row.undone && row.type === 'DELETE_PROPERTY_SET' &&
      row.setGlobalId === undefined && !row.propertyRename)) return undefined;
  const scopes = new Map<string, AttachmentOwnership>();
  const names = new Map<number, string>();
  const members = new Map<number, Set<string>>();
  const initial: number[] = [];
  const originals = original();
  for (const set of [...originals, ...base]) {
    const id = setRecord(set);
    if (id === undefined || set.predefined) continue;
    if (!names.has(id)) names.set(id, rawName(sourceAttributes(store, id)[2]) ?? rawName(created(id)?.attributes[2]) ?? set.name);
    members.set(id, new Set(set.properties.map(p => p.name)));
  }
  for (const set of originals) {
    const id = setRecord(set);
    if (id !== undefined && !set.predefined) initial.push(id);
  }

  const typeOwner = hasTypeSetSlot(layout?.(), own);
  const records = new Set([owner, ...names.keys()]);
  for (const link of relationshipEdits(history, revision, owner, store, created) ?? []) {
    records.add(link);
    // Editing RelatedObjects can temporarily attach the link's original
    // definition without ever writing the definition slot.
    const value = (created(link)?.attributes ?? sourceAttributes(store, link))[5];
    const set = ref(value);
    if (set !== undefined) records.add(set);
    else for (const id of refs(value)) records.add(id);
  }
  // A set may have been attached only temporarily, and been renamed while
  // attached. Include its edits even when the final base no longer lists it.
  for (const row of inspectRecords(history, records)) {
    if (row.undone) continue;
    if (row.entityId === owner && typeOwner && typeSetList(row)) {
      for (const id of refs(row.newValue)) records.add(id);
    } else if (row.attributeName === 'RelatingPropertyDefinition' || row.attributeName === '@5') {
      const id = ref(row.newValue);
      if (id !== undefined) records.add(id);
    }
  }
  const deleted = new Set<number>();
  let direct = initial;
  const related = new Map<number, { owners: number[]; sets: number[]; offset: number }>();
  const edges = (): AttachmentEdge[] => {
    const list: AttachmentEdge[] = direct.map(id => [id, undefined]);
    // Claims follow source order, including when later edits touched an
    // earlier relationship. Authored relationships follow source records.
    const ordered = [...related].sort(([a, first], [b, second]) => first.offset - second.offset || a - b);
    for (const [rel, relation] of ordered) {
      if (relation.owners.includes(owner)) for (const id of relation.sets) list.push([id, rel]);
    }
    return list.filter(([id]) => !deleted.has(id));
  };
  const attach = (id: number, rel?: number) => {
    if (!names.has(id)) {
      const attrs = created(id)?.attributes ?? sourceAttributes(store, id);
      const name = rawName(attrs[2]);
      if (name === undefined) return;
      names.set(id, name);
      members.set(id, new Set(refs(attrs[4]).flatMap(member =>
        rawName((created(member)?.attributes ?? sourceAttributes(store, member))[0]) ?? [])));
    }
    const scope = scopes.get(names.get(id)!);
    if (scope) scope.attach([id, rel], members.get(id) ?? new Set());
  };
  const settle = () => {
    const list = edges();
    for (const scope of scopes.values()) scope.applyPending(scope.reconcile(list));
  };
  for (const row of inspectRecords(history, records)) {
    if (row.undone) continue;
    const id = row.entityId, slot = row.attributeName;
    if (id === owner && row.psetName !== undefined && row.setGlobalId === undefined && !(row.type === 'DELETE_PROPERTY_SET' && row.propertyRename)) {
      const scope = scopes.get(row.psetName);
      if (row.type === 'DELETE_PROPERTY_SET') {
        const next = scope ?? new AttachmentOwnership();
        next.deleteSet();
        scopes.set(row.psetName, next);
      } else if (row.type === 'CREATE_PROPERTY_SET') scope?.replaceSet(row);
      else if (scope && ['UPDATE_PROPERTY', 'CREATE_PROPERTY', 'DELETE_PROPERTY'].includes(row.type)) {
        scope.edit(row, scope.reconcile(edges()));
      }
      continue;
    }
    if (row.type === 'DELETE_ENTITY' && names.has(id)) {
      deleted.add(id);
      settle();
      continue;
    }
    const rename = recordNameEdit(row);
    if (rename !== undefined && names.has(id)) {
      const before = names.get(id)!;
      if (before === rename) continue;
      names.set(id, rename);
      const from = scopes.get(before), to = scopes.get(rename);
      if (!from && (!to || (!to.enabled && to.replacement))) continue;
      const current = edges();
      if (!from?.attached.has(id) && !current.some(([set]) => set === id)) continue;
      const destination = to ?? new AttachmentOwnership();
      destination.enabled = true;
      scopes.set(rename, destination);
      if (from) from.moveSet(id, destination);
      for (const [set, rel] of current) {
        if ((set === id && !from) || (!to && set !== id && names.get(set) === rename)) attach(set, rel);
      }
      settle();
      continue;
    }
    const positional = row.type === 'UPDATE_POSITIONAL_ATTRIBUTE';
    const named = row.type === 'UPDATE_ATTRIBUTE';
    if (id === owner && typeOwner && typeSetList(row)) {
      direct = refs(row.newValue);
      for (const set of direct) attach(set);
      settle();
      continue;
    }
    const owners = positional && slot === '@4';
    const definition = (named && slot === 'RelatingPropertyDefinition') || (positional && slot === '@5');
    if (!owners && !definition && row.type !== 'CREATE_ENTITY' && row.type !== 'DELETE_ENTITY') continue;
    const entity = created(id);
    // @raw-entity-enumeration-ok journal identifies the relationship to read.
    const source = store?.entityIndex.byId.get(id);
    if ((entity?.type ?? source?.type ?? row.attributeName)?.toUpperCase() !== RELATION) continue;
    let relation = related.get(id);
    if (!relation) {
      const attrs = entity?.attributes ?? sourceAttributes(store, id);
      const set = ref(attrs[5]);
      relation = { owners: refs(attrs[4]), sets: set === undefined ? refs(attrs[5]) : [set], offset: source?.byteOffset ?? Infinity };
    }
    const wasAttached = relation.owners.includes(owner);
    if (wasAttached) direct = direct.filter(set => !relation.sets.includes(set));
    if (owners) relation.owners = refs(row.newValue);
    if (definition) relation.sets = refs([row.newValue]);
    if (row.type === 'DELETE_ENTITY') relation.owners = [];
    if (!wasAttached && !relation.owners.includes(owner) && !related.has(id)) {
      // Remember retargets of a relation before it gains this owner.
      if (definition) related.set(id, relation);
      continue;
    }
    related.set(id, relation);
    if (relation.owners.includes(owner)) for (const set of relation.sets) attach(set, id);
    settle();
  }
  const active = new Map([...scopes].filter(([, scope]) => scope.enabled));
  if (!active.size) return undefined;
  const visible = (set: PropertySet) => {
    const id = setRecord(set);
    return id === undefined ? undefined : active.get(set.name)?.attached.get(id);
  };
  return { active, visible, has: (set: PropertySet) => Boolean(visible(set)?.relationships.size) };
}

export type RestoredSets = NonNullable<ReturnType<typeof restoredPropertySets>>;

export function projectedMembers(set: PropertySet, ownership: RestoredSets): PropertySet | undefined {
  const attachment = ownership.visible(set);
  if (!attachment?.relationships.size) return undefined;
  const edits = new Map(attachment.edits);
  const properties = set.properties.flatMap<Property>(property => {
    const row = edits.get(property.name);
    if (!row) return [property];
    edits.delete(property.name);
    if (row.type === 'DELETE_PROPERTY') return [];
    return [{ ...property, value: row.newValue ?? null, type: row.valueType ?? property.type,
      dataType: row.dataType ?? property.dataType, unit: row.unit === null ? undefined : row.unit ?? property.unit }];
  });
  for (const [name, row] of edits) {
    if (row.type !== 'DELETE_PROPERTY') properties.push({
      name, type: row.valueType ?? PropertyValueType.String, value: row.newValue ?? null, dataType: row.dataType, unit: row.unit ?? undefined,
    });
  }
  return { ...set, properties };
}

export function appendRestoredSets(restored: RestoredSets | undefined, seenPsets: Set<string>, result: PropertySet[]): void {
  for (const [name, scope] of restored?.active ?? []) {
    seenPsets.add(name);
    const properties = scope.replacement ? [...scope.replacement.values()] : [...scope.pending].map(([key, row]) =>
      ({ name: key, type: row.valueType ?? PropertyValueType.String, value: row.newValue ?? null, unit: row.unit ?? undefined, dataType: row.dataType }));
    if (properties.length) result.push({ name, globalId: '', properties });
  }
}
