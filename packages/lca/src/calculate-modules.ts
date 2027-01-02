/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Accumulators for EN 15804 module totals, biogenic carbon, and phase sums. */

import {
  INDICATOR_KEYS,
  MODULE_KEYS,
  type BiogenicCarbonUnit,
  type Factors,
  type IndicatorKey,
  type ModuleKey,
  type SourceCapabilities,
} from './dataset.js';

/** Summed EN 15804 module GWP in kg CO2-eq over rows that declared the module. */
export interface ModuleTotal {
  total: number;
  declaredRows: number;
  missingRows: number;
}

/** Summed biogenic/stored carbon in the source's own unit (never converted or netted into GWP). */
export interface BiogenicCarbonTotal {
  total: number;
  unit: BiogenicCarbonUnit;
  declaredRows: number;
  missingRows: number;
}

const KBOB_PHASES = ['total', 'production', 'disposal'] as const;
const EN_PHASES = ['total'] as const;
type MutableFactors = { total: number; production: number; disposal: number };
export type Sums = Record<IndicatorKey, MutableFactors>;

export function zeroSums(caps: SourceCapabilities): Sums {
  const available = new Set(caps.indicators);
  const out = {} as Sums;
  for (const key of INDICATOR_KEYS) {
    if (!available.has(key)) {
      out[key] = { total: Number.NaN, production: Number.NaN, disposal: Number.NaN };
    } else if (caps.system === 'kbob') {
      out[key] = { total: 0, production: 0, disposal: 0 };
    } else {
      out[key] = { total: 0, production: Number.NaN, disposal: Number.NaN };
    }
  }
  return out;
}

const activePhases = (caps: SourceCapabilities) => (caps.system === 'kbob' ? KBOB_PHASES : EN_PHASES);

export function finiteAfter(sums: Sums | null, add: Record<IndicatorKey, Factors>, caps: SourceCapabilities): boolean {
  const phases = activePhases(caps);
  return caps.indicators.every((k) => phases.every((p) => Number.isFinite((sums?.[k][p] ?? 0) + add[k][p])));
}

export function addInto(sums: Sums, add: Record<IndicatorKey, Factors>, caps: SourceCapabilities): void {
  const phases = activePhases(caps);
  for (const k of caps.indicators) for (const p of phases) sums[k][p] += add[k][p];
}

export interface ModuleAccumulator {
  sums: Partial<Record<ModuleKey, ModuleTotal>>;
  calculatedRows: number;
  biogenicTotal: number;
  biogenicDeclared: number;
}

export const emptyModAcc = (): ModuleAccumulator => ({
  sums: {},
  calculatedRows: 0,
  biogenicTotal: 0,
  biogenicDeclared: 0,
});

export function finiteModulesAfter(
  acc: ModuleAccumulator | null,
  rowMods: Partial<Record<ModuleKey, number>> | null | undefined,
  bio: number | null,
): boolean {
  if (rowMods) {
    for (const key of MODULE_KEYS) {
      const v = rowMods[key];
      if (v !== undefined && !Number.isFinite((acc?.sums[key]?.total ?? 0) + v)) return false;
    }
  }
  if (bio !== null && !Number.isFinite((acc?.biogenicTotal ?? 0) + bio)) return false;
  return true;
}

export function addModulesInto(
  acc: ModuleAccumulator,
  rowMods: Partial<Record<ModuleKey, number>> | null | undefined,
  bio: number | null,
): void {
  acc.calculatedRows += 1;
  if (rowMods) {
    for (const key of MODULE_KEYS) {
      const v = rowMods[key];
      if (v === undefined) continue;
      const entry = acc.sums[key] ?? (acc.sums[key] = { total: 0, declaredRows: 0, missingRows: 0 });
      entry.total += v;
      entry.declaredRows += 1;
    }
  }
  if (bio !== null) {
    acc.biogenicTotal += bio;
    acc.biogenicDeclared += 1;
  }
}

export function finalizeModules(
  acc: ModuleAccumulator,
  caps: SourceCapabilities,
): Partial<Record<ModuleKey, ModuleTotal>> | undefined {
  if (caps.system !== 'en15804') return undefined;
  const out: Partial<Record<ModuleKey, ModuleTotal>> = {};
  for (const key of caps.modules) {
    const entry = acc.sums[key];
    if (entry && entry.declaredRows > 0) {
      out[key] = { total: entry.total, declaredRows: entry.declaredRows, missingRows: acc.calculatedRows - entry.declaredRows };
    }
  }
  return out;
}

export function finalizeBiogenic(acc: ModuleAccumulator, caps: SourceCapabilities): BiogenicCarbonTotal | null {
  if (acc.biogenicDeclared === 0) return null;
  return {
    total: acc.biogenicTotal,
    unit: caps.biogenicCarbonUnit,
    declaredRows: acc.biogenicDeclared,
    missingRows: acc.calculatedRows - acc.biogenicDeclared,
  };
}
