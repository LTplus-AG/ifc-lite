/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readStreetMapTile, STREETSCAPE_ZOOM, type StreetMapShape } from '@ifc-lite/site-context';
import type { SatelliteTile } from './satellite-images';
import { creditLink, onScreenCredit } from './base-map-credit';

const PIXELS = 512;
const IMAGES = 'https://tiles.mapterhorn.com/imagery';
/** Satellite images cover the world to this zoom, about 10 m per pixel. */
const WORLD_ZOOM = 13;
const MAX_KEPT_TILES = 12;

/** Colours measured in the satellite images, so that the map continues them instead of standing out. */
const WATER = '#31443f', GRASS = '#7d8462', LAND = '#a29a89';
const AREAS: Array<[layer: string, colour: string, classes?: readonly string[]]> = [
  ['landuse', '#978f80', ['residential', 'commercial', 'industrial', 'retail']],
  ['landcover', GRASS, ['grass', 'farmland', 'wetland']],
  ['landcover', '#5d6a48', ['wood']],
  ['park', GRASS],
  ['landuse', GRASS, ['cemetery', 'pitch', 'playground', 'stadium']],
  ['water', WATER],
  ['building', '#b9b1a2'],
];
/** Widths in metres, narrow ways first so that wide streets cover their ends. */
const WAYS: Array<[classes: readonly string[], colour: string, metres: number]> = [
  [['path', 'track'], '#bdb4a3', 2],
  [['rail', 'transit'], '#5f5b54', 2.5],
  [['service'], '#d3cbbc', 4],
  [['minor'], '#e3dccf', 7],
  [['tertiary', 'secondary'], '#ece6da', 10],
  [['primary', 'trunk'], '#efe2bd', 13],
  [['motorway'], '#ecd49a', 16],
];

/** Draws the part of a street tile that one image shows. Without labels: they would lie flat on the ground. */
export function drawStreetMap(context: CanvasRenderingContext2D, shapes: readonly StreetMapShape[],
  { scale, left, top, metresWide }: { scale: number; left: number; top: number; metresWide: number }): void {
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = LAND;
  context.fillRect(0, 0, PIXELS, PIXELS);
  context.setTransform(PIXELS * scale, 0, 0, PIXELS * scale, -left * PIXELS, -top * PIXELS);
  context.lineJoin = context.lineCap = 'round';
  const trace = (wanted: (shape: StreetMapShape) => boolean) => {
    context.beginPath();
    for (const shape of shapes) {
      if (shape.tunnel || !wanted(shape)) continue;
      for (const part of shape.parts) {
        part.forEach(([x, y], index) => { if (index) context.lineTo(x, y); else context.moveTo(x, y); });
        if (shape.area) context.closePath();
      }
    }
  };
  for (const [layer, colour, classes] of AREAS) {
    trace(shape => shape.area && shape.layer === layer && (!classes || classes.includes(shape.class)));
    context.fillStyle = colour;
    // Vector tiles wind courtyards against their outline.
    context.fill('nonzero');
  }
  const line = (wanted: (shape: StreetMapShape) => boolean, colour: string, metres: number) => {
    trace(shape => !shape.area && wanted(shape));
    context.strokeStyle = colour;
    context.lineWidth = metres / metresWide;
    context.stroke();
  };
  line(shape => shape.layer === 'waterway', WATER, 3);
  const ways = WAYS.map(([classes, colour, metres]) => ({ colour, metres,
    wanted: (shape: StreetMapShape) => shape.layer === 'transportation' && classes.includes(shape.class) }));
  for (const { wanted, metres } of ways) if (metres >= 4) line(wanted, '#7b7467', metres + 1.5);
  for (const { wanted, colour, metres } of ways) line(wanted, colour, metres);
}

export interface OpenGroundHost {
  signal: AbortSignal;
  /** The globe draws on demand, and does not see downloads made here. */
  requestRender: () => void;
  /** Sharp images from the deployment's own account, where there are no open ones. */
  satellite?: SatelliteTile;
  readStreets?: typeof readStreetMapTile;
  fetch?: typeof fetch;
}

/**
 * What the open globe shows on the ground: satellite images from afar, and close up the sharpest thing
 * there is. That is an aerial image where one is published, a satellite image where the deployment pays
 * for them, and the street map everywhere else.
 */
export function createOpenGround(C: typeof import('cesium'), host: OpenGroundHost): import('cesium').UrlTemplateImageryProvider {
  const provider = new C.UrlTemplateImageryProvider({
    url: `${IMAGES}/{z}/{x}/{y}.webp`, tileWidth: PIXELS, tileHeight: PIXELS, maximumLevel: 19,
    credit: onScreenCredit(C, [
      creditLink('https://mapterhorn.com/attribution', 'Images © Mapterhorn, Copernicus Sentinel data, swisstopo'),
      creditLink('https://openfreemap.org/', 'OpenFreeMap'),
      creditLink('https://openmaptiles.org/', '© OpenMapTiles'),
      creditLink('https://www.openstreetmap.org/copyright', 'Data from OpenStreetMap'),
    ].join(' · ')),
  });
  const image = provider.requestImage.bind(provider);
  const sharp = new Map<string, boolean>();
  const probes = new Map<string, Promise<boolean>>();
  const streets = new Map<string, Promise<StreetMapShape[]>>();

  const probe = (key: string) => {
    let answer = probes.get(key);
    if (!answer) {
      // The whole tile, so that the browser has it when CesiumJS asks for the image itself.
      answer = (host.fetch ?? fetch)(`${IMAGES}/${STREETSCAPE_ZOOM}/${key}.webp`, { signal: host.signal, credentials: 'omit' })
        .then(({ ok, status }) => {
          if (!ok && status !== 404) throw new Error(`Ground images unavailable (HTTP ${status})`);
          sharp.set(key, ok);
          return ok;
        });
      probes.set(key, answer);
      answer.catch(() => probes.delete(key));
    }
    return answer;
  };
  const shapesOf = (key: string, column: number, row: number) => {
    let shapes = streets.get(key);
    if (shapes) streets.delete(key);
    else shapes = (host.readStreets ?? readStreetMapTile)(column, row, { signal: host.signal });
    streets.set(key, shapes);
    shapes.catch(() => streets.delete(key));
    for (const oldest of streets.keys()) {
      if (streets.size <= MAX_KEPT_TILES) break;
      streets.delete(oldest);
    }
    return shapes;
  };

  provider.requestImage = (x, y, level, request) => {
    if (level <= WORLD_ZOOM) return image(x, y, level, request);
    const shift = level - STREETSCAPE_ZOOM, column = x >> shift, row = y >> shift, key = `${column}/${row}`;
    if (sharp.get(key)) return image(x, y, level, request);
    const drawn = (async () => {
      // Without `request`, so that a full queue delays the image instead of dropping it.
      if (await probe(key)) return image(x, y, level);
      const paid = await host.satellite?.(x, y, level);
      if (paid) return paid;
      const shapes = await shapesOf(key, column, row);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = PIXELS;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('The street map needs a 2D canvas');
      const scale = 2 ** shift, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (row + 0.5) / 2 ** STREETSCAPE_ZOOM)));
      drawStreetMap(context, shapes, { scale, left: x - column * scale, top: y - row * scale,
        metresWide: 40_075_016.686 / 2 ** STREETSCAPE_ZOOM * Math.cos(lat) });
      return canvas;
    })();
    // CesiumJS hears of a failure through the image itself; either way there is something new to draw.
    void drawn.then(host.requestRender, host.requestRender);
    return drawn as ReturnType<typeof image>;
  };
  return provider;
}
