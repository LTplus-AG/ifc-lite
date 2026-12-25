/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Completeness diagnostics for mapped AGS 4 groups:
 * - Reports filled columns inside mapped groups that are not written to IFC4X3.
 * - Reports counts of rows skipped inside mapped groups because a required
 *   depth/diameter/reading cell was empty.
 */

import type { Ags4Borehole, Ags4Document, Ags4UnusedGroup, Ags4Warning } from './types.js';

/** Emit warnings for HDIA rows referencing unknown boreholes or missing HDIA_DIAM. */
export function reportHdiaOrphansAndSkips(
  doc: Ags4Document,
  boreholesById: ReadonlyMap<string, Ags4Borehole>,
  warnings: Ags4Warning[],
): void {
  const hdiaGroup = doc.groups.get('HDIA');
  if (!hdiaGroup) return;
  let skippedMissingDiam = 0;
  let firstSkippedDiamLine: number | undefined;
  for (let i = 0; i < hdiaGroup.rows.length; i += 1) {
    const row = hdiaGroup.rows[i];
    const line = hdiaGroup.rowLines[i];
    const id = row['LOCA_ID']?.trim();
    if (!id || !boreholesById.has(id)) {
      warnings.push({
        code: 'AGS4_ORPHAN_ROW',
        group: 'HDIA',
        line,
        message: `HDIA row at line ${line} references unknown LOCA_ID "${id ?? ''}" and was skipped.`,
      });
    } else if (!row['HDIA_DIAM']?.trim()) {
      skippedMissingDiam += 1;
      if (firstSkippedDiamLine === undefined) firstSkippedDiamLine = line;
    }
  }
  reportSkippedRows('HDIA', 'HDIA_DIAM', skippedMissingDiam, firstSkippedDiamLine, warnings);
}

/** Collect all groups not in `usedGroups` and emit the summary `AGS4_UNUSED_GROUPS` warning. */
export function collectUnusedGroups(
  doc: Ags4Document,
  usedGroups: ReadonlySet<string>,
  warnings: Ags4Warning[],
): Ags4UnusedGroup[] {
  const unusedGroups: Ags4UnusedGroup[] = [];
  for (const groupName of doc.groupOrder) {
    if (usedGroups.has(groupName)) continue;
    const g = doc.groups.get(groupName);
    if (!g) continue;
    unusedGroups.push({
      group: groupName,
      rowCount: g.rows.length,
      headings: g.headings,
      reason: `AGS 4 group "${groupName}" is not mapped to IFC4X3 by this converter`,
    });
  }
  if (unusedGroups.length > 0) {
    warnings.push({
      code: 'AGS4_UNUSED_GROUPS',
      message:
        `Unused AGS 4 groups (${unusedGroups.length}): `
        + unusedGroups.map((u) => `${u.group} (${u.rowCount} rows)`).join(', '),
    });
  }
  return unusedGroups;
}

/** Headings whose values are written to IFC4X3 for each non-test mapped group. */
export const WRITTEN_HEADINGS_BY_GROUP: Readonly<Record<string, ReadonlySet<string>>> = {
  PROJ: new Set(['PROJ_ID', 'PROJ_NAME', 'PROJ_LOC', 'PROJ_CLNT', 'PROJ_CONT', 'PROJ_ENG']),
  TRAN: new Set(['TRAN_ISNO', 'TRAN_DATE', 'TRAN_PROD', 'TRAN_AGS']),
  LOCA: new Set([
    'LOCA_ID', 'LOCA_TYPE', 'LOCA_STAT',
    'LOCA_NATE', 'LOCA_NATN', 'LOCA_LOCX', 'LOCA_LOCY',
    'LOCA_FDEP', 'LOCA_GREF', 'LOCA_LREF', 'LOCA_NATD', 'LOCA_DATM',
    'LOCA_STAR', 'LOCA_ENDD', 'LOCA_PURP', 'LOCA_TERM', 'LOCA_REM',
  ]),
  HDIA: new Set(['LOCA_ID', 'HDIA_DIAM']),
  GEOL: new Set([
    'LOCA_ID', 'GEOL_TOP', 'GEOL_BASE', 'GEOL_DESC', 'GEOL_LEG',
    'GEOL_GEOL', 'GEOL_GEO2', 'GEOL_STAT', 'GEOL_BGS', 'GEOL_FORM', 'GEOL_REM',
  ]),
  SAMP: new Set([
    'LOCA_ID', 'SAMP_TOP', 'SAMP_BASE', 'SAMP_REF', 'SAMP_TYPE', 'SAMP_ID',
    'SAMP_DTIM', 'SAMP_DATE', 'SAMP_DESC', 'SAMP_COND', 'SAMP_SDIA', 'SAMP_DIA', 'SAMP_REM',
  ]),
  WSTG: new Set(['LOCA_ID', 'WSTG_DPTH', 'WSTG_POST', 'WSTG_CAS', 'WSTG_DTIM', 'WSTG_REM']),
  WSTD: new Set(['LOCA_ID', 'WSTG_DPTH', 'WSTD_POST', 'WSTG_CAS', 'WSTG_DTIM', 'WSTD_NMIN', 'WSTD_REM']),
  MONG: new Set(['LOCA_ID', 'MONG_ID', 'MONG_DIS', 'MONG_TYPE', 'MONG_TRZ', 'MONG_BRZ']),
  MOND: new Set(['LOCA_ID', 'MONG_ID', 'MONG_DIS', 'MOND_TYPE', 'MOND_DTIM', 'MOND_RDNG', 'MOND_UNIT', 'MOND_REM']),
};

/** Emit one `AGS4_SKIPPED_ROWS` warning when rows in a mapped group lacked a required value. */
export function reportSkippedRows(
  group: string,
  heading: string,
  count: number,
  firstLine: number | undefined,
  warnings: Ags4Warning[],
): void {
  if (count <= 0) return;
  const at = firstLine !== undefined ? ` (first at line ${firstLine})` : '';
  warnings.push({
    code: 'AGS4_SKIPPED_ROWS',
    group,
    line: firstLine,
    message: `${group}: skipped ${count} row(s) missing required ${heading}${at}.`,
  });
}

/**
 * Scan mapped AGS 4 groups and emit one `AGS4_UNWRITTEN_COLUMNS` warning per
 * group that carries non-empty values in columns not written to IFC4X3.
 */
export function warnUnwrittenFilledColumns(
  doc: Ags4Document,
  chosenLocaElevHeading: string,
  warnings: Ags4Warning[],
): void {
  for (const groupName of doc.groupOrder) {
    const written = WRITTEN_HEADINGS_BY_GROUP[groupName];
    if (!written) continue;
    const group = doc.groups.get(groupName);
    if (!group || group.rows.length === 0) continue;

    const unwritten: string[] = [];
    for (const heading of group.headings) {
      if (written.has(heading)) continue;
      if (groupName === 'LOCA' && heading === chosenLocaElevHeading) continue;
      let filled = 0;
      for (const row of group.rows) {
        const val = row[heading];
        if (val !== undefined && val.trim() !== '') filled += 1;
      }
      if (filled > 0) unwritten.push(`${heading} (${filled} row${filled === 1 ? '' : 's'})`);
    }
    if (unwritten.length > 0) {
      warnings.push({
        code: 'AGS4_UNWRITTEN_COLUMNS',
        group: groupName,
        line: group.lineNumber,
        message: `${groupName} has filled column(s) not written to IFC4X3: ${unwritten.join(', ')}.`,
      });
    }
  }
}
