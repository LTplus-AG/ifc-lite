/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import proj4 from 'proj4';
import { sanitizeProj4 } from '../../geo/src/sanitize-proj4.js';
import { projectedDefinitionInMetres } from '../../geo/src/proj4-utils.js';
import type { EpsgIndexEntry } from '../src/epsg-types.js';

export type Point = [xMetres: number, yMetres: number, lon: number, lat: number];
export type Controls = Record<string, [toleranceMetres: number, ...points: Point[]]>;
type Entry = Pick<EpsgIndexEntry, 'code' | 'proj4' | 'datum'>;

export function worstError(entry: Entry, points: Point[]): number {
  if (!entry.proj4) return Infinity;
  const { definition } = sanitizeProj4(entry.proj4, entry.code, entry.datum);
  const transform = proj4(projectedDefinitionInMetres(definition), 'WGS84');
  const rad = Math.PI / 180;
  let worst = 0;
  for (const [x, y, lon, lat] of points) {
    const [u, v] = transform.forward([x, y]);
    if (!(Math.abs(u) <= 180 && Math.abs(v) <= 90)) return Infinity;
    const h = Math.sin((v - lat) * rad / 2) ** 2
      + Math.cos(lat * rad) * Math.cos(v * rad) * Math.sin((u - lon) * rad / 2) ** 2;
    worst = Math.max(worst, 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h))));
  }
  return worst;
}

/** Fail before either index writer can replace the checked-in definitions (#16114). */
export function verifyDatumControls(
  entries: readonly Entry[], partial = false,
  controls: Controls = JSON.parse(readFileSync(new URL('./fixtures/datum-controls.json', import.meta.url), 'utf8')),
): void {
  if (Object.keys(controls).length < 4549) throw new Error('Incomplete PROJ controls');
  const byCode = new Map(entries.map(entry => [entry.code, entry]));
  const failures: string[] = [];
  for (const [code, [limit, ...points]] of Object.entries(controls)) {
    const entry = byCode.get(code);
    if (!entry && partial) continue;
    const error = entry && points.length ? worstError(entry, points) : Infinity;
    if (!(error <= limit)) failures.push(`EPSG:${code} ${error.toFixed(4)} m exceeds ${limit} m`);
  }
  if (failures.length) throw new Error(`${failures.length} datum regressions\n${failures.join('\n')}`);
}
