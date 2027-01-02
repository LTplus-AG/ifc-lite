/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityRef } from '@/store/types';
import { toGlobalIdFromModels, type ForwardModelMapLike } from '@/store/globalId';
import type { MultiSelectItem } from '@/hooks/useEntityListMultiSelect';
import type { TreeNode } from './types';

const EMPTY_SELECTION: MultiSelectItem[] = [];

/** The entities a hierarchy row represents, independent of its visibility actions. */
export function hierarchyRowSelection(
  node: TreeNode,
  models: ForwardModelMapLike,
  resolveGlobalId: (globalId: number) => EntityRef | null,
): MultiSelectItem[] {
  const type = node.type;
  if (type === 'model-header' || type === 'model-tag-group') return EMPTY_SELECTION;

  // Fast path: ordinary single-entity row (leaf element, storey, space, etc.)
  // with no assembly child parts — zero Set, zero closures, zero map lookups.
  if (
    type !== 'type-group'
    && type !== 'ifc-type'
    && type !== 'other-group'
    && type !== 'material-group'
    && type !== 'group'
    && type !== 'presentation-layer'
    && type !== 'unified-storey'
    && (!node.assemblyChildGlobalIds || node.assemblyChildGlobalIds.length === 0)
  ) {
    const expressId = node.expressIds[0] ?? node.entityExpressId;
    if (expressId == null) return EMPTY_SELECTION;
    const modelId = node.modelIds[0] ?? 'legacy';
    const globalId = node.globalIds[0]
      ?? (modelId === 'legacy' ? expressId : toGlobalIdFromModels(models, modelId, expressId));
    return [{ globalId, modelId, expressId }];
  }

  const rows: MultiSelectItem[] = [];
  const seen = new Set<number>();
  const push = (globalId: number, ref: EntityRef | null) => {
    if (!ref || seen.has(globalId)) return;
    seen.add(globalId);
    rows.push({ globalId, modelId: ref.modelId, expressId: ref.expressId });
  };
  const pushLocal = (modelId: string, expressId: number, globalId?: number) => {
    const resolvedGlobalId = globalId ?? (modelId === 'legacy' ? expressId : toGlobalIdFromModels(models, modelId, expressId));
    if (seen.has(resolvedGlobalId)) return;
    seen.add(resolvedGlobalId);
    rows.push({ globalId: resolvedGlobalId, modelId, expressId });
  };

  // Class and IFC-type groups carry an aligned member list. Their geometry
  // IDs may substitute assembly parts, so selecting from globalIds would
  // silently select different entities from those listed in the tree.
  if ((type === 'type-group' || type === 'ifc-type' || type === 'other-group') && node.memberGlobalIds) {
    const memberGlobalIds = node.memberGlobalIds;
    const expressIds = node.expressIds;
    const memberModelIds = node.memberModelIds;
    const modelIds = node.modelIds;
    for (let index = 0; index < memberGlobalIds.length; index++) {
      const globalId = memberGlobalIds[index];
      const expressId = expressIds[index];
      const modelId = memberModelIds?.[index] ?? modelIds[index];
      if (expressId != null && modelId) pushLocal(modelId, expressId, globalId);
      else push(globalId, resolveGlobalId(globalId));
    }
    return rows;
  }

  if (type === 'material-group' || type === 'group' || type === 'presentation-layer') {
    const members = type !== 'material-group' ? node.memberGlobalIds ?? node.globalIds : node.globalIds;
    for (let i = 0; i < members.length; i++) {
      const globalId = members[i];
      push(globalId, resolveGlobalId(globalId));
    }
    return rows;
  }

  if (type === 'unified-storey') {
    for (let index = 0; index < node.expressIds.length; index++) {
      pushLocal(node.modelIds[index] ?? 'legacy', node.expressIds[index]);
    }
    return rows;
  }

  // Assemblies have no shape of their own: select the parts for the renderer,
  // then the assembly entity last so it remains the primary properties row.
  const childGlobalIds = node.assemblyChildGlobalIds;
  if (childGlobalIds) {
    for (let i = 0; i < childGlobalIds.length; i++) {
      const globalId = childGlobalIds[i];
      push(globalId, resolveGlobalId(globalId));
    }
  }
  const expressId = node.expressIds[0] ?? node.entityExpressId;
  if (expressId != null) pushLocal(node.modelIds[0] ?? 'legacy', expressId, node.globalIds[0]);
  return rows;
}

/** Lazy per-TreeNode cache over {@link hierarchyRowSelection}, so virtualized
 *  trees resolve only visible/clicked rows instead of every node on each render. */
export function createRowSelectionLookup(
  models: ForwardModelMapLike,
  resolveGlobalId: (globalId: number) => EntityRef | null,
): (node: TreeNode) => MultiSelectItem[] {
  const cache = new WeakMap<TreeNode, MultiSelectItem[]>();
  return (node: TreeNode): MultiSelectItem[] => {
    let rows = cache.get(node);
    if (!rows) {
      rows = hierarchyRowSelection(node, models, resolveGlobalId);
      cache.set(node, rows);
    }
    return rows;
  };
}
