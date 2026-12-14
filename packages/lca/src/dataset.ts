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

export const INDICATOR_KEYS = ['gwp', 'ubp21', 'pe', 'peRenewable', 'peNonRenewable'] as const;
export type IndicatorKey = (typeof INDICATOR_KEYS)[number];

const UNITS = ['kg', 'm3', 'm2', 'm', 'pcs'] as const;
export type DeclaredUnit = (typeof UNITS)[number];

/** The geometric unit each mass basis converts from. */
export const GEOMETRIC_UNIT = { 'kg/m3': 'm3', 'kg/m2': 'm2', 'kg/m': 'm' } as const satisfies Record<string, DeclaredUnit>;
type MassUnit = keyof typeof GEOMETRIC_UNIT;

export interface Label {
  readonly de: string;
  readonly fr: string;
}

/** Mass per volume, area or length. A range needs an explicit choice before it converts. */
export type MassPer = { readonly unit: MassUnit } & ({ readonly value: number } | { readonly min: number; readonly max: number });

/** Factors per declared unit. `disposal` is already part of `total`; never add it again. */
export interface Factors {
  readonly total: number;
  readonly production: number;
  readonly disposal: number;
}

export interface LcaMaterial {
  /** Provider code, unique within an edition, e.g. `01.002` or `01.002.19`. */
  readonly code: string;
  /** Provider UUID. Not unique: some editions share one across rows. */
  readonly uuid: string;
  readonly group: Label;
  readonly name: Label;
  readonly unit: DeclaredUnit;
  readonly massPer?: MassPer;
  readonly impacts: Readonly<Record<IndicatorKey, Factors>>;
  /** kg C per declared unit, reported beside GWP, never subtracted from it. */
  readonly biogenicCarbon: number;
}

/**
 * Deeply readonly; {@link parseDataset} also freezes it. Matching caches an
 * index per dataset object, so do not mutate a hand-built one once matched.
 */
export interface LcaDataset {
  readonly schema: typeof DATASET_SCHEMA;
  readonly source: string;
  /** Immutable edition key. Store it with every assessment. */
  readonly version: string;
  readonly attribution: string;
  readonly materials: readonly LcaMaterial[];
}

/** Anything that can hand over one dataset edition. */
export interface LcaDataSource {
  load(signal?: AbortSignal): Promise<LcaDataset>;
}

export class DatasetError extends Error {
  /** The HTTP status when a remote source answered with an error (404: no such edition). */
  readonly status?: number;

  constructor(message: string, options: { status?: number } = {}) {
    super(message);
    this.name = 'DatasetError';
    if (options.status !== undefined) this.status = options.status;
  }
}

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

function material(value: unknown, where: string): LcaMaterial {
  if (!isObject(value)) throw new DatasetError(`${where} must be an object`);
  const unit = value.unit;
  if (!(UNITS as readonly unknown[]).includes(unit)) throw new DatasetError(`${where}.unit '${String(unit)}' is not supported`);
  const rawImpacts = value.impacts;
  if (!isObject(rawImpacts)) throw new DatasetError(`${where}.impacts must be an object`);
  const impacts = {} as Record<IndicatorKey, Factors>;
  for (const key of INDICATOR_KEYS) {
    const f = rawImpacts[key];
    const at = `${where}.impacts.${key}`;
    if (!isObject(f)) throw new DatasetError(`${at} is missing`);
    impacts[key] = { total: num(f, 'total', at), production: num(f, 'production', at), disposal: num(f, 'disposal', at) };
  }
  const mp = massPer(value.massPer, `${where}.massPer`);
  return {
    code: str(value, 'code', where),
    uuid: str(value, 'uuid', where).toLowerCase(),
    group: label(value, 'group', where),
    name: label(value, 'name', where),
    unit: unit as DeclaredUnit,
    impacts,
    biogenicCarbon: num(value, 'biogenicCarbon', where),
    ...(mp && { massPer: mp }),
  };
}

/**
 * Validate a `lcadata/dataset@1` document. Unknown fields are ignored; any
 * other schema string, no materials, a duplicate code, an unsupported unit or a missing
 * or non-finite factor throws {@link DatasetError}.
 */
export function parseDataset(json: unknown): LcaDataset {
  if (!isObject(json)) throw new DatasetError('dataset must be an object');
  if (json.schema !== DATASET_SCHEMA) throw new DatasetError(`unsupported schema '${String(json.schema)}', expected '${DATASET_SCHEMA}'`);
  const rawMaterials = json.materials;
  if (!Array.isArray(rawMaterials)) throw new DatasetError('dataset.materials must be an array');
  // An empty edition would calculate every share as unassigned and report the totals as zero.
  if (rawMaterials.length === 0) throw new DatasetError('dataset.materials is empty');
  const seen = new Set<string>();
  const materials = rawMaterials.map((m, i) => {
    const parsed = material(m, `materials[${i}]`);
    if (seen.has(parsed.code)) throw new DatasetError(`duplicate material code '${parsed.code}'`);
    seen.add(parsed.code);
    return parsed;
  });
  return deepFreeze({
    schema: DATASET_SCHEMA,
    source: str(json, 'source', 'dataset'),
    version: str(json, 'version', 'dataset'),
    attribution: str(json, 'attribution', 'dataset'),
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
