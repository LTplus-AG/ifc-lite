/* SPDX-License-Identifier: MPL-2.0 */
import { QuantityType, type Quantity, type QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView, QuantityMutation } from '@ifc-lite/mutations';
import type { QuantityUnitEdit } from '@ifc-lite/parser';
import { copySetIdentity, setRecordId } from './step-overlay-property-base.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function isMissingMeasurement(source: object): boolean {
  return Reflect.get(source, MISSING_MEASUREMENT_SYMBOL) === true;
}

function copyMissingMeasurement<T extends object>(source: object, target: T): T {
  if (isMissingMeasurement(source)) {
    Object.defineProperty(target, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
  }
  return target;
}

export type QuantityRefusal = (entityId: number, setName: string, quantityName: string, warning: string) => void;

function negative(value: number, type: QuantityType | undefined): boolean {
  return Number.isFinite(value) && value < 0 && type !== QuantityType.Number;
}

function forbidden(q: Quantity): boolean {
  return negative(q.value, q.type);
}

/**
 * The edit, unless it was refused: then the final `row` of its set does not
 * have its value and kind, and the edit's unit does not apply either.
 */
export function acceptedQuantityEdit<T extends QuantityUnitEdit>(edit: T | undefined, row: Quantity | undefined): T | undefined {
  // The parser's reader names only the unit fields of the view's row.
  const made: (QuantityUnitEdit & Partial<QuantityMutation>) | undefined = edit;
  if (made?.operation !== 'SET' || made.value === undefined) return edit;
  const type = made.quantityType ?? row?.type;
  const refused = negative(made.value, type) && (row === undefined || row.value !== made.value || row.type !== type);
  return refused ? undefined : edit;
}

/** A row made under the new name of a set does not repeat the unit of the file. */
function sameUnit(row: Quantity, old: Quantity, unitRemoved: boolean): boolean {
  const unit = old.unit ?? old.explicitUnit;
  return row.unit === undefined
    ? !(unitRemoved && (unit !== undefined || old.explicitUnitUnresolved === true))
    : row.unit === unit;
}

function indexSourceRecords(
  source: readonly QuantitySet[], recordIdOf: (quantity: Quantity) => number | undefined,
): Map<number, Quantity> {
  const byRecordId = new Map<number, Quantity>();
  for (const set of source) {
    for (const q of set.quantities) {
      const id = recordIdOf(q);
      if (id !== undefined && !byRecordId.has(id)) byRecordId.set(id, q);
    }
  }
  return byRecordId;
}

function matchByRecordId(
  set: QuantitySet, original: QuantitySet | undefined, byRecordId: ReadonlyMap<number, Quantity>,
  recordIdOf: (quantity: Quantity) => number | undefined,
): { matched: Map<Quantity, Quantity>; claimed: Set<Quantity> } {
  const originalById = new Map<number, Quantity[]>();
  for (const q of original?.quantities ?? []) {
    const id = recordIdOf(q);
    if (id === undefined) continue;
    const rows = originalById.get(id);
    if (rows) rows.push(q);
    else originalById.set(id, [q]);
  }
  const matched = new Map<Quantity, Quantity>();
  const claimed = new Set<Quantity>();
  for (const q of set.quantities) {
    const id = recordIdOf(q);
    if (id === undefined) continue;
    const match = originalById.get(id)?.shift() ?? byRecordId.get(id);
    if (match) {
      matched.set(q, match);
      claimed.add(match);
    }
  }
  return { matched, claimed };
}

/**
 * #14820. Check the final projection before detaching a source set. A negative
 * in the file is not an edit. A refused replacement keeps the original member
 * (including its class), while a refused addition has no member to restore.
 * Never mutate a projected set: a newly authored one belongs to the view.
 */
export function writableQuantitySets(
  view: MutablePropertyView | null, entityId: number, sets: QuantitySet[], sourceOf: () => QuantitySet[],
  report: QuantityRefusal | undefined, format: 'STEP' | 'IFCX',
  recordIdOf?: (quantity: Quantity) => number | undefined,
  carried?: Map<QuantitySet, Map<string, Readonly<QuantityMutation> | undefined>>,
): QuantitySet[] {
  if (!sets.some(set => set.quantities.some(forbidden))) return sets;
  const source = sourceOf();
  const bySetId = new Map<number, QuantitySet>();
  const byGuid = new Map<string, QuantitySet>();
  const byName = new Map<string, QuantitySet[]>();
  for (const set of source) {
    const id = setRecordId(set);
    if (id !== undefined && !bySetId.has(id)) bySetId.set(id, set);
    if (set.globalId && !byGuid.has(set.globalId)) byGuid.set(set.globalId, set);
    const group = byName.get(set.name) ?? [];
    group.push(set);
    byName.set(set.name, group);
  }
  const byRecordId = recordIdOf ? indexSourceRecords(source, recordIdOf) : undefined;

  const rejected = new Set<string>();
  const changed = new Set<string>();
  const positions = new Map<string, number>();
  const result: QuantitySet[] = [];
  for (const set of sets) {
    const index = positions.get(set.name) ?? 0;
    positions.set(set.name, index + 1);
    const setId = setRecordId(set);
    const masked = view?.isQuantitySetDeleted?.(entityId, set.name, setId);
    const original = masked ? undefined
      : (setId !== undefined ? bySetId.get(setId) : undefined)
        ?? (set.globalId ? byGuid.get(set.globalId) : byName.get(set.name)?.[index]);
    const byId = !masked && recordIdOf && byRecordId ? matchByRecordId(set, original, byRecordId, recordIdOf) : undefined;
    // Two members can have one name. Each row takes the next unclaimed one of its name.
    const before = new Map<string, Quantity[]>();
    for (const q of original?.quantities ?? []) {
      if (byId?.claimed.has(q)) continue;
      const rows = before.get(q.name);
      if (rows) rows.push(q);
      else before.set(q.name, [q]);
    }
    const carriedSet = carried?.get(set);
    const editOf = (name: string) => carriedSet?.has(name) ? carriedSet.get(name)
      : view?.getQuantityMutation?.(entityId, set.name, name, { includeReplaced: true })
        ?? (original ? view?.getQuantityMutation?.(entityId, original.name, name, { includeReplaced: true }) : undefined);
    const quantities: Quantity[] = [];
    let same = original !== undefined;
    for (const q of set.quantities) {
      const old = byId?.matched.get(q) ?? before.get(q.name)?.shift();
      const repeated = old !== undefined
        && old.type === q.type
        && old.value === q.value
        && isMissingMeasurement(old) === isMissingMeasurement(q);
      // The STEP writer can also get a member whose record the session renamed: a negative of the file, not an edit.
      const untouched = format === 'STEP' && view?.getQuantityMutation !== undefined && editOf(q.name) === undefined;
      if (repeated || untouched || !forbidden(q)) {
        same &&= repeated && old.name === q.name && sameUnit(q, old, editOf(q.name)?.unitRemoved === true);
        quantities.push(q);
        continue;
      }
      const kind = QuantityType[q.type] ?? 'Count';
      report?.(entityId, set.name, q.name, `Element #${entityId}, set '${set.name}': Quantity '${q.name}': ${q.value} is negative, and IfcQuantity${kind} must be at least 0`);
      rejected.add(set.name);
      if (old) quantities.push(old.name === q.name ? old : copyMissingMeasurement(old, { ...old, name: q.name }));
    }
    // The rows left over are members the session deleted.
    if (!same || [...before.values()].some(rows => rows.length > 0)) changed.add(set.name);
    const next = quantities.length === set.quantities.length && quantities.every((q, i) => q === set.quantities[i])
      ? set : copySetIdentity(set, { ...set, quantities });
    if (next !== set && carriedSet) carried!.set(next, carriedSet);
    if (quantities.length || original) result.push(next);
  }
  if (format === 'IFCX') return result;
  // All instances of a name are detached together. Only leave the source
  // records in place if none of those instances needs a replacement.
  return result.filter(set => !rejected.has(set.name) || changed.has(set.name));
}
