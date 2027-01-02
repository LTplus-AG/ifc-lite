/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync, writeFileSync } from 'node:fs';
import { EPSG_INDEX, EPSG_INDEX_DATASET_VERSION } from '../src/generated/epsg-index.generated.js';
import { PRECISION_GRIDS } from '../../geo/src/precision-grid-table.js';
import { getEpsgCompoundComponents } from '../src/epsg-extents.js';
import { replaceShift, type Shift } from '../../../scripts/epsg-datum.js';
import { renderModule } from '../../../scripts/epsg-registry.js';
import { verifyDatumControls, worstError, type Controls, type Point } from './datum-controls.js';

interface Reference {
  code: number;
  name: string;
  dirs?: string[];
  unit: number;
  points?: { x: number; y: number; lon: number; lat: number; best: boolean; ball: boolean; op: number; acc: number }[];
}

const { systems, operations, areas }: {
  systems: Reference[];
  operations: (Shift | null)[];
  areas: Record<string, [west: number, south: number, east: number, north: number]>;
} = JSON.parse(readFileSync(process.argv[2], 'utf8'));

// PROJ can select a chain whose intermediate datum is local to another
// country. Check every step at the reference position, including inverse
// operations and areas crossing the antimeridian.
function withinOperation(lon: number, lat: number, step: string): boolean {
  const [west, south, east, north] = areas[step.replace(/^-/, '')];
  return lat >= south && lat <= north && (west <= east
    ? lon >= west && lon <= east : lon >= west || lon <= east);
}

const index = new Map(EPSG_INDEX.map(entry => [entry.code, entry]));
const shiftPath = new URL('../../../scripts/epsg-datum.generated.json', import.meta.url);
const previous: Record<string, Shift> = JSON.parse(readFileSync(shiftPath, 'utf8'));
const shifts: Record<string, Shift> = {};
const controls: Controls = {};
const summary = [];
const uncertain = new Set<number>();
const zeroTranslations = new Set<number>();
const residuals: Record<string, number> = {};
const accuracies: Record<string, number> = {};
for (const system of systems) {
  const code = String(system.code);
  const entry = index.get(code);
  const all = system.points ?? [];
  const status = !all.length ? 'no PROJ transformation'
    : system.dirs?.includes('west') ? 'axis order'
    : all.every(p => p.ball) ? 'ballpark only'
    : all.every(p => p.best && !p.ball) ? 'best' : 'grid or mixed';
  const row = { code, name: system.name, status, reason: '', before: Infinity, after: Infinity, candidates: 0 };
  summary.push(row);
  if (status !== 'axis order' && (status !== 'best' || !entry?.proj4)) uncertain.add(system.code);
  if (!entry?.proj4) { row.reason = 'no bundled projection'; continue; }
  if (status === 'axis order') continue;
  // The north-west sample of the North Macedonia box selects a neighbouring
  // operation. Keep all three islands for IGN72 Nuku Hiva, all are in scope.
  const validSample = (p: NonNullable<Reference['points']>[number]): boolean => {
    if (p.ball) return false;
    const steps = operations[p.op]?.operations ?? [];
    if ((code === '6204' || code === '9945') && steps.includes('9143')) return false;
    return steps.every(step => withinOperation(p.lon, p.lat, step));
  };
  // The true extent centre is always all[0]. Never treat a corner sample as
  // the centre when all[0] is missing, ballpark, or rejected by step bounds,
  // and always mark such systems uncertain even if all raw samples were best.
  const hasCentre = all.length > 0 && validSample(all[0]);
  if (!hasCentre) uncertain.add(system.code);
  const samples = all.filter(validSample);
  if (!samples.length) continue;
  const points: Point[] = samples.map(p => [p.x * system.unit, p.y * system.unit, p.lon, p.lat]);
  const candidates = new Set(samples.map(p => p.op));
  row.candidates = candidates.size;
  const original = entry.proj4;
  const before = worstError(entry, points);
  const centre = all[0];
  const beforeCentre = hasCentre && candidates.size > 1 ? worstError(entry, [points[0]]) : Infinity;
  let best = before;
  if (hasCentre && !original.includes('+nadgrids=@null')) {
    for (const op of candidates) {
      const shift = operations[op];
      if (!shift?.operations.length) continue;
      if (!shift.operations.every(step => withinOperation(centre.lon, centre.lat, step))) continue;
      const proj4 = replaceShift(original, shift);
      if (candidates.size > 1 && worstError({ ...entry, proj4 }, [points[0]]) > beforeCentre) continue;
      const error = worstError({ ...entry, proj4 }, points);
      // A second run starts with the corrections installed. Keep those pins.
      // AGD84's grid name contains spaces. Pin its offline operation too.
      const keepPin = (previous[code] && original === proj4) || entry.datum === 'AGD84';
      if (error < best - 1e-6 || (error === best && keepPin)) {
        best = error;
        shifts[code] = shift;
      }
    }
  }
  if (candidates.size > 1 || best > 0.1) uncertain.add(system.code);
  // A measured zero translation (for example NAD83, EPSG:1188) still
  // provides an approximation when a more local grid is unavailable.
  if (uncertain.has(system.code) && best < 0.1 && samples.length === all.length
    && samples.every(p => {
      const shift = operations[p.op];
      return shift?.operations.length && shift.towgs84.every(value => value === 0);
    })) zeroTranslations.add(system.code);
  if (Number.isFinite(best) && best > 0.01) residuals[code] = Math.ceil(best * 100) / 100;
  const accuracy = Math.max(...samples.map(p => p.acc));
  if ((uncertain.has(system.code) || PRECISION_GRIDS[code]) && samples.every(p => p.acc >= 0) && accuracy > 0) {
    accuracies[code] = accuracy;
  }
  row.before = before;
  row.after = best;
  if (!Number.isFinite(best)) { row.reason = 'no valid result'; continue; }
  if (best > 0.1) row.reason = code === '2000' ? 'geographic offsets'
    : code === '9311' ? 'missing sphere radius'
    : candidates.size > 1 ? 'regional operations' : 'projection residual';
  controls[code] = [Math.ceil(best * 1e6 + 1) / 1e6, ...points];
}
// RD Old and New share the same geographic base and operation.
if (shifts['28992']) {
  shifts['4289'] = shifts['28992'];
  // Native lon/lat at the independent RD New projection control in
  // packages/geo/src/precision-grids.test.ts. Never treat longlat as identity.
  const [, [x, y, lon, lat]] = controls['28992'];
  if (Math.hypot(x - 142863.9788134, y - 470673.1124919) > 0.001) {
    throw new Error('The RD New control moved. Refresh its native geographic input.');
  }
  controls['4289'] = [0.001, [5.21, 52.225, lon, lat]];
}
for (const entry of EPSG_INDEX) {
  if (entry.kind !== 'Compound' || !entry.proj4) continue;
  const parts = await getEpsgCompoundComponents(entry.code);
  if (!parts) continue;
  const { horizontal } = parts;
  if (uncertain.has(Number(horizontal)) || PRECISION_GRIDS[horizontal]) uncertain.add(Number(entry.code));
  if (zeroTranslations.has(Number(horizontal))) zeroTranslations.add(Number(entry.code));
  if (residuals[horizontal]) residuals[entry.code] = residuals[horizontal];
  if (accuracies[horizontal]) accuracies[entry.code] = accuracies[horizontal];
  if (!shifts[horizontal]) continue;
  const shift = shifts[parts.horizontal];
  const [, ...points] = controls[parts.horizontal];
  const error = worstError({ ...entry, proj4: replaceShift(entry.proj4, shift) }, points);
  if (error > worstError(entry, points) || !Number.isFinite(error)) {
    throw new Error(`EPSG:${entry.code} compound shift would regress`);
  }
  shifts[entry.code] = shift;
  controls[entry.code] = [Math.ceil(error * 1e6 + 1) / 1e6, ...points];
}

function save(path: string, data: object): void {
  writeFileSync(new URL(path, import.meta.url), JSON.stringify(data) + '\n');
}
const entries = EPSG_INDEX.map(entry => {
  const shift = shifts[entry.code];
  return shift && entry.proj4 ? { ...entry, proj4: replaceShift(entry.proj4, shift) } : entry;
});
// Check against the *previous* independent controls before writing any file.
verifyDatumControls(entries);
for (const code of Object.keys(shifts)) {
  if (!controls[code]) throw new Error(`EPSG:${code} has no independent control`);
}
verifyDatumControls(entries, false, controls);
writeFileSync(new URL('../src/generated/epsg-index.generated.ts', import.meta.url),
  renderModule(entries, EPSG_INDEX_DATASET_VERSION) + '\n');
writeFileSync(shiftPath, JSON.stringify(shifts) + '\n');
save('./fixtures/datum-controls.json', controls);
// The engine needs only membership. The two hosts format the measurements
// in their own UI. Keep them private to avoid adding a public package API.
const header = `/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Generated by packages/data/scripts/generate-datum-shifts.ts from offline PROJ 9.8.1.
// See packages/data/README.md for EPSG attribution, method and limitations.
`;
const uncertainCodes = [...uncertain].sort((a, b) => a - b);
writeFileSync(new URL('../../geo/src/datum-coverage.generated.ts', import.meta.url), header
  + `export const UNCERTAIN_DATUM = new Set<number>(${JSON.stringify(uncertainCodes.filter(c => !zeroTranslations.has(c)))});\n`
  + `export const ZERO_TRANSLATION = new Set<number>(${JSON.stringify(uncertainCodes.filter(c => zeroTranslations.has(c)))});\n`);
for (const dir of ['../../sdk/src/georef/doctor/', '../../../apps/viewer/src/lib/geo/']) {
  writeFileSync(new URL(dir + 'datum-errors.generated.ts', import.meta.url), header
    + `export const SAMPLE_ERROR: Record<number, number> = ${JSON.stringify(residuals)};\n`
    + `export const OPERATION_ACCURACY: Record<number, number> = ${JSON.stringify(accuracies)};\n`);
}
console.log(JSON.stringify(summary));
