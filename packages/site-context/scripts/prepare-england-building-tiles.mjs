/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const TILE = 1000;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_TILE_BYTES = 2 * 1024 * 1024;
const MAX_TILE_FEATURES = 2000;
const [outPath, release, ...extent] = process.argv.slice(2);
const [w, s, e, n] = extent.map(Number);
if (!outPath || !/^\d{4}-\d{2}$/.test(release ?? '') || extent.length !== 4
  || ![w, s, e, n].every(v => Number.isSafeInteger(v) && v % TILE === 0)
  || w < 0 || s < 0 || e > 700000 || n > 1300000 || e <= w || n <= s || e - w > 20000 || n - s > 20000) {
  throw new Error('Usage: prepare-england-building-tiles.mjs <new-output-dir> <YYYY-MM> <west> <south> <east> <north>; use 1 km aligned BNG edges and a scope at most 20 km per axis');
}

const tiles = new Map();
for (let y = s; y < n; y += TILE) for (let x = w; x < e; x += TILE) tiles.set(`${x}-${y}`, {
  x, y, sources: new Map(), bytes: 0,
});

function footprint(line) {
  const feature = JSON.parse(line);
  const id = feature.properties?.id ?? feature.properties?.ID;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error('A source building is missing its stable OS identifier');
  const { type, coordinates } = feature.geometry ?? {};
  const polys = type === 'Polygon' ? [coordinates] : type === 'MultiPolygon' ? coordinates : [];
  if (!polys.length) throw new Error(`Unsupported OS building geometry: ${type}`);
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const polygon of polys) for (const ring of polygon) for (const [x, y] of ring) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 700000 || y < 0 || y > 1300000) {
      throw new Error('Input geometry must use native EPSG:27700 metre coordinates');
    }
    left = Math.min(left, x); right = Math.max(right, x);
    bottom = Math.min(bottom, y); top = Math.max(top, y);
  }
  return { id, edges: [left, bottom, right, top], row: { type: 'Feature', properties: { ID: id }, geometry: { type, coordinates } } };
}

let total = 0;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  if (line.length > MAX_TILE_BYTES) throw new Error('Individual OS building exceeds tile byte limit');
  const { id, edges: [left, bottom, right, top], row } = footprint(line);
  const encoded = JSON.stringify(row);
  const bytes = Buffer.byteLength(encoded) + 1;
  for (let y = Math.max(s, Math.floor(bottom / TILE) * TILE); y <= top && y < n; y += TILE) {
    for (let x = Math.max(w, Math.floor(left / TILE) * TILE); x <= right && x < e; x += TILE) {
      const tile = tiles.get(`${x}-${y}`);
      if (tile.sources.has(id)) {
        if (tile.sources.get(id) !== encoded) throw new Error(`Conflicting geometries for OS building ${id}`);
        continue;
      }
      tile.sources.set(id, encoded);
      total += bytes;
      tile.bytes += bytes;
      if (tile.bytes > MAX_TILE_BYTES - 512 || tile.sources.size > MAX_TILE_FEATURES || total > MAX_TOTAL_BYTES) {
        throw new Error(`Prepared OS building tile exceeds capacity at ${x}/${y}; no dataset was written`);
      }
    }
  }
}
const out = resolve(outPath);
await mkdir(dirname(out), { recursive: true });
const temporary = await mkdtemp(`${out}.staging-`);
try {
  for (const [key, tile] of tiles) {
    const header = JSON.stringify({ source: 'os-openmap-local', crs: 'EPSG:27700', release, x: tile.x, y: tile.y });
    const entries = [...tile.sources.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
    await writeFile(resolve(temporary, `${key}.json`), `${header.slice(0, -1)},"features":[${entries.join(',')}]}\n`);
  }
  await rename(temporary, out);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
console.log(JSON.stringify({ release, tiles: tiles.size, featureBytes: total, directory: out }));
