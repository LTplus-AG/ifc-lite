/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Native IFC 5D cost writer and single-rate updater for the Cost panel.
 *
 * Reuses `@ifc-lite/sdk`'s `createCostStoreBackend` (which delegates to
 * `@ifc-lite/create`'s in-store builders) inside `recordResolvedModellingCommit`
 * so every created cost estimate and every rate edit lands as real IFC4/IFC4X3
 * entities in the live mutation overlay with ONE undo step, immediate tree/detail
 * visibility, CSV export, and clean STEP export/reopen round-tripping.
 */

import type { StoreApi } from 'zustand';
import { StoreEditor } from '@ifc-lite/mutations';
import {
  createCostBackend,
  createCostStoreBackend,
  resolveLiveOwnerHistoryId,
} from '@ifc-lite/sdk';
import type { CostQuantityKind } from '@ifc-lite/create';
import type { ViewerState } from '@/store';
import {
  dataMutationPermission,
  mutationDenialKey,
  type MutationDenialReason,
} from '@/store/mutation-permission';
import {
  recordResolvedModellingCommit,
  type ModelEditTarget,
} from '@/store/slices/mutation-modelling-records';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import { normalizeMutationModelId } from '@/sdk/adapters/mutation-view';
import { createModelMutationView } from '@/utils/model-mutation-view';
import type { CostQuantityBasis } from './cost-estimate-generator';

export { inspectEditableCostRate, updateCostItemRate, type EditableCostRate } from './cost-rate-editor';

export type CostAuthoringBlockReason =
  | { kind: 'no-model' }
  | { kind: 'no-source' }
  | { kind: 'ifc2x3' }
  | { kind: 'unsupported-schema'; schema: string }
  | { kind: 'permission'; denial: MutationDenialReason };

export type CostAuthoringEligibility =
  | { eligible: true; modelId: string; schema: 'IFC4' | 'IFC4X3' }
  | { eligible: false; reason: CostAuthoringBlockReason };

export interface CostEstimateWriteItem {
  name: string;
  description?: string;
  identification?: string;
  storeyKey?: string;
  storeyName?: string;
  basis: CostQuantityBasis;
  quantity: number | null;
  rate: number;
  currency: string;
  elementIds?: readonly number[];
}

export interface CostEstimateWriteInput {
  scheduleName: string;
  scheduleDescription?: string;
  items: readonly CostEstimateWriteItem[];
}

export interface CostEstimateWriteResult {
  modelId: string;
  scheduleExpressId: number;
  itemExpressIds: number[];
  batchId: string;
}

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

export function isValidCurrencyCode(code: string): boolean {
  return ISO_CURRENCY_RE.test(code.trim().toUpperCase());
}

/** Check whether IFC4/IFC4X3 cost entities can be written into `modelId`. */
export function checkCostAuthoringEligibility(
  state: Pick<ViewerState, 'editEnabled' | 'canCollabEdit' | 'models' | 'ifcDataStore' | 'serverPropertiesRuns' | 'mutationViews'>,
  modelId: string | null | undefined,
): CostAuthoringEligibility {
  if (!modelId) return { eligible: false, reason: { kind: 'no-model' } };
  const model = getModelForRef(state, modelId);
  if (!model) return { eligible: false, reason: { kind: 'no-model' } };
  const dataStore = model.ifcDataStore;
  if (!dataStore?.source || dataStore.source.byteLength === 0) {
    return { eligible: false, reason: { kind: 'no-source' } };
  }
  const permission = dataMutationPermission(state, modelId);
  if (!permission.allowed) {
    return { eligible: false, reason: { kind: 'permission', denial: permission.reason } };
  }
  const schema = dataStore.schemaVersion;
  if (schema === 'IFC2X3') return { eligible: false, reason: { kind: 'ifc2x3' } };
  if (schema !== 'IFC4' && schema !== 'IFC4X3') {
    return { eligible: false, reason: { kind: 'unsupported-schema', schema: String(schema ?? 'unknown') } };
  }
  return { eligible: true, modelId, schema };
}

export function permissionBlockKey(reason: MutationDenialReason) {
  return mutationDenialKey(reason);
}

export function resolveWritableCostTarget(store: StoreApi<ViewerState>, modelId: string): ModelEditTarget {
  const state = store.getState();
  const model = getModelForRef(state, modelId);
  if (!model?.ifcDataStore) throw new Error(`No model loaded for id "${modelId}"`);
  const normalizedId = normalizeMutationModelId(state, modelId);
  let view = state.mutationViews.get(normalizedId);
  if (!view) {
    view = createModelMutationView(model.ifcDataStore, normalizedId);
    state.registerMutationView(normalizedId, view);
  }
  let editor = state.storeEditors.get(normalizedId);
  if (!editor || editor.getMutationView() !== view) {
    editor = new StoreEditor(model.ifcDataStore, view);
    state.storeEditors.set(normalizedId, editor);
  }
  return { modelId: normalizedId, dataStore: model.ifcDataStore, view, editor };
}

function quantityKindForBasis(basis: CostQuantityBasis): CostQuantityKind {
  switch (basis) {
    case 'area': return 'IfcQuantityArea';
    case 'volume': return 'IfcQuantityVolume';
    case 'length': return 'IfcQuantityLength';
    case 'count': return 'IfcQuantityCount';
  }
}

function quantityNameForBasis(basis: CostQuantityBasis): string {
  switch (basis) {
    case 'area': return 'Area';
    case 'volume': return 'Volume';
    case 'length': return 'Length';
    case 'count': return 'Count';
  }
}

function physicalUnitSpec(basis: Exclude<CostQuantityBasis, 'count'>): {
  unitType: string;
  unitName: string;
  measureType: 'IfcAreaMeasure' | 'IfcVolumeMeasure' | 'IfcLengthMeasure';
} {
  switch (basis) {
    case 'area': return { unitType: '.AREAUNIT.', unitName: '.SQUARE_METRE.', measureType: 'IfcAreaMeasure' };
    case 'volume': return { unitType: '.VOLUMEUNIT.', unitName: '.CUBIC_METRE.', measureType: 'IfcVolumeMeasure' };
    case 'length': return { unitType: '.LENGTHUNIT.', unitName: '.METRE.', measureType: 'IfcLengthMeasure' };
  }
}

/**
 * Commit a complete IFC4/IFC4X3 cost schedule with items, unit rates, explicit
 * currency (`IfcMonetaryUnit`), SI unit bases (`IfcMeasureWithUnit`), quantities,
 * optional storey nesting (`IfcRelNests` with `Category: '*'`), and 3D element
 * assignments (`IfcRelAssignsToControl`) in ONE atomic undo batch.
 */
export function commitCostEstimate(
  store: StoreApi<ViewerState>,
  modelId: string,
  input: CostEstimateWriteInput,
): CostEstimateWriteResult {
  const eligibility = checkCostAuthoringEligibility(store.getState(), modelId);
  if (!eligibility.eligible) {
    throw new Error(`Cost authoring blocked (${eligibility.reason.kind})`);
  }
  if (input.items.length === 0) {
    throw new Error('At least one cost item is required');
  }
  const target = resolveWritableCostTarget(store, modelId);
  const batchId = crypto.randomUUID();
  const result = recordResolvedModellingCommit(store, target, (editor, dataStore) =>
    editor.runAtomic((draft) => {
      const view = draft.getMutationView();
      const backend = createCostBackend(() => ({ modelId: target.modelId, store: dataStore, mutationView: view }));
      const write = createCostStoreBackend(() => ({
        modelId: target.modelId,
        store: dataStore,
        editor: draft,
        mutationView: view,
        ownerHistoryId: resolveLiveOwnerHistoryId(dataStore, draft, view),
        globalIdScopes: [...store.getState().models]
          .filter(([id]) => id !== target.modelId)
          .flatMap(([id, m]) => (m.ifcDataStore ? [{ dataStore: m.ifcDataStore, view: store.getState().mutationViews.get(id) ?? null }] : [])),
      }), backend);

      const monetaryUnits = new Map<string, number>();
      const getMonetaryUnit = (rawCurrency: string): number => {
        const code = rawCurrency.trim().toUpperCase();
        if (!isValidCurrencyCode(code)) throw new Error(`Invalid currency code '${rawCurrency}'`);
        const cached = monetaryUnits.get(code);
        if (cached !== undefined) return cached;
        const created = draft.addEntity('IfcMonetaryUnit', [code]).expressId;
        monetaryUnits.set(code, created);
        return created;
      };

      const siUnits = new Map<Exclude<CostQuantityBasis, 'count'>, { unitId: number; basisId: number }>();
      const getPhysicalUnit = (basis: Exclude<CostQuantityBasis, 'count'>) => {
        const cached = siUnits.get(basis);
        if (cached) return cached;
        const spec = physicalUnitSpec(basis);
        const unitId = draft.addEntity('IfcSIUnit', ['*', spec.unitType, null, spec.unitName]).expressId;
        const basisId = draft.addEntity('IfcMeasureWithUnit', [
          { typed: { type: spec.measureType, value: 1 } },
          `#${unitId}`,
        ]).expressId;
        const entry = { unitId, basisId };
        siUnits.set(basis, entry);
        return entry;
      };

      const scheduleId = write.addCostSchedule(target.modelId, {
        Name: input.scheduleName.trim(),
        ...(input.scheduleDescription?.trim() ? { Description: input.scheduleDescription.trim() } : {}),
        PredefinedType: 'ESTIMATE',
      }).expressId;

      const rootItemIds: number[] = [];
      const allItemIds: number[] = [];
      const storeyParents = new Map<string, { parentId: number; childIds: number[] }>();

      for (const row of input.items) {
        if (row.quantity === null || !Number.isFinite(row.quantity) || row.quantity < 0) {
          throw new Error(`Cost item '${row.name}' requires a finite non-negative quantity`);
        }
        if (row.basis === 'count' && !Number.isInteger(row.quantity)) {
          throw new Error(`Cost item '${row.name}' requires a whole-number count, got ${row.quantity}`);
        }
        if (!Number.isFinite(row.rate) || row.rate < 0) {
          throw new Error(`Cost item '${row.name}' requires a finite non-negative rate`);
        }
        let quantityIds: number[];
        let unitBasisId: number | undefined;
        if (row.basis === 'count') {
          const qtyId = write.addCostQuantity(target.modelId, {
            Kind: 'IfcQuantityCount',
            Name: quantityNameForBasis('count'),
            Value: row.quantity,
          }).expressId;
          quantityIds = [qtyId];
        } else {
          const phys = getPhysicalUnit(row.basis);
          unitBasisId = phys.basisId;
          const qtyId = write.addCostQuantity(target.modelId, {
            Kind: quantityKindForBasis(row.basis),
            Name: quantityNameForBasis(row.basis),
            Value: row.quantity,
            Unit: phys.unitId,
          }).expressId;
          quantityIds = [qtyId];
        }

        const monetaryUnitId = getMonetaryUnit(row.currency);
        const rateMeasureId = draft.addEntity('IfcMeasureWithUnit', [
          { typed: { type: 'IfcMonetaryMeasure', value: row.rate } },
          `#${monetaryUnitId}`,
        ]).expressId;
        const valueId = write.addCostValue(target.modelId, {
          Name: 'Unit rate',
          AppliedValueRef: rateMeasureId,
          ...(unitBasisId !== undefined ? { UnitBasis: unitBasisId } : {}),
        }).expressId;
        const valueIds = [valueId];

        const itemId = write.addCostItem(target.modelId, {
          Name: row.name.trim(),
          ...(row.description?.trim() ? { Description: row.description.trim() } : {}),
          ...(row.identification?.trim() ? { Identification: row.identification.trim() } : {}),
          ...(valueIds ? { CostValues: valueIds } : {}),
          ...(quantityIds ? { CostQuantities: quantityIds } : {}),
        }).expressId;
        allItemIds.push(itemId);

        if (row.elementIds && row.elementIds.length > 0) {
          write.assignToCostItem(target.modelId, itemId, [...row.elementIds]);
        }

        if (row.storeyKey && row.storeyName) {
          let group = storeyParents.get(row.storeyKey);
          if (!group) {
            const totalValueId = write.addCostValue(target.modelId, { Name: 'Subtotal', Category: '*' }).expressId;
            const parentId = write.addCostItem(target.modelId, {
              Name: row.storeyName,
              CostValues: [totalValueId],
            }).expressId;
            group = { parentId, childIds: [] };
            storeyParents.set(row.storeyKey, group);
            rootItemIds.push(parentId);
            allItemIds.push(parentId);
          }
          group.childIds.push(itemId);
        } else {
          rootItemIds.push(itemId);
        }
      }

      for (const { parentId, childIds } of storeyParents.values()) {
        if (childIds.length > 0) write.nestCostItems(target.modelId, parentId, childIds);
      }
      if (rootItemIds.length > 0) {
        write.assignCostItemsToSchedule(target.modelId, scheduleId, rootItemIds);
      }

      return { scheduleExpressId: scheduleId, itemExpressIds: allItemIds };
    }),
    batchId,
  );

  return { modelId, ...result, batchId };
}
