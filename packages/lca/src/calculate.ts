/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Impact calculation: one quantity in the factor's declared unit times one
 * published factor. Nothing is estimated. A row whose quantity cannot be
 * expressed in the declared unit is reported, never counted as zero.
 */

import { INDICATOR_KEYS, type DeclaredUnit, type Factors, type IndicatorKey, type LcaDataset, type LcaMaterial } from './dataset.js';

/** One material share of one element, in SI units (m3, m2, m, kg, pcs). */
export interface MaterialQuantity {
  elementId: number;
  ifcType?: string;
  /** Material name as authored. `null` when the share has no named material. */
  materialName: string | null;
  quantities: Partial<Record<DeclaredUnit, number>>;
  /**
   * Set when the source could not quantify this share: membership unresolved,
   * a store that cannot read associations, or no element volume.
   */
  unquantified?: UnquantifiedReason;
}

export type UnquantifiedReason = 'unresolved' | 'incomplete' | 'no-quantity';

/** Material name -> chosen dataset code, after matching and overrides. */
export interface Assignment {
  code: string;
  /** Scales the quantity for a what-if (e.g. 1.2 for a thicker timber section). */
  quantityFactor?: number;
}

export type RowIssue =
  | UnquantifiedReason
  | 'unassigned'
  | 'unknown-code'
  /** The element has no quantity convertible to the declared unit. */
  | 'unit-mismatch'
  /** Conversion needs a single mass from a published range; pass `massRange`. */
  | 'mass-range';

export interface LcaRow {
  elementId: number;
  materialName: string | null;
  code: string | null;
  quantity: { value: number; unit: DeclaredUnit } | null;
  impacts: Record<IndicatorKey, Factors> | null;
  issue?: RowIssue;
}

export interface MaterialTotal {
  materialName: string | null;
  code: string | null;
  elementIds: number[];
  quantity: { value: number; unit: DeclaredUnit } | null;
  impacts: Record<IndicatorKey, Factors>;
  /** Rows of this material that could not be calculated. */
  issueCount: number;
}

export interface LcaResult {
  datasetVersion: string;
  rows: LcaRow[];
  byMaterial: MaterialTotal[];
  /** Sum over calculated rows only. `incompleteRows > 0` means the total is a lower bound. */
  totals: Record<IndicatorKey, Factors>;
  incompleteRows: number;
}

export interface CalculateOptions {
  /** How to pick one mass from a published range. Without it, range conversions are reported. */
  massRange?: 'min' | 'mean' | 'max';
}

const MASS_BASIS: Partial<Record<DeclaredUnit, 'kg/m3' | 'kg/m2' | 'kg/m'>> = { m3: 'kg/m3', m2: 'kg/m2', m: 'kg/m' };

function massValue(material: LcaMaterial, options: CalculateOptions): number | 'range' | null {
  const mp = material.massPer;
  if (!mp) return null;
  if ('value' in mp) return mp.value;
  switch (options.massRange) {
    case 'min': return mp.min;
    case 'max': return mp.max;
    case 'mean': return (mp.min + mp.max) / 2;
    default: return 'range';
  }
}

/** Express a share's quantities in the material's declared unit. */
export function toDeclaredUnit(
  quantities: MaterialQuantity['quantities'],
  material: LcaMaterial,
  options: CalculateOptions = {},
): number | 'unit-mismatch' | 'mass-range' {
  const direct = quantities[material.unit];
  if (direct !== undefined) return direct;
  const basis = material.massPer?.unit;
  if (!basis) return 'unit-mismatch';
  const geometric = (Object.keys(MASS_BASIS) as DeclaredUnit[]).find((u) => MASS_BASIS[u] === basis);
  if (!geometric) return 'unit-mismatch';
  if (material.unit === 'kg' && quantities[geometric] !== undefined) {
    const mass = massValue(material, options);
    if (mass === 'range') return 'mass-range';
    return mass === null ? 'unit-mismatch' : quantities[geometric] * mass;
  }
  if (material.unit === geometric && quantities.kg !== undefined) {
    const mass = massValue(material, options);
    if (mass === 'range') return 'mass-range';
    return mass === null ? 'unit-mismatch' : quantities.kg / mass;
  }
  return 'unit-mismatch';
}

function zeroImpacts(): Record<IndicatorKey, Factors> {
  const out = {} as Record<IndicatorKey, Factors>;
  for (const key of INDICATOR_KEYS) out[key] = { total: 0, production: 0, disposal: 0 };
  return out;
}

function addInto(target: Record<IndicatorKey, Factors>, add: Record<IndicatorKey, Factors>): void {
  for (const key of INDICATOR_KEYS) {
    target[key].total += add[key].total;
    target[key].production += add[key].production;
    target[key].disposal += add[key].disposal;
  }
}

function scaled(material: LcaMaterial, quantity: number): Record<IndicatorKey, Factors> {
  const out = {} as Record<IndicatorKey, Factors>;
  for (const key of INDICATOR_KEYS) {
    const f = material.impacts[key];
    out[key] = { total: f.total * quantity, production: f.production * quantity, disposal: f.disposal * quantity };
  }
  return out;
}

function row(
  share: MaterialQuantity,
  assignment: Assignment | undefined,
  byCode: ReadonlyMap<string, LcaMaterial>,
  options: CalculateOptions,
): LcaRow {
  const base = { elementId: share.elementId, materialName: share.materialName, code: assignment?.code ?? null, quantity: null, impacts: null };
  if (share.unquantified) return { ...base, issue: share.unquantified };
  if (!assignment) return { ...base, issue: 'unassigned' };
  const material = byCode.get(assignment.code);
  if (!material) return { ...base, issue: 'unknown-code' };
  const converted = toDeclaredUnit(share.quantities, material, options);
  if (typeof converted !== 'number') return { ...base, issue: converted };
  const value = converted * (assignment.quantityFactor ?? 1);
  return { ...base, quantity: { value, unit: material.unit }, impacts: scaled(material, value) };
}

/**
 * Calculate impacts for every share. `assignments` is keyed by material name
 * (see {@link materialKey}); shares with no entry are reported as `unassigned`.
 */
export function calculate(
  shares: readonly MaterialQuantity[],
  dataset: LcaDataset,
  assignments: ReadonlyMap<string, Assignment>,
  options: CalculateOptions = {},
): LcaResult {
  const byCode = new Map(dataset.materials.map((m) => [m.code, m]));
  const rows = shares.map((s) => row(s, assignments.get(materialKey(s.materialName)), byCode, options));
  const totals = zeroImpacts();
  const groups = new Map<string, MaterialTotal>();
  const groupElements = new Map<string, Set<number>>();
  let incompleteRows = 0;
  for (const r of rows) {
    const key = materialKey(r.materialName);
    let group = groups.get(key);
    if (!group) {
      group = { materialName: r.materialName, code: r.code, elementIds: [], quantity: null, impacts: zeroImpacts(), issueCount: 0 };
      groups.set(key, group);
      groupElements.set(key, new Set());
    }
    const seen = groupElements.get(key)!;
    if (!seen.has(r.elementId)) {
      seen.add(r.elementId);
      group.elementIds.push(r.elementId);
    }
    if (!r.impacts || !r.quantity) {
      group.issueCount += 1;
      incompleteRows += 1;
      continue;
    }
    addInto(group.impacts, r.impacts);
    addInto(totals, r.impacts);
    group.quantity = { value: (group.quantity?.value ?? 0) + r.quantity.value, unit: r.quantity.unit };
  }
  const byMaterial = [...groups.values()].sort((a, b) => b.impacts.gwp.total - a.impacts.gwp.total);
  return { datasetVersion: dataset.version, rows, byMaterial, totals, incompleteRows };
}

/** The key assignments and overrides use for a material name. */
export function materialKey(name: string | null): string {
  return name === null ? '' : name.trim();
}
