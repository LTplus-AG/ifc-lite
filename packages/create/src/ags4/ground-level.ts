/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Chooses the one `LOCA` level column a file's borehole heights are read from.
 */

import { Ags4Error, type Ags4GroupData } from './types.js';

export type Ags4GroundLevelHeading = 'LOCA_GL' | 'LOCA_LOCZ';

/**
 * `LOCA_LOCZ` is a level to the local datum and `LOCA_GL` the ground level, so
 * one file must never mix them. National coordinates always use `LOCA_GL`.
 * Local coordinates use `LOCA_LOCZ` when every row has it, else `LOCA_GL` when
 * every row has it, else whichever single column is used at all.
 */
export function selectGroundLevelHeading(loca: Ags4GroupData): Ags4GroundLevelHeading {
  const has = (row: Readonly<Record<string, string>>, heading: string) => (row[heading] ?? '').trim() !== '';
  if (loca.rows.some((row) => has(row, 'LOCA_NATE') && has(row, 'LOCA_NATN'))) return 'LOCA_GL';

  const locz = loca.rows.filter((row) => has(row, 'LOCA_LOCZ')).length;
  if (locz === 0) return 'LOCA_GL';
  if (locz === loca.rows.length) return 'LOCA_LOCZ';
  const gl = loca.rows.filter((row) => has(row, 'LOCA_GL')).length;
  if (gl === loca.rows.length) return 'LOCA_GL';
  if (gl === 0) return 'LOCA_LOCZ';
  throw new Ags4Error(
    'CONFLICTING_CRS',
    `LOCA rows mix levels to the local datum (LOCA_LOCZ in ${locz} of ${loca.rows.length} rows) with ground levels `
    + `(LOCA_GL in ${gl} of ${loca.rows.length} rows); fill one of the two columns for every borehole`,
    { group: 'LOCA', line: loca.lineNumber },
  );
}
