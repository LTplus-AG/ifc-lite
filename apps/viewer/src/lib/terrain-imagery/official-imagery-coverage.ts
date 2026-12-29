/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which official service covers a site, and whether what it answered is an image at all. */

import { OFFICIAL_IMAGERY, type OfficialImagerySource } from './official-imagery.js';
import { OFFICIAL_IMAGERY_AREAS } from './official-imagery-areas.js';
import type { PlanBounds, TileRange } from './tile-source.js';

/** Does any part of the segment, including its endpoints, meet the closed box? */
function meetsBox(ax: number, ay: number, bx: number, by: number, [west, south, east, north]: PlanBounds): boolean {
  if (Math.max(ax, bx) < west || Math.min(ax, bx) > east || Math.max(ay, by) < south || Math.min(ay, by) > north) return false;
  if (ax === bx || ay === by) return true;
  // Clip the segment to the longitude interval, then check the latitude span of what remains.
  const slope = (by - ay) / (bx - ax);
  const yWest = ay + (Math.max(west, Math.min(ax, bx)) - ax) * slope;
  const yEast = ay + (Math.min(east, Math.max(ax, bx)) - ax) * slope;
  return Math.max(yWest, yEast) >= south && Math.min(yWest, yEast) <= north;
}

function ringContains(ring: readonly number[], box: PlanBounds): boolean {
  // With no boundary in the box, every point is on the same side as its southwest corner.
  const [lon, lat] = box;
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const [ax, ay, bx, by] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
    if (meetsBox(ax, ay, bx, by, box)) return false;
    if ((ay > lat) !== (by > lat) && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/** The services whose area holds the whole longitude/latitude box. Anywhere else nothing is asked for. */
export function officialImageryFor(box: PlanBounds): OfficialImagerySource[] {
  return OFFICIAL_IMAGERY.filter(({ area }) => OFFICIAL_IMAGERY_AREAS[area].some(ring => ringContains(ring, box)));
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
  const maxWidth = (range.xMax - range.xMin + 1) * 256;
  const maxHeight = (range.yMax - range.yMin + 1) * 256;
  const x = (lon: number) => ((lon + 180) / 360) * size - range.xMin * 256;
  const y = (lat: number) => {
    const radians = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2) * size - range.yMin * 256;
  };
  return [
    Math.max(0, Math.min(maxWidth, Math.floor(x(west)))),
    Math.max(0, Math.min(maxHeight, Math.floor(y(north)))),
    Math.max(0, Math.min(maxWidth, Math.ceil(x(east)))),
    Math.max(0, Math.min(maxHeight, Math.ceil(y(south)))),
  ];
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
export function hasImage(
  context: OffscreenCanvasRenderingContext2D,
  [rawLeft, rawTop, rawRight, rawBottom]: readonly [number, number, number, number],
): boolean {
  const maxWidth = context.canvas?.width;
  const maxHeight = context.canvas?.height;
  const left = Math.max(0, maxWidth !== undefined ? Math.min(maxWidth, rawLeft) : rawLeft);
  const top = Math.max(0, maxHeight !== undefined ? Math.min(maxHeight, rawTop) : rawTop);
  const right = maxWidth !== undefined ? Math.min(maxWidth, rawRight) : rawRight;
  const bottom = maxHeight !== undefined ? Math.min(maxHeight, rawBottom) : rawBottom;
  const width = right - left;
  const totalHeight = bottom - top;
  if (width <= 0 || totalHeight <= 0) return false;
  // Score only full CELL x CELL squares when at least one fits so 1px–15px edge slivers cannot reject a valid photo.
  const fullCellsOnly = width >= CELL && totalHeight >= CELL;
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
    if (fullCellsOnly && height < CELL) continue;
    for (let x = 0; x < width; x += CELL) {
      const cellRight = Math.min(x + CELL, width);
      if (fullCellsOnly && cellRight - x < CELL) continue;
      cells += 1;
      if (isEmptyCell(data, width, x, 0, cellRight, height)) empty += 1;
    }
  }
  return !oneColour && empty <= cells * MAX_EMPTY_SHARE;
}
