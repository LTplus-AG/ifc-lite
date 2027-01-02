/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * From EVRF2000 Austria (EPSG:9274) to the heights that Austrian projects use.
 *
 * The BEV's Höhen-Grid holds, in metres, `EVRF2000 height - Trieste height (EPSG:5778)`, as its product page
 * and its interface description of 2012 define it. EPSG:9275 adds the same values to a Trieste height. They run
 * from -0.49 m near Vienna to +0.20 m in the high Alps, so there is no constant that could replace them.
 * Wiener Null (EPSG:8881) is defined as 156.68 m above the zero of the Trieste heights.
 */

import { createCrsEngine } from '@ifc-lite/geo';
import type { SiteContextAttribution } from '../attribution.js';
import { inflateMember } from './zip-member.js';

/** The height systems the terrain comes in, the published one last. */
export type AustrianHeights = 'EPSG:5778' | 'EPSG:8881' | 'EPSG:9274';

export const HEIGHT_GRID_URL = 'https://data.bev.gv.at/download/Hoehen_Grid/Hoehen_Grid_GeoTIFF.zip';
/** Stated by the BEV for the grid (1 sigma) and by EPSG for the operation. */
export const HEIGHT_GRID_ACCURACY = 0.05;
export const HEIGHT_GRID_CREDIT: SiteContextAttribution = {
  datasetId: 'hoehen-grid', text: 'Bundesamt für Eich- und Vermessungswesen (BEV), Höhen-Grid 07.02.2012', licence: 'CC BY 4.0',
  termsUrl: 'https://www.bev.gv.at/Services/Produkte/Grundlagenvermessung/Hoehen-Grid.html',
  restrictions: ['Name the BEV, link the licence https://creativecommons.org/licenses/by/4.0/ and state changes: the terrain heights are converted with this grid.'],
  termsVerifiedOn: '2026-12-23',
};

/** Metres from the zero of the Trieste heights up to Wiener Null, by definition. */
export const WIENER_NULL = 156.68;
const MEMBER = 'GV_Hoehengrid_V1.tif';
/** The archive has 1.4 MB and the raster in it 3.2 MB. */
const MAX_ARCHIVE = 2 * 1024 * 1024, MAX_RASTER = 4 * 1024 * 1024;
/** The published raster: samples every 22.5" by 15", the first one at 9.5° E, 49.05° N of the national datum MGI. */
const COLUMNS = 1231, ROWS = 649, WEST = 9.5, NORTH = 49.05, STEP_EAST = 22.5 / 3600, STEP_NORTH = 15 / 3600;
/** Beyond every published value; the samples without one hold 9999. */
const MAX_SHIFT = 1;

/** The one member the archive is read for, by its entry in the directory at the end. */
function findMember(zip: Uint8Array) {
  const unknown = () => new Error('not the published archive');
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw unknown();
  const text = (at: number, length: number) => new TextDecoder().decode(zip.subarray(at, at + length));
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0 && at + 46 <= end && view.getUint32(at, true) === 0x02014b50; left--) {
    const nameLength = view.getUint16(at + 28, true);
    if (text(at + 46, nameLength) === MEMBER) {
      const packed = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true), local = view.getUint32(at + 42, true);
      if (view.getUint16(at + 10, true) !== 8 || size > MAX_RASTER || local + 30 > end || view.getUint32(local, true) !== 0x04034b50) throw unknown();
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      if (start + packed > end) throw unknown();
      return { compressed: zip.subarray(start, start + packed), size, checksum: view.getUint32(at + 16, true) };
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  throw unknown();
}

async function collect(chunks: AsyncIterable<Uint8Array>, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of chunks) {
    length += chunk.length;
    if (length > limit) throw new RangeError('larger than published');
    parts.push(chunk);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

async function* read(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) yield next.value;
  } finally {
    await reader.cancel().catch(() => { /* swallow-ok: cleanup only; an error from the read itself is already on its way */ });
  }
}

const mix = (a: number, b: number, part: number) => a + (b - a) * part;

export interface HeightGrid {
  /**
   * For an area of at most a few kilometres in EPSG:3035: the metres to take from an EVRF2000 height at a position in it.
   * NaN where the grid has no value on every side. Positions between the corners of the area are linear, within 0.1 m.
   */
  within(area: readonly [west: number, south: number, east: number, north: number]): (east: number, north: number) => number;
  etag: string | null;
}

/** Reads the BEV's grid. It is one small file for the whole country, so the request does not tell where the site is. */
export async function loadHeightGrid(heights: Exclude<AustrianHeights, 'EPSG:9274'>,
  { signal, fetch, usage }: { signal: AbortSignal; fetch: typeof globalThis.fetch; usage: { requests: number; bytes: number } }): Promise<HeightGrid> {
  usage.requests++;
  // Unchanged since 2012 and planned to stay so: the browser may keep it.
  const response = await fetch(HEIGHT_GRID_URL, { signal, cache: 'default' });
  if (!response.body) throw new Error('an empty height grid');
  const zip = await collect(read(response.body), MAX_ARCHIVE);
  usage.bytes += zip.length;
  const raster = await collect(inflateMember(findMember(zip), 'Höhen-Grid', signal), MAX_RASTER);

  const { fromArrayBuffer } = await import('geotiff');
  const image = await (await fromArrayBuffer(raster.buffer, signal)).getImage();
  const [x, y] = image.getOrigin(), [dx, dy] = image.getResolution();
  const near = (value: number, expected: number) => Math.abs(value - expected) < 1e-9;
  if (image.getWidth() !== COLUMNS || image.getHeight() !== ROWS || image.getSamplesPerPixel() !== 1
    || image.getSampleFormat() !== 3 || image.getBitsPerSample() !== 32 || image.getGeoKeys()?.GTModelTypeGeoKey !== 2
    || !near(dx, STEP_EAST) || !near(dy, -STEP_NORTH) || !near(x, WEST - STEP_EAST / 2) || !near(y, NORTH + STEP_NORTH / 2)) {
    throw new Error('not the published height grid');
  }
  const values = await image.readRasters({ interleave: true, samples: [0], signal });

  // Without the national datum grid MGI is up to 2 m off, over which the values change by less than 1 mm.
  const engine = createCrsEngine();
  const [laea, mgi] = await Promise.all([engine.resolveCrs({ epsg: 3035 }), engine.resolveCrs({ epsg: 4312 })]);
  if (!laea || !mgi) throw new Error('its coordinate system is unknown');
  const zero = heights === 'EPSG:8881' ? WIENER_NULL : 0;
  const at = (row: number, col: number) => {
    const value = values[row * COLUMNS + col];
    return Math.abs(value) < MAX_SHIFT ? value : NaN;
  };
  return {
    etag: response.headers.get('etag'),
    within([west, south, east, north]) {
      const corner = (x: number, y: number) => {
        const wgs84 = laea.toWgs84([x, y]);
        const [lon, lat] = (wgs84 && mgi.fromWgs84(wgs84)) ?? [NaN, NaN];
        return [(lon - WEST) / STEP_EAST, (NORTH - lat) / STEP_NORTH];
      };
      const [sw, se, nw, ne] = [corner(west, south), corner(east, south), corner(west, north), corner(east, north)];
      return (e, n) => {
        const right = (e - west) / (east - west), up = (n - south) / (north - south);
        const [x, y] = [0, 1].map(axis => mix(mix(sw[axis], se[axis], right), mix(nw[axis], ne[axis], right), up));
        const col = Math.floor(x), row = Math.floor(y);
        if (!(col >= 0 && row >= 0 && col < COLUMNS - 1 && row < ROWS - 1)) return NaN;
        return mix(mix(at(row, col), at(row, col + 1), x - col), mix(at(row + 1, col), at(row + 1, col + 1), x - col), y - row) + zero;
      };
    },
  };
}
