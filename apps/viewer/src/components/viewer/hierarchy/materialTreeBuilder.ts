/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import { buildMaterialUsageIndex } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store';
import { entityOwnership } from '@/utils/entity-ownership';
import { activeTreeView, overlayViewFor, type TreeOverlay } from './treeOverlay.js';
import { createTreeGlobalIdResolver } from './productTree';
import type { ExpansionLookup, TreeNode } from './types';

const defaultCollator = new Intl.Collator();

/** Build a flat "By Material" tree: one row per base material (`IfcMaterial`) per independent store (#5888). */
export function buildMaterialTree(
  models: Map<string, FederatedModel>,
  ifcDataStore: IfcDataStore | null | undefined,
  _expandedNodes: ExpansionLookup,
  _isMultiModel: boolean,
  geometricIds?: ReadonlySet<number>,
  geometryReadyModelIds?: ReadonlySet<string>,
  effectiveStores?: ReadonlyMap<string, IfcDataStore>,
  overlay?: TreeOverlay,
): TreeNode[] {
  interface MatEntry {
    name: string;
    modelIds: string[];
    ifcClass: string;
    materialId: number;
    elements: Map<number, number>;
  }

  const allEntries: MatEntry[] = [];
  const byModelAndName = new Map<string, Map<string, MatEntry>>();
  const processDataStore = (dataStore: IfcDataStore, ownerModelIds: string[]) => {
    const modelId = ownerModelIds[0];
    const applyGeomFilter = geometryReadyModelIds
      ? ownerModelIds.some((owner) => geometryReadyModelIds.has(owner))
      : !!geometricIds && geometricIds.size > 0;
    const usage = buildMaterialUsageIndex(dataStore);
    const activeView = activeTreeView(overlayViewFor(overlay, modelId));
    const owns = entityOwnership(dataStore, activeView);
    const toGlobal = createTreeGlobalIdResolver(modelId, models);
    let modelEntries = byModelAndName.get(modelId);
    if (!modelEntries) {
      modelEntries = new Map<string, MatEntry>();
      byModelAndName.set(modelId, modelEntries);
    }
    for (const u of usage.values()) {
      let entry = modelEntries.get(u.name);
      if (!entry) {
        entry = { name: u.name, modelIds: ownerModelIds, ifcClass: u.ifcClass, materialId: u.id, elements: new Map() };
        modelEntries.set(u.name, entry);
        allEntries.push(entry);
      }
      for (const { entityId } of u.entries) {
        if (!owns(entityId)) continue;
        const globalId = toGlobal(entityId);
        if (applyGeomFilter && !geometricIds!.has(globalId)) continue;
        entry.elements.set(globalId, entityId);
      }
    }
  };

  if (models.size > 0) {
    const storeOwners = new Map<IfcDataStore, string[]>();
    for (const [modelId, model] of models) {
      const materialStore = effectiveStores?.get(modelId) ?? model.ifcDataStore;
      if (!materialStore) continue;
      const owners = storeOwners.get(materialStore) ?? [];
      owners.push(modelId);
      storeOwners.set(materialStore, owners);
    }
    for (const [store, owners] of storeOwners) processDataStore(store, owners);
  } else if (ifcDataStore) {
    processDataStore(effectiveStores?.get('legacy') ?? ifcDataStore, ['legacy']);
  }

  const nodes: TreeNode[] = [];
  allEntries.sort((a, b) => defaultCollator.compare(a.name, b.name) || defaultCollator.compare(a.modelIds[0], b.modelIds[0]));
  for (const entry of allEntries) {
    if (entry.elements.size === 0) continue;
    nodes.push({
      id: `material-${entry.modelIds[0]}-${entry.materialId}`,
      expressIds: Array.from(entry.elements.values()),
      globalIds: Array.from(entry.elements.keys()),
      entityExpressId: entry.materialId,
      modelIds: entry.modelIds,
      modelId: entry.modelIds.length === 1 ? entry.modelIds[0] : undefined,
      name: entry.name, type: 'material-group', ifcType: entry.ifcClass,
      depth: 0, hasChildren: false, isExpanded: false, isVisible: true,
      elementCount: entry.elements.size,
    });
  }
  return nodes;
}
