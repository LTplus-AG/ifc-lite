/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Impact calculation: one quantity in the factor's declared unit times one
 * published factor. Nothing is estimated. A row whose quantity cannot be
 * expressed in the declared unit is reported, never counted as zero.
 *
 * One assessment uses one dataset source and system; missing indicators stay
 * unavailable (never 0) and EN 15804 module D is kept strictly separate from
 * totals (A1-A3 + C3 + C4).
 */

import {
  datasetCapabilities,
  GEOMETRIC_UNIT,
  INDICATOR_KEYS,
  UNAVAILABLE_FACTORS,
  type BiogenicCarbonUnit,
  type DeclaredUnit,
  type Factors,
  type IndicatorKey,
  type LcaDataset,
  type LcaMaterial,
  type LifecycleSystem,
  type ModuleKey,
  type SourceCapabilities,
} from './dataset.js';
import {
  addInto,
  addModulesInto,
  emptyModAcc,
  finalizeBiogenic,
  finalizeModules,
  finiteAfter,
  finiteModulesAfter,
  zeroSums,
  type BiogenicCarbonTotal,
  type ModuleAccumulator,
  type ModuleTotal,
  type Sums,
} from './calculate-modules.js';

export type { BiogenicCarbonTotal, ModuleTotal } from './calculate-modules.js';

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
  | 'unit-mismatch'
  | 'mass-range'
  | 'invalid-quantity'
  | 'overflow';

export interface LcaRow {
  elementId: number;
  materialName: string | null;
  code: string | null;
  quantity: { value: number; unit: DeclaredUnit } | null;
  impacts: Record<IndicatorKey, Factors> | null;
  /** Declared EN 15804 module GWP values in kg CO2-eq (D is separate from `impacts.gwp.total`). */
  modules?: Partial<Record<ModuleKey, number>> | null;
  /** Stored/biogenic carbon in the dataset's unit, null when undeclared on the entry. */
  biogenicCarbon?: { value: number; unit: BiogenicCarbonUnit } | null;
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
  modules?: Partial<Record<ModuleKey, ModuleTotal>>;
  biogenicCarbon?: BiogenicCarbonTotal | null;
  issueCount: number;
}

export interface LcaResult {
  datasetVersion: string;
  /** Source id of the assessed dataset (e.g. `kbob`, `oekobaudat`, `openepd`). Always populated by {@link calculate}. */
  source?: string;
  /** Assessment system of this result (`kbob` or `en15804`). Always populated by {@link calculate}. */
  system?: LifecycleSystem;
  /** Indicators published by the assessed dataset. Always populated by {@link calculate}. */
  availableIndicators?: readonly IndicatorKey[];
  /** EN 15804 modules published by the assessed dataset (empty for KBOB). Always populated by {@link calculate}. */
  availableModules?: readonly ModuleKey[];
  rows: LcaRow[];
  byMaterial: MaterialTotal[];
  /** Sum over calculated rows only. `incompleteRows > 0` means the totals are partial, not a bound: factors can be negative. */
  totals: Record<IndicatorKey, Factors>;
  /** Only the indicators this dataset declares; unavailable indicators are absent (`undefined`), never 0. Always populated by {@link calculate}. */
  indicatorTotals?: Partial<Record<IndicatorKey, Factors>>;
  /** Summed EN 15804 modules over calculated rows (`D` is strictly separate and never added to `totals.gwp.total`). */
  moduleTotals?: Partial<Record<ModuleKey, ModuleTotal>>;
  /** Summed stored/biogenic carbon in the source's own unit, separate from GWP (null when undeclared). */
  biogenicCarbon?: BiogenicCarbonTotal | null;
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

export interface AssessmentComparisonEntry {
  readonly source: string;
  readonly system: LifecycleSystem;
  readonly datasetVersion: string;
  readonly result: LcaResult;
}

/** Side-by-side comparison of assessments from one or more sources. Never mixes or converts totals across systems. */
export interface AssessmentComparison {
  readonly assessments: readonly AssessmentComparisonEntry[];
  readonly mixedTotals: false;
}

/** Compare multiple assessments while keeping each source's system, version and totals strictly separate. */
export function compareAssessments(results: readonly LcaResult[]): AssessmentComparison {
  return {
    assessments: results.map((result) => ({
      source: result.source ?? 'kbob',
      system: result.system ?? 'kbob',
      datasetVersion: result.datasetVersion,
      result,
    })),
    mixedTotals: false,
  };
}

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
  if (material.massPer) {
    const geometric = GEOMETRIC_UNIT[material.massPer.unit];
    const forward = material.unit === 'kg' ? quantities[geometric] : undefined;
    const backward = material.unit === geometric ? quantities.kg : undefined;
    if (forward !== undefined || backward !== undefined) {
      const mass = massValue(material, options);
      if (mass === null) return 'unit-mismatch';
      const source = forward ?? backward ?? 0;
      if (source === 0 || !nonNegative(source)) return source;
      if (mass === 'range') return 'mass-range';
      const value = forward !== undefined ? source * mass : source / mass;
      return Number.isFinite(value) ? value : 'overflow';
    }
  }
  if (material.unit === 'm2' && quantities.m3 !== undefined && material.referenceThicknessM !== undefined && material.referenceThicknessM > 0) {
    const source = quantities.m3;
    if (source === 0 || !nonNegative(source)) return source;
    const value = source / material.referenceThicknessM;
    return Number.isFinite(value) ? value : 'overflow';
  }
  return 'unit-mismatch';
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
  if (converted === 'mass-range' && !nonNegative(factor)) return 'invalid-quantity';
  if (converted === 'mass-range' && factor === 0) return { value: 0, material };
  if (typeof converted !== 'number') return converted;
  if (!nonNegative(converted) || !nonNegative(factor)) return 'invalid-quantity';
  const value = converted * factor;
  return Number.isFinite(value) ? { value, material } : 'overflow';
}

function row(
  share: MaterialQuantity,
  assignment: Assignment | undefined,
  byCode: ReadonlyMap<string, LcaMaterial>,
  options: CalculateOptions,
  caps: SourceCapabilities,
): LcaRow {
  const out: LcaRow = { elementId: share.elementId, materialName: share.materialName, code: assignment?.code ?? null, quantity: null, impacts: null };
  if (share.fractionSource) out.fractionSource = share.fractionSource;
  const resolved = resolve(share, assignment, byCode, options);
  if (typeof resolved === 'string') {
    out.issue = resolved;
    return out;
  }
  const { value, material } = resolved;
  const available = new Set(caps.indicators);
  const impacts = {} as Record<IndicatorKey, Factors>;
  for (const key of INDICATOR_KEYS) {
    if (!available.has(key)) {
      impacts[key] = UNAVAILABLE_FACTORS;
    } else {
      const f = material.impacts[key];
      impacts[key] = caps.system === 'kbob'
        ? { total: f.total * value, production: f.production * value, disposal: f.disposal * value }
        : { total: f.total * value, production: Number.NaN, disposal: Number.NaN };
    }
  }
  let rowMods: Partial<Record<ModuleKey, number>> | undefined;
  if (caps.system === 'en15804' && material.modules) {
    rowMods = {};
    for (const key of caps.modules) {
      const mod = material.modules[key];
      if (mod !== undefined) rowMods[key] = mod.gwp * value;
    }
  }
  const bioDeclared = material.biogenicCarbonDeclared !== false && Number.isFinite(material.biogenicCarbon);
  const bioValue = bioDeclared ? material.biogenicCarbon * value : null;
  if (!finiteAfter(null, impacts, caps) || !finiteModulesAfter(null, rowMods, bioValue)) {
    out.issue = 'overflow';
    return out;
  }
  out.quantity = { value, unit: material.unit };
  out.impacts = impacts;
  if (rowMods) out.modules = rowMods;
  out.biogenicCarbon = bioValue !== null ? { value: bioValue, unit: caps.biogenicCarbonUnit } : null;
  return out;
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
  const caps = datasetCapabilities(dataset);
  const byCode = new Map(dataset.materials.map((m) => [m.code, m]));
  const rows: LcaRow[] = [];
  const totals = zeroSums(caps);
  const totalMods = emptyModAcc();
  const groups = new Map<string, { total: MaterialTotal; sums: Sums; mods: ModuleAccumulator; seen: Set<number> }>();
  let incompleteRows = 0;
  for (const share of shares) {
    const key = materialKey(share.materialName);
    const r = row(share, assignments.get(key), byCode, options, caps);
    rows.push(r);
    let group = groups.get(key);
    if (!group) {
      const sums = zeroSums(caps);
      group = {
        total: { materialName: key || null, code: r.code, elementIds: [], quantity: null, impacts: sums, issueCount: 0 },
        sums,
        mods: emptyModAcc(),
        seen: new Set(),
      };
      groups.set(key, group);
    }
    if (!group.seen.has(r.elementId)) {
      group.seen.add(r.elementId);
      group.total.elementIds.push(r.elementId);
    }
    if (r.impacts && r.quantity) {
      const quantity = (group.total.quantity?.value ?? 0) + r.quantity.value;
      const bioVal = r.biogenicCarbon?.value ?? null;
      if (
        finiteAfter(totals, r.impacts, caps) &&
        finiteAfter(group.sums, r.impacts, caps) &&
        finiteModulesAfter(totalMods, r.modules, bioVal) &&
        finiteModulesAfter(group.mods, r.modules, bioVal) &&
        Number.isFinite(quantity)
      ) {
        addInto(totals, r.impacts, caps);
        addInto(group.sums, r.impacts, caps);
        addModulesInto(totalMods, r.modules, bioVal);
        addModulesInto(group.mods, r.modules, bioVal);
        if (group.total.quantity) group.total.quantity.value = quantity;
        else group.total.quantity = { ...r.quantity };
        continue;
      }
      r.issue = 'overflow';
      r.quantity = null;
      r.impacts = null;
      r.modules = null;
      r.biogenicCarbon = null;
    }
    group.total.issueCount += 1;
    incompleteRows += 1;
  }
  const sortIndicator = caps.indicators[0] ?? 'gwp';
  const byMaterial = [...groups.values()].map((g) => {
    const modules = finalizeModules(g.mods, caps);
    const biogenicCarbon = finalizeBiogenic(g.mods, caps);
    if (modules) g.total.modules = modules;
    g.total.biogenicCarbon = biogenicCarbon;
    return g.total;
  }).sort((a, b) => {
    const av = Number.isFinite(a.impacts[sortIndicator].total) ? a.impacts[sortIndicator].total : -Infinity;
    const bv = Number.isFinite(b.impacts[sortIndicator].total) ? b.impacts[sortIndicator].total : -Infinity;
    return bv - av;
  });
  const indicatorTotals: Partial<Record<IndicatorKey, Factors>> = {};
  for (const key of caps.indicators) indicatorTotals[key] = totals[key];
  const moduleTotals = finalizeModules(totalMods, caps);
  const biogenicCarbon = finalizeBiogenic(totalMods, caps);
  return {
    datasetVersion: dataset.version,
    source: dataset.source,
    system: caps.system,
    availableIndicators: caps.indicators,
    availableModules: caps.modules,
    rows,
    byMaterial,
    totals,
    indicatorTotals,
    ...(moduleTotals && { moduleTotals }),
    biogenicCarbon,
    incompleteRows,
  };
}

/** The key assignments and overrides use for a material name. */
export function materialKey(name: string | null): string {
  return name?.trim() ?? '';
}
