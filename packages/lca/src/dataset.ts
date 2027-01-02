/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA dataset contract (`lcadata/dataset@1`): types, capability metadata,
 * and source interface. Validation lives in `dataset-parse.ts`.
 */

export const DATASET_SCHEMA = 'lcadata/dataset@1';

export const INDICATOR_KEYS = ['gwp', 'ubp21', 'pe', 'peRenewable', 'peNonRenewable'] as const;
export type IndicatorKey = (typeof INDICATOR_KEYS)[number];

/** EN 15804 life-cycle modules tracked for EPD sources. KBOB never maps onto these. */
export const MODULE_KEYS = ['A1-A3', 'C3', 'C4', 'D'] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export type LifecycleSystem = 'kbob' | 'en15804';
export type BiogenicCarbonUnit = 'kg C' | 'kg CO2-eq';
export type AssessmentStandard =
  | 'KBOB'
  | 'EN 15804+A2 (EF 3.1)'
  | 'EN 15804+A2 (EF 3.0)'
  | 'EN 15804+A2'
  | 'EN 15804+A1';
export type GwpComputationMethod = 'fossil+luluc' | 'total-biogenic' | 'a1';

export const DECLARED_UNITS = ['kg', 'm3', 'm2', 'm', 'pcs'] as const;
export type DeclaredUnit = (typeof DECLARED_UNITS)[number];

/** The geometric unit each mass basis converts from. */
export const GEOMETRIC_UNIT = { 'kg/m3': 'm3', 'kg/m2': 'm2', 'kg/m': 'm' } as const satisfies Record<string, DeclaredUnit>;
export type MassUnit = keyof typeof GEOMETRIC_UNIT;

export interface Label {
  readonly de: string;
  readonly fr: string;
  readonly en?: string;
}

/** Mass per volume, area or length. A range needs an explicit choice before it converts. */
export type MassPer = { readonly unit: MassUnit } & ({ readonly value: number } | { readonly min: number; readonly max: number });

/**
 * Factors per declared unit. For KBOB, `disposal` is already part of `total`;
 * never add it again. For EN 15804 sources, `total` is A1-A3 + C3 + C4 (never
 * including D) while KBOB-only `production`/`disposal` phases and unavailable
 * indicators are `NaN` (not available, never 0).
 */
export interface Factors {
  readonly total: number;
  readonly production: number;
  readonly disposal: number;
}

/** Sentinel placed in legacy `Record<IndicatorKey, Factors>` slots for unavailable indicators (never 0). */
export const UNAVAILABLE_FACTORS: Factors = Object.freeze({
  total: Number.NaN,
  production: Number.NaN,
  disposal: Number.NaN,
});

/** EN 15804 module GWP values in kg CO2-eq per 1 declared unit. */
export interface En15804ModuleValues {
  /** Non-biogenic GWP: `gwpFossil + gwpLuluc`, or `gwpTotal - gwpBiogenic` when fossil is undeclared, or A1 `GWP`. */
  readonly gwp: number;
  readonly gwpTotal?: number;
  readonly gwpFossil?: number;
  readonly gwpBiogenic?: number;
  readonly gwpLuluc?: number;
  readonly method: GwpComputationMethod;
  /** True when `A1-A3` was summed from separately declared `A1`, `A2` and `A3`. */
  readonly derivedFromSplit?: boolean;
}

/** Declares which life-cycle system, indicators and modules a dataset publishes. */
export interface SourceCapabilities {
  readonly system: LifecycleSystem;
  readonly indicators: readonly IndicatorKey[];
  /** EN 15804 modules declared by this source; always empty for KBOB. */
  readonly modules: readonly ModuleKey[];
  readonly biogenicCarbonUnit: BiogenicCarbonUnit;
  /** Optional notice about intended use (e.g. whole-building LCA only). */
  readonly scopeNote?: string;
}

/** Provenance of an immutable release file. */
export interface DatasetReleaseMetadata {
  readonly sha256?: string;
  readonly retrievedAt?: string;
  readonly sourceUrl?: string;
  readonly termsUrl?: string;
  readonly dataStockUuid?: string;
}

/** Default capabilities for legacy KBOB `lcadata/dataset@1` documents. */
export const KBOB_CAPABILITIES: SourceCapabilities = Object.freeze({
  system: 'kbob',
  indicators: Object.freeze([...INDICATOR_KEYS]),
  modules: Object.freeze([]),
  biogenicCarbonUnit: 'kg C',
});

/** Resolve a dataset's declared capabilities, defaulting legacy KBOB documents to {@link KBOB_CAPABILITIES}. */
export function datasetCapabilities(dataset: Pick<LcaDataset, 'capabilities'>): SourceCapabilities {
  return dataset.capabilities ?? KBOB_CAPABILITIES;
}

/** Whether `dataset` publishes values for `indicator`. */
export function hasIndicator(dataset: Pick<LcaDataset, 'capabilities'>, indicator: IndicatorKey): boolean {
  return datasetCapabilities(dataset).indicators.includes(indicator);
}

export interface LcaMaterial {
  /** Provider code, unique within an edition, e.g. `01.002` (KBOB) or a UUID (ÖKOBAUDAT / openEPD). */
  readonly code: string;
  /** Provider UUID. Not unique in every KBOB edition. */
  readonly uuid: string;
  readonly group: Label;
  readonly name: Label;
  readonly unit: DeclaredUnit;
  readonly massPer?: MassPer;
  readonly impacts: Readonly<Record<IndicatorKey, Factors>>;
  /**
   * Stored/biogenic carbon per declared unit in `capabilities.biogenicCarbonUnit`
   * (KBOB: `kg C`; ÖKOBAUDAT/openEPD: `kg CO2-eq`), reported beside GWP and
   * never subtracted from it. `NaN` when not declared (`biogenicCarbonDeclared: false`).
   */
  readonly biogenicCarbon: number;
  /** Explicitly `false` when the entry does not declare biogenic carbon (e.g. EN 15804+A1). */
  readonly biogenicCarbonDeclared?: boolean;
  /** EN 15804 module GWP values per declared unit (`A1-A3`, `C3`, `C4`, `D`). Omitted for KBOB. */
  readonly modules?: Readonly<Partial<Record<ModuleKey, En15804ModuleValues>>>;
  /** Assessment method / standard of this dataset entry (e.g. `EN 15804+A2 (EF 3.1)`). */
  readonly standard?: AssessmentStandard;
  /** Source dataset type (e.g. `generic dataset`, `representative dataset`, `average dataset`, `specific dataset`). */
  readonly datasetType?: string;
  /** Full source classification path. */
  readonly classification?: string;
  /** Declaration owner / manufacturer or data provider. */
  readonly owner?: string;
  /** Programme operator or publisher (e.g. IBU, EPD International). */
  readonly publisher?: string;
  /** Entry-level dataset version string (e.g. `00.01.000`). */
  readonly datasetVersion?: string;
  /** Validity end date or year (ISO date or `YYYY`). */
  readonly validUntil?: string;
  /**
   * Verified layer thickness in metres for homogeneous `m2` sheet products whose
   * density and area mass agree. Never guessed from product names.
   */
  readonly referenceThicknessM?: number;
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
  /** Capabilities declared by this source; omit for standard KBOB documents. */
  readonly capabilities?: SourceCapabilities;
  /** Provenance metadata for the underlying release file. */
  readonly release?: DatasetReleaseMetadata;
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

export { parseDataset, staticSource } from './dataset-parse.js';
