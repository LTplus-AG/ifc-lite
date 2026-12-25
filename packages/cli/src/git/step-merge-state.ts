/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Extracts a `@ifc-lite/merge` `StackState` (pure, `#id`-independent component
 * states) alongside the STEP record handle tables needed to materialize a
 * `MergePlan` back into lossless STEP records.
 *
 * Invariant: NO local STEP `#id` ever enters `StackState` — every component
 * attribute is canonical (normalized STEP scalar token, canonical subgraph
 * hash, or canonical entity key), so renumbering all `#id`s in any input file
 * produces identical `StackState`s and zero false merge conflicts.
 */

import type { ComponentAttributes, ComponentKey, EntityState, StackState } from '@ifc-lite/merge';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import { comparableEntities, type ComparableEntity } from '../commands/diff-scope.js';
import { GitIfcInputError, type LoadedGitStepModel } from './errors.js';
import { buildModelAttachments, type ModelAttachments } from './step-attachments.js';
import {
  canonicalSubgraphHash,
  decodeSlotString,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  slotRefId,
  slotRefList,
  stripSlotTrivia,
} from './step-graph.js';
import { geometricContextKey } from './step-merge-contexts.js';
import {
  attachPropertyDefinition,
  indexRelationsIntoMergeState,
  parsePropertyDefinitionTargets,
} from './step-merge-state-relations.js';

export { parsePropertyDefinitionTargets };

export type SpatialRelType =
  | 'IFCRELCONTAINEDINSPATIALSTRUCTURE'
  | 'IFCRELAGGREGATES'
  | 'IFCRELNESTS';

/** Relations that tie an opening or a projection to its one mandatory host. */
export type FeatureRelType = 'IFCRELVOIDSELEMENT' | 'IFCRELPROJECTSELEMENT';

export interface ScalarAttrHandle {
  readonly attrName: string;
  readonly slotIndex: number;
  readonly rawToken: string;
  readonly display: string;
}

export interface PropertyMemberHandle {
  readonly psetId: number;
  readonly relId: number | null;
  readonly psetName: string;
  readonly propId: number;
  readonly propName: string;
}

export interface QuantityMemberHandle {
  readonly qsetId: number;
  readonly relId: number | null;
  readonly qsetName: string;
  readonly qtyId: number;
  readonly qtyName: string;
}

export interface SetHeaderHandle {
  readonly setType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY';
  readonly setId: number;
  readonly relId: number | null;
  readonly setName: string;
  readonly globalIdToken: string;
  readonly descriptionToken: string;
  readonly methodToken?: string;
}

export interface RefAttrHandle {
  readonly attrName: string;
  readonly slotIndex: number;
  readonly rawToken: string;
}

export interface EntityMergeMeta {
  readonly canonicalKey: string;
  readonly expressId: number;
  readonly globalId: string;
  readonly ifcType: string;
  readonly name?: string;
  readonly isTypeObject: boolean;
  readonly placementId: number | null;
  readonly placementParentKey: string | null;
  readonly representationId: number | null;
  readonly representationMapsSlot: number | null;
  readonly ownerHistoryId: number | null;
  readonly scalarAttrs: Map<string, ScalarAttrHandle>;
  readonly refAttrs: Map<string, RefAttrHandle>;
  readonly properties: Map<ComponentKey, PropertyMemberHandle>;
  readonly quantities: Map<ComponentKey, QuantityMemberHandle>;
  readonly setHeaders: Map<string, SetHeaderHandle>;
  /** All attached `IfcPropertySet` / `IfcElementQuantity` definitions in encounter order (for verbatim copy on added entities). */
  readonly setDefs: Array<{
    readonly setType: 'IFCPROPERTYSET' | 'IFCELEMENTQUANTITY';
    readonly defId: number;
    readonly relId: number | null;
    readonly setName: string;
  }>;
  /** Sets where multiple same-named or unnamed definitions exist on this entity (`B6`). */
  readonly ambiguousSets: Set<string>;
  /** Sets containing duplicate property/quantity names within a single set (`H1`). */
  readonly duplicateMemberSets: Set<string>;
  /** Predefined property sets (door linings, window panels, ...): `psetdef:<TYPE>` -> record ids. */
  readonly definitions: Map<ComponentKey, number[]>;
  typeRel?: { readonly relId: number; readonly typeId: number; readonly typeKey: string };
  materialRel?: { readonly relId: number; readonly materialId: number };
  /** All material associations on this entity (tracks `B8` multi-material elements). */
  readonly materialRels: Array<{ readonly relId: number; readonly materialId: number }>;
  readonly classifications: Map<ComponentKey, { readonly relId: number; readonly classRefId: number; readonly label: string }>;
  /** Independent spatial parent edges (`B3`): containment, aggregation, and nesting never overwrite each other. */
  readonly spatialRels: Map<SpatialRelType, { readonly relId: number; readonly relType: SpatialRelType; readonly parentId: number; readonly parentKey: string }>;
  /** Invalid multi-parent spatial relations of the same `SpatialRelType` encountered on this entity (`X1`). */
  readonly duplicateSpatialRels: Map<SpatialRelType, string[]>;
  /** Ordered canonical child keys for `IFCRELNESTS` (`B1`, ordered LIST). */
  nestedChildren?: readonly string[];
  /** Host of an opening or projection, which is invalid without one. */
  hostRel?: { readonly relType: FeatureRelType; readonly relId: number; readonly hostId: number; readonly hostKey: string };
  fillsRel?: { readonly relId: number; readonly openingId: number; readonly openingKey: string };
}

export interface MergeModelContext {
  readonly model: LoadedGitStepModel;
  readonly state: StackState;
  readonly expressIdByKey: Map<string, number>;
  readonly keyByExpressId: Map<number, string>;
  readonly metaByKey: Map<string, EntityMergeMeta>;
  readonly attachments: ModelAttachments;
  readonly anchors: Map<number, string>;
  readonly primaryOwnerHistoryId: number | null;
  readonly contextIndex: Map<string, number>;
}

const SKIPPED_ATTR_NAMES = new Set([
  'GlobalId',
  'OwnerHistory',
  'ObjectPlacement',
  'Representation',
  'RepresentationMaps',
  'HasPropertySets',
  'RepresentationContexts',
  'UnitsInContext',
]);

function createEmptyEntityState(path: string): EntityState {
  return {
    path,
    components: new Map<ComponentKey, ComponentAttributes>(),
    children: new Map<string, string>(),
    inherits: new Map<string, string>(),
    deleted: false,
    explicitDeleted: false,
  };
}

/**
 * Build the complete `MergeModelContext` for one side (base, ours, or theirs).
 *
 * `canonicalKeyByExpressId` maps each comparable entity's expressId in this
 * model to its cross-model canonical key (typically GlobalId, or the base
 * GlobalId resolved via `@ifc-lite/diff` content matching).
 */
export function buildMergeModelContext(
  model: LoadedGitStepModel,
  canonicalKeyByExpressId: ReadonlyMap<number, string>,
): MergeModelContext {
  const { store, parsed } = model;
  const state: StackState = new Map();
  const expressIdByKey = new Map<string, number>();
  const keyByExpressId = new Map<number, string>();
  const metaByKey = new Map<string, EntityMergeMeta>();
  const anchors = new Map<number, string>();
  const contextIndex = new Map<string, number>();

  let primaryOwnerHistoryId: number | null = null;
  for (const record of parsed.instances.values()) {
    if (record.type === 'IFCOWNERHISTORY' && primaryOwnerHistoryId === null) {
      primaryOwnerHistoryId = record.id;
    }
    const ctxKey = geometricContextKey(record);
    if (ctxKey === null) continue;
    const first = contextIndex.get(ctxKey);
    if (first === undefined) {
      contextIndex.set(ctxKey, record.id);
      anchors.set(record.id, `ctx:${ctxKey}`);
    } else {
      // Two contexts under one key: hash their content instead of the shared name.
      anchors.delete(first);
    }
  }

  const entities: ComparableEntity[] = [...comparableEntities(store)];
  const placementOwnerById = new Map<number, string>();
  for (const entity of entities) {
    const record = parsed.instances.get(entity.expressId);
    if (!record) continue;
    const canonicalKey = canonicalKeyByExpressId.get(entity.expressId) ?? entity.globalId;
    const existingId = expressIdByKey.get(canonicalKey);
    if (existingId !== undefined && existingId !== entity.expressId) {
      throw new GitIfcInputError(
        'invalid-step',
        `${model.label}: duplicate GlobalId "${canonicalKey}" on #${existingId} and #${entity.expressId}; resolve duplicate GlobalIds before merging.`,
      );
    }
    expressIdByKey.set(canonicalKey, entity.expressId);
    keyByExpressId.set(entity.expressId, canonicalKey);
    anchors.set(entity.expressId, `entity:${canonicalKey}`);

    const attrNames = getAttributeNamesAcrossSchemas(entity.ifcType);
    const slots = parseStepRecordSlots(record);
    const placementIdx = attrNames.indexOf('ObjectPlacement');
    const placementId = placementIdx >= 0 && placementIdx < slots.length ? slotRefId(slots[placementIdx]) : null;
    if (placementId !== null) {
      anchors.set(placementId, `placement:${canonicalKey}`);
      if (!placementOwnerById.has(placementId)) placementOwnerById.set(placementId, canonicalKey);
    }
  }

  const attachments = buildModelAttachments(parsed, (id) => keyByExpressId.has(id), anchors);

  for (const entity of entities) {
    const record = parsed.instances.get(entity.expressId);
    if (!record) continue;
    const canonicalKey = keyByExpressId.get(entity.expressId)!;
    const entityState = createEmptyEntityState(canonicalKey);
    state.set(canonicalKey, entityState);

    const attrNames = getAttributeNamesAcrossSchemas(entity.ifcType);
    const slots = parseStepRecordSlots(record);
    const placementIdx = attrNames.indexOf('ObjectPlacement');
    const repIdx = attrNames.indexOf('Representation');
    const repMapsIdx = attrNames.indexOf('RepresentationMaps');
    const placementId = placementIdx >= 0 && placementIdx < slots.length ? slotRefId(slots[placementIdx]) : null;
    const representationId = repIdx >= 0 && repIdx < slots.length ? slotRefId(slots[repIdx]) : null;
    const representationMapsSlot = repMapsIdx >= 0 && repMapsIdx < slots.length ? repMapsIdx : null;
    const ownerHistoryId = slots.length > 1 ? slotRefId(slots[1]) : null;

    let placementParentKey: string | null = null;
    if (placementId !== null) {
      const plcRec = parsed.instances.get(placementId);
      const relToId = plcRec?.type === 'IFCLOCALPLACEMENT'
        ? slotRefId(parseStepRecordSlots(plcRec)[0] ?? '')
        : null;
      if (relToId !== null) {
        const owner = placementOwnerById.get(relToId);
        if (owner && owner !== canonicalKey) placementParentKey = owner;
      }
    }

    entityState.components.set('attr:IfcType', { value: entity.ifcType });
    const scalarAttrs = new Map<string, ScalarAttrHandle>();
    const refAttrs = new Map<string, RefAttrHandle>();

    for (let i = 2; i < slots.length; i++) {
      const attrName = attrNames[i] ?? `Slot${i}`;
      if (SKIPPED_ATTR_NAMES.has(attrName)) continue;
      const rawToken = slots[i];
      const slotRefs = refsInStepText(rawToken);
      if (slotRefs.length > 0) {
        refAttrs.set(attrName, { attrName, slotIndex: i, rawToken: stripSlotTrivia(rawToken) });
        const hash = canonicalSubgraphHash(slotRefs, parsed, anchors, attachments);
        entityState.components.set(`ref:${attrName}`, { hash, display: attrName });
        continue;
      }
      const normalized = normalizeStepToken(rawToken);
      const display = decodeSlotString(rawToken) ?? normalized;
      scalarAttrs.set(attrName, { attrName, slotIndex: i, rawToken: stripSlotTrivia(rawToken), display });
      if (normalized !== '$') {
        entityState.components.set(`attr:${attrName}`, { token: normalized, display });
      }
    }

    if (placementId !== null && parsed.instances.has(placementId)) {
      const hash = canonicalSubgraphHash([placementId], parsed, anchors, attachments);
      entityState.components.set('placement', { hash });
    }
    if (representationId !== null && parsed.instances.has(representationId)) {
      const hash = canonicalSubgraphHash([representationId], parsed, anchors, attachments);
      entityState.components.set('geometry:body', { hash });
    }
    if (representationMapsSlot !== null) {
      const mapIds = slotRefList(slots[representationMapsSlot]) ?? [];
      if (mapIds.length > 0) {
        const hash = canonicalSubgraphHash(mapIds, parsed, anchors, attachments);
        entityState.components.set('geometry:type-maps', { hash });
      }
    }

    const name = store.entities.getName(entity.expressId) || entity.source?.name || undefined;
    const meta: EntityMergeMeta = {
      canonicalKey,
      expressId: entity.expressId,
      globalId: entity.globalId,
      ifcType: entity.ifcType,
      name,
      isTypeObject: entity.isTypeObject,
      placementId,
      placementParentKey,
      representationId,
      representationMapsSlot,
      ownerHistoryId,
      scalarAttrs,
      refAttrs,
      properties: new Map(),
      quantities: new Map(),
      setHeaders: new Map(),
      setDefs: [],
      ambiguousSets: new Set(),
      duplicateMemberSets: new Set(),
      definitions: new Map(),
      materialRels: [],
      classifications: new Map(),
      spatialRels: new Map(),
      duplicateSpatialRels: new Map(),
    };
    metaByKey.set(canonicalKey, meta);

    if (entity.isTypeObject) {
      const hasPsetsIdx = attrNames.indexOf('HasPropertySets');
      const psetIds = hasPsetsIdx >= 0 && hasPsetsIdx < slots.length ? (slotRefList(slots[hasPsetsIdx]) ?? []) : [];
      for (const psetId of psetIds) {
        attachPropertyDefinition(entityState, meta, psetId, null, parsed, anchors, attachments);
      }
    }
  }

  indexRelationsIntoMergeState(parsed, keyByExpressId, state, metaByKey, anchors, attachments);

  return {
    model,
    state,
    expressIdByKey,
    keyByExpressId,
    metaByKey,
    attachments,
    anchors,
    primaryOwnerHistoryId,
    contextIndex,
  };
}
