/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Builds `bim.store`'s wall-join, hosted element, type and material methods
 * (#6232), for the same reason `createStructuralStoreBackend` exists: every
 * host implementing `StoreBackendMethods` (CLI headless backend, viewer store
 * adapter) spreads this in instead of re-deriving the host anchor and
 * re-wiring the builders.
 *
 * The host is resolved per call through `resolveHostAnchor` against the host's
 * live mutation view, so a wall authored earlier in the same session can take
 * an opening exactly like one read from the file.
 *
 * The storey methods are not here (#9200). `createModellingStoreBackend`
 * (store-modelling-backend.ts) adds them. This module must not import
 * `createStoreyStoreBackend`: a bundle is split by module, so a host that
 * calls only this factory (the viewer, whose storey methods load on first use)
 * then leaves the storey planners out.
 */

import {
  mirrorElementsInStore, addClassificationInStore, assignClassificationInStore,
  copyBatchInStore, copyToStoreysInStore, copiesOfSelection, arrayCopyTransforms, applyNewElementTop,
  editHostedElementInStore,
  addCurtainWallToStore,
  addGridToStore,
  addColumnOnGridToStore,
  addElementTypeToStore,
  addMaterialLayerSetToStore,
  addMaterialLayerSetUsageToStore,
  addMaterialToStore,
  assignMaterialInStore,
  assertElementUnit,
  assertLayerSetUnit,
  assignTypeInStore,
  joinWallsInStore,
  resolveWallJoinAnchor,
  liveEntityConforms,
  liveEntityType,
  readRelatedLists,
  resolveAuthoringAnchor,
  resolveBodyContextId,
  applyLayerThicknessInStore,
  followTypeLayersOnRetypeInStore,
  typeLayerSetInStore,
  typeOccurrencesInStore,
  type ElementTypeInStoreParams,
  type MaterialInStoreParams,
  type MaterialLayerSetInStoreParams,
  type MaterialLayerSetUsageInStoreParams,
  addHostedElementInStore,
  type HostedDoorInStoreParams,
  type HostedWindowInStoreParams,
  type OpeningInStoreParams,
  type WallJoinApplyOptions,
  addStairToStore,
  addRailingToStore,
  type StairInStoreParams,
  type RailingInStoreParams,
  removeStairInStore,
  replaceElementInStore,
} from '@ifc-lite/create';
import { seededSpatialAnchor } from './seeded-anchor.js';
import type { CostStoreModelResolution } from './cost-store-backend.js';
import type { ModellingStoreBackendMethodsWithoutStoreys } from './store-modelling-types.js';
import type { EntityRef } from './types.js';
import { copiedElementRefs } from './store-copy-refs.js';
import { createPhysicalStoreBackend } from './store-physical-backend.js';
import { createRoofStoreBackend } from './store-roof-backend.js';

/** Same per-call resolution the cost and structural factories take. */
export type ModellingStoreModelResolver = (modelId?: string) => CostStoreModelResolution;

/**
 * Every modelling method except the storey ones (#9200), for a host that
 * supplies its own: the viewer routes `bim.store`'s storey methods through its
 * history-tracked storey adapter.
 */
export function createModellingStoreBackendWithoutStoreys(resolve: ModellingStoreModelResolver): ModellingStoreBackendMethodsWithoutStoreys {
  const ref = (modelId: string, expressId: number): EntityRef => ({ modelId, expressId });
  const editTarget = (model: CostStoreModelResolution) => ({ dataStore: model.store, view: model.mutationView, editor: model.editor, guidRandom: model.guidRandom });
  const authoring = (modelId: string) => {
    const model = resolve(modelId);
    return { model, anchor: Object.assign(resolveAuthoringAnchor(model.store, model.mutationView), { ownerHistoryId: model.ownerHistoryId, guidRandom: model.guidRandom }) };
  };
  /**
   * Refuse, before anything is written, a relating entity or an object that is
   * not live or is not of a class the relationship slot takes in the model's
   * schema (`IfcRelDefinesByType.RelatingType` is an IfcTypeObject, and so on).
   */
  const requireKinds = (model: CostStoreModelResolution, op: string, checks: Array<[ids: number[], kinds: string[]]>) => {
    for (const [ids, kinds] of checks) {
      for (const id of ids) {
        if (kinds.some((kind) => liveEntityConforms(model.store, id, kind, model.mutationView))) continue;
        const type = liveEntityType(model.store, id, model.mutationView);
        throw new Error(`bim.store.${op}: #${id} is ${type ? `an ${type}, not an ${kinds.join(' or ')}` : 'not a live entity'}`);
      }
    }
  };

  return {
    mirrorElements(modelId, ids, params) {
      const model = resolve(modelId);
      return mirrorElementsInStore(model.store, model.editor, ids, params, { guidRandom: model.guidRandom }).map(id => ref(model.modelId, id));
    },
    addClassification(modelId, params) {
      const model = resolve(modelId);
      return ref(model.modelId, addClassificationInStore(model.store, model.editor, params, { guidRandom: model.guidRandom }));
    },
    assignClassification(modelId, classificationId, objects) {
      const model = resolve(modelId);
      return ref(model.modelId, assignClassificationInStore(model.store, model.editor, classificationId, objects, { guidRandom: model.guidRandom }));
    },
    ...createPhysicalStoreBackend(resolve),
    ...createRoofStoreBackend(resolve),
    copyElements(modelId, expressIds, transforms) {
      const model = resolve(modelId);
      const results = copyBatchInStore(model.store, model.editor, expressIds, transforms, { guidRandom: model.guidRandom });
      return copiedElementRefs(model.modelId, copiesOfSelection(expressIds, results, transforms.length).flat());
    },
    copyToStoreys(modelId, expressIds, storeyIds) {
      const model = resolve(modelId);
      return copyToStoreysInStore(model.store, model.editor, expressIds, storeyIds, { guidRandom: model.guidRandom })
        .map(({ storeyId, copies }) => ({ storeyId, refs: copiedElementRefs(model.modelId, copies) }));
    },
    duplicateElement(entity, options) {
      const model = resolve(entity.modelId);
      const [result] = copyBatchInStore(model.store, model.editor, [entity.expressId], [{ offset: options.offset }],
        { duplicate: { name: options.Name }, guidRandom: model.guidRandom });
      return ref(model.modelId, result.copyId);
    },
    arrayElements(modelId, expressIds, params) {
      const transforms = arrayCopyTransforms(params);
      if (!transforms) throw new Error('Array requires an anchor and a nonzero linear direction');
      const model = resolve(modelId);
      const results = copyBatchInStore(model.store, model.editor, expressIds, transforms, { guidRandom: model.guidRandom });
      return copiedElementRefs(model.modelId, copiesOfSelection(expressIds, results, transforms.length).flat());
    },
    editHostedElement(entity, patch) {
      const model = resolve(entity.modelId);
      editHostedElementInStore(model.store, model.editor, entity.expressId, patch);
      return ref(model.modelId, entity.expressId);
    },
    addCurtainWall(modelId, storeyExpressId, { TopConstraint, ...params }) {
      const model = resolve(modelId);
      const built = model.editor.runAtomic(draft => {
        const wall = addCurtainWallToStore(draft, seededSpatialAnchor(model, storeyExpressId, draft.getMutationView()), params);
        applyNewElementTop(model.store, draft, wall.curtainWallId, TopConstraint ?? 'auto', storeyExpressId);
        return wall;
      });
      return ref(model.modelId, built.curtainWallId);
    },
    addGrid(modelId, storeyExpressId, params) {
      const model = resolve(modelId);
      const built = model.editor.runAtomic(draft => addGridToStore(
        draft, seededSpatialAnchor(model, storeyExpressId, draft.getMutationView()), params,
      ));
      return ref(model.modelId, built.gridId);
    },
    addColumnOnGrid(modelId, storeyExpressId, { TopConstraint, ...params }, binding) {
      const model = resolve(modelId);
      const built = model.editor.runAtomic(draft => {
        const column = addColumnOnGridToStore(draft, model.store, seededSpatialAnchor(model, storeyExpressId, draft.getMutationView()), params, binding);
        applyNewElementTop(model.store, draft, column.columnId, TopConstraint ?? 'auto', storeyExpressId);
        return column;
      });
      return ref(model.modelId, built.columnId);
    },
    replaceElement(entity, storeyExpressId, element) {
      const model = resolve(entity.modelId);
      const built = replaceElementInStore(model.store, model.editor, entity.expressId,
        draft => seededSpatialAnchor(model, storeyExpressId, draft.getMutationView()), element);
      return ref(model.modelId, built.expressId);
    },
    removeStair(entity: EntityRef): boolean {
      const model = resolve(entity.modelId);
      removeStairInStore(model.store, model.editor, entity.expressId);
      return true;
    },
    addStair(modelId: string, storeyExpressId: number, params: StairInStoreParams): EntityRef {
      const model = resolve(modelId);
      const built = model.editor.runAtomic(draft => addStairToStore(
        draft, seededSpatialAnchor(model, storeyExpressId, draft.getMutationView()), params,
      ));
      return ref(model.modelId, built.stairId);
    },
    addRailing(modelId: string, storeyExpressId: number, params: RailingInStoreParams): EntityRef {
      const model = resolve(modelId);
      const built = model.editor.runAtomic(draft => addRailingToStore(
        draft, seededSpatialAnchor(model, storeyExpressId, draft.getMutationView()), params,
      ));
      return ref(model.modelId, built.railingId);
    },
    joinWalls(modelId: string, aExpressId: number, bExpressId: number, options: WallJoinApplyOptions = {}): EntityRef {
      const model = resolve(modelId);
      const joined = model.editor.runAtomic(draft => joinWallsInStore(
        draft, model.store, resolveWallJoinAnchor(model.store, draft.getMutationView(), model.guidRandom), aExpressId, bExpressId, options,
      ));
      return ref(model.modelId, joined.relId);
    },
    addOpening(modelId: string, hostExpressId: number, params: OpeningInStoreParams): EntityRef {
      const model = resolve(modelId);
      return ref(model.modelId, addHostedElementInStore(model.store, model.editor, hostExpressId, { kind: 'opening', params }, { guidRandom: model.guidRandom }).expressId);
    },
    addHostedDoor(modelId: string, hostExpressId: number, params: HostedDoorInStoreParams): EntityRef {
      const model = resolve(modelId);
      return ref(model.modelId, addHostedElementInStore(model.store, model.editor, hostExpressId, { kind: 'door', params }, { guidRandom: model.guidRandom }).expressId);
    },
    addHostedWindow(modelId: string, hostExpressId: number, params: HostedWindowInStoreParams): EntityRef {
      const model = resolve(modelId);
      return ref(model.modelId, addHostedElementInStore(model.store, model.editor, hostExpressId, { kind: 'window', params }, { guidRandom: model.guidRandom }).expressId);
    },
    addElementType(modelId: string, params: ElementTypeInStoreParams): EntityRef {
      const { model, anchor } = authoring(modelId);
      return ref(model.modelId, addElementTypeToStore(model.editor, anchor, params).typeId);
    },
    assignType(modelId: string, typeExpressId: number, objectExpressIds: number[]): EntityRef {
      const { model, anchor } = authoring(modelId);
      requireKinds(model, 'assignType', [[[typeExpressId], ['IfcTypeObject']], [objectExpressIds, ['IfcObject']]]);
      // The layers a type brings along must be in the unit of what takes them (#14634).
      const typeLayers = typeLayerSetInStore(editTarget(model), typeExpressId);
      if (typeLayers !== null) assertLayerSetUnit(model.store, model.mutationView, typeLayers, objectExpressIds);
      // An occurrence drawn with its old type follows the new type's layers, not the old type's (#9296).
      followTypeLayersOnRetypeInStore(editTarget(model), typeExpressId, objectExpressIds);
      const existing = readRelatedLists(model.store, 'IfcRelDefinesByType', model.mutationView);
      const rel = assignTypeInStore(model.editor, anchor, typeExpressId, objectExpressIds, existing).relId;
      // A layered type drives the thickness of what it types, in the same record (one undo step).
      applyLayerThicknessInStore(editTarget(model), objectExpressIds);
      return ref(model.modelId, rel);
    },
    addMaterial(modelId: string, params: MaterialInStoreParams): EntityRef {
      const { model, anchor } = authoring(modelId);
      const representationContextId = params.Color === undefined ? null : resolveBodyContextId(model.store, model.mutationView);
      return ref(model.modelId, addMaterialToStore(model.editor, anchor, params, { representationContextId }).materialId);
    },
    addMaterialLayerSet(modelId: string, params: MaterialLayerSetInStoreParams): EntityRef {
      const { model, anchor } = authoring(modelId);
      return ref(model.modelId, addMaterialLayerSetToStore(model.editor, anchor, params).layerSetId);
    },
    addMaterialLayerSetUsage(modelId: string, params: MaterialLayerSetUsageInStoreParams): EntityRef {
      const { model, anchor } = authoring(modelId);
      requireKinds(model, 'addMaterialLayerSetUsage', [[[params.ForLayerSet], ['IfcMaterialLayerSet']]]);
      assertLayerSetUnit(model.store, model.mutationView, params.ForLayerSet);
      return ref(model.modelId, addMaterialLayerSetUsageToStore(model.editor, anchor, params).usageId);
    },
    assignMaterial(modelId: string, materialExpressId: number, objectExpressIds: number[]): EntityRef {
      const { model, anchor } = authoring(modelId);
      requireKinds(model, 'assignMaterial', [[[materialExpressId], ['IfcMaterialSelect']], [objectExpressIds, ['IfcObjectDefinition', 'IfcPropertyDefinition']]]);
      // A layer set sizes what it is given to, so its lengths need the unit of the file (#14634); a plain material has none.
      if (['IfcMaterialLayerSet', 'IfcMaterialLayerSetUsage'].some(kind => liveEntityConforms(model.store, materialExpressId, kind, model.mutationView))) {
        assertElementUnit(model.store, model.mutationView, objectExpressIds);
        assertLayerSetUnit(model.store, model.mutationView, materialExpressId);
      }
      const existing = readRelatedLists(model.store, 'IfcRelAssociatesMaterial', model.mutationView);
      const rel = assignMaterialInStore(model.editor, anchor, materialExpressId, objectExpressIds, existing).relId;
      // A layer set given to an occurrence sizes it; given to a type, it sizes every occurrence the
      // type types (an occurrence's own layer set still wins). Same record, so one undo step.
      const isType = (id: number) => liveEntityConforms(model.store, id, 'IfcTypeObject', model.mutationView);
      const sized = objectExpressIds.flatMap(id => isType(id) ? typeOccurrencesInStore(editTarget(model), id) : [id]);
      applyLayerThicknessInStore(editTarget(model), sized);
      return ref(model.modelId, rel);
    },
  };
}
