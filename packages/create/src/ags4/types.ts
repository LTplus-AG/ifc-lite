/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Public error, limit, parser-document, option, and conversion-result types
 * for AGS 4 ground investigation parsing and IFC4X3 conversion.
 */

import type { CreatedEntity } from '../types.js';
import type { GeotechnicalStratumPredefinedType } from '../ifc-creator-geotechnical.js';
import type { Ags4CrsResolution, Ags4UnusedGroup, Ags4Warning } from './types-domain.js';

export type {
  Ags4WarningCode,
  Ags4Warning,
  Ags4UnusedGroup,
  Ags4ProjectInfo,
  Ags4TransmissionInfo,
  Ags4Borehole,
  Ags4Stratum,
  Ags4Sample,
  Ags4TestRecord,
  Ags4WaterStrike,
  Ags4MonitoringPipe,
  Ags4WaterMonitoring,
  Ags4CrsResolution,
  Ags4ExtractedData,
} from './types-domain.js';

/** Machine-readable error codes for AGS 4 parsing and IFC4X3 conversion refusals. */
export type Ags4ErrorCode =
  | 'EMPTY_INPUT'
  | 'INVALID_ENCODING'
  | 'INVALID_SYNTAX'
  | 'INVALID_STRUCTURE'
  | 'DUPLICATE_GROUP'
  | 'LIMIT_EXCEEDED'
  | 'INVALID_OPTION'
  | 'UNSUPPORTED_UNIT'
  | 'INVALID_NUMBER'
  | 'NO_BOREHOLES'
  | 'INVALID_COORDINATES'
  | 'INVALID_DEPTH'
  | 'CONFLICTING_CRS';

/** Named error thrown when an AGS 4 input fails validation, exceeds limits, or cannot be converted safely. */
export class Ags4Error extends Error {
  readonly code: Ags4ErrorCode;
  readonly line?: number;
  readonly group?: string;

  constructor(
    code: Ags4ErrorCode,
    message: string,
    details?: { line?: number; group?: string },
  ) {
    super(message);
    this.name = 'Ags4Error';
    this.code = code;
    this.line = details?.line;
    this.group = details?.group;
  }
}

/** Input size and cardinality limits for parsing AGS 4 files. */
export interface Ags4Limits {
  /** Maximum UTF-8 input size in bytes. */
  maxBytes: number;
  /** Maximum number of text lines in the file. */
  maxLines: number;
  /** Maximum number of distinct AGS 4 groups. */
  maxGroups: number;
  /** Maximum number of columns (headings) in any single group. */
  maxColumnsPerGroup: number;
  /** Maximum number of DATA rows in any single group. */
  maxRowsPerGroup: number;
  /** Maximum total DATA rows across all groups combined. */
  maxTotalRows: number;
  /** Maximum number of boreholes (`LOCA` records). */
  maxBoreholes: number;
  /** Maximum character length of a single CSV field. */
  maxFieldLength: number;
}

/** Options accepted by `parseAgs4`. */
export interface Ags4ParseOptions {
  /** Override one or more default input limits. */
  limits?: Partial<Ags4Limits>;
}

/** One parsed AGS 4 group with its HEADING, UNIT, TYPE, and DATA rows. */
export interface Ags4GroupData {
  /** Group identifier (e.g. `LOCA`, `GEOL`, `SAMP`, `ISPT`, `WSTG`). */
  name: string;
  /** Ordered column heading names from the `HEADING` row. */
  headings: readonly string[];
  /** Unit string for each heading from the `UNIT` row (same length as `headings`). */
  units: readonly string[];
  /** Data type token for each heading from the `TYPE` row (same length as `headings`). */
  types: readonly string[];
  /** Parsed `DATA` rows keyed by heading name. */
  rows: readonly Readonly<Record<string, string>>[];
  /** 1-based line number of each `DATA` row in the source file. */
  rowLines: readonly number[];
  /** 1-based line number of the `GROUP` row in the source file. */
  lineNumber: number;
}

/** Parsed AGS 4 file representation preserving every group, unit, type, and dictionary. */
export interface Ags4Document {
  /** Groups keyed by uppercase AGS 4 group name. */
  groups: ReadonlyMap<string, Ags4GroupData>;
  /** Group names in source order. */
  groupOrder: readonly string[];
  /** Abbreviation dictionary from `ABBR` (`heading -> code -> description`). */
  abbreviations: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Unit definitions from `UNIT` (`unit -> description`). */
  unitDefinitions: ReadonlyMap<string, string>;
  /** Data type definitions from `TYPE` (`type -> description`). */
  typeDefinitions: ReadonlyMap<string, string>;
  /** Input statistics measured during parsing. */
  stats: {
    byteLength: number;
    lineCount: number;
    groupCount: number;
    totalDataRows: number;
  };
}

/** Optional explicit CRS metadata overriding or supplementing `LOCA_GREF` / `LOCA_NATD` / `LOCA_DATM`. */
export interface Ags4CrsInput {
  /** Projected CRS name (e.g. `EPSG:27700`, `EPSG:2056`). */
  Name: string;
  Description?: string;
  GeodeticDatum?: string;
  VerticalDatum?: string;
  MapProjection?: string;
  MapZone?: string;
}

/** Options accepted by `ags4ToIfc`. */
export interface Ags4ToIfcOptions {
  /** Source file name recorded in provenance and used for deterministic GlobalIds when `sourceHash` is absent. */
  sourceFileName?: string;
  /** Optional content digest used to seed deterministic GlobalIds. */
  sourceHash?: string;
  /** Optional explicit CRS metadata; overrides CRS derived from `LOCA_GREF` / `LOCA_LREF`. */
  crs?: Ags4CrsInput;
  /** Default borehole cylinder diameter in metres when `HDIA` does not provide one (default: `0.15`). */
  defaultDiameterMeters?: number;
  /**
   * When a CRS is emitted via `IfcMapConversion`, rebase local engineering Eastings/Northings
   * to the minimum borehole Easting/Northing so local coordinates stay near `(0, 0)` (default: `true`).
   * Ignored when no CRS is emitted (coordinates are never shifted without an `IfcMapConversion`).
   */
  rebaseCoordinates?: boolean;
  /** Fixed epoch-ms timestamp for deterministic IFC headers and `IfcOwnerHistory`. */
  timestampMs?: number;
  Author?: string;
  Organization?: string;
  /** Override input limits when `ags4ToIfc` parses raw text/bytes. */
  limits?: Partial<Ags4Limits>;
}

/** Coverage summary returned by `ags4ToIfc`. */
export interface Ags4Coverage {
  boreholes: number;
  strata: number;
  samples: number;
  tests: number;
  waterStrikes: number;
  waterPipes: number;
  waterMonitoring: number;
  unusedGroups: number;
  georeferenced: boolean;
}

/** Mapping entry for one emitted `IfcGeotechnicalStratum`. */
export interface Ags4StratumMapping {
  expressId: number;
  globalId: string;
  name: string;
  topDepth: number;
  baseDepth: number;
  thickness: number;
  geologyCode?: string;
  predefinedType: GeotechnicalStratumPredefinedType;
}

/** Mapping entry for one emitted `IfcBorehole`. */
export interface Ags4BoreholeMapping {
  locaId: string;
  expressId: number;
  globalId: string;
  worldCoordinates: readonly [number, number, number];
  localCoordinates: readonly [number, number, number];
  effectiveDepth: number;
  diameter: number;
  strata: readonly Ags4StratumMapping[];
}

/** Result returned by `ags4ToIfc`. */
export interface Ags4ToIfcResult {
  /** Generated IFC4X3 STEP content. */
  content: string;
  /** Target IFC schema (always `'IFC4X3'`). */
  schema: 'IFC4X3';
  /** All created IFC entities. */
  entities: CreatedEntity[];
  /** File output statistics. */
  stats: {
    entityCount: number;
    fileSize: number;
  };
  /** Counts of converted records and unused groups. */
  coverage: Ags4Coverage;
  /** Per-borehole express IDs, GlobalIds, coordinates, and aggregated strata. */
  boreholes: readonly Ags4BoreholeMapping[];
  /** Emitted `IfcProjectedCRS` + `IfcMapConversion` parameters, or `null` if no CRS was declared. */
  crs: Ags4CrsResolution | null;
  /** Every AGS 4 group present in the input file that was not converted. */
  unusedGroups: readonly Ags4UnusedGroup[];
  /** Non-fatal conversion warnings. */
  warnings: readonly Ags4Warning[];
}
