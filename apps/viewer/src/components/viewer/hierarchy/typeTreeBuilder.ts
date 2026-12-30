/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcTypeEnum, IfcTypeEnumToString } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store';
import { entityOwnership } from '@/utils/entity-ownership';
import { activeTreeView, effectiveRowType, effectiveTreeType, overlayViewFor, type TreeOverlay } from './treeOverlay.js';
import { effectiveTreeEntityName, effectiveTypeAssignments, effectiveTypeEntities, effectiveTypeInstanceIds } from './effectiveTypeEntities.js';
import { appendOtherGroupNodes, type OtherBucketEntry } from './otherBucket';
import { appendClassMemberRows, classGroupIds, classMemberParts, type ClassMember } from './classMemberRows';
import { createTreeGlobalIdResolver, makeAssemblyGeometry, partsOrOwnIds } from './productTree';
import { isProductTreeClass } from './productTreeClasses';
import type { ExpansionLookup, TreeNode } from './types';

const defaultCollator = new Intl.Collator();
const uniqueExpressIdCache = new WeakMap<Uint32Array, { count: number; unique: boolean }>();

/** True when every row in `expressIds[0..count)` has a distinct id.
 *  Strictly increasing ids prove uniqueness with zero allocations; unsorted
 *  tables (the parser appends spatial, geometry, relation, and group batches
 *  separately) use a compact bitset for bounded ids, else a Set, cached per
 *  immutable column buffer so repeated builds pay O(1). */
function hasUniqueExpressIds(expressIds: Uint32Array, count: number): boolean {
  if (count <= 1) return true;
  const cached = uniqueExpressIdCache.get(expressIds);
  if (cached && cached.count === count) return cached.unique;
  let sorted = true;
  let maxId = expressIds[0];
  for (let i = 1; i < count; i++) {
    const id = expressIds[i];
    if (id <= expressIds[i - 1]) sorted = false;
    if (id > maxId) maxId = id;
  }
  let unique = true;
  if (!sorted) {
    if (maxId <= 8_388_608) {
      const seen = new Uint8Array((maxId >>> 3) + 1);
      for (let i = 0; i < count; i++) {
        const id = expressIds[i];
        const byteIdx = id >>> 3;
        const mask = 1 << (id & 7);
        if ((seen[byteIdx] & mask) !== 0) { unique = false; break; }
        seen[byteIdx] |= mask;
      }
    } else {
      const seen = new Set<number>();
      for (let i = 0; i < count; i++) {
        const id = expressIds[i];
        if (seen.has(id)) { unique = false; break; }
        seen.add(id);
      }
    }
  }
  uniqueExpressIdCache.set(expressIds, { count, unique });
  return unique;
}

/** An authored (overlay) product to fold into the class/type trees. */
export interface AuthoredProduct extends ClassMember {
  ifcType: string;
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
    const view = activeTreeView(overlayViewFor(overlay, modelId));
    const assemblyGeometry = makeAssemblyGeometry(dataStore, modelId, models, geometricIds, geometryReadyModelIds?.has(modelId), view);
    const toGlobal = createTreeGlobalIdResolver(modelId, models);
    const entities = dataStore.entities;
    // @raw-entity-enumeration-ok parsed rows, each passed through effectiveTreeType (deleted skipped, retype applied); created products arrive as authoredProducts
    const count = entities.count;
    const expressIds = entities.expressId;
    // Direct `typeEnum` column read skips binary-searching `indexOfId(expressId)`
    // across 100K+ rows when no `setTypeOverride` is active (`typeRevision === 0`)
    // and every row has a distinct expressId (repeated IDs resolve last-row wins via `getTypeName`).
    const typeEnumCol = entities.typeRevision === 0
      && entities.typeEnum instanceof Uint16Array
      && entities.typeEnum.length >= count
      && hasUniqueExpressIds(expressIds, count)
      ? entities.typeEnum
      : null;
    const enumProductType = typeEnumCol && !view ? new Map<number, string | null>() : null;
    for (let i = 0; i < count; i++) {
      const expressId = expressIds[i];
      let typeName: string | null;
      if (enumProductType) {
        const code = typeEnumCol![i];
        if (code !== IfcTypeEnum.Unknown) {
          let cached = enumProductType.get(code);
          if (cached === undefined) {
            const name = IfcTypeEnumToString(code);
            cached = isProductTreeClass(name) ? name : null;
            enumProductType.set(code, cached);
          }
          if (cached === null) continue;
          typeName = cached;
        } else {
          const parsed = entities.getTypeName(expressId) || 'Unknown';
          if (!isProductTreeClass(parsed)) continue;
          typeName = parsed;
        }
      } else {
        const code = typeEnumCol ? typeEnumCol[i] : IfcTypeEnum.Unknown;
        const parsed = code !== IfcTypeEnum.Unknown
          ? IfcTypeEnumToString(code)
          : (entities.getTypeName(expressId) || 'Unknown');
        typeName = effectiveTreeType(view, expressId, parsed);
        if (typeName === null || !isProductTreeClass(typeName)) continue;
      }

      const globalId = toGlobal(expressId);
      const classification = assemblyGeometry.classify
        ? assemblyGeometry.classify(typeName, expressId, globalId)
        : (assemblyGeometry.renders(typeName, expressId, globalId)
          ? 'render'
          : assemblyGeometry.isOther(typeName, expressId, globalId) ? 'other' : 'exclude');
      if (classification === 'exclude') continue;

      const entityName = effectiveTreeEntityName(dataStore, view, expressId, `${typeName} #${expressId}`);
      if (classification === 'other') {
        otherEntities.push({ expressId, globalId, name: entityName, modelId, ifcType: typeName });
        continue;
      }
      let bucket = typeGroups.get(typeName);
      if (!bucket) {
        bucket = [];
        typeGroups.set(typeName, bucket);
      }
      bucket.push({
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

  if (authoredProducts && authoredProducts.length > 0) {
    const seenByType = new Map<string, Set<number>>();
    for (const p of authoredProducts) {
      let list = typeGroups.get(p.ifcType);
      if (!list) { list = []; typeGroups.set(p.ifcType, list); }
      let seen = seenByType.get(p.ifcType);
      if (!seen) {
        seen = new Set<number>();
        for (let i = 0; i < list.length; i++) seen.add(list[i].globalId);
        seenByType.set(p.ifcType, seen);
      }
      if (!seen.has(p.globalId)) {
        seen.add(p.globalId);
        list.push({ expressId: p.expressId, globalId: p.globalId, name: p.name, modelId: p.modelId, parts: p.parts, axes: p.axes });
      }
    }
  }

  const nodes: TreeNode[] = [];
  for (const typeName of Array.from(typeGroups.keys()).sort()) {
    const entities = typeGroups.get(typeName)!;
    const groupNodeId = `type-${typeName}`;
    const isExpanded = expandedNodes.has(groupNodeId);
    const expressIds = new Array<number>(entities.length);
    const memberGlobalIds = new Array<number>(entities.length);
    for (let i = 0; i < entities.length; i++) {
      expressIds[i] = entities[i].expressId;
      memberGlobalIds[i] = entities[i].globalId;
    }

    nodes.push({
      id: groupNodeId,
      expressIds,
      globalIds: classGroupIds(entities),
      memberGlobalIds,
      modelIds: [], name: typeName, type: 'type-group', ifcType: typeName,
      depth: 0, hasChildren: entities.length > 0, isExpanded, isVisible: true, elementCount: entities.length,
    });

    if (isExpanded) {
      entities.sort((a, b) => defaultCollator.compare(a.name, b.name));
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
    const view = activeTreeView(overlayViewFor(overlay, modelId));
    const assemblyGeometry = makeAssemblyGeometry(dataStore, modelId, models, geometricIds, geometryReadyModelIds?.has(modelId), view);
    const toGlobal = createTreeGlobalIdResolver(modelId, models);
    const owns = entityOwnership(dataStore, view);
    const assignments = effectiveTypeAssignments(dataStore, view);

    for (const { expressId, typeClassName, name: typeName } of effectiveTypeEntities(dataStore, view)) {
      const instances: TypeEntry['instances'] = [];
      for (const instId of effectiveTypeInstanceIds(dataStore, expressId, view, assignments, owns)) {
        const instIfcType = effectiveRowType(dataStore, view, instId);
        if (instIfcType === null || !isProductTreeClass(instIfcType)) continue;
        const instGlobalId = toGlobal(instId);
        const classification = assemblyGeometry.classify
          ? assemblyGeometry.classify(instIfcType, instId, instGlobalId)
          : (assemblyGeometry.renders(instIfcType, instId, instGlobalId)
            ? 'render'
            : assemblyGeometry.isOther(instIfcType, instId, instGlobalId) ? 'other' : 'exclude');
        if (classification === 'exclude') continue;
        const instName = effectiveTreeEntityName(dataStore, view, instId);
        if (classification === 'other') {
          otherInstances.push({ expressId: instId, globalId: instGlobalId, name: instName, modelId, ifcType: instIfcType });
          continue;
        }
        instances.push({
          expressId: instId, globalId: instGlobalId, name: instName, modelId, ifcType: instIfcType,
          parts: assemblyGeometry.parts(instId, instIfcType),
        });
      }
      let bucket = typeClassGroups.get(typeClassName);
      if (!bucket) {
        bucket = [];
        typeClassGroups.set(typeClassName, bucket);
      }
      bucket.push({
        typeExpressId: expressId, typeName, typeClassName, modelId,
        globalId: toGlobal(expressId), instances,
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
    let totalInstances = 0;
    for (let i = 0; i < types.length; i++) totalInstances += types[i].instances.length;
    const allInstances: TypeEntry['instances'] = new Array(totalInstances);
    const classExpressIds = new Array<number>(totalInstances);
    const classMemberGlobalIds = new Array<number>(totalInstances);
    let cursor = 0;
    for (let i = 0; i < types.length; i++) {
      const list = types[i].instances;
      for (let j = 0; j < list.length; j++) {
        const inst = list[j];
        allInstances[cursor] = inst;
        classExpressIds[cursor] = inst.expressId;
        classMemberGlobalIds[cursor] = inst.globalId;
        cursor++;
      }
    }

    nodes.push({
      id: classNodeId,
      expressIds: classExpressIds,
      globalIds: partsOrOwnIds(allInstances),
      memberGlobalIds: classMemberGlobalIds,
      modelIds: [], name: className, type: 'type-group', ifcType: className,
      depth: 0, hasChildren: types.length > 0, isExpanded: isClassExpanded, isVisible: true,
      elementCount: totalInstances,
    });

    if (isClassExpanded) {
      types.sort((a, b) => defaultCollator.compare(a.typeName, b.typeName));
      for (const typeEntry of types) {
        const typeNodeId = `ifctype-${typeEntry.modelId}-${typeEntry.typeExpressId}`;
        const isTypeExpanded = expandedNodes.has(typeNodeId);
        const typeCount = typeEntry.instances.length;
        const typeExpressIds = new Array<number>(typeCount);
        const typeMemberGlobalIds = new Array<number>(typeCount);
        for (let i = 0; i < typeCount; i++) {
          typeExpressIds[i] = typeEntry.instances[i].expressId;
          typeMemberGlobalIds[i] = typeEntry.instances[i].globalId;
        }
        nodes.push({
          id: typeNodeId,
          expressIds: typeExpressIds,
          globalIds: partsOrOwnIds(typeEntry.instances),
          memberGlobalIds: typeMemberGlobalIds,
          entityExpressId: typeEntry.typeExpressId,
          modelIds: [typeEntry.modelId], modelId: typeEntry.modelId,
          name: typeEntry.typeName, type: 'ifc-type', ifcType: typeEntry.typeClassName,
          depth: 1, hasChildren: typeCount > 0, isExpanded: isTypeExpanded,
          isVisible: true, elementCount: typeCount,
        });

        if (isTypeExpanded) {
          typeEntry.instances.sort((a, b) => defaultCollator.compare(a.name, b.name));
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
