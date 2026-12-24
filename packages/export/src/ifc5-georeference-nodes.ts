/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The nodes of an IFCX file that carry the georeferencing (#14805). A reader refuses a model with two different ones, so
 * an edited value goes where the source has it: the nodes of an IFCX source that carry it, otherwise the project, which
 * gets a node with nothing else where a filter keeps the project out of the file.
 */

import { ATTR, composeIfcx, IFCLITE_ATTR, IFCX_GEOREFERENCE, IFCX_GEOREFERENCE_SCHEMAS, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { ifcxSourceTree, sourceGlobalIds, sourcePaths } from './ifc5-changes-only.js';
import { ifc5EntityRows, type Ifc5EntityRow } from './ifc5-effective-rows.js';
import { buildIfc5EntityMaps, type Ifc5EntityMaps } from './ifc5-entity-maps.js';
import { generateUuid, stripNodePathPrefix } from './ifc5-export-helpers.js';
import { resolveIfc5Georeference, statedGeoreferencing, type Ifc5GeoreferenceLeftOut } from './ifc5-georeference.js';
import type { Ifc5ExportOptions, IfcxNodeOutput } from './ifc5-types.js';

export interface WrittenIfc5Georeference { schemas: IfcxFile['schemas']; leftOut: Ifc5GeoreferenceLeftOut[] }

/** Where the source has its georeferencing, by the paths of the exported file. */
function statedPaths(dataStore: IfcDataStore, maps: Pick<Ifc5EntityMaps, 'pathOf'>, { changesOnly, stripPathPrefix }: Ifc5ExportOptions): string[] {
  const stated = statedGeoreferencing(dataStore)?.ifcxPaths ?? [];
  if (!stated.length) return [];
  const ids = new Map<string, number>();
  for (const [id, globalId] of sourceGlobalIds(dataStore)) if (!ids.has(globalId)) ids.set(globalId, id);
  return stated.flatMap((path) => {
    const id = ids.get(path);
    const exported = id === undefined ? undefined : maps.pathOf.get(id);
    // A full file has no place for an element the session deleted; the source below a changes-only file still has it.
    return exported ?? (id === undefined || changesOnly ? stripNodePathPrefix(path, stripPathPrefix) : []);
  });
}

const isProject = ({ type }: Ifc5EntityRow): boolean => type.toUpperCase() === 'IFCPROJECT';

/**
 * The path of the project. A changes-only file is laid over its source, which has the value on the project it had before
 * the session: that one counts, also when it was deleted or another one was added.
 */
function projectPath(dataStore: IfcDataStore, options: Ifc5ExportOptions, rows: readonly Ifc5EntityRow[], maps: Pick<Ifc5EntityMaps, 'pathOf' | 'rootPath'>): string {
  const before = options.changesOnly ? ifc5EntityRows(dataStore, null, false) : rows;
  const project = before.find(isProject);
  if (!project) return maps.rootPath;
  const path = maps.pathOf.get(project.expressId);
  if (path !== undefined || !options.changesOnly) return path ?? maps.rootPath;
  const scope = { parentOf: new Map<number, number>(), spatialNodeNames: new Map<number, string>(), treeIds: new Set<number>(), placed: new Set<number>(), relationsOf: () => [] };
  const source = buildIfc5EntityMaps(before, () => true, scope, options.stripPathPrefix, () => false, sourcePaths(dataStore, ifcxSourceTree(dataStore)));
  return source.pathOf.get(project.expressId) ?? maps.rootPath;
}

/** Put the georeferencing on its nodes. `rows` and `maps` are those of the export. */
export function writeIfc5Georeference(
  dataStore: IfcDataStore, view: MutablePropertyView | null, options: Ifc5ExportOptions,
  rows: readonly Ifc5EntityRow[], maps: Pick<Ifc5EntityMaps, 'pathOf' | 'rootPath'>, nodes: IfcxNodeOutput[],
): WrittenIfc5Georeference {
  const { applyMutations, changesOnly } = options;
  const edits = applyMutations !== false ? { mutationView: view, georefMutations: options.georefMutations } : {};
  const { value, cleared, leftOut } = resolveIfc5Georeference({ dataStore, ...edits, applyMutations, changesOnly });
  if (!value && !(cleared && changesOnly)) return { schemas: {}, leftOut }; // over its source, null takes the value away
  const stated = statedPaths(dataStore, maps, options);
  const paths = new Set(stated.length ? stated : [projectPath(dataStore, options, rows, maps)]);
  const nodeAt = new Map<string, IfcxNodeOutput>(); // the first node of each path
  for (const node of nodes) if (paths.has(node.path) && !nodeAt.has(node.path)) nodeAt.set(node.path, node);
  for (const path of paths) {
    let node = nodeAt.get(path);
    if (!node) nodes.push(node = { path });
    (node.attributes ??= {})[IFCX_GEOREFERENCE] = value ?? null;
  }
  return { schemas: value ? IFCX_GEOREFERENCE_SCHEMAS : {}, leftOut };
}

/**
 * The same for a document restored as it was: nothing changes without an edit of the georeferencing. An edited value is
 * laid over the nodes that have one, and one the format cannot hold takes the old value away. Where the session deleted
 * all of those nodes, the value goes on the project, edited or not: a reader drops a deleted node with what is on it.
 */
export function restoreIfc5Georeference(dataStore: IfcDataStore, view: MutablePropertyView | null, options: Ifc5ExportOptions, file: IfcxFile): WrittenIfc5Georeference {
  const { georefMutations, applyMutations } = options;
  if (applyMutations === false) return { schemas: {}, leftOut: [] };
  const { data } = file;
  const kept = data.some(({ attributes }) => attributes?.[IFCLITE_ATTR.DELETED] === true) ? composeIfcx(file) : undefined; // as a reader sees it
  const carriers = data.filter(({ attributes }) => attributes?.[IFCX_GEOREFERENCE] != null).map(({ path }) => path);
  const paths = new Set(kept ? carriers.filter((path) => kept.has(path)) : carriers);
  const deleted = carriers.length > 0 && !paths.size;
  if (!deleted && !georefMutations && dataStore.sourceGeoreferencing === undefined) return { schemas: {}, leftOut: [] };
  const { value, cleared, leftOut } = resolveIfc5Georeference({ dataStore, mutationView: view, georefMutations, changesOnly: !deleted });
  const lost = cleared || leftOut.some(({ reason }) => reason !== 'notCarried');
  if (!value && !lost) return { schemas: {}, leftOut };
  if (value && !paths.size) {
    const isProjectNode = ({ path, attributes }: IfcxNode): boolean => (!kept || kept.has(path))
      && (attributes?.[ATTR.CLASS] as { code?: unknown } | null | undefined)?.code === 'IfcProject';
    paths.add(data.find(isProjectNode)?.path ?? generateUuid(0));
  }
  for (const path of paths) data.push({ path, attributes: { [IFCX_GEOREFERENCE]: value ?? null } });
  return { schemas: value ? IFCX_GEOREFERENCE_SCHEMAS : {}, leftOut };
}
