/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tree entries of a changes-only IFCX file (#14869). It is laid over its source, whose entries stay: a second entry
 * for an edited element could take the name of another one's. Only a new or a moved element gets an entry.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { getEffectiveEntityIndex } from './effective-index.js';
import { ifc5EntityRows } from './ifc5-effective-rows.js';
import { buildIfc5EntityMaps, type Ifc5EntityMaps } from './ifc5-entity-maps.js';
import { stripNodePathPrefix } from './ifc5-export-helpers.js';
import { ifc5ElementIds, ifc5ElementKinds } from './ifc5-left-out.js';
import { buildIfc5TreeScope, type Ifc5TreeScope } from './ifc5-tree-scope.js';
import type { IfcxNodeOutput } from './ifc5-types.js';

type Children = Record<string, string | null>;

/** Every row of the source with its GlobalId, before any edit. */
export function* sourceGlobalIds({ entities, strings }: IfcDataStore): Iterable<readonly [id: number, globalId: string]> {
  // @raw-entity-enumeration-ok the paths of the source, which edits and deletions must not free for another element
  for (let i = 0; i < entities.count; i++) yield [entities.expressId[i], strings.get(entities.globalId[i]) || ''];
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

/** The entries of an IFCX source, by node: the later of two records of a node wins. */
function* ifcxEntries(dataStore: IfcDataStore, stripPathPrefix: string | undefined): Iterable<[holder: string, name: string, child: string]> {
  const { data } = JSON.parse(dataStore.source.decodeUtf8(0, dataStore.source.byteLength)) as { data: Array<{ path: string; children?: Children }> };
  const merged = new Map<string, Map<string, string | null>>();
  for (const { path, children } of data) {
    if (!children) continue;
    const entries = merged.get(path) ?? new Map<string, string | null>();
    for (const [name, child] of Object.entries(children)) entries.set(name, child);
    merged.set(path, entries);
  }
  for (const [path, entries] of merged) for (const [name, child] of entries) {
    if (child !== null) yield [stripNodePathPrefix(path, stripPathPrefix), name, stripNodePathPrefix(child, stripPathPrefix)];
  }
}

/** The entries a full export of the source has, for a source that is no IFCX file. */
function* exportedEntries(dataStore: IfcDataStore, before: Ifc5TreeScope, stripPathPrefix: string | undefined): Iterable<[holder: string, name: string, child: string]> {
  const rows = ifc5EntityRows(dataStore, null, false);
  const elements = ifc5ElementIds(rows, ifc5ElementKinds(dataStore, getEffectiveEntityIndex(dataStore, null, false)), before.treeIds);
  const maps = buildIfc5EntityMaps(rows, (id) => !elements.has(id), before, stripPathPrefix, () => true, sourceGlobalIds(dataStore));
  for (const [id, holder] of parentPaths(maps)) yield [holder, maps.childNames.get(id)!, maps.entityUuids.get(id)!];
}

/** Nodes that list new elements at their parent, and take moved ones from the old parent to the new. `maps` and `scope` describe the whole model. */
export function changedPlaces(
  dataStore: IfcDataStore, view: MutablePropertyView, maps: Ifc5EntityMaps, scope: Ifc5TreeScope,
  isWritten: (id: number) => boolean, stripPathPrefix: string | undefined,
): IfcxNodeOutput[] {
  const before = buildIfc5TreeScope(dataStore, getEffectiveEntityIndex(dataStore, null, false), null);
  const parents = parentPaths(maps);
  const lists = new Map<string, Children>();
  const listOf = (path: string): Children => {
    let children = lists.get(path);
    if (!children) lists.set(path, children = Object.create(null) as Children);
    return children;
  };
  const moved = new Map<string, string>();
  for (const [id, path] of maps.entityUuids) {
    const parent = parents.get(id);
    if (parent === undefined) continue;
    if (view.hasNewEntity(id)) { if (!isWritten(id)) continue; }
    else if (scope.parentOf.get(id) === before.parentOf.get(id)) continue;
    else moved.set(path, parent);
    listOf(parent)[`${maps.childNames.get(id)}_${path}`] = path; // no entry of the source has this name
  }
  if (moved.size > 0) {
    const isIfcx = dataStore.schemaVersion === 'IFC5' && dataStore.source.byteLength > 0;
    for (const [holder, name, child] of isIfcx ? ifcxEntries(dataStore, stripPathPrefix) : exportedEntries(dataStore, before, stripPathPrefix)) {
      if (moved.has(child)) listOf(holder)[name] = null;
    }
  }
  return [...lists].map(([path, children]) => ({ path, children }));
}
