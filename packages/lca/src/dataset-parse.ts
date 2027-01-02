/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Validating parser and static source wrapper for `lcadata/dataset@1` documents. */

import {
  DATASET_SCHEMA,
  DECLARED_UNITS,
  DatasetError,
  GEOMETRIC_UNIT,
  INDICATOR_KEYS,
  KBOB_CAPABILITIES,
  MODULE_KEYS,
  UNAVAILABLE_FACTORS,
  type AssessmentStandard,
  type DatasetReleaseMetadata,
  type DeclaredUnit,
  type En15804ModuleValues,
  type Factors,
  type GwpComputationMethod,
  type IndicatorKey,
  type Label,
  type LcaDataset,
  type LcaDataSource,
  type LcaMaterial,
  type MassPer,
  type MassUnit,
  type ModuleKey,
  type SourceCapabilities,
} from './dataset.js';

const STANDARDS: readonly AssessmentStandard[] = [
  'KBOB',
  'EN 15804+A2 (EF 3.1)',
  'EN 15804+A2 (EF 3.0)',
  'EN 15804+A2',
  'EN 15804+A1',
];
const GWP_METHODS: readonly GwpComputationMethod[] = ['fossil+luluc', 'total-biogenic', 'a1'];

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(obj: Json, key: string, where: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.length === 0) throw new DatasetError(`${where}.${key} must be a non-empty string`);
  return value;
}

function optStr(obj: Json, key: string, where: string): string | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0) throw new DatasetError(`${where}.${key} must be a non-empty string`);
  return value;
}

function num(obj: Json, key: string, where: string): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new DatasetError(`${where}.${key} must be a finite number`);
  return value;
}

function optNum(obj: Json, key: string, where: string): number | undefined {
  const value = obj[key];
  return value === undefined ? undefined : num(obj, key, where);
}

function label(obj: Json, key: string, where: string): Label {
  const value = obj[key];
  if (!isObject(value)) throw new DatasetError(`${where}.${key} must be an object`);
  const en = optStr(value, 'en', `${where}.${key}`);
  return {
    de: str(value, 'de', `${where}.${key}`),
    fr: str(value, 'fr', `${where}.${key}`),
    ...(en !== undefined && { en }),
  };
}

function massPer(value: unknown, where: string): MassPer | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new DatasetError(`${where} must be an object`);
  const u = value.unit;
  if (typeof u !== 'string' || !Object.hasOwn(GEOMETRIC_UNIT, u)) throw new DatasetError(`${where}.unit is not a mass unit`);
  const unit = u as MassUnit;
  if ('value' in value) {
    const v = num(value, 'value', where);
    if (v <= 0) throw new DatasetError(`${where}.value must be positive`);
    return { unit, value: v };
  }
  const min = num(value, 'min', where);
  const max = num(value, 'max', where);
  if (min <= 0 || max < min) throw new DatasetError(`${where} must be a positive ordered range`);
  return { unit, min, max };
}

function parseCapabilities(raw: unknown): SourceCapabilities | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new DatasetError('dataset.capabilities must be an object');
  const system = raw.system;
  if (system !== 'kbob' && system !== 'en15804') {
    throw new DatasetError(`dataset.capabilities.system '${String(system)}' must be 'kbob' or 'en15804'`);
  }
  if (!Array.isArray(raw.indicators) || raw.indicators.length === 0) {
    throw new DatasetError('dataset.capabilities.indicators must be a non-empty array');
  }
  const indicators: IndicatorKey[] = [];
  for (const item of raw.indicators) {
    if (!(INDICATOR_KEYS as readonly unknown[]).includes(item)) {
      throw new DatasetError(`dataset.capabilities.indicators contains unknown indicator '${String(item)}'`);
    }
    if (!indicators.includes(item as IndicatorKey)) indicators.push(item as IndicatorKey);
  }
  if (!Array.isArray(raw.modules)) throw new DatasetError('dataset.capabilities.modules must be an array');
  const modules: ModuleKey[] = [];
  for (const item of raw.modules) {
    if (!(MODULE_KEYS as readonly unknown[]).includes(item)) {
      throw new DatasetError(`dataset.capabilities.modules contains unknown module '${String(item)}'`);
    }
    if (!modules.includes(item as ModuleKey)) modules.push(item as ModuleKey);
  }
  if (system === 'kbob' && modules.length > 0) {
    throw new DatasetError('KBOB capabilities must not declare EN 15804 modules');
  }
  const unit = raw.biogenicCarbonUnit;
  if (unit !== 'kg C' && unit !== 'kg CO2-eq') {
    throw new DatasetError(`dataset.capabilities.biogenicCarbonUnit '${String(unit)}' must be 'kg C' or 'kg CO2-eq'`);
  }
  const scopeNote = optStr(raw, 'scopeNote', 'dataset.capabilities');
  return { system, indicators, modules, biogenicCarbonUnit: unit, ...(scopeNote && { scopeNote }) };
}

function parseRelease(raw: unknown): DatasetReleaseMetadata | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new DatasetError('dataset.release must be an object');
  const sha256 = optStr(raw, 'sha256', 'dataset.release');
  const retrievedAt = optStr(raw, 'retrievedAt', 'dataset.release');
  const sourceUrl = optStr(raw, 'sourceUrl', 'dataset.release');
  const termsUrl = optStr(raw, 'termsUrl', 'dataset.release');
  const dataStockUuid = optStr(raw, 'dataStockUuid', 'dataset.release');
  return {
    ...(sha256 && { sha256 }),
    ...(retrievedAt && { retrievedAt }),
    ...(sourceUrl && { sourceUrl }),
    ...(termsUrl && { termsUrl }),
    ...(dataStockUuid && { dataStockUuid }),
  };
}

function parseModules(raw: unknown, where: string): Partial<Record<ModuleKey, En15804ModuleValues>> | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new DatasetError(`${where} must be an object`);
  const out: Partial<Record<ModuleKey, En15804ModuleValues>> = {};
  for (const key of MODULE_KEYS) {
    const entry = raw[key];
    if (entry === undefined) continue;
    const at = `${where}.${key}`;
    if (!isObject(entry)) throw new DatasetError(`${at} must be an object`);
    const method = entry.method;
    if (!(GWP_METHODS as readonly unknown[]).includes(method)) {
      throw new DatasetError(`${at}.method '${String(method)}' is not supported`);
    }
    const gwpTotal = optNum(entry, 'gwpTotal', at);
    const gwpFossil = optNum(entry, 'gwpFossil', at);
    const gwpBiogenic = optNum(entry, 'gwpBiogenic', at);
    const gwpLuluc = optNum(entry, 'gwpLuluc', at);
    const derived = entry.derivedFromSplit;
    if (derived !== undefined && typeof derived !== 'boolean') {
      throw new DatasetError(`${at}.derivedFromSplit must be a boolean`);
    }
    out[key] = {
      gwp: num(entry, 'gwp', at),
      ...(gwpTotal !== undefined && { gwpTotal }),
      ...(gwpFossil !== undefined && { gwpFossil }),
      ...(gwpBiogenic !== undefined && { gwpBiogenic }),
      ...(gwpLuluc !== undefined && { gwpLuluc }),
      method: method as GwpComputationMethod,
      ...(derived !== undefined && { derivedFromSplit: derived }),
    };
  }
  return out;
}

function parseImpacts(rawImpacts: unknown, where: string, caps: SourceCapabilities): Record<IndicatorKey, Factors> {
  if (!isObject(rawImpacts)) throw new DatasetError(`${where}.impacts must be an object`);
  const available = new Set(caps.indicators);
  const impacts = {} as Record<IndicatorKey, Factors>;
  for (const key of INDICATOR_KEYS) {
    if (!available.has(key)) {
      impacts[key] = UNAVAILABLE_FACTORS;
      continue;
    }
    const f = rawImpacts[key];
    const at = `${where}.impacts.${key}`;
    if (!isObject(f)) throw new DatasetError(`${at} is missing`);
    impacts[key] = caps.system === 'kbob'
      ? { total: num(f, 'total', at), production: num(f, 'production', at), disposal: num(f, 'disposal', at) }
      : { total: num(f, 'total', at), production: Number.NaN, disposal: Number.NaN };
  }
  return impacts;
}

function parseBiogenic(value: Json, where: string, caps: SourceCapabilities): { biogenicCarbon: number; biogenicCarbonDeclared?: boolean } {
  const raw = value.biogenicCarbon;
  const flag = value.biogenicCarbonDeclared;
  if (flag !== undefined && typeof flag !== 'boolean') {
    throw new DatasetError(`${where}.biogenicCarbonDeclared must be a boolean`);
  }
  if (caps.system === 'en15804' && (flag === false || raw === null || (typeof raw === 'number' && Number.isNaN(raw)))) {
    return { biogenicCarbon: Number.NaN, biogenicCarbonDeclared: false };
  }
  const n = num(value, 'biogenicCarbon', where);
  return flag !== undefined ? { biogenicCarbon: n, biogenicCarbonDeclared: flag } : { biogenicCarbon: n };
}

function material(value: unknown, where: string, caps: SourceCapabilities): LcaMaterial {
  if (!isObject(value)) throw new DatasetError(`${where} must be an object`);
  const unit = value.unit;
  if (!(DECLARED_UNITS as readonly unknown[]).includes(unit)) throw new DatasetError(`${where}.unit '${String(unit)}' is not supported`);
  const impacts = parseImpacts(value.impacts, where, caps);
  const mp = massPer(value.massPer, `${where}.massPer`);
  const modules = parseModules(value.modules, `${where}.modules`);
  if (caps.system === 'kbob' && modules !== undefined) {
    throw new DatasetError(`${where}.modules is not allowed on a KBOB dataset`);
  }
  const standard = value.standard;
  if (standard !== undefined && !(STANDARDS as readonly unknown[]).includes(standard)) {
    throw new DatasetError(`${where}.standard '${String(standard)}' is not supported`);
  }
  const thickness = optNum(value, 'referenceThicknessM', where);
  if (thickness !== undefined && thickness <= 0) throw new DatasetError(`${where}.referenceThicknessM must be positive`);
  const datasetType = optStr(value, 'datasetType', where);
  const classification = optStr(value, 'classification', where);
  const owner = optStr(value, 'owner', where);
  const publisher = optStr(value, 'publisher', where);
  const datasetVersion = optStr(value, 'datasetVersion', where);
  const validUntil = optStr(value, 'validUntil', where);
  const biogenic = parseBiogenic(value, where, caps);
  return {
    code: str(value, 'code', where),
    uuid: str(value, 'uuid', where).toLowerCase(),
    group: label(value, 'group', where),
    name: label(value, 'name', where),
    unit: unit as DeclaredUnit,
    impacts,
    ...biogenic,
    ...(mp && { massPer: mp }),
    ...(modules && { modules }),
    ...(standard !== undefined && { standard: standard as AssessmentStandard }),
    ...(datasetType && { datasetType }),
    ...(classification && { classification }),
    ...(owner && { owner }),
    ...(publisher && { publisher }),
    ...(datasetVersion && { datasetVersion }),
    ...(validUntil && { validUntil }),
    ...(thickness !== undefined && { referenceThicknessM: thickness }),
  };
}

/**
 * Validate a `lcadata/dataset@1` document. Unknown fields are ignored; any
 * other schema string, no materials, a duplicate code, an unsupported unit or a missing
 * or non-finite factor for a declared indicator throws {@link DatasetError}.
 */
export function parseDataset(json: unknown): LcaDataset {
  if (!isObject(json)) throw new DatasetError('dataset must be an object');
  if (json.schema !== DATASET_SCHEMA) throw new DatasetError(`unsupported schema '${String(json.schema)}', expected '${DATASET_SCHEMA}'`);
  const capabilities = parseCapabilities(json.capabilities);
  const caps = capabilities ?? KBOB_CAPABILITIES;
  const release = parseRelease(json.release);
  const rawMaterials = json.materials;
  if (!Array.isArray(rawMaterials)) throw new DatasetError('dataset.materials must be an array');
  if (rawMaterials.length === 0) throw new DatasetError('dataset.materials is empty');
  const seen = new Set<string>();
  const materials = rawMaterials.map((m, i) => {
    const parsed = material(m, `materials[${i}]`, caps);
    if (seen.has(parsed.code)) throw new DatasetError(`duplicate material code '${parsed.code}'`);
    seen.add(parsed.code);
    return parsed;
  });
  return deepFreeze({
    schema: DATASET_SCHEMA,
    source: str(json, 'source', 'dataset'),
    version: str(json, 'version', 'dataset'),
    attribution: str(json, 'attribution', 'dataset'),
    ...(capabilities && { capabilities }),
    ...(release && { release }),
    materials,
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** A source over a bundled document, for tests and offline use. Validates on first load. */
export function staticSource(json: unknown): LcaDataSource {
  let dataset: Promise<LcaDataset> | undefined;
  return { load: () => (dataset ??= new Promise((resolve) => resolve(parseDataset(json)))) };
}
