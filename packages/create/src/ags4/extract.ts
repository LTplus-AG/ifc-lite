/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Extracts structured geotechnical domain records (project, transmission,
 * boreholes, geological strata, samples, tests, water levels) and a complete
 * list of unused AGS 4 groups from a parsed `Ags4Document`.
 */

import { resolveAgs4Limits } from './limits.js';
import { extractLocaCrsAndDatum } from './crs.js';
import { collectUnusedGroups, reportHdiaOrphansAndSkips, warnUnwrittenFilledColumns } from './extract-coverage.js';
import { convertLengthToMeters } from './units.js';
import { selectGroundLevelHeading } from './ground-level.js';
import { extractStrata } from './extract-strata.js';
import {
  SUPPORTED_AGS4_TEST_GROUPS,
  extractSamples,
  extractTests,
} from './extract-samples-tests.js';
import { extractWaterLevels } from './extract-water.js';
import {
  Ags4Error,
  type Ags4Borehole,
  type Ags4Document,
  type Ags4ExtractedData,
  type Ags4GroupData,
  type Ags4ProjectInfo,
  type Ags4ToIfcOptions,
  type Ags4TransmissionInfo,
  type Ags4Warning,
} from './types.js';

/** Default borehole cylinder diameter (metres) when `HDIA` is absent. */
export const DEFAULT_BOREHOLE_DIAMETER_M = 0.15;

/**
 * Complete set of AGS 4 group names consumed by the IFC4X3 converter.
 * Any group present in a source file outside this set is reported in `unusedGroups`.
 */
export const USED_AGS4_GROUPS: ReadonlySet<string> = new Set([
  'PROJ',
  'TRAN',
  'ABBR',
  'UNIT',
  'TYPE',
  'LOCA',
  'HDIA',
  'GEOL',
  'SAMP',
  ...SUPPORTED_AGS4_TEST_GROUPS,
  'WSTG',
  'WSTD',
  'MONG',
  'MOND',
]);

function unitOf(group: Ags4GroupData, heading: string): string {
  const idx = group.headings.indexOf(heading);
  return idx >= 0 ? group.units[idx] : '';
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function abbrOf(doc: Ags4Document, heading: string, code: string | undefined): string | undefined {
  if (!code) return undefined;
  const trimmed = code.trim();
  if (!trimmed) return undefined;
  return doc.abbreviations.get(heading.toUpperCase())?.get(trimmed) || undefined;
}

function extractProject(doc: Ags4Document, warnings: Ags4Warning[]): Ags4ProjectInfo {
  const group = doc.groups.get('PROJ');
  if (!group || group.rows.length === 0) return {};
  if (group.rows.length > 1) {
    warnings.push({
      code: 'AGS4_MULTIPLE_HEADER_ROWS',
      group: 'PROJ',
      line: group.rowLines[1],
      message: `PROJ group contains ${group.rows.length} DATA rows; using the first row and ignoring ${group.rows.length - 1} additional row(s).`,
    });
  }
  const row = group.rows[0];
  return {
    projectId: nonEmpty(row['PROJ_ID']),
    name: nonEmpty(row['PROJ_NAME']),
    location: nonEmpty(row['PROJ_LOC']),
    client: nonEmpty(row['PROJ_CLNT']),
    contractor: nonEmpty(row['PROJ_CONT']),
    engineer: nonEmpty(row['PROJ_ENG']),
    memo: nonEmpty(row['PROJ_MEMO']),
  };
}

function extractTransmission(doc: Ags4Document, warnings: Ags4Warning[]): Ags4TransmissionInfo {
  const group = doc.groups.get('TRAN');
  if (!group || group.rows.length === 0) return {};
  if (group.rows.length > 1) {
    warnings.push({
      code: 'AGS4_MULTIPLE_HEADER_ROWS',
      group: 'TRAN',
      line: group.rowLines[1],
      message: `TRAN group contains ${group.rows.length} DATA rows; using the first row and ignoring ${group.rows.length - 1} additional row(s).`,
    });
  }
  const row = group.rows[0];
  return {
    issueSequence: nonEmpty(row['TRAN_ISNO']),
    date: nonEmpty(row['TRAN_DATE']),
    producer: nonEmpty(row['TRAN_PROD']),
    status: nonEmpty(row['TRAN_STAT']),
    description: nonEmpty(row['TRAN_DESC']),
    agsVersion: nonEmpty(row['TRAN_AGS']),
    recipient: nonEmpty(row['TRAN_RECV']),
    remarks: nonEmpty(row['TRAN_REM']),
  };
}

function extractHoleDiameters(
  doc: Ags4Document,
  knownLocaIds: ReadonlySet<string>,
  warnings: Ags4Warning[],
  warnedUnits: Set<string>,
): Map<string, number> {
  const diameters = new Map<string, number>();
  const hdia = doc.groups.get('HDIA');
  if (!hdia) return diameters;

  const diamUnit = unitOf(hdia, 'HDIA_DIAM');
  const distinctByLoca = new Map<string, Set<number>>();
  const firstMultiLine = new Map<string, number>();
  for (let i = 0; i < hdia.rows.length; i += 1) {
    const row = hdia.rows[i];
    const line = hdia.rowLines[i];
    const locaId = nonEmpty(row['LOCA_ID']);
    const rawDiam = nonEmpty(row['HDIA_DIAM']);
    if (!locaId || !knownLocaIds.has(locaId) || !rawDiam) continue;
    const diamMeters = convertLengthToMeters(
      rawDiam,
      diamUnit,
      { group: 'HDIA', heading: 'HDIA_DIAM', line },
      warnings,
      warnedUnits,
    );
    if (diamMeters <= 0) {
      throw new Ags4Error(
        'INVALID_NUMBER',
        `HDIA.HDIA_DIAM at line ${line} must be positive (got ${rawDiam})`,
        { group: 'HDIA', line },
      );
    }
    let seen = distinctByLoca.get(locaId);
    if (!seen) distinctByLoca.set(locaId, (seen = new Set()));
    seen.add(Number(diamMeters.toFixed(6)));
    if (seen.size === 2 && !firstMultiLine.has(locaId)) firstMultiLine.set(locaId, line);
    const existing = diameters.get(locaId);
    if (existing === undefined || diamMeters > existing) {
      diameters.set(locaId, diamMeters);
    }
  }
  for (const [locaId, seen] of distinctByLoca) {
    if (seen.size > 1) {
      warnings.push({
        code: 'AGS4_MULTIPLE_DIAMETERS',
        group: 'HDIA',
        line: firstMultiLine.get(locaId),
        message: `HDIA for "${locaId}" declares ${seen.size} distinct borehole diameters; using the largest (${diameters.get(locaId)} m).`,
      });
    }
  }
  return diameters;
}

/**
 * Extract boreholes, strata, samples, tests, water levels, and unused groups
 * from a parsed `Ags4Document`.
 */
export function extractAgs4GroundData(
  doc: Ags4Document,
  options: Ags4ToIfcOptions = {},
): Ags4ExtractedData {
  const limits = resolveAgs4Limits(options.limits);
  const defaultDiameter = options.defaultDiameterMeters ?? DEFAULT_BOREHOLE_DIAMETER_M;
  if (!Number.isFinite(defaultDiameter) || defaultDiameter <= 0) {
    throw new Ags4Error(
      'INVALID_OPTION',
      `defaultDiameterMeters must be a positive finite number (got ${String(defaultDiameter)})`,
    );
  }

  const warnings: Ags4Warning[] = [];
  const warnedUnits = new Set<string>();
  const project = extractProject(doc, warnings);
  const transmission = extractTransmission(doc, warnings);

  const locaGroup = doc.groups.get('LOCA');
  if (!locaGroup || locaGroup.rows.length === 0) {
    throw new Ags4Error(
      'NO_BOREHOLES',
      'AGS 4 file contains no LOCA borehole records to convert',
      { group: 'LOCA' },
    );
  }
  if (locaGroup.rows.length > limits.maxBoreholes) {
    throw new Ags4Error(
      'LIMIT_EXCEEDED',
      `LOCA group has ${locaGroup.rows.length} boreholes, exceeding limit of ${limits.maxBoreholes}`,
      { group: 'LOCA', line: locaGroup.lineNumber },
    );
  }

  const knownLocaIds = new Set<string>();
  for (const row of locaGroup.rows) {
    const id = nonEmpty(row['LOCA_ID']);
    if (id) knownLocaIds.add(id);
  }
  const hdiaDiameters = extractHoleDiameters(doc, knownLocaIds, warnings, warnedUnits);
  const boreholes: Ags4Borehole[] = [];
  const boreholesById = new Map<string, Ags4Borehole>();

  const nateUnit = unitOf(locaGroup, 'LOCA_NATE');
  const natnUnit = unitOf(locaGroup, 'LOCA_NATN');
  const locxUnit = unitOf(locaGroup, 'LOCA_LOCX');
  const locyUnit = unitOf(locaGroup, 'LOCA_LOCY');
  const elevHeading = selectGroundLevelHeading(locaGroup);
  const elevUnit = unitOf(locaGroup, elevHeading);
  const fdepUnit = unitOf(locaGroup, 'LOCA_FDEP');
  const locaFieldUnits: Record<string, string> = {};
  for (let hIdx = 0; hIdx < locaGroup.headings.length; hIdx += 1) {
    const u = locaGroup.units[hIdx]?.trim();
    if (u) locaFieldUnits[locaGroup.headings[hIdx]] = u;
  }

  let declaredCoordSource: 'National' | 'Local' | undefined;
  let declaredGridRef: string | undefined;
  let declaredVerticalDatum: string | undefined;

  for (let i = 0; i < locaGroup.rows.length; i += 1) {
    const row = locaGroup.rows[i];
    const line = locaGroup.rowLines[i];
    const locaId = nonEmpty(row['LOCA_ID']);
    if (!locaId) {
      throw new Ags4Error('INVALID_STRUCTURE', `LOCA row at line ${line} is missing LOCA_ID`, { group: 'LOCA', line });
    }
    if (boreholesById.has(locaId)) {
      throw new Ags4Error('INVALID_STRUCTURE', `Duplicate LOCA_ID "${locaId}" at line ${line}`, { group: 'LOCA', line });
    }

    const hasNational = nonEmpty(row['LOCA_NATE']) !== undefined && nonEmpty(row['LOCA_NATN']) !== undefined;
    const hasLocal = nonEmpty(row['LOCA_LOCX']) !== undefined && nonEmpty(row['LOCA_LOCY']) !== undefined;
    if (!hasNational && !hasLocal) {
      throw new Ags4Error(
        'INVALID_COORDINATES',
        `LOCA "${locaId}" at line ${line} is missing valid Easting/Northing coordinates (LOCA_NATE/LOCA_NATN or LOCA_LOCX/LOCA_LOCY)`,
        { group: 'LOCA', line },
      );
    }

    const coordinateSource: 'National' | 'Local' = hasNational ? 'National' : 'Local';
    if (declaredCoordSource !== undefined && declaredCoordSource !== coordinateSource) {
      throw new Ags4Error(
        'CONFLICTING_CRS',
        `LOCA "${locaId}" at line ${line} uses ${coordinateSource} coordinates, conflicting with ${declaredCoordSource} coordinates in earlier LOCA rows`,
        { group: 'LOCA', line },
      );
    }
    declaredCoordSource = coordinateSource;

    const easting = hasNational
      ? convertLengthToMeters(row['LOCA_NATE'], nateUnit, { group: 'LOCA', heading: 'LOCA_NATE', line }, warnings, warnedUnits)
      : convertLengthToMeters(row['LOCA_LOCX'], locxUnit, { group: 'LOCA', heading: 'LOCA_LOCX', line }, warnings, warnedUnits);
    const northing = hasNational
      ? convertLengthToMeters(row['LOCA_NATN'], natnUnit, { group: 'LOCA', heading: 'LOCA_NATN', line }, warnings, warnedUnits)
      : convertLengthToMeters(row['LOCA_LOCY'], locyUnit, { group: 'LOCA', heading: 'LOCA_LOCY', line }, warnings, warnedUnits);

    const rawElev = nonEmpty(row[elevHeading]);
    const groundLevelDeclared = rawElev !== undefined;
    const groundLevel = rawElev !== undefined
      ? convertLengthToMeters(rawElev, elevUnit, { group: 'LOCA', heading: elevHeading, line }, warnings, warnedUnits)
      : 0;
    if (!groundLevelDeclared) {
      warnings.push({
        code: 'AGS4_MISSING_ELEVATION',
        group: 'LOCA',
        line,
        message: `LOCA "${locaId}" at line ${line} has no ground level (${elevHeading}); assuming elevation 0 m.`,
      });
    }

    const rawFdep = nonEmpty(row['LOCA_FDEP']);
    let finalDepth: number | undefined;
    if (rawFdep !== undefined) {
      finalDepth = convertLengthToMeters(rawFdep, fdepUnit, { group: 'LOCA', heading: 'LOCA_FDEP', line }, warnings, warnedUnits);
      if (finalDepth < 0) {
        throw new Ags4Error(
          'INVALID_DEPTH',
          `LOCA "${locaId}" at line ${line} has negative final depth (${rawFdep})`,
          { group: 'LOCA', line },
        );
      }
    }

    const { gridRef, verticalDatum } = extractLocaCrsAndDatum(row, hasNational, locaId, line, warnings);

    if (gridRef) {
      if (declaredGridRef !== undefined && declaredGridRef.toUpperCase() !== gridRef.toUpperCase()) {
        throw new Ags4Error(
          'CONFLICTING_CRS',
          `LOCA "${locaId}" at line ${line} declares grid reference "${gridRef}", conflicting with "${declaredGridRef}"`,
          { group: 'LOCA', line },
        );
      }
      declaredGridRef = gridRef;
    }
    if (verticalDatum) {
      if (declaredVerticalDatum !== undefined && declaredVerticalDatum.toUpperCase() !== verticalDatum.toUpperCase()) {
        throw new Ags4Error(
          'CONFLICTING_CRS',
          `LOCA "${locaId}" at line ${line} declares vertical datum "${verticalDatum}", conflicting with "${declaredVerticalDatum}"`,
          { group: 'LOCA', line },
        );
      }
      declaredVerticalDatum = verticalDatum;
    }

    const hdiaDiam = hdiaDiameters.get(locaId);
    const locaType = nonEmpty(row['LOCA_TYPE']);
    const bh: Ags4Borehole = {
      locaId,
      type: locaType,
      typeDescription: abbrOf(doc, 'LOCA_TYPE', locaType),
      status: nonEmpty(row['LOCA_STAT']),
      easting,
      northing,
      groundLevel,
      groundLevelDeclared,
      groundLevelSource: groundLevelDeclared ? elevHeading : undefined,
      coordinateSource,
      coordinateUnit: (hasNational ? nateUnit : locxUnit).trim() || 'm',
      elevationUnit: elevUnit.trim() || 'm',
      gridReference: gridRef,
      verticalDatum,
      finalDepth,
      effectiveDepth: finalDepth ?? 0,
      diameter: hdiaDiam ?? defaultDiameter,
      diameterSource: hdiaDiam !== undefined ? 'HDIA' : 'default',
      startDate: nonEmpty(row['LOCA_STAR']),
      endDate: nonEmpty(row['LOCA_ENDD']),
      purpose: nonEmpty(row['LOCA_PURP']),
      terminationReason: nonEmpty(row['LOCA_TERM']),
      remarks: nonEmpty(row['LOCA_REM']),
      lineNumber: line,
      rawFields: row,
      rawFieldUnits: locaFieldUnits,
    };
    boreholes.push(bh);
    boreholesById.set(locaId, bh);
  }

  reportHdiaOrphansAndSkips(doc, boreholesById, warnings);

  const { strata, strataByBorehole } = extractStrata(doc, boreholes, boreholesById, warnings, warnedUnits);
  const samples = extractSamples(doc, boreholesById, strataByBorehole, warnings, warnedUnits);
  const tests = extractTests(doc, boreholesById, strataByBorehole, samples, warnings, warnedUnits);
  const { waterStrikes, waterPipes, waterMonitoring } = extractWaterLevels(doc, boreholesById, strataByBorehole, warnings, warnedUnits);
  warnUnwrittenFilledColumns(doc, elevHeading, warnings);
  const unusedGroups = collectUnusedGroups(doc, USED_AGS4_GROUPS, warnings);

  return {
    project,
    transmission,
    boreholes,
    strata,
    samples,
    tests,
    waterStrikes,
    waterPipes,
    waterMonitoring,
    unusedGroups,
    warnings,
    declaredCrs: declaredGridRef || declaredVerticalDatum
      ? { rawGridReference: declaredGridRef, verticalDatum: declaredVerticalDatum }
      : undefined,
  };
}
