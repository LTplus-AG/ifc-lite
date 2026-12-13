/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA dataset contract (`lcadata/dataset@1`) and its validating parser.
 *
 * One JSON document holds one immutable edition of a factor database. KBOB
 * via lcadata.ch is the first source; anything that can produce this shape
 * plugs in through {@link LcaDataSource}.
 */

export const DATASET_SCHEMA = 'lcadata/dataset@1';

export type IndicatorKey = 'gwp' | 'ubp21' | 'pe' | 'peRenewable' | 'peNonRenewable';

export const INDICATOR_KEYS: readonly IndicatorKey[] = ['gwp', 'ubp21', 'pe', 'peRenewable', 'peNonRenewable'];

/** Display units per indicator. The dataset carries none: they are fixed by the contract. */
export const INDICATOR_UNITS: Readonly<Record<IndicatorKey, string>> = {
  gwp: 'kg CO2-eq',
  ubp21: 'UBP',
  pe: 'kWh oil-eq',
  peRenewable: 'kWh oil-eq',
  peNonRenewable: 'kWh oil-eq',
};

export type DeclaredUnit = 'kg' | 'm3' | 'm2' | 'm' | 'pcs';

export interface Label {
  de: string;
  fr: string;
}

/** Mass per volume, area or length. A range needs an explicit choice before it converts. */
export type MassPer = { unit: 'kg/m3' | 'kg/m2' | 'kg/m' } & ({ value: number } | { min: number; max: number });

/** Factors per declared unit. `disposal` is already part of `total`; never add it again. */
export interface Factors {
  total: number;
  production: number;
  disposal: number;
}

export interface LcaMaterial {
  /** Provider code, unique within an edition, e.g. `01.002` or `01.002.19`. */
  code: string;
  /** Provider UUID. Not unique: some editions share one across rows. */
  uuid: string;
  group: Label;
  name: Label;
  unit: DeclaredUnit;
  massPer?: MassPer;
  impacts: Readonly<Record<IndicatorKey, Factors>>;
  /** kg C per declared unit, reported beside GWP, never subtracted from it. */
  biogenicCarbon: number;
}

export interface LcaDataset {
  schema: typeof DATASET_SCHEMA;
  source: string;
  /** Immutable edition key. Store it with every assessment. */
  version: string;
  attribution: string;
  materials: readonly LcaMaterial[];
}

/** Anything that can hand over one dataset edition. */
export interface LcaDataSource {
  load(signal?: AbortSignal): Promise<LcaDataset>;
}

export class DatasetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatasetError';
  }
}

const UNITS: readonly DeclaredUnit[] = ['kg', 'm3', 'm2', 'm', 'pcs'];
const MASS_UNITS = ['kg/m3', 'kg/m2', 'kg/m'] as const;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(obj: Json, key: string, where: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.length === 0) throw new DatasetError(`${where}.${key} must be a non-empty string`);
  return value;
}

function num(obj: Json, key: string, where: string): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new DatasetError(`${where}.${key} must be a finite number`);
  return value;
}

function label(obj: Json, key: string, where: string): Label {
  const value = obj[key];
  if (!isObject(value)) throw new DatasetError(`${where}.${key} must be an object`);
  return { de: str(value, 'de', `${where}.${key}`), fr: str(value, 'fr', `${where}.${key}`) };
}

function massPer(value: unknown, where: string): MassPer | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new DatasetError(`${where} must be an object`);
  const unit = value.unit;
  if (!MASS_UNITS.includes(unit as (typeof MASS_UNITS)[number])) throw new DatasetError(`${where}.unit is not a mass unit`);
  const u = unit as MassPer['unit'];
  if ('value' in value) {
    const v = num(value, 'value', where);
    if (v <= 0) throw new DatasetError(`${where}.value must be positive`);
    return { unit: u, value: v };
  }
  const min = num(value, 'min', where);
  const max = num(value, 'max', where);
  if (min <= 0 || max < min) throw new DatasetError(`${where} must be a positive ordered range`);
  return { unit: u, min, max };
}

function material(value: unknown, where: string): LcaMaterial {
  if (!isObject(value)) throw new DatasetError(`${where} must be an object`);
  const unit = value.unit;
  if (!UNITS.includes(unit as DeclaredUnit)) throw new DatasetError(`${where}.unit '${String(unit)}' is not supported`);
  const rawImpacts = value.impacts;
  if (!isObject(rawImpacts)) throw new DatasetError(`${where}.impacts must be an object`);
  const impacts = {} as Record<IndicatorKey, Factors>;
  for (const key of INDICATOR_KEYS) {
    const f = rawImpacts[key];
    const at = `${where}.impacts.${key}`;
    if (!isObject(f)) throw new DatasetError(`${at} is missing`);
    impacts[key] = { total: num(f, 'total', at), production: num(f, 'production', at), disposal: num(f, 'disposal', at) };
  }
  const parsed: LcaMaterial = {
    code: str(value, 'code', where),
    uuid: str(value, 'uuid', where).toLowerCase(),
    group: label(value, 'group', where),
    name: label(value, 'name', where),
    unit: unit as DeclaredUnit,
    impacts,
    biogenicCarbon: num(value, 'biogenicCarbon', where),
  };
  const mp = massPer(value.massPer, `${where}.massPer`);
  if (mp) parsed.massPer = mp;
  return parsed;
}

/**
 * Validate a `lcadata/dataset@1` document. Unknown fields are ignored; an
 * unknown schema major, a duplicate code, an unsupported unit or a missing
 * or non-finite factor throws {@link DatasetError}.
 */
export function parseDataset(json: unknown): LcaDataset {
  if (!isObject(json)) throw new DatasetError('dataset must be an object');
  if (json.schema !== DATASET_SCHEMA) throw new DatasetError(`unsupported schema '${String(json.schema)}', expected '${DATASET_SCHEMA}'`);
  const rawMaterials = json.materials;
  if (!Array.isArray(rawMaterials)) throw new DatasetError('dataset.materials must be an array');
  const seen = new Set<string>();
  const materials = rawMaterials.map((m, i) => {
    const parsed = material(m, `materials[${i}]`);
    if (seen.has(parsed.code)) throw new DatasetError(`duplicate material code '${parsed.code}'`);
    seen.add(parsed.code);
    return parsed;
  });
  return {
    schema: DATASET_SCHEMA,
    source: str(json, 'source', 'dataset'),
    version: str(json, 'version', 'dataset'),
    attribution: str(json, 'attribution', 'dataset'),
    materials,
  };
}

/** A source over an already-parsed or bundled document, for tests and offline use. */
export function staticSource(json: unknown): LcaDataSource {
  const dataset = parseDataset(json);
  return { load: () => Promise.resolve(dataset) };
}
