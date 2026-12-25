/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Extracts groundwater strikes (`WSTG`, `WSTD`) and monitoring installations /
 * readings (`MONG`, `MOND`) from a parsed `Ags4Document`, linking each record
 * to its parent borehole and matching geological strata.
 */

import { convertLengthToMeters, lengthUnitToMetersFactor, parseAgs4Number } from './units.js';
import { reportSkippedRows } from './extract-coverage.js';
import { matchStrataByDepth } from './extract-samples-tests.js';
import {
  Ags4Error,
  type Ags4Borehole,
  type Ags4Document,
  type Ags4GroupData,
  type Ags4Stratum,
  type Ags4Warning,
  type Ags4MonitoringPipe,
  type Ags4WaterMonitoring,
  type Ags4WaterStrike,
} from './types.js';

function unitOf(group: Ags4GroupData, heading: string): string {
  const idx = group.headings.indexOf(heading);
  return idx >= 0 ? group.units[idx] : '';
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Key for `MONG_DIS` in metres; empty when the row gives no distance. */
function distanceKey(distance: number | undefined): string {
  return distance === undefined ? '' : distance.toFixed(6);
}

/**
 * Water elevation of a `MOND` length reading, or the reason it is not known.
 * The AGS abbreviation list has `WDEP` (depth to water from the LOCA_ID datum),
 * `WLEV` (elevation in m above OD, status "proposed") and `WHD` (head above the
 * tip). `MONG` has no tip depth, only a response zone, so `WHD` gives none.
 */
function waterElevationOf(
  type: string | undefined,
  readingMeters: number,
  unit: string,
  bh: Ags4Borehole,
): { elevation: number } | { reason: string } {
  const unitNorm = unit.toLowerCase();
  const isElevationUnit = unitNorm.includes('od') || unitNorm.includes('asl') || unitNorm.includes('datum');
  const isDepthUnit = unitNorm.includes('bgl') || unitNorm.includes('below ground');
  switch (type?.toUpperCase()) {
    case undefined:
      if (isElevationUnit && bh.groundLevelSource === 'LOCA_LOCZ') {
        return { reason: `it uses elevation unit "${unit}", but the borehole levels use the local datum (LOCA_LOCZ)` };
      }
      return { elevation: isElevationUnit ? readingMeters : bh.groundLevel - readingMeters };
    case 'WDEP':
      if (isElevationUnit) return { reason: `it is a depth, but the unit "${unit}" is an elevation` };
      return { elevation: bh.groundLevel - readingMeters };
    case 'WLEV':
      if (isDepthUnit) return { reason: `it is an elevation, but the unit "${unit}" is a depth` };
      if (bh.groundLevelSource === 'LOCA_LOCZ') {
        return { reason: 'it is a level above OD, but the borehole levels use the local datum (LOCA_LOCZ)' };
      }
      return { elevation: readingMeters };
    case 'WHD':
      return { reason: 'it is a head above the instrument tip, and the tip depth is not given' };
    default:
      return { reason: 'the converter does not know this type as a water depth or level' };
  }
}

export function extractWaterLevels(
  doc: Ags4Document,
  boreholesById: ReadonlyMap<string, Ags4Borehole>,
  strataByBorehole: ReadonlyMap<string, readonly Ags4Stratum[]>,
  warnings: Ags4Warning[],
  warnedUnits: Set<string>,
): { waterStrikes: Ags4WaterStrike[]; waterPipes: Ags4MonitoringPipe[]; waterMonitoring: Ags4WaterMonitoring[] } {
  const waterStrikes: Ags4WaterStrike[] = [];
  const waterPipes: Ags4MonitoringPipe[] = [];
  const waterMonitoring: Ags4WaterMonitoring[] = [];

  for (const groupName of ['WSTG', 'WSTD'] as const) {
    const group = doc.groups.get(groupName);
    if (!group) continue;
    const depthUnit = unitOf(group, 'WSTG_DPTH');
    const postHeading = groupName === 'WSTG' ? 'WSTG_POST' : 'WSTD_POST';
    const postUnit = unitOf(group, postHeading);
    const casUnit = unitOf(group, 'WSTG_CAS');
    let skippedMissingDepth = 0;
    let firstSkippedDepthLine: number | undefined;

    for (let i = 0; i < group.rows.length; i += 1) {
      const row = group.rows[i];
      const line = group.rowLines[i];
      const locaId = nonEmpty(row['LOCA_ID']);
      const bh = locaId ? boreholesById.get(locaId) : undefined;
      if (!locaId || !bh) {
        warnings.push({
          code: 'AGS4_ORPHAN_ROW',
          group: groupName,
          line,
          message: `${groupName} row at line ${line} references unknown LOCA_ID "${locaId ?? ''}" and was skipped.`,
        });
        continue;
      }

      const rawDepth = nonEmpty(row['WSTG_DPTH']);
      if (!rawDepth) {
        skippedMissingDepth += 1;
        if (firstSkippedDepthLine === undefined) firstSkippedDepthLine = line;
        continue;
      }
      const strikeDepth = convertLengthToMeters(rawDepth, depthUnit, { group: groupName, heading: 'WSTG_DPTH', line }, warnings, warnedUnits);
      if (strikeDepth < 0) {
        throw new Ags4Error(
          'INVALID_DEPTH',
          `${groupName} row for "${locaId}" at line ${line} has negative WSTG_DPTH (${rawDepth})`,
          { group: groupName, line },
        );
      }
      const rawPost = nonEmpty(row[postHeading]);
      const postStrikeDepth = rawPost
        ? convertLengthToMeters(rawPost, postUnit, { group: groupName, heading: postHeading, line }, warnings, warnedUnits)
        : undefined;
      const rawCas = nonEmpty(row['WSTG_CAS']);
      const casingDepth = rawCas
        ? convertLengthToMeters(rawCas, casUnit, { group: groupName, heading: 'WSTG_CAS', line }, warnings, warnedUnits)
        : undefined;
      if (casingDepth !== undefined && casingDepth < 0) {
        throw new Ags4Error(
          'INVALID_DEPTH',
          `${groupName} row for "${locaId}" at line ${line} has negative WSTG_CAS (${rawCas})`,
          { group: groupName, line },
        );
      }
      const rawMin = nonEmpty(row['WSTD_NMIN']);
      const elapsedMinutes = rawMin
        ? parseAgs4Number(rawMin, { group: groupName, heading: 'WSTD_NMIN', line })
        : undefined;
      if (elapsedMinutes !== undefined && elapsedMinutes < 0) {
        throw new Ags4Error(
          'INVALID_NUMBER',
          `${groupName} row for "${locaId}" at line ${line} has negative WSTD_NMIN (${rawMin})`,
          { group: groupName, line },
        );
      }

      waterStrikes.push({
        index: waterStrikes.length,
        group: groupName,
        locaId,
        strikeDepth,
        strikeElevation: bh.groundLevel - strikeDepth,
        postStrikeDepth,
        postStrikeElevation: postStrikeDepth !== undefined ? bh.groundLevel - postStrikeDepth : undefined,
        dateTime: nonEmpty(row['WSTG_DTIM']),
        casingDepth,
        elapsedMinutes,
        remarks: nonEmpty(row[groupName === 'WSTG' ? 'WSTG_REM' : 'WSTD_REM']),
        depthUnit: depthUnit.trim() || 'm',
        matchedStratumIndices: matchStrataByDepth(strataByBorehole.get(locaId) ?? [], strikeDepth),
        lineNumber: line,
      });
    }
    reportSkippedRows(groupName, 'WSTG_DPTH', skippedMissingDepth, firstSkippedDepthLine, warnings);
  }

  // MOND points to a MONG row by LOCA_ID + MONG_ID + MONG_DIS.
  const pipes = new Map<string, Map<string, Ags4MonitoringPipe[]>>();
  const mong = doc.groups.get('MONG');
  if (mong) {
    const topUnit = unitOf(mong, 'MONG_TRZ');
    const baseUnit = unitOf(mong, 'MONG_BRZ');
    const distanceUnit = unitOf(mong, 'MONG_DIS');
    for (let i = 0; i < mong.rows.length; i += 1) {
      const row = mong.rows[i];
      const line = mong.rowLines[i];
      const locaId = nonEmpty(row['LOCA_ID']);
      const pipeId = nonEmpty(row['MONG_ID']) ?? '';
      if (!locaId || !boreholesById.has(locaId)) {
        warnings.push({
          code: 'AGS4_ORPHAN_ROW',
          group: 'MONG',
          line,
          message: `MONG row at line ${line} references unknown LOCA_ID "${locaId ?? ''}" and was skipped.`,
        });
        continue;
      }
      const rawDistance = nonEmpty(row['MONG_DIS']);
      const distance = rawDistance
        ? convertLengthToMeters(rawDistance, distanceUnit, { group: 'MONG', heading: 'MONG_DIS', line }, warnings, warnedUnits)
        : undefined;
      const rawTop = nonEmpty(row['MONG_TRZ']);
      const rawBase = nonEmpty(row['MONG_BRZ']);
      const topDepth = rawTop
        ? convertLengthToMeters(rawTop, topUnit, { group: 'MONG', heading: 'MONG_TRZ', line }, warnings, warnedUnits)
        : undefined;
      const baseDepth = rawBase
        ? convertLengthToMeters(rawBase, baseUnit, { group: 'MONG', heading: 'MONG_BRZ', line }, warnings, warnedUnits)
        : undefined;
      if (topDepth !== undefined && topDepth < 0) {
        throw new Ags4Error('INVALID_DEPTH', `MONG row for "${locaId}" at line ${line} has negative MONG_TRZ (${rawTop})`, { group: 'MONG', line });
      }
      if (baseDepth !== undefined && baseDepth < 0) {
        throw new Ags4Error('INVALID_DEPTH', `MONG row for "${locaId}" at line ${line} has negative MONG_BRZ (${rawBase})`, { group: 'MONG', line });
      }
      if (topDepth !== undefined && baseDepth !== undefined && baseDepth < topDepth) {
        throw new Ags4Error(
          'INVALID_DEPTH',
          `MONG row for "${locaId}" at line ${line} has MONG_BRZ (${baseDepth} m) shallower than MONG_TRZ (${topDepth} m)`,
          { group: 'MONG', line },
        );
      }
      const pipeKey = `${locaId}\0${pipeId}`;
      const byDistance = pipes.get(pipeKey) ?? new Map<string, Ags4MonitoringPipe[]>();
      pipes.set(pipeKey, byDistance);
      const sameKey = byDistance.get(distanceKey(distance)) ?? [];
      byDistance.set(distanceKey(distance), sameKey);
      if (sameKey.length > 0) {
        warnings.push({
          code: 'AGS4_DUPLICATE_PIPE',
          group: 'MONG',
          line,
          message: `Duplicate MONG entry for LOCA_ID "${locaId}" MONG_ID "${pipeId}" and MONG_DIS "${rawDistance ?? ''}" at line ${line}; MOND readings with this key are not linked to a response zone.`,
        });
      }

      const strata = strataByBorehole.get(locaId) ?? [];
      const matchedStratumIndices = topDepth !== undefined
        ? matchStrataByDepth(strata, topDepth, baseDepth)
        : (baseDepth !== undefined ? matchStrataByDepth(strata, baseDepth) : []);
      const pipe: Ags4MonitoringPipe = {
        index: waterPipes.length,
        locaId,
        pipeId: pipeId || undefined,
        distance,
        pipeType: nonEmpty(row['MONG_TYPE']),
        topDepth,
        baseDepth,
        matchedStratumIndices,
        lineNumber: line,
      };
      waterPipes.push(pipe);
      sameKey.push(pipe);
    }
  }

  const mond = doc.groups.get('MOND');
  if (mond) {
    const colUnit = unitOf(mond, 'MOND_RDNG');
    const distanceUnit = unitOf(mond, 'MONG_DIS');
    const reportedReasons = new Set<string>();
    const candidatesByKey = new Map<string, readonly Ags4MonitoringPipe[]>();
    let skippedMissingReading = 0;
    let firstSkippedReadingLine: number | undefined;
    for (let i = 0; i < mond.rows.length; i += 1) {
      const row = mond.rows[i];
      const line = mond.rowLines[i];
      const locaId = nonEmpty(row['LOCA_ID']);
      const bh = locaId ? boreholesById.get(locaId) : undefined;
      if (!locaId || !bh) {
        warnings.push({
          code: 'AGS4_ORPHAN_ROW',
          group: 'MOND',
          line,
          message: `MOND row at line ${line} references unknown LOCA_ID "${locaId ?? ''}" and was skipped.`,
        });
        continue;
      }
      const readingValue = nonEmpty(row['MOND_RDNG']);
      if (!readingValue) {
        skippedMissingReading += 1;
        if (firstSkippedReadingLine === undefined) firstSkippedReadingLine = line;
        continue;
      }
      const pipeId = nonEmpty(row['MONG_ID']);
      const unit = nonEmpty(row['MOND_UNIT']) ?? colUnit.trim();
      const parsedNum = Number(readingValue);
      const lengthFactor = unit ? lengthUnitToMetersFactor(unit) : null;
      const readingType = nonEmpty(row['MOND_TYPE']);
      let readingMeters: number | undefined;
      let waterElevation: number | undefined;
      if (Number.isFinite(parsedNum) && lengthFactor !== null) {
        readingMeters = parsedNum * lengthFactor;
        const water = waterElevationOf(readingType, readingMeters, unit, bh);
        if ('elevation' in water) {
          waterElevation = water.elevation;
        } else if (!reportedReasons.has(`${readingType ?? ''}\0${water.reason}`)) {
          reportedReasons.add(`${readingType ?? ''}\0${water.reason}`);
          const typeLabel = readingType ? `of type "${readingType}"` : 'without MOND_TYPE';
          warnings.push({
            code: 'AGS4_NO_WATER_ELEVATION',
            group: 'MOND',
            line,
            message: `MOND readings ${typeLabel} (first at line ${line}) are written without a water elevation: ${water.reason}.`,
          });
        }
      } else if (Number.isFinite(parsedNum)) {
        const upperType = readingType?.toUpperCase();
        if (upperType === undefined || upperType === 'WDEP' || upperType === 'WLEV' || upperType === 'WHD') {
          const reason = unit ? `unit "${unit}" is not a recognized length unit` : 'no unit was declared';
          if (!reportedReasons.has(`${readingType ?? ''}\0${reason}`)) {
            reportedReasons.add(`${readingType ?? ''}\0${reason}`);
            const typeLabel = readingType ? `of type "${readingType}"` : 'without MOND_TYPE';
            warnings.push({
              code: 'AGS4_NO_WATER_ELEVATION',
              group: 'MOND',
              line,
              message: `MOND readings ${typeLabel} (first at line ${line}) are written without a water elevation: ${reason}.`,
            });
          }
        }
      }

      const rawDistance = nonEmpty(row['MONG_DIS']);
      const pipeDistance = rawDistance
        ? convertLengthToMeters(rawDistance, distanceUnit, { group: 'MOND', heading: 'MONG_DIS', line }, warnings, warnedUnits)
        : undefined;
      const pipeKey = `${locaId}\0${pipeId ?? ''}`;
      const readingKey = `${pipeKey}\0${distanceKey(pipeDistance)}`;
      const known = candidatesByKey.get(readingKey);
      const byDistance = pipes.get(pipeKey);
      const candidates = known ?? (pipeDistance === undefined
        ? [...(byDistance?.values() ?? [])].flat()
        : byDistance?.get(distanceKey(pipeDistance)) ?? byDistance?.get('') ?? []);
      candidatesByKey.set(readingKey, candidates);
      const pipe = candidates.length === 1 ? candidates[0] : undefined;
      if (!known && !pipe && (pipeId || candidates.length > 0)) {
        warnings.push({
          code: 'AGS4_UNMATCHED_PIPE',
          group: 'MOND',
          line,
          message: `MOND readings in "${locaId}" for MONG_ID "${pipeId ?? ''}" and MONG_DIS "${rawDistance ?? ''}" (first at line ${line}) match ${candidates.length} MONG rows instead of one; they are written without a response zone.`,
        });
      }
      const strata = strataByBorehole.get(locaId) ?? [];
      let matchedStratumIndices: number[] = [];
      if (pipe && (pipe.topDepth !== undefined || pipe.baseDepth !== undefined)) {
        matchedStratumIndices = [...pipe.matchedStratumIndices];
      } else if (candidates.length <= 1 && readingMeters !== undefined && waterElevation !== undefined) {
        const depthFromCollar = bh.groundLevel - waterElevation;
        if (depthFromCollar >= 0) {
          matchedStratumIndices = matchStrataByDepth(strata, depthFromCollar);
        }
      }

      waterMonitoring.push({
        index: waterMonitoring.length,
        locaId,
        pipeId,
        monitoringType: nonEmpty(row['MOND_TYPE']),
        dateTime: nonEmpty(row['MOND_DTIM']),
        readingValue,
        readingMeters,
        waterElevation,
        unit,
        pipeDistance: pipeDistance ?? pipe?.distance,
        pipeTopDepth: pipe?.topDepth,
        pipeBaseDepth: pipe?.baseDepth,
        remarks: nonEmpty(row['MOND_REM']),
        matchedStratumIndices,
        lineNumber: line,
      });
    }
    reportSkippedRows('MOND', 'MOND_RDNG', skippedMissingReading, firstSkippedReadingLine, warnings);
  }

  return { waterStrikes, waterPipes, waterMonitoring };
}
