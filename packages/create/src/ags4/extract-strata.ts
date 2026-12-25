/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Extracts geological strata (`GEOL`) from a parsed `Ags4Document`, validates
 * depth intervals, sorts strata per borehole, and updates borehole effective depth.
 */

import type { GeotechnicalStratumPredefinedType } from '../ifc-creator-geotechnical.js';
import { convertLengthToMeters } from './units.js';
import {
  Ags4Error,
  type Ags4Borehole,
  type Ags4Document,
  type Ags4GroupData,
  type Ags4Stratum,
  type Ags4Warning,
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

function abbrOf(doc: Ags4Document, heading: string, code: string | undefined): string | undefined {
  if (!code) return undefined;
  const trimmed = code.trim();
  if (!trimmed) return undefined;
  return doc.abbreviations.get(heading.toUpperCase())?.get(trimmed) || undefined;
}

function classifyStratumType(
  geologyCode: string | undefined,
  description: string | undefined,
): GeotechnicalStratumPredefinedType {
  const code = (geologyCode ?? '').trim().toUpperCase();
  const desc = (description ?? '').trim().toUpperCase();
  if (!code && !desc) {
    return 'NOTDEFINED';
  }
  if (code === 'VOID' || code === 'CAVITY' || /\bVOID\b|\bCAVITY\b/.test(desc)) {
    return 'VOID';
  }
  if (code === 'WATER' || /^\s*WATER\b/.test(desc)) {
    return 'WATER';
  }
  if (/\bNO RECOVERY\b/.test(desc)) {
    return 'NOTDEFINED';
  }
  return 'SOLID';
}

/** Extract, validate, sort, and index `GEOL` strata per borehole. */
export function extractStrata(
  doc: Ags4Document,
  boreholes: Ags4Borehole[],
  boreholesById: ReadonlyMap<string, Ags4Borehole>,
  warnings: Ags4Warning[],
  warnedUnits: Set<string>,
): { strata: Ags4Stratum[]; strataByBorehole: Map<string, Ags4Stratum[]> } {
  const strata: Ags4Stratum[] = [];
  const strataByBorehole = new Map<string, Ags4Stratum[]>();
  const geolGroup = doc.groups.get('GEOL');

  if (geolGroup) {
    const topUnit = unitOf(geolGroup, 'GEOL_TOP');
    const baseUnit = unitOf(geolGroup, 'GEOL_BASE');

    for (let i = 0; i < geolGroup.rows.length; i += 1) {
      const row = geolGroup.rows[i];
      const line = geolGroup.rowLines[i];
      const locaId = nonEmpty(row['LOCA_ID']);
      const bh = locaId ? boreholesById.get(locaId) : undefined;
      if (!locaId || !bh) {
        warnings.push({
          code: 'AGS4_ORPHAN_ROW',
          group: 'GEOL',
          line,
          message: `GEOL row at line ${line} references unknown LOCA_ID "${locaId ?? ''}" and was skipped.`,
        });
        continue;
      }

      const topDepth = convertLengthToMeters(
        row['GEOL_TOP'] ?? '',
        topUnit,
        { group: 'GEOL', heading: 'GEOL_TOP', line },
        warnings,
        warnedUnits,
      );
      const baseDepth = convertLengthToMeters(
        row['GEOL_BASE'] ?? '',
        baseUnit,
        { group: 'GEOL', heading: 'GEOL_BASE', line },
        warnings,
        warnedUnits,
      );
      if (topDepth < 0 || baseDepth <= topDepth) {
        throw new Ags4Error(
          'INVALID_DEPTH',
          `GEOL row for "${locaId}" at line ${line} has invalid depth interval [${topDepth}, ${baseDepth}] m (requires 0 <= GEOL_TOP < GEOL_BASE)`,
          { group: 'GEOL', line },
        );
      }

      const legendCode = nonEmpty(row['GEOL_LEG']);
      const geologyCode = nonEmpty(row['GEOL_GEOL']);
      const description = nonEmpty(row['GEOL_DESC']);
      const stratum: Ags4Stratum = {
        index: -1,
        locaId,
        topDepth,
        baseDepth,
        thickness: baseDepth - topDepth,
        topElevation: bh.groundLevel - topDepth,
        baseElevation: bh.groundLevel - baseDepth,
        depthUnit: topUnit.trim() || 'm',
        description,
        legendCode,
        legendDescription: abbrOf(doc, 'GEOL_LEG', legendCode),
        geologyCode,
        geologyDescription: abbrOf(doc, 'GEOL_GEOL', geologyCode),
        geologyCode2: nonEmpty(row['GEOL_GEO2']),
        status: nonEmpty(row['GEOL_STAT']),
        bgsCode: nonEmpty(row['GEOL_BGS']),
        formation: nonEmpty(row['GEOL_FORM']),
        remarks: nonEmpty(row['GEOL_REM']),
        predefinedType: classifyStratumType(geologyCode, description),
        lineNumber: line,
      };
      const list = strataByBorehole.get(locaId);
      if (list) list.push(stratum);
      else strataByBorehole.set(locaId, [stratum]);
    }
  }

  for (const bh of boreholes) {
    const list = strataByBorehole.get(bh.locaId) ?? [];
    list.sort((a, b) => (a.topDepth - b.topDepth) || (a.baseDepth - b.baseDepth));
    let maxBase = 0;
    for (let i = 0; i < list.length; i += 1) {
      const s = list[i];
      s.index = strata.length;
      strata.push(s);
      if (s.baseDepth > maxBase) maxBase = s.baseDepth;
      if (i > 0 && list[i - 1].baseDepth > s.topDepth + 1e-6) {
        warnings.push({
          code: 'AGS4_STRATUM_OVERLAP',
          group: 'GEOL',
          line: s.lineNumber,
          message:
            `GEOL strata in "${bh.locaId}" overlap between [${list[i - 1].topDepth}, ${list[i - 1].baseDepth}] m `
            + `and [${s.topDepth}, ${s.baseDepth}] m.`,
        });
      }
    }
    if (maxBase > bh.effectiveDepth + 1e-6) {
      if (bh.finalDepth !== undefined) {
        warnings.push({
          code: 'AGS4_DEPTH_EXTENDED',
          group: 'GEOL',
          message:
            `Borehole "${bh.locaId}" GEOL base (${maxBase} m) exceeds LOCA_FDEP (${bh.finalDepth} m); `
            + `using ${maxBase} m for borehole axis depth.`,
        });
      }
      bh.effectiveDepth = maxBase;
    }
  }

  return { strata, strataByBorehole };
}
