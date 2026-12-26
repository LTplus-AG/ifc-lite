/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Extracts samples (`SAMP`) and supported in-situ / laboratory test groups
 * (`ISPT`, `LNMC`, `LLPL`, `LDEN`, `TRIG`, `TRIT`, `GCHM`, `SCPT`, `IVAN`),
 * linking each record to its borehole, sample, and overlapping geological strata.
 */

import { convertLengthToMeters } from './units.js';
import { reportSkippedRows } from './extract-coverage.js';
import {
  Ags4Error,
  type Ags4Borehole,
  type Ags4Document,
  type Ags4GroupData,
  type Ags4Sample,
  type Ags4Stratum,
  type Ags4TestRecord,
  type Ags4Warning,
} from './types.js';

/** Supported AGS 4 in-situ and laboratory test groups. */
export const SUPPORTED_AGS4_TEST_GROUPS: readonly string[] = Object.freeze([
  'ISPT',
  'LNMC',
  'LLPL',
  'LDEN',
  'TRIG',
  'TRIT',
  'GCHM',
  'SCPT',
  'IVAN',
]);

const DEPTH_EPS = 1e-6;

const TEST_DEPTH_HEADINGS: Readonly<Record<string, readonly string[]>> = {
  ISPT: ['ISPT_TOP'],
  SCPT: ['SCPT_DPTH'],
  IVAN: ['IVAN_DPTH'],
  LNMC: ['SPEC_DPTH', 'SAMP_TOP'],
  LLPL: ['SPEC_DPTH', 'SAMP_TOP'],
  LDEN: ['SPEC_DPTH', 'SAMP_TOP'],
  TRIG: ['SPEC_DPTH', 'SAMP_TOP'],
  TRIT: ['SPEC_DPTH', 'SAMP_TOP'],
  GCHM: ['SPEC_DPTH', 'SAMP_TOP'],
};

function unitOf(group: Ags4GroupData, heading: string): string {
  const idx = group.headings.indexOf(heading);
  return idx >= 0 ? group.units[idx] : '';
}

function abbrOf(doc: Ags4Document, heading: string, code: string | undefined): string | undefined {
  if (!code) return undefined;
  const trimmed = code.trim();
  if (!trimmed) return undefined;
  return doc.abbreviations.get(heading.toUpperCase())?.get(trimmed) || undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Match a point depth or `[top, base]` interval against a borehole's strata. */
export function matchStrataByDepth(
  strata: readonly Ags4Stratum[],
  topDepth: number,
  baseDepth?: number,
): number[] {
  if (strata.length === 0) return [];
  const matched: number[] = [];

  if (baseDepth !== undefined && baseDepth > topDepth + DEPTH_EPS) {
    for (const s of strata) {
      const overlap = Math.min(baseDepth, s.baseDepth) - Math.max(topDepth, s.topDepth);
      if (overlap > DEPTH_EPS) matched.push(s.index);
    }
    return matched;
  }

  for (let i = 0; i < strata.length; i += 1) {
    const s = strata[i];
    const withinTop = topDepth >= s.topDepth - DEPTH_EPS;
    const strictlyAboveBase = topDepth < s.baseDepth - DEPTH_EPS;
    const onBase = Math.abs(topDepth - s.baseDepth) <= DEPTH_EPS;
    const continuedBelow = onBase && strata.some(
      (other, j) => j !== i && other.topDepth <= s.baseDepth + DEPTH_EPS && other.baseDepth > s.baseDepth + DEPTH_EPS,
    );
    if (withinTop && (strictlyAboveBase || (onBase && !continuedBelow))) {
      matched.push(s.index);
    }
  }
  return matched;
}

export function extractSamples(
  doc: Ags4Document,
  boreholesById: ReadonlyMap<string, Ags4Borehole>,
  strataByBorehole: ReadonlyMap<string, readonly Ags4Stratum[]>,
  warnings: Ags4Warning[],
  warnedUnits: Set<string>,
): Ags4Sample[] {
  const group = doc.groups.get('SAMP');
  if (!group) return [];

  const samples: Ags4Sample[] = [];
  const topUnit = unitOf(group, 'SAMP_TOP');
  const baseUnit = unitOf(group, 'SAMP_BASE');
  // AGS 4 names are SAMP_SDIA and SAMP_DTIM; files also carry the older SAMP_DIA and SAMP_DATE.
  const sdiaUnit = unitOf(group, 'SAMP_SDIA');
  const diaUnit = unitOf(group, 'SAMP_DIA');
  let skippedMissingTop = 0;
  let firstSkippedTopLine: number | undefined;

  for (let i = 0; i < group.rows.length; i += 1) {
    const row = group.rows[i];
    const line = group.rowLines[i];
    const locaId = nonEmpty(row['LOCA_ID']);
    if (!locaId || !boreholesById.has(locaId)) {
      warnings.push({
        code: 'AGS4_ORPHAN_ROW',
        group: 'SAMP',
        line,
        message: `SAMP row at line ${line} references unknown LOCA_ID "${locaId ?? ''}" and was skipped.`,
      });
      continue;
    }

    const rawTop = nonEmpty(row['SAMP_TOP']);
    if (!rawTop) {
      skippedMissingTop += 1;
      if (firstSkippedTopLine === undefined) firstSkippedTopLine = line;
      continue;
    }
    const topDepth = convertLengthToMeters(rawTop, topUnit, { group: 'SAMP', heading: 'SAMP_TOP', line }, warnings, warnedUnits);
    if (topDepth < 0) {
      throw new Ags4Error('INVALID_DEPTH', `SAMP row for "${locaId}" at line ${line} has negative SAMP_TOP (${rawTop})`, { group: 'SAMP', line });
    }
    const rawBase = nonEmpty(row['SAMP_BASE']);
    const baseDepth = rawBase
      ? convertLengthToMeters(rawBase, baseUnit, { group: 'SAMP', heading: 'SAMP_BASE', line }, warnings, warnedUnits)
      : undefined;
    if (baseDepth !== undefined && baseDepth < topDepth) {
      throw new Ags4Error(
        'INVALID_DEPTH',
        `SAMP row for "${locaId}" at line ${line} has SAMP_BASE (${baseDepth} m) shallower than SAMP_TOP (${topDepth} m)`,
        { group: 'SAMP', line },
      );
    }
    const rawSdia = nonEmpty(row['SAMP_SDIA']);
    const rawDia = nonEmpty(row['SAMP_DIA']);
    const sdiaMeters = rawSdia
      ? convertLengthToMeters(rawSdia, sdiaUnit, { group: 'SAMP', heading: 'SAMP_SDIA', line }, warnings, warnedUnits)
      : undefined;
    const diaMeters = rawDia
      ? convertLengthToMeters(rawDia, diaUnit, { group: 'SAMP', heading: 'SAMP_DIA', line }, warnings, warnedUnits)
      : undefined;
    if (sdiaMeters !== undefined && sdiaMeters <= 0) {
      throw new Ags4Error('INVALID_NUMBER', `SAMP row for "${locaId}" at line ${line} has non-positive SAMP_SDIA (${rawSdia})`, { group: 'SAMP', line });
    }
    if (diaMeters !== undefined && diaMeters <= 0) {
      throw new Ags4Error('INVALID_NUMBER', `SAMP row for "${locaId}" at line ${line} has non-positive SAMP_DIA (${rawDia})`, { group: 'SAMP', line });
    }
    if (sdiaMeters !== undefined && diaMeters !== undefined && Math.abs(sdiaMeters - diaMeters) > 1e-6) {
      const sdiaLabel = sdiaUnit.trim() ? `${rawSdia} ${sdiaUnit.trim()}` : rawSdia!;
      const diaLabel = diaUnit.trim() ? `${rawDia} ${diaUnit.trim()}` : rawDia!;
      warnings.push({
        code: 'AGS4_DUPLICATE_FIELD',
        group: 'SAMP',
        line,
        message: `SAMP row for "${locaId}" at line ${line} fills both SAMP_SDIA (${sdiaLabel}) and SAMP_DIA (${diaLabel}); using SAMP_SDIA.`,
      });
    }
    const diameterMeters = sdiaMeters ?? diaMeters;

    const rawDtim = nonEmpty(row['SAMP_DTIM']);
    const rawDate = nonEmpty(row['SAMP_DATE']);
    if (rawDtim && rawDate && rawDtim !== rawDate) {
      warnings.push({
        code: 'AGS4_DUPLICATE_FIELD',
        group: 'SAMP',
        line,
        message: `SAMP row for "${locaId}" at line ${line} fills both SAMP_DTIM ("${rawDtim}") and SAMP_DATE ("${rawDate}"); using SAMP_DTIM.`,
      });
    }

    const sampleType = nonEmpty(row['SAMP_TYPE']);
    const matchedStratumIndices = matchStrataByDepth(strataByBorehole.get(locaId) ?? [], topDepth, baseDepth);

    samples.push({
      index: samples.length,
      locaId,
      topDepth,
      baseDepth,
      reference: nonEmpty(row['SAMP_REF']),
      sampleType,
      sampleTypeDescription: abbrOf(doc, 'SAMP_TYPE', sampleType),
      sampleId: nonEmpty(row['SAMP_ID']),
      date: rawDtim ?? rawDate,
      description: nonEmpty(row['SAMP_DESC']),
      condition: nonEmpty(row['SAMP_COND']),
      diameterMeters,
      remarks: nonEmpty(row['SAMP_REM']),
      depthUnit: topUnit.trim() || 'm',
      matchedStratumIndices,
      lineNumber: line,
    });
  }
  reportSkippedRows('SAMP', 'SAMP_TOP', skippedMissingTop, firstSkippedTopLine, warnings);
  return samples;
}

interface SampleLookupIndex {
  readonly byBorehole: Map<string, Ags4Sample[]>;
  readonly byBoreholeAndId: Map<string, Ags4Sample>;
  /** Global `SAMP_ID` lookup for AGS 4.1.1 §5.4 lab rows that omit `LOCA_ID`; `null` marks ambiguity. */
  readonly byGlobalId: Map<string, Ags4Sample | null>;
}

function buildSampleIndex(samples: readonly Ags4Sample[]): SampleLookupIndex {
  const byBorehole = new Map<string, Ags4Sample[]>();
  const byBoreholeAndId = new Map<string, Ags4Sample>();
  const byGlobalId = new Map<string, Ags4Sample | null>();
  for (const sample of samples) {
    const list = byBorehole.get(sample.locaId);
    if (list) list.push(sample);
    else byBorehole.set(sample.locaId, [sample]);
    if (sample.sampleId) {
      const key = `${sample.locaId}\0${sample.sampleId}`;
      if (!byBoreholeAndId.has(key)) byBoreholeAndId.set(key, sample);
      const prev = byGlobalId.get(sample.sampleId);
      if (prev === undefined) byGlobalId.set(sample.sampleId, sample);
      else if (prev !== null && prev.locaId !== sample.locaId) byGlobalId.set(sample.sampleId, null);
    }
  }
  return { byBorehole, byBoreholeAndId, byGlobalId };
}

function findMatchingSample(
  sampleIndex: SampleLookupIndex,
  locaId: string,
  sampleId: string | undefined,
  sampleRef: string | undefined,
  sampleType: string | undefined,
  sampleTopDepth: number | undefined,
): Ags4Sample | undefined {
  if (sampleId) {
    const byId = sampleIndex.byBoreholeAndId.get(`${locaId}\0${sampleId}`);
    if (byId) return byId;
  }
  // Never match on SAMP_TYPE alone (many samples in a borehole share a type like U100 or D).
  if (!sampleRef && sampleTopDepth === undefined) return undefined;
  const bhSamples = sampleIndex.byBorehole.get(locaId);
  if (!bhSamples) return undefined;
  return bhSamples.find((s) => {
    if (sampleRef && s.reference !== sampleRef) return false;
    if (sampleType && s.sampleType !== sampleType) return false;
    if (sampleTopDepth !== undefined && Math.abs(s.topDepth - sampleTopDepth) > 1e-4) return false;
    return true;
  });
}

export function extractTests(
  doc: Ags4Document,
  boreholesById: ReadonlyMap<string, Ags4Borehole>,
  strataByBorehole: ReadonlyMap<string, readonly Ags4Stratum[]>,
  samples: readonly Ags4Sample[],
  warnings: Ags4Warning[],
  warnedUnits: Set<string>,
): Ags4TestRecord[] {
  const tests: Ags4TestRecord[] = [];
  const sampleIndex = buildSampleIndex(samples);

  for (const groupName of SUPPORTED_AGS4_TEST_GROUPS) {
    const group = doc.groups.get(groupName);
    if (!group) continue;

    const depthHeadings = TEST_DEPTH_HEADINGS[groupName] ?? [];
    const sampTopUnit = unitOf(group, 'SAMP_TOP');

    for (let i = 0; i < group.rows.length; i += 1) {
      const row = group.rows[i];
      const line = group.rowLines[i];
      const sampleId = nonEmpty(row['SAMP_ID']);
      let locaId = nonEmpty(row['LOCA_ID']);
      let sampleByIdOnly: Ags4Sample | undefined;
      if (!locaId && sampleId) {
        const resolved = sampleIndex.byGlobalId.get(sampleId);
        if (resolved) {
          locaId = resolved.locaId;
          sampleByIdOnly = resolved;
        }
      }
      if (!locaId || !boreholesById.has(locaId)) {
        warnings.push({
          code: 'AGS4_ORPHAN_ROW',
          group: groupName,
          line,
          message: sampleId && sampleIndex.byGlobalId.get(sampleId) === null
            ? `${groupName} row at line ${line} omits LOCA_ID and SAMP_ID "${sampleId}" matches multiple boreholes; row was skipped.`
            : `${groupName} row at line ${line} references unknown LOCA_ID "${locaId ?? ''}" and was skipped.`,
        });
        continue;
      }

      let depth: number | undefined;
      let depthUnit: string | undefined;
      for (const dh of depthHeadings) {
        const raw = nonEmpty(row[dh]);
        if (raw) {
          const u = unitOf(group, dh);
          depth = convertLengthToMeters(raw, u, { group: groupName, heading: dh, line }, warnings, warnedUnits);
          if (depth < 0) {
            throw new Ags4Error(
              'INVALID_DEPTH',
              `${groupName} row for "${locaId}" at line ${line} has negative ${dh} (${raw})`,
              { group: groupName, line },
            );
          }
          depthUnit = u.trim() || 'm';
          break;
        }
      }

      const rawSampTop = nonEmpty(row['SAMP_TOP']);
      const sampleTopDepth = rawSampTop
        ? convertLengthToMeters(rawSampTop, sampTopUnit, { group: groupName, heading: 'SAMP_TOP', line }, warnings, warnedUnits)
        : undefined;
      if (sampleTopDepth !== undefined && sampleTopDepth < 0) {
        throw new Ags4Error(
          'INVALID_DEPTH',
          `${groupName} row for "${locaId}" at line ${line} has negative SAMP_TOP (${rawSampTop})`,
          { group: groupName, line },
        );
      }
      const sampleRef = nonEmpty(row['SAMP_REF']);
      const sampleType = nonEmpty(row['SAMP_TYPE']);

      const matchedSample = sampleByIdOnly ?? findMatchingSample(sampleIndex, locaId, sampleId, sampleRef, sampleType, sampleTopDepth);
      const effectiveDepth = depth ?? matchedSample?.topDepth;
      const matchedStratumIndices = effectiveDepth !== undefined
        ? matchStrataByDepth(strataByBorehole.get(locaId) ?? [], effectiveDepth)
        : matchedSample?.matchedStratumIndices ?? [];

      const values: Array<{ heading: string; rawValue: string; unit: string; agsType: string }> = [];
      for (let c = 0; c < group.headings.length; c += 1) {
        const heading = group.headings[c];
        const rawValue = nonEmpty(row[heading]);
        if (rawValue === undefined || heading === 'LOCA_ID') continue;
        values.push({ heading, rawValue, unit: group.units[c], agsType: group.types[c] });
      }

      tests.push({
        index: tests.length,
        group: groupName,
        locaId,
        depth: effectiveDepth,
        depthUnit: depthUnit ?? matchedSample?.depthUnit,
        sampleRef: sampleRef ?? matchedSample?.reference,
        sampleType: sampleType ?? matchedSample?.sampleType,
        sampleId: sampleId ?? matchedSample?.sampleId,
        sampleTopDepth,
        matchedSampleIndex: matchedSample?.index,
        matchedStratumIndices,
        values,
        lineNumber: line,
      });
    }
  }
  return tests;
}
