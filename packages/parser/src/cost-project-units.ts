/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which `IfcProject` a cost item or value belongs to, and the units and
 * currency of the projects after the first one in the file (#14634).
 *
 * An `IfcCostItem` has no place in the spatial tree. Its project is the one
 * its nesting, its schedule or an `IfcRelDeclares` leads to; when none does,
 * that of the products it is for.
 */

import type { IfcDataStore } from './columnar-parser.js';
import type { CostEntityReader } from './cost-reader.js';
import type {
  CostGraphExtraction, CostLaterProject, CostQuantityDimension, CostUnitInfo,
} from './cost-types.js';
import type { CostUnitResolver } from './cost-units.js';
import { resolveOwningIfcProjectId } from './owning-project.js';

type CostGraph = Pick<CostGraphExtraction, 'CostItems' | 'CostValues' | 'Relationships'>;

export const unitIds = (
  units: ReadonlyMap<CostQuantityDimension, CostUnitInfo>,
): Partial<Record<CostQuantityDimension, number>> =>
  Object.fromEntries([...units].map(([dimension, unit]) => [dimension, unit.expressId]));

/** What each cost object hangs on: its parent item, its schedule and the project that declares it. */
function parentsOf({ Relationships }: CostGraph): Map<number, number[]> {
  const parents = new Map<number, number[]>();
  const add = (parent: number | undefined, children: readonly number[] | undefined): void => {
    if (parent === undefined) return;
    for (const child of children ?? []) {
      const known = parents.get(child);
      if (known) known.push(parent);
      else parents.set(child, [parent]);
    }
  };
  for (const relation of Relationships) {
    if (relation.Type === 'IfcRelNests') add(relation.RelatingObject, relation.RelatedObjects);
    else if (relation.Type === 'IfcRelAssignsToControl' || relation.Type === 'IfcRelSchedulesCostItems') {
      add(relation.RelatingControl, relation.RelatedObjects);
    } else if (relation.Type === 'IfcRelDeclares') add(relation.RelatingContext, relation.RelatedDefinitions);
  }
  return parents;
}

/** Index in `projects` of the project each cost item belongs to; items of the first one are left out. */
function itemProjects(store: IfcDataStore, projects: readonly number[], graph: CostGraph): Map<number, number> {
  const parents = parentsOf(graph);
  const products = new Map(graph.CostItems.map((item) => [item.expressId, item.productExpressIds]));
  const owners = new Map<number, number>();
  for (const item of graph.CostItems) {
    if (item.expressId === undefined) continue;
    let owner = -1;
    const take = (rank: number): void => {
      if (rank >= 0 && (owner < 0 || rank < owner)) owner = rank;
    };
    const climbed = new Set([item.expressId]);
    // A Set visits what is added to it on the way.
    for (const id of climbed) {
      const rank = projects.indexOf(id);
      take(rank);
      if (rank < 0) for (const parent of parents.get(id) ?? []) climbed.add(parent);
    }
    if (owner < 0) {
      for (const product of [...climbed].flatMap((id) => products.get(id) ?? [])) {
        if (owner === 0) break;
        const project = resolveOwningIfcProjectId(store.entityIndex, store.relationships, product);
        take(project === undefined ? -1 : projects.indexOf(project));
      }
    }
    if (owner > 0) owners.set(item.expressId, owner);
  }
  return owners;
}

/** The projects after the first one that hold cost, or `undefined` when there are none. */
export function laterCostProjects(
  store: IfcDataStore,
  reader: CostEntityReader,
  resolver: CostUnitResolver,
  graph: CostGraph,
): CostLaterProject[] | undefined {
  const projects = reader.ids('IFCPROJECT');
  if (projects.length < 2) return undefined;
  const owners = itemProjects(store, projects, graph);
  if (owners.size === 0) return undefined;

  const components = new Map(graph.CostValues.map((value) => [value.expressId, value.Components]));
  const valueOwners = new Map<number, number>();
  const ownerOf = (id: number | undefined): number => (id === undefined ? 0 : owners.get(id) ?? 0);
  // Lowest project first: a value that several of them use is read as the first of these reads it.
  for (const item of [...graph.CostItems].sort((a, b) => ownerOf(a.expressId) - ownerOf(b.expressId))) {
    const open = [...item.CostValues ?? []];
    for (let id = open.pop(); id !== undefined; id = open.pop()) {
      if (valueOwners.has(id)) continue;
      valueOwners.set(id, ownerOf(item.expressId));
      open.push(...components.get(id) ?? []);
    }
  }
  const idsOf = (rank: number, map: ReadonlyMap<number, number>): number[] =>
    [...map].filter(([, owner]) => owner === rank).map(([id]) => id);

  return [...new Set(owners.values())].sort((a, b) => a - b).map((rank) => {
    const { Units, Currencies, LeavesOutLength } = resolver.readProjectUnits(projects[rank], true);
    // The rule of `ProjectUnits.withFileUnits`: a project without a length unit takes what it leaves out from the first.
    const units = LeavesOutLength ? new Map([...resolver.ProjectUnits, ...Units]) : Units;
    const Currency = Currencies.size === 1 ? [...Currencies][0]
      : Currencies.size === 0 && LeavesOutLength ? resolver.Currency : undefined;
    return {
      expressId: projects[rank], ProjectUnits: unitIds(units), Currency,
      ...(Currencies.size > 1 ? { MixedCurrency: true } : {}),
      CostItems: idsOf(rank, owners), CostValues: idsOf(rank, valueOwners),
    };
  });
}
