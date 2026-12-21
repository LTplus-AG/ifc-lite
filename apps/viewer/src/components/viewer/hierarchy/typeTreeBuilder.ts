/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store';
import { effectiveRowType, effectiveTreeType, overlayViewFor, type TreeOverlay } from './treeOverlay.js';
import { effectiveTreeEntityName, effectiveTypeAssignments, effectiveTypeEntities, effectiveTypeInstanceIds } from './effectiveTypeEntities.js';
import { appendOtherGroupNodes, type OtherBucketEntry } from './otherBucket';
import { appendClassMemberRows, classGroupIds, classMemberParts, type ClassMember } from './classMemberRows';
import { makeAssemblyGeometry, partsOrOwnIds, resolveTreeGlobalId } from './productTree';
import type { ExpansionLookup, TreeNode } from './types';

/** An authored (overlay) product to fold into the class/type trees. */
export interface AuthoredProduct {
  modelId: string;
  expressId: number;
  globalId: number;
  name: string;
  ifcType: string;
  parts?: number[];
}

/** Build tree data grouped by IFC class instead of spatial hierarchy. */
export function buildTypeTree(
  models: Map<string, FederatedModel>,
  ifcDataStore: IfcDataStore | null | undefined,
  expandedNodes: ExpansionLookup,
  isMultiModel: boolean,
  geometricIds?: ReadonlySet<number>,
  authoredProducts?: AuthoredProduct[],
  geometryReadyModelIds?: ReadonlySet<string>,
  overlay?: TreeOverlay,
): TreeNode[] {
  const typeGroups = new Map<string, ClassMember[]>();
  const otherEntities: OtherBucketEntry[] = [];

  const processDataStore = (dataStore: IfcDataStore, modelId: string) => {
    const view = overlayViewFor(overlay, modelId);
    const assemblyGeometry = makeAssemblyGeometry(dataStore, modelId, models, geometricIds, geometryReadyModelIds?.has(modelId), view);
    // @raw-entity-enumeration-ok parsed rows, each passed through effectiveTreeType (deleted skipped, retype applied); created products arrive as authoredProducts
    for (let i = 0; i < dataStore.entities.count; i++) {
      const expressId = dataStore.entities.expressId[i];
      const globalId = resolveTreeGlobalId(modelId, expressId, models);
      const typeName = effectiveTreeType(view, expressId, dataStore.entities.getTypeName(expressId) || 'Unknown');
      if (typeName === null) continue;
      const entityName = effectiveTreeEntityName(dataStore, view, expressId, `${typeName} #${expressId}`);
      if (!assemblyGeometry.renders(typeName, expressId, globalId)) {
        if (assemblyGeometry.isOther(typeName, expressId, globalId)) {
          otherEntities.push({ expressId, globalId, name: entityName, modelId, ifcType: typeName });
        }
        continue;
      }
      if (!typeGroups.has(typeName)) typeGroups.set(typeName, []);
      typeGroups.get(typeName)!.push({
        expressId, globalId, name: entityName, modelId,
        ...classMemberParts(assemblyGeometry, dataStore, view, modelId, models, expressId, typeName),
      });
    }
  };

  if (models.size > 0) {
    for (const [modelId, model] of models) {
      if (model.ifcDataStore) processDataStore(model.ifcDataStore, modelId);
    }
  } else if (ifcDataStore) {
    processDataStore(ifcDataStore, 'legacy');
  }

  for (const p of authoredProducts ?? []) {
    let list = typeGroups.get(p.ifcType);
    if (!list) { list = []; typeGroups.set(p.ifcType, list); }
    if (!list.some((e) => e.globalId === p.globalId)) {
      list.push({ expressId: p.expressId, globalId: p.globalId, name: p.name, modelId: p.modelId, parts: p.parts });
    }
  }

  const nodes: TreeNode[] = [];
  for (const typeName of Array.from(typeGroups.keys()).sort()) {
    const entities = typeGroups.get(typeName)!;
    const groupNodeId = `type-${typeName}`;
    const isExpanded = expandedNodes.has(groupNodeId);

    nodes.push({
      id: groupNodeId,
      expressIds: entities.map((e) => e.expressId),
      globalIds: classGroupIds(entities),
      memberGlobalIds: entities.map((e) => e.globalId),
      modelIds: [], name: typeName, type: 'type-group', ifcType: typeName,
      depth: 0, hasChildren: entities.length > 0, isExpanded, isVisible: true, elementCount: entities.length,
    });

    if (isExpanded) {
      entities.sort((a, b) => a.name.localeCompare(b.name));
      for (const entity of entities) appendClassMemberRows(nodes, entity, typeName, expandedNodes);
    }
  }

  appendOtherGroupNodes(nodes, otherEntities, 'type-group-other', expandedNodes);
  return nodes;
}

/** Build tree data grouped by IFC type entities (IfcWallType, IfcDoorType, etc.). */
export function buildIfcTypeTree(
  models: Map<string, FederatedModel>,
  ifcDataStore: IfcDataStore | null | undefined,
  expandedNodes: ExpansionLookup,
  isMultiModel: boolean,
  geometricIds?: ReadonlySet<number>,
  geometryReadyModelIds?: ReadonlySet<string>,
  overlay?: TreeOverlay,
): TreeNode[] {
  interface TypeEntry {
    typeExpressId: number;
    typeName: string;
    typeClassName: string;
    modelId: string;
    globalId: number;
    instances: Array<{ expressId: number; globalId: number; name: string; modelId: string; ifcType: string; parts?: number[] }>;
  }

  const typeClassGroups = new Map<string, TypeEntry[]>();
  const otherInstances: OtherBucketEntry[] = [];

  const processDataStore = (dataStore: IfcDataStore, modelId: string) => {
    if (!dataStore.relationships) return;
    const view = overlayViewFor(overlay, modelId);
    const assemblyGeometry = makeAssemblyGeometry(dataStore, modelId, models, geometricIds, geometryReadyModelIds?.has(modelId), view);
    const assignments = effectiveTypeAssignments(dataStore, view);

    for (const { expressId, typeClassName, name: typeName } of effectiveTypeEntities(dataStore, view)) {
      const instances: TypeEntry['instances'] = [];
      for (const instId of effectiveTypeInstanceIds(dataStore, expressId, view, assignments)) {
        const instGlobalId = resolveTreeGlobalId(modelId, instId, models);
        const instIfcType = effectiveRowType(dataStore, view, instId);
        if (instIfcType === null) continue;
        const instName = effectiveTreeEntityName(dataStore, view, instId);
        if (!assemblyGeometry.renders(instIfcType, instId, instGlobalId)) {
          if (assemblyGeometry.isOther(instIfcType, instId, instGlobalId)) {
            otherInstances.push({ expressId: instId, globalId: instGlobalId, name: instName, modelId, ifcType: instIfcType });
          }
          continue;
        }
        instances.push({
          expressId: instId, globalId: instGlobalId, name: instName, modelId, ifcType: instIfcType,
          parts: assemblyGeometry.parts(instId, instIfcType),
        });
      }
      if (!typeClassGroups.has(typeClassName)) typeClassGroups.set(typeClassName, []);
      typeClassGroups.get(typeClassName)!.push({
        typeExpressId: expressId, typeName, typeClassName, modelId,
        globalId: resolveTreeGlobalId(modelId, expressId, models), instances,
      });
    }
  };

  if (models.size > 0) {
    for (const [modelId, model] of models) {
      if (model.ifcDataStore) processDataStore(model.ifcDataStore, modelId);
    }
  } else if (ifcDataStore) {
    processDataStore(ifcDataStore, 'legacy');
  }

  const nodes: TreeNode[] = [];
  for (const className of Array.from(typeClassGroups.keys()).sort()) {
    const types = typeClassGroups.get(className)!;
    const classNodeId = `typeclass-${className}`;
    const isClassExpanded = expandedNodes.has(classNodeId);
    const allInstances = types.flatMap(t => t.instances);

    nodes.push({
      id: classNodeId,
      expressIds: types.flatMap(t => t.instances.map(i => i.expressId)),
      globalIds: partsOrOwnIds(allInstances),
      memberGlobalIds: allInstances.map((i) => i.globalId),
      modelIds: [], name: className, type: 'type-group', ifcType: className,
      depth: 0, hasChildren: types.length > 0, isExpanded: isClassExpanded, isVisible: true,
      elementCount: allInstances.length,
    });

    if (isClassExpanded) {
      types.sort((a, b) => a.typeName.localeCompare(b.typeName));
      for (const typeEntry of types) {
        const typeNodeId = `ifctype-${typeEntry.modelId}-${typeEntry.typeExpressId}`;
        const isTypeExpanded = expandedNodes.has(typeNodeId);
        nodes.push({
          id: typeNodeId,
          expressIds: typeEntry.instances.map(i => i.expressId),
          globalIds: partsOrOwnIds(typeEntry.instances),
          memberGlobalIds: typeEntry.instances.map((i) => i.globalId),
          entityExpressId: typeEntry.typeExpressId,
          modelIds: [typeEntry.modelId], modelId: typeEntry.modelId,
          name: typeEntry.typeName, type: 'ifc-type', ifcType: typeEntry.typeClassName,
          depth: 1, hasChildren: typeEntry.instances.length > 0, isExpanded: isTypeExpanded,
          isVisible: true, elementCount: typeEntry.instances.length,
        });

        if (isTypeExpanded) {
          typeEntry.instances.sort((a, b) => a.name.localeCompare(b.name));
          for (const inst of typeEntry.instances) {
            nodes.push({
              id: `element-${inst.modelId}-${inst.expressId}`,
              expressIds: [inst.expressId], globalIds: [inst.globalId],
              modelIds: [inst.modelId], modelId: inst.modelId,
              name: inst.name, type: 'element', ifcType: inst.ifcType,
              depth: 2, hasChildren: false, isExpanded: false, isVisible: true,
              assemblyChildGlobalIds: inst.parts,
            });
          }
        }
      }
    }
  }

  appendOtherGroupNodes(nodes, otherInstances, 'typeclass-other', expandedNodes);
  return nodes;
}
