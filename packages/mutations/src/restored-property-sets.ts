/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isEntityRef, safeUtf8Decode, type PropertySet } from '@ifc-lite/data';
import { splitStepTopLevel } from '@ifc-lite/encoding';
import type { Mutation, MutationStoreShape, NewEntity } from './types.js';

const RELATION = 'IFCRELDEFINESBYPROPERTIES';
const NO_SETS: ReadonlySet<PropertySet> = new Set();

function ref(value: unknown): number | undefined {
  if (isEntityRef(value)) return value.ref;
  return typeof value === 'string' && /^#\d+$/.test(value) ? Number(value.slice(1)) : undefined;
}

function refs(value: unknown): number[] {
  const token = typeof value === 'string' ? value.trim() : '';
  const items = token.startsWith('(') && token.endsWith(')')
    ? splitStepTopLevel(token.slice(1, -1)) : value;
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

/** Find ordinary sets whose attachment was explicitly written after the owner deleted their name. */
export function restoredPropertySets(
  owner: number, base: readonly PropertySet[], deleted: ReadonlySet<string>,
  history: readonly Mutation[], store: MutationStoreShape | undefined, created: (id: number) => NewEntity | null,
): ReadonlySet<PropertySet> {
  if (!deleted.size) return NO_SETS;
  const candidates = new Map<number, PropertySet>();
  for (const set of base) {
    if (!set.predefined && deleted.has(`${owner}:${set.name}`) && 'expressId' in set && typeof set.expressId === 'number') {
      candidates.set(set.expressId, set);
    }
  }
  if (!candidates.size) return NO_SETS;
  const restored = new Map<number, Set<number | undefined>>();
  const latestDelete = new Map<string, number>();
  history.forEach((row, index) => {
    if (!row.undone && row.entityId === owner && row.psetName && row.setGlobalId === undefined &&
        (row.type === 'DELETE_PROPERTY_SET' || row.type === 'CREATE_PROPERTY_SET')) latestDelete.set(row.psetName, index);
  });
  if (!latestDelete.size) return NO_SETS;
  const restore = (id: number, relationship: number | undefined, position: number) => {
    const set = candidates.get(id);
    const cutoff = set && latestDelete.get(set.name);
    if (cutoff === undefined || position <= cutoff) return;
    let edges = restored.get(id);
    if (!edges) restored.set(id, edges = new Set());
    edges.add(relationship);
  };
  const relations = new Map<number, { owners: number[]; sets: number[] }>();
  let direct: number[] = [];
  history.forEach((row, index) => {
    if (row.undone) return;
    const id = row.entityId, slot = row.attributeName;
    const positional = row.type === 'UPDATE_POSITIONAL_ATTRIBUTE';
    const named = row.type === 'UPDATE_ATTRIBUTE';
    if (id === owner && ((named && slot === 'HasPropertySets') || (positional && slot === '@5'))) {
      direct = refs(row.newValue);
      for (const set of direct) restore(set, undefined, index);
    }
    const related = positional && slot === '@4';
    const definition = (named && slot === 'RelatingPropertyDefinition') || (positional && slot === '@5');
    if (!related && !definition && row.type !== 'CREATE_ENTITY') return;
    const entity = created(id);
    // @raw-entity-enumeration-ok a journal row specifies the relation being written.
    const kind = entity?.type ?? store?.entityIndex.byId.get(id)?.type;
    if (kind?.toUpperCase() !== RELATION) return;
    let relation = relations.get(id);
    if (!relation) {
      const attrs = entity?.attributes ?? sourceAttributes(store, id);
      const set = ref(attrs[5]);
      relation = { owners: refs(attrs[4]), sets: set === undefined ? refs(attrs[5]) : [set] };
      relations.set(id, relation);
    }
    if (related) relation.owners = refs(row.newValue);
    if (definition) {
      const set = ref(row.newValue);
      relation.sets = set === undefined ? [] : [set];
    }
    if (relation.owners.includes(owner)) {
      for (const set of relation.sets) restore(set, id, index);
    }
  });
  const result = new Set<PropertySet>();
  for (const [id, edges] of restored) {
    for (const edge of edges) {
      const relation = edge === undefined ? undefined : relations.get(edge);
      const linked = edge === undefined ? direct.includes(id) : relation?.owners.includes(owner) && relation.sets.includes(id);
      if (linked) {
        result.add(candidates.get(id)!);
        break;
      }
    }
  }
  return result;
}
