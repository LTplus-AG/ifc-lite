/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { openCog } from '@ifc-lite/geodata-ch';
import { elevationRangeClient, ElevationReadError } from './elevation-range.js';
import { planElevationWindow } from './elevation-window.js';
import type { ElevationBudget, ElevationCogSource, ElevationWindowOptions, ElevationWindowResult } from './elevation-types.js';

export const DEFAULT_ELEVATION_BUDGET: ElevationBudget = { maxRequests: 16, maxBytes: 2 * 1024 * 1024, maxSamples: 65536, maxDecodedBytes: 16 * 1024 * 1024 };

export interface ElevationReadUsage { requests: number; bytes: number; reservedBytes: number; samples: number; decodedBytes: number }

/** Source window decoding only: no terrain meshes, datum conversion or gap filling. */
export async function readPinnedElevationWindow(source: ElevationCogSource, options: ElevationWindowOptions, aggregate?: ElevationReadUsage): Promise<ElevationWindowResult> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const signal = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? (options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)) : options.signal;
  const budget = { ...DEFAULT_ELEVATION_BUDGET, ...options.budget };
  const client = elevationRangeClient(source, budget, options.fetch ?? globalThis.fetch, signal, options.transport, aggregate);
  const gap = (code: Extract<ElevationWindowResult, { kind: 'gap' }>['code'], message: string): ElevationWindowResult => ({ kind: 'gap', code, message, transport: { ...client.usage } });
  const rdNew = source.frame.crs === 'EPSG:28992' && source.frame.verticalCrs === 'EPSG:5709'
    && source.frame.horizontalUnitToMetres === 1;
  const geographic = source.frame.crs === 'EPSG:4326' && source.frame.verticalCrs === 'EPSG:3855'
    && source.frame.horizontalUnitToMetres === null;
  if ((!rdNew && !geographic) || source.frame.verticalUnitToMetres !== 1
    || source.frame.axes?.join(',') !== 'east,north,up'
    || !source.bounds.every(Number.isFinite) || source.bounds[0] > source.bounds[2] || source.bounds[1] > source.bounds[3]) {
    return gap('unsupported-raster', 'Expected a qualified WGS84/EGM2008 or RD New/NAP source frame');
  }
  const [west, south, east, north] = options.bounds;
  const index = options.imageIndex ?? (rdNew ? 0 : 3);
  const halo = options.haloPixels ?? 1;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || !Object.values(budget).every((v) => Number.isSafeInteger(v) && v > 0)
    || !options.bounds.every(Number.isFinite) || south > north || (geographic && (south < -90 || north > 90 || west < -180 || west > 180 || east < -180 || east > 180))
    || !Number.isSafeInteger(index) || index < 0 || index > 8 || !Number.isSafeInteger(halo) || halo < 0 || halo > 16) return gap('invalid-request', 'Invalid geographic window or finite budget');
  if (rdNew && west > east) return gap('invalid-request', 'RD New bounds must run west to east');
  if (west > east) return gap('dateline-split-required', 'Split a dateline AOI into separate source windows');
  if (geographic && (north > 85 || south < -85)) return gap('polar-outside-source', 'This finite source pilot does not qualify polar coverage');
  if (west < source.bounds[0] || south < source.bounds[1] || east > source.bounds[2] || north > source.bounds[3]) return gap('outside-source', 'Requested area is outside this pinned source tile; absence is not zero elevation');
  if (signal?.aborted) return gap('cancelled', 'Elevation read cancelled');
  try {
    const tiff = await openCog(client, source.url, { signal: signal });
    const base = await tiff.getImage(0);
    const image = index === 0 ? base : await tiff.getImage(index);
    const keys = base.getGeoKeys();
    const crsMatches = rdNew
      ? keys?.ProjectedCSTypeGeoKey === 28992 && (!keys.VerticalCSTypeGeoKey || keys.VerticalCSTypeGeoKey === 5709)
      : keys?.GeographicTypeGeoKey === 4326;
    if (!crsMatches || ![1, 2].includes(Number(keys?.GTRasterTypeGeoKey))
      || base.getFileDirectory().hasTag('ModelTransformation')) throw new ElevationReadError('unsupported-raster', 'Raster CRS or axis-aligned pixel interpretation does not match the qualified source');
    if (image.getSamplesPerPixel() !== 1) throw new ElevationReadError('unsupported-raster', 'Elevation raster must have one band');
    const tie = await base.getTiePoints();
    if (tie.length !== 1 || ![tie[0].x, tie[0].y, tie[0].i, tie[0].j].every(Number.isFinite)) throw new ElevationReadError('unsupported-raster', 'Raster needs one unambiguous affine tiepoint');
    const baseStep = base.getResolution();
    const step = image.getResolution(base);
    if (![...baseStep.slice(0, 2), ...step.slice(0, 2)].every((v) => Number.isFinite(v) && v !== 0)) throw new ElevationReadError('unsupported-raster', 'Invalid raster spacing');
    const area = Number(keys?.GTRasterTypeGeoKey) === 1;
    // TIFF point tiepoints locate a pixel centre; area tiepoints locate its edge.
    // Overviews share the base footprint, hence their centre shifts with spacing.
    const baseX = tie[0].x - tie[0].i * baseStep[0];
    const baseY = tie[0].y - tie[0].j * baseStep[1];
    const cornerX = baseX - (area ? 0 : baseStep[0] / 2);
    const cornerY = baseY - (area ? 0 : baseStep[1] / 2);
    if (rdNew && (!area || baseStep[0] !== 0.5 || baseStep[1] !== -0.5 || west < cornerX || north > cornerY
      || east > cornerX + baseStep[0] * base.getWidth() || south < cornerY + baseStep[1] * base.getHeight())) {
      throw new ElevationReadError('unsupported-raster', 'Qualified AHN raster must be north-up with 0.5 m area pixels covering the requested window');
    }
    const centre: [number, number] = [cornerX + step[0] / 2, cornerY + step[1] / 2];
    const spacing: [number, number] = [step[0], step[1]];
    const planned = planElevationWindow(centre, spacing, image.getWidth(), image.getHeight(), options.bounds, halo);
    if (!planned.origin.every(Number.isFinite)) throw new ElevationReadError('unsupported-raster', 'Raster sample origin is not finite');
    const [x0, y0, x1, y1] = planned.window;
    const width = x1 - x0, height = y1 - y0;
    if (width * height > budget.maxSamples - (aggregate?.samples ?? 0)) throw new ElevationReadError('budget-exceeded', 'Elevation sample budget exceeded before raster decode');
    const tileWidth = image.getTileWidth(), tileHeight = image.getTileHeight();
    const blocks = (Math.floor((x1 - 1) / tileWidth) - Math.floor(x0 / tileWidth) + 1)
      * (Math.floor((y1 - 1) / tileHeight) - Math.floor(y0 / tileHeight) + 1);
    const blockBytes = blocks * tileWidth * tileHeight * image.getBytesPerPixel();
    if (!Number.isSafeInteger(blockBytes) || blockBytes > budget.maxDecodedBytes - (aggregate?.decodedBytes ?? 0)) throw new ElevationReadError('budget-exceeded', 'Whole-block decoded byte budget exceeded before raster decode');
    if (aggregate) { aggregate.samples += width * height; aggregate.decodedBytes += blockBytes; }
    const raster = await image.readRasters({ window: planned.window, samples: [0], interleave: true, signal: signal });
    const noData = image.getGDALNoData() ?? base.getGDALNoData();
    const missingValue = noData !== null && raster instanceof Float32Array ? Math.fround(noData) : noData;
    const elevations = new Float32Array(width * height), nodata = new Uint8Array(width * height);
    for (let i = 0; i < elevations.length; i += 1) {
      const value = Number(raster[i]);
      elevations[i] = value;
      if (!Number.isFinite(elevations[i]) || value === missingValue) { elevations[i] = Number.NaN; nodata[i] = 1; }
    }
    return { kind: 'grid', transport: { ...client.usage }, grid: { width, height, origin: planned.origin, spacing, elevations, nodata,
      frame: source.frame, source, sampling: { imageIndex: index, pixelInterpretation: area ? 'area' : 'point', resampling: 'none', overviewResampling: index === 0 ? 'none' : source.overviewResampling, haloClipped: planned.haloClipped } } };
  } catch (error) {
    const failure = error instanceof ElevationReadError ? error : client.failure;
    if (failure) return gap(failure.code, failure.message);
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) return gap('cancelled', 'Elevation read cancelled');
    return gap('source-unavailable', error instanceof Error ? error.message : 'Elevation source could not be decoded');
  }
}
