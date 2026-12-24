/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which elements belong to a system, in an IFCX file (#14922). The element states it, in `bsi::ifc::system::partofsystem`.
 * IFCX has no attribute for the members of any other group, so those groups are named in the result.
 */

import { RelationshipType, flattenRelationshipEdges } from '@ifc-lite/data';
import { ATTR } from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { getInheritanceChainAcrossSchemas, resolveEffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';
import type { Ifc5EntityRow } from './ifc5-effective-rows.js';
import type { Ifc5EntityMaps } from './ifc5-entity-maps.js';
import type { Ifc5ElementRef } from './ifc5-left-out.js';
import type { IfcxNodeOutput } from './ifc5-types.js';

const RECORDS = new Set(['IFCRELASSIGNSTOGROUP', 'IFCRELASSIGNSTOGROUPBYFACTOR']);
/** The groups of each member. */
type Memberships = Map<number, Set<number>>;

/** The memberships of the source, with the edits of the session where `view` is given. */
function memberships(dataStore: IfcDataStore, view: MutablePropertyView | null): Memberships {
  const found: Memberships = new Map();
  const add = (member: number, group: number): void => {
    if (view?.isDeleted?.(member) || view?.isDeleted?.(group)) return;
    const groups = found.get(member);
    if (groups) groups.add(group);
    else found.set(member, new Set([group]));
  };
  // A store without its source bytes keeps the relations it was parsed with.
  const readable = dataStore.source.byteLength ? dataStore : { ...dataStore, getEntity: () => null };
  // @raw-entity-enumeration-ok the class in the source; `isRecord` also looks at the one the session gave it
  const sourceType = (id: number): string | undefined => dataStore.entityIndex.byId.get(id)?.type;
  /** Only these relations are resolved: the values of others do not matter here. */
  const isRecord = (id: number, type?: string): boolean =>
    [type, view?.getEntityTypeMutation(id)?.newType].some((name) => RECORDS.has(name?.toUpperCase() ?? ''));
  const edited = typeof view?.getNewEntities === 'function' ? resolveEffectiveRelationshipOverlay(readable, {
    createdEntities: () => (view.readNewEntities?.() ?? view.getNewEntities()).filter(({ expressId, type }) => isRecord(expressId, type)),
    mutatedEntityIds: () => [...view.getEditedEntityIds?.() ?? []].filter((id) => isRecord(id, sourceType(id))),
    namedAttributes: (id) => view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value] as const),
    positionalAttributes: (id) => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: (id) => view.getEntityTypeMutation(id)?.newType,
    isDeleted: (id) => view.isDeleted(id),
  }) : null;
  // The relations of an IFCX file are numbered on their own, so those numbers are no entities.
  // @raw-entity-enumeration-ok asks whether the source has relation records; the edits to them are applied below
  const hasRecords = [...RECORDS].some((type) => dataStore.entityIndex.byType.get(type)?.length);
  if (dataStore.relationships) {
    for (const { sourceId, targetId, type, relationshipId } of flattenRelationshipEdges(dataStore.relationships.forward)) {
      if (type !== RelationshipType.AssignsToGroup && type !== RelationshipType.AssignsToGroupByFactor) continue;
      if (hasRecords && (view?.isDeleted?.(relationshipId) || edited?.supersededSourceIds.has(relationshipId))) continue;
      add(targetId, sourceId);
    }
  }
  for (const { relationshipType, relating, related } of edited?.relationships ?? []) {
    if (RECORDS.has(relationshipType.toUpperCase())) for (const group of relating) for (const member of related) add(member, group);
  }
  return found;
}

const NO_GROUPS: ReadonlySet<number> = new Set();

/**
 * State the systems of each written element. A `changesOnly` file also gets a node for every other element of the source
 * whose systems the session changed. Returns the groups whose members are not in the file, and the members whose change
 * is lost because the file has no node for them, such as an opening.
 */
export function writeSystemMembers(
  dataStore: IfcDataStore, view: MutablePropertyView | null, rows: readonly Ifc5EntityRow[], maps: Pick<Ifc5EntityMaps, 'entityUuids'>,
  written: ReadonlyMap<number, IfcxNodeOutput>, changesOnly: boolean, nodes: IfcxNodeOutput[],
): { groupMembersLeftOut: Ifc5ElementRef[]; membersWithoutNode: Ifc5EntityRow[] } {
  const now = memberships(dataStore, view);
  const before = changesOnly || dataStore.schemaVersion === 'IFC5' ? memberships(dataStore, null) : now;
  const rowOf = new Map(rows.map((row) => [row.expressId, row]));
  const isNew = (id: number): boolean => view?.hasNewEntity?.(id) === true;
  // Not every row of the source has a path: openings and type objects are in no file.
  const inFile = (id: number): boolean => written.has(id) || (changesOnly && maps.entityUuids.has(id) && !isNew(id));
  const byClass = new Map<string, boolean>();
  const isSystem = (id: number): boolean => {
    const type = rowOf.get(id)?.type ?? '';
    let known = byClass.get(type);
    if (known === undefined) byClass.set(type, known = getInheritanceChainAcrossSchemas(type).includes('IfcSystem'));
    return known;
  };
  const leftOut = new Set<number>();
  const membersWithoutNode: Ifc5EntityRow[] = [];
  for (const member of new Set([...now.keys(), ...(changesOnly ? before.keys() : [])])) {
    const row = rowOf.get(member);
    if (!row) continue;
    const groups = now.get(member) ?? NO_GROUPS;
    const former = before.get(member) ?? NO_GROUPS;
    const changed = changesOnly && (groups.size !== former.size || [...groups].some((group) => !former.has(group)));
    if (changed && !written.has(member) && !maps.entityUuids.has(member)) membersWithoutNode.push(row);
    if (!inFile(member) || (!changed && !written.has(member))) continue;
    const refs: { ref: string }[] = [];
    for (const group of groups) {
      // What an IFCX file states of a group stays, whatever its class.
      const canState = isSystem(group) || (dataStore.schemaVersion === 'IFC5' && former.has(group));
      const path = maps.entityUuids.get(group);
      if (canState && path !== undefined && inFile(group)) refs.push({ ref: path });
      else if (changesOnly ? !former.has(group) : written.has(group)) leftOut.add(group);
    }
    if (!refs.length && !(changed && former.size)) continue;
    const value = refs.length ? refs : null; // `null` takes the systems of the source away
    const node = written.get(member);
    if (node) (node.attributes ??= {})[ATTR.PART_OF_SYSTEM] = value;
    else nodes.push({ path: maps.entityUuids.get(member)!, attributes: { [ATTR.PART_OF_SYSTEM]: value } });
  }
  const groupMembersLeftOut = [...leftOut].flatMap((id) => {
    const row = rowOf.get(id);
    return row ? [{ entityId: id, type: row.type, name: row.name }] : [];
  });
  return { groupMembersLeftOut, membersWithoutNode };
}
