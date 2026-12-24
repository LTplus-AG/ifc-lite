/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tree entries of a changes-only IFCX file (#14869). It is laid over its source, whose entries stay: a second entry
 * for an edited element could take the name of another one's. Only a new or a moved element gets an entry. An element of
 * the source keeps its path there, also with an edited GlobalId: at another path it would be a second element.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { getEffectiveEntityIndex } from './effective-index.js';
import { ifc5EntityRows, type Ifc5EntityRow } from './ifc5-effective-rows.js';
import { buildIfc5EntityMaps, type Ifc5EntityMaps } from './ifc5-entity-maps.js';
import { generateUuid, stripNodePathPrefix } from './ifc5-export-helpers.js';
import { ifc5ElementIds, ifc5ElementKinds, type Ifc5ElementRef } from './ifc5-left-out.js';
import { buildIfc5TreeScope, TREE_RELATIONS, type Ifc5TreeScope } from './ifc5-tree-scope.js';
import type { IfcxNodeOutput } from './ifc5-types.js';

type Children = Record<string, string | null>;

/** Every row of the source with its GlobalId, before any edit. */
export function* sourceGlobalIds({ entities, strings }: IfcDataStore): Iterable<readonly [id: number, globalId: string]> {
  // @raw-entity-enumeration-ok the paths of the source, which edits and deletions must not free for another element
  for (let i = 0; i < entities.count; i++) yield [entities.expressId[i], strings.get(entities.globalId[i]) || ''];
}

/** What the nodes of an IFCX source say of the tree. */
export interface IfcxSourceTree {
  /** Every child entry; the later of two records of a node wins. */
  entries: Array<[holder: string, name: string, child: string]>;
  /** The paths of all nodes and of all they refer to. Not the document root: loose elements are listed there. */
  paths: Set<string>;
}

/** The tree of an IFCX source as it is written, or `null` where there is none to read. */
export function ifcxSourceTree({ schemaVersion, source }: IfcDataStore): IfcxSourceTree | null {
  if (schemaVersion !== 'IFC5' || !source.byteLength) return null;
  const { data } = JSON.parse(source.decodeUtf8(0, source.byteLength)) as {
    data: Array<{ path: string; children?: Children | null; inherits?: Children | null; attributes?: Record<string, unknown> | null }>;
  };
  const root = generateUuid(0);
  const paths = new Set<string>();
  const merged = new Map<string, Map<string, string | null>>();
  for (const { path, children, inherits, attributes } of data) {
    // The document root only lists its children. A node at its path that says more, or that another one refers to, is none.
    if (path !== root || Object.keys(inherits ?? {}).length || Object.keys(attributes ?? {}).length) paths.add(path);
    for (const target of [...Object.values(children ?? {}), ...Object.values(inherits ?? {})]) if (typeof target === 'string') paths.add(target);
    const entries = merged.get(path) ?? new Map<string, string | null>();
    for (const [name, child] of Object.entries(children ?? {})) entries.set(name, child);
    merged.set(path, entries);
  }
  const entries: IfcxSourceTree['entries'] = [];
  for (const [holder, named] of merged) for (const [name, child] of named) if (child !== null) entries.push([holder, name, child]);
  return { entries, paths };
}

/** Every path of the source: first those of its elements, then those of IFCX nodes that are none, such as a transform without a class. */
export function* sourcePaths(dataStore: IfcDataStore, tree: IfcxSourceTree | null): Iterable<readonly [id: number, path: string]> {
  yield* sourceGlobalIds(dataStore);
  for (const path of tree?.paths ?? []) yield [-1, path];
}

/** The rows under the GlobalIds of the source. */
export function rowsOfSource(rows: readonly Ifc5EntityRow[], dataStore: IfcDataStore): Ifc5EntityRow[] {
  const globalIds = new Map(sourceGlobalIds(dataStore));
  return rows.map((row) => ({ ...row, globalId: globalIds.get(row.expressId) ?? row.globalId }));
}

/** Written elements whose GlobalId the session edited. */
export function globalIdsLeftOut(dataStore: IfcDataStore, written: readonly Ifc5EntityRow[]): Ifc5ElementRef[] {
  const globalIds = new Map(sourceGlobalIds(dataStore));
  return written.filter((row) => (globalIds.get(row.expressId) ?? row.globalId) !== row.globalId)
    .map(({ expressId, type, name }) => ({ entityId: expressId, type, name }));
}

/** Path of the node that lists each element. */
function parentPaths(maps: Ifc5EntityMaps): Map<number, string> {
  const paths = new Map<number, string>();
  for (const [parent, children] of maps.childrenOf) {
    const path = parent === undefined ? maps.rootPath : maps.entityUuids.get(parent);
    if (path !== undefined) for (const child of children) paths.set(child, path);
  }
  return paths;
}

/** The entries of an IFCX source under the paths this export gives its nodes. */
function* ifcxEntries({ entries }: IfcxSourceTree, stripPathPrefix: string | undefined): Iterable<[holder: string, name: string, child: string]> {
  for (const [holder, name, child] of entries) yield [stripNodePathPrefix(holder, stripPathPrefix), name, stripNodePathPrefix(child, stripPathPrefix)];
}

/** The entries a full export of the source has, for a source that is no IFCX file. `allRows`: that export holds more than elements. */
function* exportedEntries(dataStore: IfcDataStore, before: Ifc5TreeScope, stripPathPrefix: string | undefined, allRows: boolean): Iterable<[holder: string, name: string, child: string]> {
  const rows = ifc5EntityRows(dataStore, null, false);
  const elements = ifc5ElementIds(rows, ifc5ElementKinds(dataStore, getEffectiveEntityIndex(dataStore, null, false), null), before.treeIds);
  const maps = buildIfc5EntityMaps(rows, (id) => !allRows && !elements.has(id), before, stripPathPrefix, () => true, sourceGlobalIds(dataStore));
  for (const [id, holder] of parentPaths(maps)) yield [holder, maps.childNames.get(id)!, maps.entityUuids.get(id)!];
}

/** Nodes that list new elements at their parent, and take moved ones from the old parent to the new. `maps` and `scope` describe the whole model. */
export function changedPlaces(
  dataStore: IfcDataStore, view: MutablePropertyView, maps: Ifc5EntityMaps, scope: Ifc5TreeScope,
  isWritten: (id: number) => boolean, stripPathPrefix: string | undefined, allRows: boolean, readTree?: IfcxSourceTree | null,
): IfcxNodeOutput[] {
  const before = buildIfc5TreeScope(dataStore, getEffectiveEntityIndex(dataStore, null, false), null);
  const parents = parentPaths(maps);
  const lists = new Map<string, Children>();
  const listOf = (path: string): Children => {
    let children = lists.get(path);
    if (!children) lists.set(path, children = Object.create(null) as Children);
    return children;
  };
  // An IFCX file can list one element at several nodes, and one the session placed leaves them all.
  const hasPlaceElsewhere = (id: number): boolean => [...TREE_RELATIONS].some((type) =>
    dataStore.relationships.getRelated(id, type, 'inverse').some((parent) => parent !== scope.parentOf.get(id)));
  const moved = new Map<string, string>();
  const unlisted = new Map<string, [name: string, parent: string]>();
  for (const [id, path] of maps.entityUuids) {
    const parent = parents.get(id);
    if (parent === undefined) continue;
    if (view.hasNewEntity(id)) { if (!isWritten(id)) continue; }
    else if (scope.parentOf.get(id) === before.parentOf.get(id) && !(scope.placed.has(id) && hasPlaceElsewhere(id))) continue;
    else moved.set(path, parent);
    unlisted.set(path, [`${maps.childNames.get(id)}_${path}`, parent]);
  }
  // A second entry of one name replaces the first. Names count for the whole source: a node also has the children it inherits.
  const names = new Set<string>();
  if (unlisted.size > 0) {
    const sourceTree = readTree === undefined ? ifcxSourceTree(dataStore) : readTree;
    for (const [holder, name, child] of sourceTree ? ifcxEntries(sourceTree, stripPathPrefix) : exportedEntries(dataStore, before, stripPathPrefix, allRows)) {
      names.add(name);
      const parent = moved.get(child);
      if (parent === holder) unlisted.delete(child); // the source lists it there already
      else if (parent !== undefined) listOf(holder)[name] = null;
    }
  }
  for (const [path, [wanted, parent]] of unlisted) {
    let name = wanted;
    while (names.has(name)) name += '_';
    names.add(name);
    listOf(parent)[name] = path;
  }
  return [...lists].map(([path, children]) => ({ path, children }));
}
