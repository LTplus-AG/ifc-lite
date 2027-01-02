/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Low-level value, unit, mass-basis, and GWP module parsers for openEPD JSON
 * records (public Apache-2.0 openEPD schema).
 */

import type {
  AssessmentStandard,
  DeclaredUnit,
  En15804ModuleValues,
  MassPer,
} from './dataset.js';

export type JsonRecord = Record<string, unknown>;

export const isObj = (v: unknown): v is JsonRecord =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

export function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim().length > 0) {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/** Parse an openEPD Amount (`{ qty, unit }`, `"1 kg"`, or `{ value, unit }`). */
export function parseAmount(raw: unknown): { qty: number; unit: string } | null {
  if (isObj(raw)) {
    const qty = num(raw.qty ?? raw.value ?? raw.mean);
    const unit = text(raw.unit);
    if (qty !== undefined && unit) return { qty, unit };
    return null;
  }
  if (typeof raw === 'string') {
    const m = /^\s*([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(.+?)\s*$/i.exec(raw);
    if (m) {
      const qty = Number(m[1]);
      if (Number.isFinite(qty)) return { qty, unit: m[2].trim() };
    }
  }
  return null;
}

/** Normalize an openEPD declared unit and quantity into a supported SI unit + scale factor. */
export function normalizeDeclaredUnit(
  raw: unknown,
): { unit: DeclaredUnit; scale: number } | { error: 'missing' | 'unsupported'; rawUnit?: string } {
  const amt = parseAmount(raw);
  if (!amt || amt.qty <= 0) return { error: 'missing' };
  const u = amt.unit.toLowerCase().replace(/\s+/g, '');
  if (u === 'kg') return { unit: 'kg', scale: amt.qty };
  if (u === 'g') return { unit: 'kg', scale: amt.qty / 1000 };
  if (u === 't' || u === 'tonne' || u === 'tonnes' || u === 'metricton' || u === 'mt') return { unit: 'kg', scale: amt.qty * 1000 };
  if (u === 'lb' || u === 'lbs') return { unit: 'kg', scale: amt.qty * 0.45359237 };
  if (u === 'm3' || u === 'm³' || u === 'm^3' || u === 'cbm') return { unit: 'm3', scale: amt.qty };
  if (u === 'm2' || u === 'm²' || u === 'm^2' || u === 'qm' || u === 'sqm') return { unit: 'm2', scale: amt.qty };
  if (u === 'm') return { unit: 'm', scale: amt.qty };
  if (u === 'pcs' || u === 'pcs.' || u === 'piece' || u === 'pieces' || u === 'unit' || u === 'item' || u === 'ea') {
    return { unit: 'pcs', scale: amt.qty };
  }
  return { error: 'unsupported', rawUnit: amt.unit };
}

/** Convert an openEPD GWP module measurement to kg CO2-eq. */
export function parseGwpMeasurement(raw: unknown): number | undefined {
  const direct = num(raw);
  if (direct !== undefined) return direct;
  if (!isObj(raw)) return undefined;
  const mean = num(raw.mean ?? raw.qty ?? raw.value);
  if (mean === undefined) return undefined;
  const u = (text(raw.unit) ?? 'kgCO2e').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!u || u === 'kgco2e' || u === 'kgco2eq' || u === 'kgco2') return mean;
  if (u === 'tco2e' || u === 'tco2eq' || u === 'mtco2e') return mean * 1000;
  if (u === 'gco2e' || u === 'gco2eq') return mean / 1000;
  return undefined;
}

function readScope(bucket: unknown, keys: readonly string[]): number | undefined {
  if (!isObj(bucket)) return undefined;
  for (const key of keys) {
    if (key in bucket) {
      const val = parseGwpMeasurement(bucket[key]);
      if (val !== undefined) return val;
    }
  }
  return undefined;
}

export function extractModuleGwp(
  impacts: JsonRecord,
  scopeKeys: readonly string[],
  scale: number,
): En15804ModuleValues | undefined {
  const fossil = readScope(impacts['gwp-fossil'] ?? impacts.gwp_fossil, scopeKeys);
  const luluc = readScope(impacts['gwp-luluc'] ?? impacts.gwp_luluc, scopeKeys);
  const total = readScope(impacts['gwp-total'] ?? impacts.gwp_total, scopeKeys);
  const bio = readScope(impacts['gwp-biogenic'] ?? impacts.gwp_biogenic, scopeKeys);
  const plain = readScope(impacts.gwp, scopeKeys);

  if (fossil !== undefined) {
    const f = fossil / scale;
    const l = luluc !== undefined ? luluc / scale : undefined;
    const gwp = f + (l ?? 0);
    if (!Number.isFinite(gwp)) return undefined;
    return {
      gwp,
      ...(total !== undefined && { gwpTotal: total / scale }),
      gwpFossil: f,
      ...(bio !== undefined && { gwpBiogenic: bio / scale }),
      ...(l !== undefined && { gwpLuluc: l }),
      method: 'fossil+luluc',
    };
  }
  if (total !== undefined && bio !== undefined) {
    const t = total / scale;
    const b = bio / scale;
    const gwp = t - b;
    if (!Number.isFinite(gwp)) return undefined;
    return { gwp, gwpTotal: t, gwpBiogenic: b, method: 'total-biogenic' };
  }
  const fallback = plain ?? total;
  if (fallback !== undefined) {
    const gwp = fallback / scale;
    if (!Number.isFinite(gwp)) return undefined;
    return {
      gwp,
      gwpTotal: gwp,
      ...(bio !== undefined && { gwpBiogenic: bio / scale }),
      method: 'a1',
    };
  }
  return undefined;
}

export function parseMassBasis(doc: JsonRecord, unit: DeclaredUnit, scale: number): { massPer?: MassPer } {
  const densityAmt = parseAmount(doc.density);
  let densityKgM3: number | undefined;
  if (densityAmt && densityAmt.qty > 0) {
    const du = densityAmt.unit.toLowerCase().replace(/\s+/g, '');
    if (du === 'kg/m3' || du === 'kg/m³' || du === 'kg/m^3') densityKgM3 = densityAmt.qty;
    else if (du === 'g/cm3' || du === 't/m3') densityKgM3 = densityAmt.qty * 1000;
  }
  const kgPerUnitAmt = parseAmount(doc.kg_per_declared_unit);
  let kgPerOneUnit: number | undefined;
  if (kgPerUnitAmt && kgPerUnitAmt.qty > 0) {
    const ku = kgPerUnitAmt.unit.toLowerCase().replace(/\s+/g, '');
    const kg = ku === 'kg' ? kgPerUnitAmt.qty : ku === 'g' ? kgPerUnitAmt.qty / 1000 : ku === 't' ? kgPerUnitAmt.qty * 1000 : undefined;
    if (kg !== undefined) kgPerOneUnit = kg / scale;
  }
  if (unit === 'kg') return densityKgM3 ? { massPer: { unit: 'kg/m3', value: densityKgM3 } } : {};
  if (unit === 'm3') {
    const d = densityKgM3 ?? kgPerOneUnit;
    return d ? { massPer: { unit: 'kg/m3', value: d } } : {};
  }
  if (unit === 'm2') return kgPerOneUnit ? { massPer: { unit: 'kg/m2', value: kgPerOneUnit } } : {};
  if (unit === 'm') return kgPerOneUnit ? { massPer: { unit: 'kg/m', value: kgPerOneUnit } } : {};
  return {};
}

export function detectStandard(doc: JsonRecord, a1a3: En15804ModuleValues): AssessmentStandard {
  const lcia = (text(doc.lcia_method) ?? '').toLowerCase();
  const standards = Array.isArray(doc.standards)
    ? doc.standards.map((s) => (isObj(s) ? text(s.short_name) ?? text(s.name) ?? '' : String(s))).join(' ')
    : '';
  const combined = `${lcia} ${standards}`;
  if (/ef\s*3\.1/i.test(combined)) return 'EN 15804+A2 (EF 3.1)';
  if (/ef\s*3\.0/i.test(combined)) return 'EN 15804+A2 (EF 3.0)';
  if (/15804\+?a2/i.test(combined) || a1a3.method !== 'a1') return 'EN 15804+A2';
  return 'EN 15804+A1';
}

export function normalizeValidityDate(raw: unknown): string | undefined {
  const s = text(raw);
  if (!s) return undefined;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return iso ? iso[1] : s;
}

export function extractEntries(parsed: unknown): JsonRecord[] | null {
  if (Array.isArray(parsed)) return parsed.filter(isObj);
  if (!isObj(parsed)) return null;
  if (Array.isArray(parsed.epds)) return parsed.epds.filter(isObj);
  return [parsed];
}

export function isOpenEpdLike(doc: JsonRecord): boolean {
  const doctype = text(doc.doctype)?.toLowerCase();
  if (doctype === 'openepd') return true;
  return Boolean(doc.declared_unit || doc.impacts || doc.openepd_version || doc.spec_version);
}
