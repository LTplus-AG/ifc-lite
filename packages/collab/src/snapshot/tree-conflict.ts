/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One place for each element that several people moved at once, for whoever reads a room (#14789).
 *
 * Someone who may edit puts this right in the document (the viewer's `room-tree-reconcile.ts`). Someone who may not, or
 * who joins before that happened, reads the same answer here. The two have to change together:
 *
 * - An element that hangs in several places was moved if a removal took it from another, or if a relationship record
 *   added in the session puts it in one of them. Any other one hangs there on purpose, as in the original file, and
 *   stays as it is, also when a neighbour leaves a relationship that both were in.
 * - A moved one stays where its containment record says, then where another record says, then at the smallest path.
 * - Someone whose viewer writes no edges can move it after all that. Then it goes where their record says.
 * - Otherwise the records follow the tree: one that says something else lets go of the element. If that leaves it without
 *   any, or its edge was placed with a record that lost against another, there is a new one at `containmentPath`, so that
 *   the exported file has it where the tree does.
 */

import { IfcTypeEnum, IfcTypeEnumFromString, isSpatialStructureType } from '@ifc-lite/data';
import { IFCLITE_ATTR, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import { slotIdOfPath } from '../doc/model-slot.js';
import { CONTAINMENT, REFERENCE, TREE_RELATIONS, referencePaths } from './relation-children.js';
import { containmentPath, historyFor, smallest, winningHolder, type roomTreeRules } from './tree-rules.js';

const CONTAINMENT_CLASS = 'IfcRelContainedInSpatialStructure', CLASS = 'bsi::ifc::class', PROPERTY = 'bsi::ifc::prop::', OWNER_HISTORY = `${PROPERTY}OwnerHistory`;

interface TreeRecord {
  index: number;
  path: string;
  parent: string;
  children: string[];
  listed: string;
  contains: boolean;
  history: unknown;
}
interface Edge { holder: string; name: string }

function append<K, T>(lists: Map<K, T[]>, key: K, item: T): void {
  const list = lists.get(key);
  if (list) list.push(item);
  else lists.set(key, [item]);
}

/** The snapshot by element: what holds it, which records name it, and what a removal took from some holder. */
function readTree(file: IfcxFile) {
  const paths = new Set<string>(), deleted = new Set<string>(), spatial = new Set<string>(), removed = new Set<string>();
  const edges = new Map<string, Map<string, string>>(), histories = new Map<string, unknown>(), records: TreeRecord[] = [];
  file.data.forEach(({ path, children, attributes }, index) => {
    paths.add(path);
    if (attributes?.[IFCLITE_ATTR.DELETED] === true) deleted.add(path);
    const code = (attributes?.[CLASS] as { code?: unknown } | null | undefined)?.code, history = attributes?.[OWNER_HISTORY];
    if (history !== undefined && history !== null) histories.set(path, history);
    if (typeof code === 'string') {
      const kind = IfcTypeEnumFromString(code), type = code.toUpperCase(), slots = TREE_RELATIONS[type];
      if (isSpatialStructureType(kind) && kind !== IfcTypeEnum.IfcProject) spatial.add(path);
      const [parent] = slots ? referencePaths(attributes?.[PROPERTY + slots[0]]) : [];
      if (parent) {
        const listed = PROPERTY + slots[1];
        records.push({ index, path, parent, children: referencePaths(attributes?.[listed]), listed, contains: type === CONTAINMENT, history });
      }
    }
    if (!children) return;
    // An entity that lost a child has further nodes, which name the child and then remove it.
    let held = edges.get(path);
    if (!held) edges.set(path, held = new Map());
    for (const [name, child] of Object.entries(children)) {
      const before = held.get(name);
      if (child !== null) held.set(name, child);
      else {
        if (before !== undefined && before !== path) removed.add(before);
        held.delete(name);
      }
    }
  });
  const isThere = (path: string): boolean => paths.has(path) && !deleted.has(path);
  const holdersOf = new Map<string, Edge[]>(), recordsOf = new Map<string, TreeRecord[]>();
  for (const [holder, held] of edges) {
    if (isThere(holder)) for (const [name, child] of held) if (child !== holder && isThere(child)) append(holdersOf, child, { holder, name });
  }
  for (const record of records) {
    if (!isThere(record.path) || !isThere(record.parent)) continue;
    for (const child of new Set(record.children)) if (child !== record.parent && isThere(child)) append(recordsOf, child, record);
  }
  const containments = records.filter(({ path, contains }) => contains && isThere(path)).sort((a, b) => (a.path < b.path ? -1 : 1));
  return {
    paths, spatial, removed, histories, holdersOf, recordsOf, contained: new Set(containments.flatMap(({ children }) => children)),
    recordedSlots: new Set(containments.map(({ path }) => slotIdOfPath(path))), others: containments.flatMap(({ history }) => history ?? []),
  };
}

/** `file` with each element that was moved to several places in one of them. The document is left as it is. */
export function resolveTreeConflicts(file: IfcxFile, known?: ReturnType<typeof roomTreeRules>): IfcxFile {
  const { paths, spatial, removed, histories, holdersOf, recordsOf, contained: named, recordedSlots, others } = readTree(file);
  const masks = new Map<string, Record<string, null>>(), leaving = new Map<number, string[]>(), added: IfcxNode[] = [];
  const recordOnlyCache = new Map<TreeRecord, boolean>();
  const isRecordOnly = (record: TreeRecord): boolean => {
    let cached = recordOnlyCache.get(record);
    if (cached === undefined) recordOnlyCache.set(record, cached = known!.isRecordOnly(record));
    return cached;
  };
  const letGo = (records: readonly TreeRecord[], child: string): void => records.forEach(({ index }) => append(leaving, index, child));

  for (const [child, edges] of holdersOf) {
    const records = recordsOf.get(child) ?? [], holders = new Set(edges.map(({ holder }) => holder));
    const moved = () => removed.has(child) || records.some(({ path, parent }) => holders.has(parent) && known?.isAdded(path));
    const conflict = holders.size > 1;
    if (conflict && !moved()) continue;
    // Check the original competing edges before masking any. A record-only move may follow
    // one of them even though a different record still names the other holder.
    const first = edges[0].holder;
    const later = known && !spatial.has(child) && (conflict || !records.some(({ parent }) => parent === first))
      ? records.filter((record) => record.contains
        && edges.some(({ holder, name }) => holder !== record.parent && spatial.has(holder) && known.isMovedAfter(record, holder, name, child, true))
        && isRecordOnly(record))
      : [];
    const place = later.length > 0 ? smallest(later.map(({ parent }) => parent))
      : conflict ? winningHolder(holders, records) : first;
    if (conflict || later.length > 0) {
      // When the destination has no edge, addRelationChildren supplies it from the surviving record.
      const names = edges.filter(({ holder }) => holder === place).map(({ name }) => name);
      const kept = names.includes(child) ? child : names.length > 0 ? smallest(names) : undefined;
      for (const { holder, name } of edges) if (holder !== place || name !== kept) masks.set(holder, { ...masks.get(holder), [name]: null });
    }
    const memberships = records.filter(({ contains, parent }) => contains && parent === place);
    if (memberships.length > 1 && (conflict || later.length > 0 || moved())) {
      const winner = smallest(memberships.map(({ path }) => path));
      letGo(memberships.filter(({ path }) => path !== winner), child);
    }
    const contained = spatial.has(place) && !spatial.has(child);
    const wrong = records.filter(({ parent, contains }) => parent !== place && (contains ? contained || holders.size > 1 : holders.has(parent)));
    letGo(wrong, child);
    const stale = wrong.filter(({ contains }) => contains).sort((a, b) => (a.path < b.path ? -1 : 1));
    if (!contained || records.some(({ parent }) => parent === place)) continue;
    const bare = known && !named.has(child) && recordedSlots.has(slotIdOfPath(place))
      && edges.some(({ holder, name }) => holder === place && known.isPlaced(holder, name, child));
    if (stale.length === 0 && !bare) continue;
    const path = containmentPath(place, child, (candidate) => paths.has(candidate));
    const history = historyFor(place, [...stale.map((record) => record.history), histories.get(child)]) ?? historyFor(place, others);
    paths.add(path);
    added.push({
      path,
      attributes: {
        [CLASS]: { code: CONTAINMENT_CLASS, uri: `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/${CONTAINMENT_CLASS}` },
        [`${PROPERTY}RelatedElements`]: [{ [REFERENCE]: child }],
        [`${PROPERTY}RelatingStructure`]: { [REFERENCE]: place },
        ...(history === undefined ? {} : { [OWNER_HISTORY]: history }),
      },
    });
  }
  // One added in the session has no edge: its records alone say where it is.
  for (const [child, records] of recordsOf) {
    const contained = records.filter(({ contains }) => contains);
    if (holdersOf.has(child) || contained.length < 2 || (!removed.has(child) && !contained.some(({ path }) => known?.isAdded(path)))) continue;
    const place = smallest(contained.map(({ parent }) => parent));
    const winner = smallest(contained.filter(({ parent }) => parent === place).map(({ path }) => path));
    letGo(contained.filter(({ path }) => path !== winner), child);
  }

  if (masks.size + leaving.size + added.length === 0) return file;
  const listedAt = new Map([...recordsOf.values()].flat().map(({ index, listed }) => [index, listed]));
  const data = file.data.flatMap((node, index) => {
    const gone = new Set(leaving.get(index)), listed = listedAt.get(index);
    if (gone.size === 0 || !listed) return [node];
    const items = node.attributes?.[listed];
    const left = (Array.isArray(items) ? items : [items]).filter((item) => !referencePaths(item).some((path) => gone.has(path)));
    // A relationship of nothing is no valid record.
    return left.length === 0 ? [] : [{ ...node, attributes: { ...node.attributes, [listed]: left } }];
  });
  return { ...file, data: [...data, ...added, ...[...masks].map(([path, children]) => ({ path, children }))] };
}
