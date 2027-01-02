/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Face, Metric, Study, Surface } from './types';

const palette = [[40,54,99], [40,122,152], [84,189,160], [243,216,103], [226,122,50]];
const legendStops = palette.map(rgb => `rgb(${rgb.join(',')})`);
export const solarLegendGradient = `linear-gradient(90deg,${legendStops.join(',')})`;

export function colour(value: number, [low, high]: [number, number]): [number, number, number] {
  if (![value, low, high].every(Number.isFinite)) return [98, 107, 120];
  const t = Math.min(1, Math.max(0, (value - low) / (high - low || 1))) * 4;
  const i = Math.min(3, Math.floor(t));
  const channel = (c: number) => Math.round(palette[i][c] + (t-i)*(palette[i+1][c]-palette[i][c]));
  return [channel(0), channel(1), channel(2)];
}
export const units = { hours: 'h', shadow: 'h', ifcShadow:'h', buildingShadow:'h', terrainShadow:'h', ifcAcLoss:'kWh AC / 430 W', buildingAcLoss:'kWh AC / 430 W', terrainAcLoss:'kWh AC / 430 W', direct: 'kWh/m²', diffuse: 'kWh/m²', total: 'kWh/m²', ac: 'kWh AC / 430 W' };
export const area = (f: Pick<Face, 'areas'>) => f.areas.reduce((a,b) => a+b, 0);
export const yieldAc = (s: Study) => s.placements.reduce((sum,p) => sum+p.energy, 0);
export function mean(f: Pick<Surface, 'areas' | 'values'>, metric: Metric) {
  const values = f.values[metric];
  if (!values) return NaN;
  let total = 0, weight = 0;
  for (let i = 0; i < f.areas.length; i++) {
    const a = f.areas[i];
    if (!(a > 0) || !Number.isFinite(a) || !Number.isFinite(values[i])) continue;
    total += a * values[i];
    weight += a;
  }
  return weight ? total / weight : NaN;
}
type MetricStudy = { metric: Metric; faces: Pick<Surface, 'areas' | 'values'>[] };

export function domain(study: MetricStudy, compare?: MetricStudy | null): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const s of [study, compare]) for (const f of s?.faces ?? []) {
    const values = f.values[study.metric];
    if (!values) continue;
    for (let i=0; i<values.length; i++) if (f.areas[i]>0 && Number.isFinite(values[i])) {
      lo = Math.min(lo, values[i]);
      hi = Math.max(hi, values[i]);
    }
  }
  if (!Number.isFinite(lo)) return [0, 1];
  return [Math.floor(lo), Math.max(Math.floor(lo)+1, Math.ceil(hi))];
}
export function matches(a: Face, b: Face) {
  // Without a GlobalId, coincident geometry only identifies the same local entity.
  const sameEntity = a.guid === b.guid && (a.guid.trim() !== '' || (a.model === b.model && a.id === b.id));
  return sameEntity && a.cellSize === b.cellSize && a.nx === b.nx && a.ny === b.ny &&
    Math.abs(a.width-b.width)<1e-4 && Math.abs(a.height-b.height)<1e-4 &&
    (['origin','u','v'] as const).every(k => a[k].every((n,i) => Math.abs(n-b[k][i])<1e-4))
    && a.triangles.length === b.triangles.length
    && a.triangles.every((n,i) => Math.abs(n-b.triangles[i])<1e-5)
    && a.areas.every((n,i) => Math.abs(n-b.areas[i])<1e-5);
}
export function equivalent(f: Face, s: Study) {
  const candidates = s.faces.filter(other => matches(f, other));
  return candidates.length===1 ? candidates[0] : undefined;
}
export function activeFace(study: Study) {
  return study.faces.find(f=>f.key===study.active) ?? study.faces[0];
}
