/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reconciles quantity edits recorded before a set rename on a view that had no
 * quantity extractor until `StepExporter` lazily supplied one (#15089).
 */

import { QuantityType, type QuantitySet } from '@ifc-lite/data';
import { extractQuantitiesOnDemand } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { setNameOfLine } from './step-native-set-record.js';
import {
  entityLineText, getCurrentQuantitySetName, getElementQuantityName, type PropertySetContext,
} from './step-property-set-readers.js';

function lastRenameIndex(view: MutablePropertyView, setId: number): number {
  const history = view.getMutations();
  let index = -1;
  for (let i = 0; i < history.length; i++) {
    const row = history[i];
    if (row.entityId !== setId) continue;
    if ((row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'Name')
      || (row.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && row.attributeName === '@2')) {
      index = i;
    }
  }
  return index;
}

function lastQuantityEditIndex(view: MutablePropertyView, entityId: number, qsetName: string, quantName: string): number {
  const history = view.getMutations();
  let index = -1;
  for (let i = 0; i < history.length; i++) {
    const row = history[i];
    if (row.entityId !== entityId || row.psetName !== qsetName) continue;
    if (row.type !== 'CREATE_QUANTITY' && row.type !== 'UPDATE_QUANTITY' && row.type !== 'DELETE_QUANTITY') continue;
    if (row.propName === undefined || row.propName === quantName) index = i;
  }
  return index;
}

function hasLiveNameEdit(view: MutablePropertyView, setId: number): boolean {
  if (view.getPositionalMutationsForEntity?.(setId)?.has(2)) return true;
  return (view.getAttributeMutationsForEntity?.(setId) ?? []).some(a => a.name === 'Name');
}

/**
 * Rebase unbacked pre-rename quantity edits onto a detached inspection copy
 * when `StepExporter` supplied the quantity base lazily (`extractor === 'none'`).
 */
export function reconcileUnbackedQuantityRenames(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityQuantMutations: Map<number, Set<string>>,
  relDefinesByEntity: Map<number, Array<{ relId: number; psetId: number }>>,
): MutablePropertyView {
  if (typeof view.snapshotForInspection !== 'function' || typeof view.getQuantityMutation !== 'function') {
    return view;
  }
  let detached: MutablePropertyView | null = null;

  for (const [entityId, qsetNames] of entityQuantMutations) {
    const rels = relDefinesByEntity.get(entityId);
    if (!rels) continue;
    for (const { psetId } of rels) {
      if (!hasLiveNameEdit(view, psetId)) continue;
      const sourceName = setNameOfLine(entityLineText(ctx, psetId), 'IFCELEMENTQUANTITY');
      if (!sourceName || !qsetNames.has(sourceName)) continue;
      const currentName = getCurrentQuantitySetName(ctx, psetId) ?? '';
      if (!currentName || currentName === sourceName) continue;

      const unbacked = view.getQuantitiesForEntity(entityId, () => [], true).find(s => s.name === sourceName);
      if (!unbacked) continue;
      const renameAt = lastRenameIndex(view, psetId);
      const pending = unbacked.quantities.filter(q => {
        const mut = view.getQuantityMutation(entityId, sourceName, q.name);
        if (!mut) return false;
        if (renameAt < 0) return true;
        const editAt = lastQuantityEditIndex(view, entityId, sourceName, q.name);
        return editAt < 0 || editAt < renameAt;
      });
      if (pending.length === 0) continue;

      detached ??= view.snapshotForInspection();
      const liveBase = extractQuantitiesOnDemand(ctx.dataStore, entityId, detached);
      const otherNamed = liveBase.filter(s => s.name === currentName && (s as { expressId?: number }).expressId !== psetId);
      for (const q of pending) {
        if (detached.getQuantityMutation(entityId, currentName, q.name)
          || otherNamed.some(s => s.quantities.some(m => m.name === q.name))) {
          continue;
        }
        const mut = detached.getQuantityMutation(entityId, sourceName, q.name)!;
        detached.removeQuantityMutation(entityId, sourceName, q.name);
        if (mut.operation === 'DELETE') {
          detached.deleteQuantity(entityId, currentName, q.name, true);
        } else {
          detached.setQuantity(
            entityId, currentName, q.name, mut.value ?? q.value,
            mut.quantityType ?? q.type ?? QuantityType.Count,
            mut.unitRemoved ? null : mut.unit, true,
          );
        }
      }
      qsetNames.add(currentName);
    }
  }
  return detached ?? view;
}

/** Supply a live-named quantity base when any related quantity set was renamed, so file-only extractors keep untouched siblings. */
export function renamedQuantityBaseProvider(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  rels: ReadonlyArray<{ relId: number; psetId: number }> | undefined,
): (() => QuantitySet[]) | undefined {
  if (!rels?.some(({ psetId }) => {
    const src = getElementQuantityName(ctx, psetId);
    const cur = getCurrentQuantitySetName(ctx, psetId);
    return src !== null && cur !== null && cur !== src;
  })) return undefined;
  return () => extractQuantitiesOnDemand(ctx.dataStore, entityId, view);
}
