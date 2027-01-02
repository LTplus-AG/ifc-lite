/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-rate inspector and inline updater for `IfcCostItem`, split from
 * `cost-estimate-writer.ts` to keep both modules concise.
 */

import type { StoreApi } from 'zustand';
import {
  createCostBackend,
  createCostStoreBackend,
  resolveLiveOwnerHistoryId,
  type CostGraphData,
} from '@ifc-lite/sdk';
import type { ViewerState } from '@/store';
import { recordResolvedModellingCommit } from '@/store/slices/mutation-modelling-records';
import type { EntityRefLike } from './cost-tree';
import { checkCostAuthoringEligibility, resolveWritableCostTarget } from './cost-estimate-writer';

export interface EditableCostRate {
  valueExpressId: number;
  rate: number;
  currency?: string;
  unitBasisId?: number;
  unitBasisSymbol?: string;
  /** True when the rate applies per item (count or no physical quantity); false when physical basis symbol is unknown. */
  isPerItem: boolean;
  monetaryUnitId?: number;
  /** `IfcMeasureWithUnit` expressId referenced by `AppliedValue`, when `appliedValueKind === 'Reference'`. */
  appliedMeasureId?: number;
  appliedValueKind: 'Reference' | 'Typed';
}

/**
 * Inspect whether `itemRef` carries a single simple monetary unit rate that
 * can be edited inline without altering formulas or category rollups.
 */
export function inspectEditableCostRate(
  graph: CostGraphData,
  itemRef: EntityRefLike,
): EditableCostRate | null {
  const item = graph.CostItems.find(i => i.ref.expressId === itemRef.expressId);
  if (!item?.CostValues || item.CostValues.length !== 1) return null;
  const valueId = item.CostValues[0].expressId;
  const value = graph.CostValues.find(v => v.ref.expressId === valueId);
  if (
    !value
    || value.Components !== undefined
    || value.Condition
    || value.InvalidCondition
    || value.InvalidUnitBasis
    || value.ArithmeticOperator !== undefined
    || !value.AppliedValue
  ) {
    return null;
  }

  const unitBasisId = value.UnitBasis?.expressId;
  let unitBasisSymbol: string | undefined;
  let isPerItem = true;
  if (unitBasisId !== undefined) {
    const basisMeasure = graph.MeasuresWithUnit.find(m => m.ref.expressId === unitBasisId);
    const basisUnit = basisMeasure ? graph.Units.find(u => u.ref.expressId === basisMeasure.UnitComponent.expressId) : undefined;
    if (!basisMeasure || !basisUnit?.Symbol) return null;
    const denom = Number(basisMeasure.ValueComponent);
    unitBasisSymbol = Number.isFinite(denom) && denom !== 1
      ? `${basisMeasure.ValueComponent} ${basisUnit.Symbol}`
      : basisUnit.Symbol;
    isPerItem = false;
  } else if (item.CostQuantities && item.CostQuantities.length > 0) {
    const qIds = new Set(item.CostQuantities.map(r => r.expressId));
    const itemQs = graph.CostQuantities.filter(q => qIds.has(q.ref.expressId));
    const physicalDims = new Set(
      itemQs.map(q => q.Dimension).filter((d): d is NonNullable<typeof d> => d !== undefined && d !== 'count' && d !== 'number'),
    );
    if (physicalDims.size > 1) return null;
    if (physicalDims.size === 1) {
      isPerItem = false;
      const [dim] = physicalDims;
      // Implicit rates divide SI quantities by the PROJECT unit for `dim`, never by an explicit per-quantity Unit.
      const projectUnitId = graph.ProjectUnits?.[dim]?.expressId;
      const projectUnit = projectUnitId !== undefined ? graph.Units.find(u => u.ref.expressId === projectUnitId) : undefined;
      if (!projectUnit?.Symbol) return null;
      unitBasisSymbol = projectUnit.Symbol;
    }
  }

  if (value.AppliedValue.Kind === 'Reference') {
    const refId = value.AppliedValue.ref.expressId;
    const mwu = graph.MeasuresWithUnit.find(m => m.ref.expressId === refId);
    if (!mwu || mwu.ValueType !== 'IFCMONETARYMEASURE') return null;
    const parsed = Number(mwu.ValueComponent);
    if (!Number.isFinite(parsed)) return null;
    const unit = graph.Units.find(u => u.ref.expressId === mwu.UnitComponent.expressId);
    if (!unit?.Currency) return null;
    return {
      valueExpressId: valueId,
      rate: parsed,
      currency: unit.Currency,
      unitBasisId,
      unitBasisSymbol,
      isPerItem,
      monetaryUnitId: unit.ref.expressId,
      appliedMeasureId: refId,
      appliedValueKind: 'Reference',
    };
  }

  if (value.AppliedValue.Kind === 'Typed' && value.AppliedValue.Type === 'IFCMONETARYMEASURE') {
    const parsed = Number(value.AppliedValue.Value);
    if (!Number.isFinite(parsed)) return null;
    return {
      valueExpressId: valueId,
      rate: parsed,
      currency: graph.Currency,
      unitBasisId,
      unitBasisSymbol,
      isPerItem,
      appliedValueKind: 'Typed',
    };
  }

  return null;
}

/**
 * Update a single-rate `IfcCostItem`'s unit rate in ONE atomic undo step using
 * `createCostStoreBackend`. Preserves currency and `UnitBasis` and leaves any
 * shared `IfcCostValue` intact for other items.
 */
export function updateCostItemRate(
  store: StoreApi<ViewerState>,
  modelId: string,
  itemExpressId: number,
  newRate: number,
): void {
  if (!Number.isFinite(newRate) || newRate < 0) {
    throw new Error('Unit rate must be a non-negative finite number');
  }
  const eligibility = checkCostAuthoringEligibility(store.getState(), modelId);
  if (!eligibility.eligible) {
    throw new Error(`Cost authoring blocked (${eligibility.reason.kind})`);
  }
  const target = resolveWritableCostTarget(store, modelId);
  const batchId = crypto.randomUUID();
  recordResolvedModellingCommit(store, target, (editor, dataStore) =>
    editor.runAtomic((draft) => {
      const view = draft.getMutationView();
      const backend = createCostBackend(() => ({ modelId: target.modelId, store: dataStore, mutationView: view }));
      const graph = backend.data(target.modelId, { includeMutations: true });
      const editable = inspectEditableCostRate(graph, { modelId: target.modelId, expressId: itemExpressId });
      if (!editable) throw new Error('This cost item does not have a single editable monetary rate');

      const write = createCostStoreBackend(() => ({
        modelId: target.modelId,
        store: dataStore,
        editor: draft,
        mutationView: view,
        ownerHistoryId: resolveLiveOwnerHistoryId(dataStore, draft, view),
      }), backend);

      const oldValue = graph.CostValues.find(v => v.ref.expressId === editable.valueExpressId);
      const preservedFields = {
        ...(oldValue?.Name !== undefined ? { Name: oldValue.Name } : {}),
        ...(oldValue?.Description !== undefined ? { Description: oldValue.Description } : {}),
        ...(oldValue?.ApplicableDate !== undefined ? { ApplicableDate: oldValue.ApplicableDate } : {}),
        ...(oldValue?.FixedUntilDate !== undefined ? { FixedUntilDate: oldValue.FixedUntilDate } : {}),
        ...(oldValue?.Category !== undefined ? { Category: oldValue.Category } : {}),
        ...(editable.unitBasisId !== undefined ? { UnitBasis: editable.unitBasisId } : {}),
      };
      let newValueId: number;
      if (editable.appliedValueKind === 'Reference' && editable.monetaryUnitId !== undefined) {
        const measureId = draft.addEntity('IfcMeasureWithUnit', [
          { typed: { type: 'IfcMonetaryMeasure', value: newRate } },
          `#${editable.monetaryUnitId}`,
        ]).expressId;
        newValueId = write.addCostValue(target.modelId, {
          ...preservedFields,
          AppliedValueRef: measureId,
        }).expressId;
      } else {
        newValueId = write.addCostValue(target.modelId, {
          ...preservedFields,
          AppliedValue: { Type: 'IfcMonetaryMeasure', Value: newRate },
        }).expressId;
      }

      write.setCostItemValues(target.modelId, itemExpressId, [newValueId]);
      const stillReferenced = graph.CostItems.some(
        item => item.ref.expressId !== itemExpressId && (item.CostValues ?? []).some(r => r.expressId === editable.valueExpressId),
      ) || graph.CostValues.some(
        v => v.ref.expressId !== editable.valueExpressId && (v.Components ?? []).some(r => r.expressId === editable.valueExpressId),
      );
      if (!stillReferenced) {
        try {
          write.removeCostEntity(target.modelId, editable.valueExpressId);
          if (editable.appliedMeasureId !== undefined) {
            const oldMeasureId = editable.appliedMeasureId;
            const measureStillReferenced = graph.CostValues.some(v => (
              v.ref.expressId !== editable.valueExpressId
              && (
                (v.AppliedValue?.Kind === 'Reference' && v.AppliedValue.ref.expressId === oldMeasureId)
                || v.UnitBasis?.expressId === oldMeasureId
              )
            ));
            if (!measureStillReferenced) {
              draft.removeEntity(oldMeasureId);
            }
          }
        } catch (err) {
          console.debug('[cost-rate-editor] Kept previous IfcCostValue because another record still references it', err);
        }
      }
    }),
    batchId,
  );
}
