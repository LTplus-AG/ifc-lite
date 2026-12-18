/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { cellOrigin, cellPoints } from './cell-points.js';
import { daylightSchedule, energySchedule } from './exposure-time.js';
import { TriangleBvh } from './triangle-bvh.js';
import type { CellValues, Face, Source, StudyOptions, Surface, Vec3 } from '../types.js';

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

const skyDirections: Vec3[] = Array.from({ length: 256 }, (_, i) => {
  // Equal solid angles on the upper hemisphere, in viewer Y-up.
  const up = (i + 0.5) / 256;
  const azimuth = i * Math.PI * (3 - Math.sqrt(5));
  const horizontal = Math.sqrt(1 - up * up);
  return [horizontal * Math.cos(azimuth), up, horizontal * Math.sin(azimuth)];
});

function referenceAc(poa: number, temperature: number, wind: number): number {
  const cellTemperature = temperature + poa / (25 + 6.84 * wind);
  const dc = poa / 1000 * 430 * (1 - 0.0035 * (cellTemperature - 25));
  return Math.max(0, Math.min(400, dc * 0.9 * 0.96));
}

function emptyValues(length: number, energy: boolean): CellValues {
  const grid = () => new Array<number>(length).fill(0);
  const values: CellValues = { hours: grid(), shadow: grid() };
  if (energy) Object.assign(values, { direct: grid(), diffuse: grid(), total: grid(), ac: grid() });
  return values;
}

export function calculate(
  sources: Source[],
  faces: Face[],
  options: StudyOptions,
  progress: (fraction: number) => void,
): Surface[] {
  if (!Number.isFinite(options.step) || options.step <= 0 ||
      !Number.isInteger(options.minutes) || options.minutes < 1 || options.minutes > 60) {
    throw new RangeError('Invalid solar grid spacing or sample duration');
  }
  progress(0);
  if (!faces.length) {
    progress(1);
    return [];
  }

  const scene = new TriangleBvh(sources);
  const daylight = daylightSchedule(options);
  const energy = options.weather && energySchedule(options, options.weather);
  const totalCells = faces.reduce((sum, face) => sum + face.areas.length, 0);
  const progressStride = Math.max(1, Math.floor(totalCells / 200));
  let completed = 0;

  const surfaces = faces.map(face => {
    const { normal, areas } = face;
    const incident = daylight.filter(sample => dot(sample.direction, normal) > 0);
    const eligibleHours = incident.reduce((sum, sample) => sum + sample.hours, 0);
    const sky = energy ? skyDirections.map(direction => ({
      direction, cosine: dot(direction, normal),
    })).filter(sample => sample.cosine > 0) : [];
    const skyWeight = sky.reduce((sum, sample) => sum + sample.cosine, 0);
    const skyTilt = (1 + normal[1]) / 2;
    const ground = 0.2 * (1 - normal[1]) / 2;
    const cells = cellPoints(face, face.cellSize ?? options.step);
    const values = emptyValues(areas.length, energy !== undefined);
    const { direct, diffuse, total, ac } = values;
    const beam = energy?.map(sample => sample.direction ? Math.max(0, dot(sample.direction, normal)) * sample.dni : 0);

    for (let i = 0; i < areas.length; i++) {
      if (areas[i] > 0) {
        const x = cells[i * 2];
        const y = cells[i * 2 + 1];
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error(`Missing clipped geometry for solar face ${face.key}, cell ${i}`);
        }
        const origin = cellOrigin(face, x, y);
        let hours = 0;
        for (const sample of incident) {
          if (!scene.blocked(origin, sample.direction, face)) hours += sample.hours;
        }
        values.hours[i] = hours;
        values.shadow[i] = eligibleHours - hours;

        if (energy && beam && direct && diffuse && total && ac) {
          let visibleWeight = 0;
          for (const sample of sky) {
            if (!scene.blocked(origin, sample.direction, face)) visibleWeight += sample.cosine;
          }
          const skyFactor = skyWeight > 0 ? skyTilt * visibleWeight / skyWeight : 0;
          let directWh = 0, diffuseWh = 0, totalWh = 0, acWh = 0;
          for (let j = 0; j < energy.length; j++) {
            const { direction, hours, dhi, ghi, temperature, wind } = energy[j];
            const beamPoa = beam[j] > 0 && direction && !scene.blocked(origin, direction, face) ? beam[j] : 0;
            const diffusePoa = dhi * skyFactor;
            const poa = beamPoa + diffusePoa + ground * ghi;
            directWh += beamPoa * hours;
            diffuseWh += diffusePoa * hours;
            totalWh += poa * hours;
            acWh += referenceAc(poa, temperature, wind) * hours;
          }
          direct[i] = directWh / 1000;
          diffuse[i] = diffuseWh / 1000;
          total[i] = totalWh / 1000;
          ac[i] = acWh / 1000;
        }
      }
      completed++;
      if (completed < totalCells && completed % progressStride === 0) progress(completed / totalCells);
    }
    return { ...face, values };
  });
  progress(1);
  return surfaces;
}
