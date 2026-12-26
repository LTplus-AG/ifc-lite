/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which elements belong to a system, in an IFCX file (#14922). The element states it, in `bsi::ifc::system::partofsystem`.
 * IFCX has no attribute for the members of any other group, so those groups are named in the result.
 */

import { RelationshipType } from '@ifc-lite/data';
import { ATTR } from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { currentRelations } from './ifc5-current-relations.js';
import type { Ifc5EntityRow } from './ifc5-effective-rows.js';
import type { Ifc5EntityMaps } from './ifc5-entity-maps.js';
import type { Ifc5ElementRef } from './ifc5-left-out.js';
import type { IfcxNodeOutput } from './ifc5-types.js';

const RECORDS = new Set(['IFCRELASSIGNSTOGROUP', 'IFCRELASSIGNSTOGROUPBYFACTOR']);
const GROUP_EDGES = new Set([RelationshipType.AssignsToGroup, RelationshipType.AssignsToGroupByFactor]);
/** The groups of each member. */
type Memberships = Map<number, Set<number>>;

/** The memberships of the source, with the edits of the session where `view` is given. */
function memberships(dataStore: IfcDataStore, view: MutablePropertyView | null): Memberships {
  const found: Memberships = new Map();
  for (const [group, member] of currentRelations(dataStore, view, RECORDS, GROUP_EDGES)) {
    const groups = found.get(member);
    if (groups) groups.add(group);
    else found.set(member, new Set([group]));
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
