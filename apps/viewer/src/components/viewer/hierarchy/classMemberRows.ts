/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One member of a "By Class" group and the rows it emits. Every class is a flat
 * list of elements except IfcGrid, whose IfcGridAxis curves nest under it
 * (#14108): an axis is not an IfcProduct, so it has no class group of its own,
 * yet it is what the overlay draws and what a user looks for by tag.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { FederatedModel } from '@/store';
import { gridAxisOwners } from '@/lib/grids/grid-axis-owners';
import { partsOrOwnIds, resolveTreeGlobalId, type AssemblyGeometry } from './productTree';
import type { ExpansionLookup, TreeNode } from './types';

interface ClassMemberAxis {
  expressId: number;
  globalId: number;
  name: string;
}

export interface ClassMember {
  expressId: number;
  globalId: number;
  name: string;
  modelId: string;
  /** Ids that carry what is drawn for this member, when its own id does not. */
  parts?: number[];
  /** An IfcGrid's axes; absent for every other class. */
  axes?: readonly ClassMemberAxis[];
}

/** What stands in for a member's own id: a grid's axes, or an assembly's parts. */
export function classMemberParts(
  assemblyGeometry: AssemblyGeometry,
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  modelId: string,
  models: Map<string, FederatedModel>,
  expressId: number,
  typeName: string,
): Pick<ClassMember, 'parts' | 'axes'> {
  if (typeName !== 'IfcGrid') return { parts: assemblyGeometry.parts(expressId, typeName) };
  const axes = (gridAxisOwners(store, view).axesOf.get(expressId) ?? []).map((axis) => ({
    expressId: axis.expressId,
    globalId: resolveTreeGlobalId(modelId, axis.expressId, models),
    name: axis.AxisTag || `IfcGridAxis #${axis.expressId}`,
  }));
  return axes.length > 0 ? { axes, parts: axes.map((axis) => axis.globalId) } : {};
}

/** A grid member's axes, each mapped to the grid: see `TreeNode.hiddenWith`. */
const axisOwners = ({ globalId, axes }: ClassMember): Array<[number, number]> =>
  (axes ?? []).map((axis) => [axis.globalId, globalId]);

/** The ids a class group's actions cover: what is drawn for its members, and
 *  for grids also the grids themselves, since either id hides the lines. */
export function classGroupIds(members: readonly ClassMember[]): Pick<TreeNode, 'globalIds' | 'hiddenWith'> {
  const globalIds = partsOrOwnIds(members);
  const grids = members.filter((member) => member.axes);
  if (grids.length === 0) return { globalIds };
  return { globalIds: [...grids.map((grid) => grid.globalId), ...globalIds], hiddenWith: new Map(grids.flatMap(axisOwners)) };
}

/** Append a member's row, and an expanded grid's axis rows under it. */
export function appendClassMemberRows(
  nodes: TreeNode[],
  member: ClassMember,
  typeName: string,
  expandedNodes: ExpansionLookup,
): void {
  const { modelId, globalId, axes } = member;
  const row = (expressId: number, ownGlobalId: number, name: string, ifcType: string, depth: number): TreeNode => ({
    id: `element-${modelId}-${expressId}`,
    expressIds: [expressId],
    globalIds: [ownGlobalId],
    modelIds: [modelId],
    modelId,
    name,
    type: 'element',
    ifcType,
    depth,
    hasChildren: false,
    isExpanded: false,
    isVisible: true,
  });

  const owner = row(member.expressId, globalId, member.name, typeName, 1);
  owner.assemblyChildGlobalIds = member.parts;
  nodes.push(owner);
  if (!axes) return;

  owner.hiddenWith = new Map(axisOwners(member));
  owner.hasChildren = true;
  owner.isExpanded = expandedNodes.has(owner.id);
  if (!owner.isExpanded) return;
  for (const axis of axes) {
    nodes.push({ ...row(axis.expressId, axis.globalId, axis.name, 'IfcGridAxis', 2), hiddenWith: new Map([[axis.globalId, globalId]]) });
  }
}
