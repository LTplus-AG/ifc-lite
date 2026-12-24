/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The nodes of an IFCX file that carry the georeferencing (#14805). A reader refuses a model with two different ones, so
 * an edited value goes where the source has it: the nodes of an IFCX source that carry it, otherwise the project, which
 * gets a node with nothing else where a filter keeps the project out of the file.
 */

import { ATTR, IFCX_GEOREFERENCE, IFCX_GEOREFERENCE_SCHEMAS, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractGeoreferencingOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { sourceGlobalIds } from './ifc5-changes-only.js';
import type { Ifc5EntityRow } from './ifc5-effective-rows.js';
import type { Ifc5EntityMaps } from './ifc5-entity-maps.js';
import { generateUuid, stripNodePathPrefix } from './ifc5-export-helpers.js';
import { resolveIfc5Georeference, type Ifc5GeoreferenceLeftOut } from './ifc5-georeference.js';
import type { Ifc5ExportOptions, IfcxNodeOutput } from './ifc5-types.js';

export interface WrittenIfc5Georeference { schemas: IfcxFile['schemas']; leftOut: Ifc5GeoreferenceLeftOut[] }

/** Where the source has its georeferencing, by the paths of the exported file. */
function statedPaths(dataStore: IfcDataStore, maps: Pick<Ifc5EntityMaps, 'pathOf'>, { changesOnly, stripPathPrefix }: Ifc5ExportOptions): string[] {
  const stated = extractGeoreferencingOnDemand(dataStore)?.ifcxPaths ?? [];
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

/** Put the georeferencing on its nodes. `rows` and `maps` are those of the export. */
export function writeIfc5Georeference(
  dataStore: IfcDataStore, view: MutablePropertyView | null, options: Ifc5ExportOptions,
  rows: readonly Ifc5EntityRow[], maps: Pick<Ifc5EntityMaps, 'pathOf' | 'rootPath'>, nodes: IfcxNodeOutput[],
): WrittenIfc5Georeference {
  const edits = options.applyMutations !== false ? { mutationView: view, georefMutations: options.georefMutations } : {};
  const { value, leftOut } = resolveIfc5Georeference({ dataStore, ...edits, changesOnly: options.changesOnly });
  if (!value) return { schemas: {}, leftOut };
  let paths = statedPaths(dataStore, maps, options);
  if (!paths.length) {
    const project = rows.find(({ type }) => type.toUpperCase() === 'IFCPROJECT');
    paths = [(project && maps.pathOf.get(project.expressId)) ?? maps.rootPath];
  }
  for (const path of new Set(paths)) {
    let node = nodes.find((candidate) => candidate.path === path);
    if (!node) nodes.push(node = { path });
    (node.attributes ??= {})[IFCX_GEOREFERENCE] = value;
  }
  return { schemas: IFCX_GEOREFERENCE_SCHEMAS, leftOut };
}

/**
 * The same for a document restored as it was: nothing changes without an edit of the georeferencing. An edited value is
 * laid over the nodes that have one, and one the format cannot hold takes the old value away.
 */
export function restoreIfc5Georeference(dataStore: IfcDataStore, view: MutablePropertyView | null, options: Ifc5ExportOptions, data: IfcxNode[]): WrittenIfc5Georeference {
  const { georefMutations, applyMutations } = options;
  if (applyMutations === false || !georefMutations) return { schemas: {}, leftOut: [] };
  const input = { dataStore, mutationView: view, georefMutations };
  const { value, leftOut } = resolveIfc5Georeference({ ...input, changesOnly: true });
  const lost = leftOut.some(({ reason }) => reason !== 'notCarried');
  if (!value && !lost) return { schemas: {}, leftOut };
  const paths = new Set(data.filter(({ attributes }) => attributes?.[IFCX_GEOREFERENCE] != null).map(({ path }) => path));
  if (value && !paths.size) {
    const isProject = ({ attributes }: IfcxNode): boolean => (attributes?.[ATTR.CLASS] as { code?: unknown } | null | undefined)?.code === 'IfcProject';
    paths.add(data.find(isProject)?.path ?? generateUuid(0));
  }
  for (const path of paths) data.push({ path, attributes: { [IFCX_GEOREFERENCE]: value ?? null } });
  return { schemas: value ? IFCX_GEOREFERENCE_SCHEMAS : {}, leftOut };
}
