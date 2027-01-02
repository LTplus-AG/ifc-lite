/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared ÖKOBAUDAT / EN 15804 module GWP, scenario selection, and unit/density rules. */

import type {
  AssessmentStandard,
  DeclaredUnit,
  En15804ModuleValues,
  MassPer,
  SourceCapabilities,
} from './dataset.js';

export const OEKOBAUDAT_TERMS_URL = 'https://www.oekobaudat.de/en/guidance/data-users.html';
export const OEKOBAUDAT_SCOPE_NOTE =
  'ÖKOBAUDAT is intended for life cycle assessment of whole buildings, not of individual building products. Responsibility for dataset content remains with the respective dataset owner (BMWSB / BBSR).';

export const OEKOBAUDAT_CAPABILITIES: SourceCapabilities = Object.freeze({
  system: 'en15804',
  indicators: Object.freeze(['gwp'] as const),
  modules: Object.freeze(['A1-A3', 'C3', 'C4', 'D'] as const),
  biogenicCarbonUnit: 'kg CO2-eq',
  scopeNote: OEKOBAUDAT_SCOPE_NOTE,
});

const STANDARD_SCENARIO = /^standard\s*s[cz]enario$/i;
const MAX_VERIFIED_THICKNESS_M = 2;
const THICKNESS_TOLERANCE = 0.1;

export interface RawModuleRow {
  scenario: string;
  gwpA1?: number;
  gwpTotal?: number;
  gwpFossil?: number;
  gwpBiogenic?: number;
  gwpLuluc?: number;
}

export function mapOekobaudatUnit(raw: string): DeclaredUnit | null {
  switch (raw.trim().toLowerCase()) {
    case 'kg': return 'kg';
    case 'm3': case 'm³': return 'm3';
    case 'qm': case 'm2': case 'm²': return 'm2';
    case 'm': return 'm';
    case 'pcs.': case 'pcs': case 'stk.': case 'stk': return 'pcs';
    default: return null;
  }
}

export function detectOekobaudatStandard(conformity: string, hasA2: boolean, hasA1: boolean): AssessmentStandard {
  if (hasA2) {
    if (/EF\s*3\.1/i.test(conformity)) return 'EN 15804+A2 (EF 3.1)';
    if (/EF\s*3\.0/i.test(conformity)) return 'EN 15804+A2 (EF 3.0)';
    return 'EN 15804+A2';
  }
  if (hasA1 || /15804(?!\+A2)/i.test(conformity)) return 'EN 15804+A1';
  return 'EN 15804+A2';
}

/**
 * Pick one unambiguous scenario row for a module:
 * 1) blank scenario, 2) "Standard scenario"/"Standard Szenario", 3) "S0",
 * 4) unique single row. Multiple mutually exclusive scenarios (e.g. S1 + S2)
 * without a default return undefined so alternatives are never summed or guessed.
 */
export function selectScenarioRow<T extends { scenario: string }>(rows: readonly T[] | undefined): T | undefined {
  if (!rows || rows.length === 0) return undefined;
  const blank = rows.filter((r) => r.scenario === '');
  if (blank.length === 1) return blank[0];
  const std = rows.filter((r) => STANDARD_SCENARIO.test(r.scenario));
  if (std.length === 1) return std[0];
  const s0 = rows.filter((r) => r.scenario === 'S0');
  if (s0.length === 1) return s0[0];
  return rows.length === 1 ? rows[0] : undefined;
}

/** Compute EN 15804 module GWP per 1 declared unit following the exact method rules. */
export function computeModuleGwp(row: RawModuleRow, scale: number, preferA2: boolean): En15804ModuleValues | undefined {
  if (preferA2) {
    if (row.gwpFossil !== undefined) {
      const fossil = row.gwpFossil / scale;
      const luluc = row.gwpLuluc !== undefined ? row.gwpLuluc / scale : undefined;
      const gwp = fossil + (luluc ?? 0);
      if (!Number.isFinite(gwp)) return undefined;
      return {
        gwp,
        ...(row.gwpTotal !== undefined && { gwpTotal: row.gwpTotal / scale }),
        gwpFossil: fossil,
        ...(row.gwpBiogenic !== undefined && { gwpBiogenic: row.gwpBiogenic / scale }),
        ...(luluc !== undefined && { gwpLuluc: luluc }),
        method: 'fossil+luluc',
      };
    }
    if (row.gwpTotal !== undefined && row.gwpBiogenic !== undefined) {
      const total = row.gwpTotal / scale;
      const bio = row.gwpBiogenic / scale;
      const gwp = total - bio;
      if (!Number.isFinite(gwp)) return undefined;
      return {
        gwp,
        gwpTotal: total,
        gwpBiogenic: bio,
        ...(row.gwpLuluc !== undefined && { gwpLuluc: row.gwpLuluc / scale }),
        method: 'total-biogenic',
      };
    }
  }
  if (row.gwpA1 !== undefined) {
    const gwp = row.gwpA1 / scale;
    if (!Number.isFinite(gwp)) return undefined;
    return { gwp, gwpTotal: gwp, method: 'a1' };
  }
  return undefined;
}

/** Sum A1 + A2 + A3 only when all three modules are declared. */
export function sumSplitA1A3(
  a1: En15804ModuleValues | undefined,
  a2: En15804ModuleValues | undefined,
  a3: En15804ModuleValues | undefined,
): En15804ModuleValues | undefined {
  if (!a1 || !a2 || !a3) return undefined;
  const gwp = a1.gwp + a2.gwp + a3.gwp;
  if (!Number.isFinite(gwp)) return undefined;
  const sumOpt = (x?: number, y?: number, z?: number) =>
    x !== undefined && y !== undefined && z !== undefined ? x + y + z : undefined;
  const gwpTotal = sumOpt(a1.gwpTotal, a2.gwpTotal, a3.gwpTotal);
  const gwpFossil = sumOpt(a1.gwpFossil, a2.gwpFossil, a3.gwpFossil);
  const gwpBiogenic = sumOpt(a1.gwpBiogenic, a2.gwpBiogenic, a3.gwpBiogenic);
  const gwpLuluc = sumOpt(a1.gwpLuluc, a2.gwpLuluc, a3.gwpLuluc);
  return {
    gwp,
    ...(gwpTotal !== undefined && { gwpTotal }),
    ...(gwpFossil !== undefined && { gwpFossil }),
    ...(gwpBiogenic !== undefined && { gwpBiogenic }),
    ...(gwpLuluc !== undefined && { gwpLuluc }),
    method: a1.method,
    derivedFromSplit: true,
  };
}

/** Resolve mass conversion basis and verified layer thickness strictly without guessing. */
export function resolveUnitBasis(
  unit: DeclaredUnit,
  props: { bulkDensity?: number; looseDensity?: number; areaMass?: number; linearMass?: number; thicknessM?: number },
): { massPer?: MassPer; referenceThicknessM?: number } {
  const density = props.bulkDensity ?? props.looseDensity;
  const validThickness = props.thicknessM !== undefined && props.thicknessM > 0 && props.thicknessM <= MAX_VERIFIED_THICKNESS_M
    ? props.thicknessM
    : undefined;
  if (unit === 'kg') {
    if (density) return { massPer: { unit: 'kg/m3', value: density } };
    if (props.areaMass) return { massPer: { unit: 'kg/m2', value: props.areaMass } };
    if (props.linearMass) return { massPer: { unit: 'kg/m', value: props.linearMass } };
    return {};
  }
  if (unit === 'm3') return density ? { massPer: { unit: 'kg/m3', value: density } } : {};
  if (unit === 'm2') {
    const areaMass = props.areaMass ?? (density && validThickness ? density * validThickness : undefined);
    const verifiedThickness = validThickness && density
      && (!props.areaMass || Math.abs(props.areaMass / density - validThickness) / validThickness <= THICKNESS_TOLERANCE)
      ? validThickness
      : undefined;
    return {
      ...(areaMass && { massPer: { unit: 'kg/m2', value: areaMass } }),
      ...(verifiedThickness && { referenceThicknessM: verifiedThickness }),
    };
  }
  if (unit === 'm') return props.linearMass ? { massPer: { unit: 'kg/m', value: props.linearMass } } : {};
  return {};
}
