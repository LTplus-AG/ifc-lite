/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType, type Quantity, type QuantitySet } from '@ifc-lite/data';
import { replaceHistoryRow } from './indexed-mutation-history.js';
import { findQuantityInBaseSets } from './base-qset-lookup.js';
import { findNamedMember } from './overlay-member-index.js';
import { ownUnitSize, sameUnitSize, symbolKeepsSize, type RecordedUnit } from './quantity-unit-size.js';
import { isBaseSetMasked, type DeletedSetRecords } from './deleted-set-records.js';
import type { Mutation, QuantityMutation } from './types.js';

/**
 * The explicit `Unit` an edited quantity keeps (#11592). An edit changes the
 * number, not the unit it is measured in, so the base quantity's own `Unit`
 * and its SI scale stay with it, also when the edit repeats that unit's symbol.
 * They are dropped when the edit removes the unit, names another unit (a
 * symbol with no known scale) or changes the quantity type, because the base
 * unit no longer describes the value.
 */
export function keptExplicitUnit(base: Quantity, mutation: QuantityMutation): Pick<Quantity, 'explicitUnit' | 'explicitUnitSiScale' | 'explicitUnitUnresolved'> {
  const namesOtherUnit = mutation.unit !== undefined && mutation.unit !== base.explicitUnit;
  if (mutation.unitRemoved || namesOtherUnit || (mutation.quantityType !== undefined && mutation.quantityType !== base.type)) return {};
  const { explicitUnit, explicitUnitSiScale, explicitUnitUnresolved } = base;
  return {
    ...(explicitUnit !== undefined ? { explicitUnit } : {}),
    ...(explicitUnitSiScale !== undefined ? { explicitUnitSiScale } : {}),
    ...(explicitUnitUnresolved ? { explicitUnitUnresolved } : {}),
  };
}

export const statesUnit = (own: Quantity | undefined): own is Quantity =>
  own !== undefined && (own.explicitUnit !== undefined || own.explicitUnitUnresolved === true);

/**
 * What a history record says about the unit `own` has in the file while no edit names or removes one (#14755):
 * its symbol, if it can be read, or `'unused'` while an edit gives the quantity another kind. `undefined` if an
 * edit decides about the unit or the file states none.
 */
export function inheritedFileUnit(own: Quantity | undefined, type: Quantity['type'] | undefined, named: string | undefined, removed: boolean | undefined): { symbol?: string; fromFile: NonNullable<Mutation['unitFromFile']> } | undefined {
  if (named !== undefined || removed || !statesUnit(own)) return undefined;
  return own.type === type ? { symbol: own.explicitUnit, fromFile: true } : { fromFile: 'unused' };
}

/**
 * Whether a record made by {@link inheritedFileUnit} means the unit `own` has in this file. A journal can be replayed
 * on another file, where a unit that only happens to be there, or has the symbol but another size, would change the
 * size of the value.
 */
export function isRecordedFileUnit(own: Quantity | undefined, type: Quantity['type'], { symbol, siScale }: RecordedUnit): boolean {
  if (!statesUnit(own) || (own.type === type) === (symbol === undefined)) return false;
  if (typeof symbol !== 'string') return symbol === undefined || own.explicitUnitUnresolved === true;
  return own.explicitUnit === symbol
    && (siScale === undefined || (own.explicitUnitSiScale !== undefined && sameUnitSize(own.explicitUnitSiScale, siScale)));
}

/**
 * Resolve a recorded file-unit requirement against `own` when a source is
 * connected (`hasSource = true`), or defer the check (`hasSource = false`).
 * Single source of truth shared by write, late-connect, and base-provider reads (#15109).
 */
export function resolveRecordedQuantityUnit(
  entityId: number,
  qsetName: string,
  quantName: string,
  qType: QuantityType,
  recorded: RecordedUnit,
  own: Quantity | undefined,
  hasSource: boolean,
): { fromFile: boolean; unit: string | null | undefined } {
  // Before the source is connected, a unit without a symbol cannot be checked; it is left to the file.
  const fromFile = !recorded.named && (isRecordedFileUnit(own, qType, recorded) || (recorded.symbol === null && !hasSource));
  if (recorded.symbol === null && !fromFile) {
    throw new Error(`Cannot restore the unit of quantity "${qsetName}.${quantName}" on #${entityId}: the record has no symbol for it, and this file does not state such a unit there.`);
  }
  if (!fromFile && !symbolKeepsSize(own, qType, recorded, hasSource)) {
    throw new Error(`Cannot restore the unit of quantity "${qsetName}.${quantName}" on #${entityId}: the recorded "${recorded.symbol}" is ${recorded.siScale} in SI units, and it would have another size in this file.`);
  }
  // In a file that states another unit there, or none, the recorded symbol is written like one an edit names.
  return { fromFile, unit: fromFile ? undefined : recorded.symbol ?? null };
}

/**
 * Atomically validate and settle every deferred quantity file-unit row before
 * `setQuantityExtractor` installs a new quantity source (#15109).
 * Throws before mutating any row if any pending unit is incompatible with the file.
 */
export function settlePendingQuantityUnits(
  ctx: {
    quantityMutations: Map<string, QuantityMutation>;
    quantityTargets: Map<string, readonly [string, string]>;
    deletedQsets: Set<string>;
    deletedQsetRecords?: DeletedSetRecords;
    newQsets: Map<number, Map<string, QuantitySet>>;
  },
  history: Mutation[],
  getBase: (entityId: number) => QuantitySet[],
): void {
  const pending: Array<{
    entityId: number; qsetName: string; quantName: string;
    row: QuantityMutation; recorded: RecordedUnit;
  }> = [];
  for (const [key, row] of ctx.quantityMutations) {
    if (row.operation !== 'SET' || !row.pendingUnit) continue;
    const sep = key.indexOf(':');
    const entityId = Number(key.slice(0, sep));
    const target = ctx.quantityTargets.get(key);
    const qsetName = target ? target[0] : key.slice(sep + 1, key.lastIndexOf(':'));
    const quantName = target ? target[1] : key.slice(key.lastIndexOf(':') + 1);
    pending.push({ entityId, qsetName, quantName, row, recorded: row.pendingUnit });
  }
  if (pending.length === 0) return;

  // Phase 1: validate every pending row before mutating any overlay state.
  const baseCache = new Map<number, QuantitySet[]>();
  const resolved: Array<{
    item: (typeof pending)[number];
    own: Quantity | undefined;
    fromFile: boolean;
    unit: string | undefined;
    unitRemoved: boolean;
  }> = [];
  for (const item of pending) {
    let baseQsets = baseCache.get(item.entityId);
    if (!baseQsets) {
      baseQsets = getBase(item.entityId);
      baseCache.set(item.entityId, baseQsets);
    }
    const liveBase = baseQsets.filter(set => !isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, item.entityId, set));
    const own = findQuantityInBaseSets(liveBase, item.qsetName, item.quantName);
    const qType = (item.row.quantityType ?? QuantityType.Count) as QuantityType;
    const result = resolveRecordedQuantityUnit(
      item.entityId, item.qsetName, item.quantName, qType, item.recorded, own, true,
    );
    resolved.push({
      item,
      own,
      fromFile: result.fromFile,
      unit: result.fromFile ? undefined : result.unit ?? undefined,
      unitRemoved: result.unit === null,
    });
  }

  // Single O(H) pass: index the latest live history record for each pending target (avoids O(P * H) rescans).
  const targetKey = (id: number, set: string, name: string) => `${id}\0${set}\0${name}`;
  const latestHistory = new Map<string, Mutation>();
  const remaining = new Set<string>(resolved.map(({ item }) => targetKey(item.entityId, item.qsetName, item.quantName)));
  for (let i = history.length - 1; i >= 0 && remaining.size > 0; i--) {
    const m = history[i];
    if (m.undone || !m.psetName || !m.propName) continue;
    if (m.type !== 'CREATE_QUANTITY' && m.type !== 'UPDATE_QUANTITY') continue;
    const tk = targetKey(m.entityId, m.psetName, m.propName);
    if (!remaining.has(tk)) continue;
    latestHistory.set(tk, m);
    remaining.delete(tk);
  }

  // Phase 2: all rows passed; settle overlay rows, newQsets mirrors, and live history records.
  for (const { item, own, fromFile, unit, unitRemoved } of resolved) {
    const { row, entityId, qsetName, quantName, recorded } = item;
    const qType = (row.quantityType ?? QuantityType.Count) as QuantityType;
    const prevUnit = row.unit;
    const prevRemoved = row.unitRemoved === true;
    row.unit = unit;
    row.unitRemoved = unitRemoved;
    delete row.pendingUnit;
    const rowScale = !fromFile && unit !== undefined && unit === recorded.symbol && ownUnitSize(own, qType, unit) === undefined
      ? recorded.siScale : undefined;
    if (rowScale !== undefined) row.unitSiScale = rowScale;
    else delete row.unitSiScale;

    const authored = findNamedMember(ctx.newQsets.get(entityId)?.get(qsetName)?.quantities, quantName);
    if (authored) authored.unit = unit;

    const m = latestHistory.get(targetKey(entityId, qsetName, quantName));
    if (m && m.newValue === row.value && m.quantityType === row.quantityType
      && (m.unitRemoved === true) === prevRemoved
      && (m.unit === prevUnit || (prevUnit === undefined && m.unitFromFile === true))) {
      const inherited = inheritedFileUnit(own, qType, unit, unitRemoved);
      const nextUnit = unit ?? inherited?.symbol;
      const nextSiScale = ownUnitSize(own, qType, nextUnit)
        ?? (nextUnit !== undefined && nextUnit === recorded.symbol ? recorded.siScale : undefined);
      const updated: Mutation = { ...m, unit: nextUnit, unitRemoved };
      if (inherited) updated.unitFromFile = inherited.fromFile;
      else if (fromFile) updated.unitFromFile = recorded.symbol === undefined ? 'unused' : true;
      else delete updated.unitFromFile;
      if (nextSiScale !== undefined) updated.unitSiScale = nextSiScale;
      else delete updated.unitSiScale;
      replaceHistoryRow(history, updated);
    }
  }
}
