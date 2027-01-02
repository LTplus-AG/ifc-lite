/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Impact calculation: one quantity in the factor's declared unit times one
 * published factor. Nothing is estimated. A row whose quantity cannot be
 * expressed in the declared unit is reported, never counted as zero.
 */

import { GEOMETRIC_UNIT, INDICATOR_KEYS, type DeclaredUnit, type Factors, type IndicatorKey, type LcaDataset, type LcaMaterial } from './dataset.js';

/** One material share of one element, in SI units (m3, m2, m, kg, pcs). */
export interface MaterialQuantity {
  elementId: number;
  ifcType?: string;
  /** Material name as authored. `null` when the share has no named material. */
  materialName: string | null;
  quantities: Partial<Record<DeclaredUnit, number>>;
  /** Origin of the volume fraction. Equal shares are assumed when proportions are missing. */
  fractionSource?: 'thickness' | 'fraction' | 'width-quantity' | 'equal' | 'single';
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
  /**
   * The matched code a what-if swapped out (set by `applyOverrides`). A
   * supplied `kg` is that material's mass, so it is ignored: the mass comes
   * from geometry and the new material's mass basis, or the row reports
   * `unit-mismatch`.
   */
  replaces?: string;
}

export type RowIssue =
  | UnquantifiedReason
  | 'unassigned'
  | 'unknown-code'
  /** The element has no quantity convertible to the declared unit. */
  | 'unit-mismatch'
  /** Conversion needs a single mass from a published range; pass `massRange`. */
  | 'mass-range'
  /** A negative or non-finite quantity or quantity factor. */
  | 'invalid-quantity'
  /**
   * The row's impacts, or the running totals or its material's summed
   * quantity with it added, exceed the number range. Which row trips a
   * running sum depends on share order.
   */
  | 'overflow';

export interface LcaRow {
  elementId: number;
  materialName: string | null;
  code: string | null;
  quantity: { value: number; unit: DeclaredUnit } | null;
  impacts: Record<IndicatorKey, Factors> | null;
  issue?: RowIssue;
  fractionSource?: MaterialQuantity['fractionSource'];
}

export interface MaterialTotal {
  /** The trimmed material key, null for unnamed shares. Join rows on `materialKey(row.materialName)`. */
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
  /** Sum over calculated rows only. `incompleteRows > 0` means the totals are partial, not a bound: factors can be negative. */
  totals: Record<IndicatorKey, Factors>;
  incompleteRows: number;
}

export interface CalculateOptions {
  /**
   * Which mass to take from a published range. It picks a mass, not an impact
   * bound: `min` lowers kg from m3 but raises m3 from kg. Without it, range
   * conversions are reported.
   */
  massRange?: 'min' | 'mean' | 'max';
}

type Impacts = Record<IndicatorKey, Factors>;

function massValue(material: LcaMaterial, options: CalculateOptions): number | 'range' | null {
  const mp = material.massPer;
  if (!mp) return null;
  if ('value' in mp) return mp.value;
  switch (options.massRange) {
    case 'min': return mp.min;
    case 'max': return mp.max;
    case 'mean': return mp.min + (mp.max - mp.min) / 2;
    default: return 'range';
  }
}

/** Express a share's quantities in the material's declared unit. */
export function toDeclaredUnit(
  quantities: MaterialQuantity['quantities'],
  material: LcaMaterial,
  options: CalculateOptions = {},
): number | 'unit-mismatch' | 'mass-range' | 'overflow' {
  const direct = quantities[material.unit];
  if (direct !== undefined) return direct;
  if (!material.massPer) return 'unit-mismatch';
  const geometric = GEOMETRIC_UNIT[material.massPer.unit];
  // kg from a geometric quantity multiplies by the mass basis; the reverse divides.
  const forward = material.unit === 'kg' ? quantities[geometric] : undefined;
  const backward = material.unit === geometric ? quantities.kg : undefined;
  if (forward === undefined && backward === undefined) return 'unit-mismatch';
  const mass = massValue(material, options);
  if (mass === null) return 'unit-mismatch';
  const source = forward ?? backward ?? 0;
  // Zero is zero for every density in a range; an invalid quantity is the caller's to report.
  if (source === 0 || !nonNegative(source)) return source;
  if (mass === 'range') return 'mass-range';
  const value = forward !== undefined ? source * mass : source / mass;
  // A valid quantity that converts to a non-finite one overflowed.
  return Number.isFinite(value) ? value : 'overflow';
}

export const nonNegative = (n: number): boolean => Number.isFinite(n) && n >= 0;

/** A swapped-in material keeps the share's geometry but not the old material's mass. */
function quantitiesFor(share: MaterialQuantity, assignment: Assignment): MaterialQuantity['quantities'] {
  const swapped = assignment.replaces !== undefined && assignment.replaces !== assignment.code;
  if (!swapped || share.quantities.kg === undefined) return share.quantities;
  const geometryOnly = { ...share.quantities };
  delete geometryOnly.kg;
  return geometryOnly;
}

function mapImpacts(fn: (key: IndicatorKey) => Factors): Impacts {
  const out = {} as Impacts;
  for (const key of INDICATOR_KEYS) out[key] = fn(key);
  return out;
}

const PHASES = ['total', 'production', 'disposal'] as const;

/** Running sums: written in place, so a large model allocates nothing per share. */
type Sums = Record<IndicatorKey, Record<(typeof PHASES)[number], number>>;

/** Whether every sum stays finite: finite inputs can still overflow. */
function finiteAfter(sums: Sums | null, add: Impacts): boolean {
  return INDICATOR_KEYS.every((k) => PHASES.every((p) => Number.isFinite((sums?.[k][p] ?? 0) + add[k][p])));
}

function addInto(sums: Sums, add: Impacts): void {
  for (const k of INDICATOR_KEYS) for (const p of PHASES) sums[k][p] += add[k][p];
}

/** The share's quantity in its factor's declared unit, or why there is none. */
function resolve(
  share: MaterialQuantity,
  assignment: Assignment | undefined,
  byCode: ReadonlyMap<string, LcaMaterial>,
  options: CalculateOptions,
): RowIssue | { value: number; material: LcaMaterial } {
  if (share.unquantified) return share.unquantified;
  if (!assignment) return 'unassigned';
  const material = byCode.get(assignment.code);
  if (!material) return 'unknown-code';
  const converted = toDeclaredUnit(quantitiesFor(share, assignment), material, options);
  const factor = assignment.quantityFactor ?? 1;
  // A range is reported only for a valid quantity: an invalid factor is still the issue, and 0 times any density is 0.
  if (converted === 'mass-range' && !nonNegative(factor)) return 'invalid-quantity';
  if (converted === 'mass-range' && factor === 0) return { value: 0, material };
  if (typeof converted !== 'number') return converted;
  // Check both inputs, not only the product: -1 * 0 and 0 * -1 are -0, which passes `>= 0`.
  if (!nonNegative(converted) || !nonNegative(factor)) return 'invalid-quantity';
  const value = converted * factor;
  // Both inputs are valid, so a non-finite product is an overflow.
  return Number.isFinite(value) ? { value, material } : 'overflow';
}

function row(
  share: MaterialQuantity,
  assignment: Assignment | undefined,
  byCode: ReadonlyMap<string, LcaMaterial>,
  options: CalculateOptions,
): LcaRow {
  const out: LcaRow = { elementId: share.elementId, materialName: share.materialName, code: assignment?.code ?? null, quantity: null, impacts: null };
  if (share.fractionSource) out.fractionSource = share.fractionSource;
  const resolved = resolve(share, assignment, byCode, options);
  if (typeof resolved === 'string') {
    out.issue = resolved;
    return out;
  }
  const { value, material } = resolved;
  const impacts = mapImpacts((key) => {
    const f = material.impacts[key];
    return { total: f.total * value, production: f.production * value, disposal: f.disposal * value };
  });
  // Two large finite inputs can still overflow to Infinity.
  if (!finiteAfter(null, impacts)) {
    out.issue = 'overflow';
    return out;
  }
  out.quantity = { value, unit: material.unit };
  out.impacts = impacts;
  return out;
}

const zero = (): Sums => mapImpacts(() => ({ total: 0, production: 0, disposal: 0 }));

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
  const rows: LcaRow[] = [];
  const totals = zero();
  const groups = new Map<string, { total: MaterialTotal; sums: Sums; seen: Set<number> }>();
  let incompleteRows = 0;
  for (const share of shares) {
    const key = materialKey(share.materialName);
    const r = row(share, assignments.get(key), byCode, options);
    rows.push(r);
    let group = groups.get(key);
    if (!group) {
      const sums = zero();
      group = { total: { materialName: key || null, code: r.code, elementIds: [], quantity: null, impacts: sums, issueCount: 0 }, sums, seen: new Set() };
      groups.set(key, group);
    }
    if (!group.seen.has(r.elementId)) {
      group.seen.add(r.elementId);
      group.total.elementIds.push(r.elementId);
    }
    if (r.impacts && r.quantity) {
      const quantity = (group.total.quantity?.value ?? 0) + r.quantity.value;
      if (finiteAfter(totals, r.impacts) && finiteAfter(group.sums, r.impacts) && Number.isFinite(quantity)) {
        addInto(totals, r.impacts);
        addInto(group.sums, r.impacts);
        if (group.total.quantity) group.total.quantity.value = quantity;
        else group.total.quantity = { ...r.quantity };
        continue;
      }
      // The running sums would overflow: report the row rather than total Infinity.
      r.issue = 'overflow';
      r.quantity = null;
      r.impacts = null;
    }
    group.total.issueCount += 1;
    incompleteRows += 1;
  }
  const byMaterial = [...groups.values()].map((g) => g.total).sort((a, b) => b.impacts.gwp.total - a.impacts.gwp.total);
  return { datasetVersion: dataset.version, rows, byMaterial, totals, incompleteRows };
}

/** The key assignments and overrides use for a material name. */
export function materialKey(name: string | null): string {
  return name?.trim() ?? '';
}
