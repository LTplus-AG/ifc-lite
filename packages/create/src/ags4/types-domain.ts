/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Domain model, diagnostic, and CRS resolution types extracted from AGS 4 files.
 */

import type { GeotechnicalStratumPredefinedType } from '../ifc-creator-geotechnical.js';

/** Warning codes for non-fatal conditions encountered during AGS 4 conversion. */
export type Ags4WarningCode =
  | 'AGS4_NO_CRS'
  | 'AGS4_ASSUMED_METRE_UNIT'
  | 'AGS4_ORPHAN_ROW'
  | 'AGS4_STRATUM_OVERLAP'
  | 'AGS4_DEPTH_EXTENDED'
  | 'AGS4_MISSING_ELEVATION'
  | 'AGS4_MULTIPLE_HEADER_ROWS'
  | 'AGS4_DUPLICATE_PIPE'
  | 'AGS4_UNMATCHED_PIPE'
  | 'AGS4_NO_WATER_ELEVATION'
  | 'AGS4_LEGACY_LOCAL_DATUM'
  | 'AGS4_SKIPPED_ROWS'
  | 'AGS4_UNWRITTEN_COLUMNS'
  | 'AGS4_DUPLICATE_FIELD'
  | 'AGS4_MULTIPLE_DIAMETERS'
  | 'AGS4_UNUSED_GROUPS';

/** Non-fatal diagnostic reported alongside a successful conversion. */
export interface Ags4Warning {
  code: Ags4WarningCode;
  message: string;
  group?: string;
  line?: number;
}

/** Report entry for an AGS 4 group present in the source file that the converter did not consume. */
export interface Ags4UnusedGroup {
  /** AGS 4 group name (e.g. `CORE`, `DICT`, `FILE`). */
  group: string;
  /** Number of `DATA` rows in the group. */
  rowCount: number;
  /** Column headings declared by the group. */
  headings: readonly string[];
  /** Human-readable reason the group was not converted. */
  reason: string;
}

/** Project metadata extracted from `PROJ`. */
export interface Ags4ProjectInfo {
  projectId?: string;
  name?: string;
  location?: string;
  client?: string;
  contractor?: string;
  engineer?: string;
  memo?: string;
}

/** Transmission metadata extracted from `TRAN`. */
export interface Ags4TransmissionInfo {
  issueSequence?: string;
  date?: string;
  producer?: string;
  status?: string;
  description?: string;
  agsVersion?: string;
  recipient?: string;
  remarks?: string;
}

/** Extracted borehole from `LOCA` (+ optional `HDIA`). */
export interface Ags4Borehole {
  locaId: string;
  type?: string;
  typeDescription?: string;
  status?: string;
  easting: number;
  northing: number;
  groundLevel: number;
  groundLevelDeclared: boolean;
  /** `LOCA` column the ground level was read from; the same for every borehole in a file. */
  groundLevelSource?: 'LOCA_GL' | 'LOCA_LOCZ';
  coordinateSource: 'National' | 'Local';
  coordinateUnit: string;
  elevationUnit: string;
  gridReference?: string;
  verticalDatum?: string;
  finalDepth?: number;
  effectiveDepth: number;
  diameter: number;
  diameterSource: 'HDIA' | 'default';
  startDate?: string;
  endDate?: string;
  purpose?: string;
  terminationReason?: string;
  remarks?: string;
  lineNumber: number;
  rawFields: Readonly<Record<string, string>>;
  /** Declared column units from the `LOCA` `UNIT` row for non-empty unit cells (never assumes metres). */
  rawFieldUnits?: Readonly<Record<string, string>>;
}

/** Extracted geological stratum from `GEOL`. */
export interface Ags4Stratum {
  index: number;
  locaId: string;
  topDepth: number;
  baseDepth: number;
  thickness: number;
  topElevation: number;
  baseElevation: number;
  depthUnit: string;
  description?: string;
  legendCode?: string;
  legendDescription?: string;
  geologyCode?: string;
  geologyDescription?: string;
  geologyCode2?: string;
  status?: string;
  bgsCode?: string;
  formation?: string;
  remarks?: string;
  predefinedType: GeotechnicalStratumPredefinedType;
  lineNumber: number;
}

/** Extracted sample from `SAMP`. */
export interface Ags4Sample {
  index: number;
  locaId: string;
  topDepth: number;
  baseDepth?: number;
  reference?: string;
  sampleType?: string;
  sampleTypeDescription?: string;
  sampleId?: string;
  date?: string;
  description?: string;
  condition?: string;
  diameterMeters?: number;
  remarks?: string;
  depthUnit: string;
  matchedStratumIndices: readonly number[];
  lineNumber: number;
}

/** Extracted in-situ or laboratory test row from a supported AGS 4 test group. */
export interface Ags4TestRecord {
  index: number;
  group: string;
  locaId: string;
  depth?: number;
  depthUnit?: string;
  sampleRef?: string;
  sampleType?: string;
  sampleId?: string;
  sampleTopDepth?: number;
  matchedSampleIndex?: number;
  matchedStratumIndices: readonly number[];
  values: ReadonlyArray<{
    heading: string;
    rawValue: string;
    unit: string;
    agsType: string;
  }>;
  lineNumber: number;
}

/** Extracted water strike / follow-up observation from `WSTG` / `WSTD`. */
export interface Ags4WaterStrike {
  index: number;
  group: 'WSTG' | 'WSTD';
  locaId: string;
  strikeDepth: number;
  strikeElevation: number;
  postStrikeDepth?: number;
  postStrikeElevation?: number;
  dateTime?: string;
  casingDepth?: number;
  elapsedMinutes?: number;
  remarks?: string;
  depthUnit: string;
  matchedStratumIndices: readonly number[];
  lineNumber: number;
}

/** Extracted monitoring pipe / piezometer installation from `MONG`. */
export interface Ags4MonitoringPipe {
  index: number;
  locaId: string;
  pipeId?: string;
  /** `MONG_DIS` in metres. */
  distance?: number;
  pipeType?: string;
  topDepth?: number;
  baseDepth?: number;
  matchedStratumIndices: readonly number[];
  lineNumber: number;
}

/** Extracted groundwater monitoring reading from `MOND`, with its `MONG` installation. */
export interface Ags4WaterMonitoring {
  index: number;
  locaId: string;
  pipeId?: string;
  /** `MONG_DIS` in metres. */
  pipeDistance?: number;
  monitoringType?: string;
  dateTime?: string;
  readingValue: string;
  readingMeters?: number;
  waterElevation?: number;
  unit: string;
  pipeTopDepth?: number;
  pipeBaseDepth?: number;
  remarks?: string;
  matchedStratumIndices: readonly number[];
  lineNumber: number;
}

/** Resolved CRS and local-origin `IfcMapConversion` parameters. */
export interface Ags4CrsResolution {
  Name: string;
  Description?: string;
  GeodeticDatum?: string;
  VerticalDatum?: string;
  MapProjection?: string;
  MapZone?: string;
  Eastings: number;
  Northings: number;
  OrthogonalHeight: number;
}

/** Extracted ground investigation domain model before IFC emission. */
export interface Ags4ExtractedData {
  project: Ags4ProjectInfo;
  transmission: Ags4TransmissionInfo;
  boreholes: readonly Ags4Borehole[];
  strata: readonly Ags4Stratum[];
  samples: readonly Ags4Sample[];
  tests: readonly Ags4TestRecord[];
  waterStrikes: readonly Ags4WaterStrike[];
  waterPipes: readonly Ags4MonitoringPipe[];
  waterMonitoring: readonly Ags4WaterMonitoring[];
  unusedGroups: readonly Ags4UnusedGroup[];
  warnings: Ags4Warning[];
  declaredCrs?: {
    rawGridReference?: string;
    verticalDatum?: string;
  };
}
