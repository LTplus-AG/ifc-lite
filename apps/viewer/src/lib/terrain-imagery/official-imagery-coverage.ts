/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which official service covers a site, and whether what it answered is an image at all. */

import { OFFICIAL_IMAGERY, type OfficialImagerySource } from './official-imagery.js';
import { OFFICIAL_IMAGERY_AREAS } from './official-imagery-areas.js';
import type { PlanBounds, TileRange } from './tile-source.js';

function ringContains(ring: readonly number[], lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const [ax, ay, bx, by] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
    if ((ay > lat) !== (by > lat) && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/** The services whose area holds the whole longitude/latitude box. Anywhere else nothing is asked for. */
export function officialImageryFor([west, south, east, north]: PlanBounds): OfficialImagerySource[] {
  const points = [[west, south], [east, south], [east, north], [west, north], [(west + east) / 2, (south + north) / 2]];
  return OFFICIAL_IMAGERY.filter(({ area }) => points.every(([lon, lat]) => (
    OFFICIAL_IMAGERY_AREAS[area].some((ring) => ringContains(ring, lon, lat)))));
}

/** Emptiness is judged in squares of this many pixels. */
const CELL = 16;
/**
 * More empty squares than this, and the image does not cover the terrain. In 192 sampled tiles with
 * greenhouses, warehouses and salt flats not one square was empty; only snow in full sun is.
 */
const MAX_EMPTY_SHARE = 0.005;

/** The part of the tile range's image that the terrain covers, in pixels: `[left, top, right, bottom]`. */
export function terrainPixels([west, south, east, north]: PlanBounds, range: TileRange): [number, number, number, number] {
  const size = 256 * 2 ** range.zoom;
  const x = (lon: number) => ((lon + 180) / 360) * size - range.xMin * 256;
  const y = (lat: number) => {
    const radians = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2) * size - range.yMin * 256;
  };
  return [Math.floor(x(west)), Math.floor(y(north)), Math.ceil(x(east)), Math.ceil(y(south))];
}

/** Whether `pixels` (RGBA, `width` wide) are plainly empty: all white, or all black. JPEG leaves such squares exact. */
function isEmptyCell(pixels: Uint8ClampedArray, width: number, left: number, top: number, right: number, bottom: number): boolean {
  let white = true, black = true;
  for (let y = top; y < bottom; y += 1) {
    for (let i = (y * width + left) * 4; i < (y * width + right) * 4; i += 4) {
      white &&= pixels[i] >= 254 && pixels[i + 1] >= 254 && pixels[i + 2] >= 254;
      black &&= pixels[i] <= 1 && pixels[i + 1] <= 1 && pixels[i + 2] <= 1;
      if (!white && !black) return false;
    }
  }
  return true;
}

/** Whether a real image covers `[left, top, right, bottom]` of the canvas. A box of one single colour is none either. */
export function hasImage(context: OffscreenCanvasRenderingContext2D, [left, top, right, bottom]: readonly [number, number, number, number]): boolean {
  const width = right - left;
  let cells = 0, empty = 0;
  let first: number | null = null;
  let oneColour = true;
  // In strips: the whole image at once would be another 64 MB.
  for (let y = top; y < bottom; y += CELL) {
    const height = Math.min(CELL, bottom - y);
    const { data } = context.getImageData(left, y, width, height);
    for (let i = 0; oneColour && i < data.length; i += 4) {
      const colour = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      first ??= colour;
      oneColour = colour === first;
    }
    for (let x = 0; x < width; x += CELL) {
      cells += 1;
      if (isEmptyCell(data, width, x, 0, Math.min(x + CELL, width), height)) empty += 1;
    }
  }
  return !oneColour && empty <= cells * MAX_EMPTY_SHARE;
}
