/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { loadEpsgIndex } from '@ifc-lite/data';
import { isExpressibleMapUnit } from '@ifc-lite/export';
import { inferMapUnitScaleFromLabel } from '@ifc-lite/parser';
import { epsgMapUnit, mapUnitName } from './epsg-map-unit';

/** Metres per unit as PROJ defines the names the index uses. */
const PROJ_UNITS: Record<string, number> = { m: 1, km: 1000, ft: 0.3048, 'us-ft': 1200 / 3937, link: 0.201168 };

it('every projected system of the EPSG index has a map unit the export writes, with the factor the index states', async () => {
  const projected = (await loadEpsgIndex()).filter((entry) => entry.kind === 'Projected');
  const surveyed = new Map<string, number>();
  for (const { code, unit, proj4 } of projected) {
    const name = epsgMapUnit(unit);
    assert.ok(isExpressibleMapUnit(name), `EPSG:${code} ${unit}`);
    const factor = /\+to_meter=(\S+)/.exec(proj4 ?? '')?.[1];
    const units = /\+units=(\S+)/.exec(proj4 ?? '')?.[1];
    const stated = factor !== undefined ? Number(factor) : units === undefined ? undefined : PROJ_UNITS[units];
    if (stated === undefined) continue;
    const metres = inferMapUnitScaleFromLabel(name);
    assert.ok(metres !== undefined && Math.abs(metres - stated) <= 1e-12 * stated, `EPSG:${code} ${unit}: ${metres}, the index says ${stated}`);
    if (factor !== undefined) surveyed.set(name, (surveyed.get(name) ?? 0) + 1);
  }
  assert.ok(surveyed.size >= 9, `the factors were compared, not skipped: ${[...surveyed.keys()].join(', ')}`);
});

it('a unit is named by its metres, and an unknown one is not', () => {
  assert.equal(mapUnitName(0.0254), 'INCH');
  assert.equal(mapUnitName(0.001), 'MILLIMETRE');
  assert.equal(mapUnitName(1200 / 3937), 'US SURVEY FOOT');
  assert.equal(mapUnitName(0.42), undefined);
  assert.equal(epsgMapUnit('US survey foot'), 'US SURVEY FOOT');
  assert.equal(epsgMapUnit('metre'), 'METRE');
  assert.equal(epsgMapUnit('furlong'), 'furlong');
});
