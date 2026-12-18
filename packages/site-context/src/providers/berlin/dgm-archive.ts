/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import { DGM_ROOT } from './catalog.js';
import { berlinError, berlinRequest, type BerlinAreaOptions } from './request.js';
import { inflateBerlinTile } from './zip.js';

const LIMIT = 80 * 1024 * 1024;

async function readArchive(zip: Uint8Array, id: string, xs: number[], ys: number[], signal: AbortSignal) {
  const targetsX = new Set(xs);
  const targetsY = new Set(ys);
  const result = new Map<string, [number, number, number]>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let tail = '';
  const name = new RegExp(`^dgm1_33_${id}_2_be_\\d{4}\\.xyz$`, 'i');
  for await (const chunk of inflateBerlinTile(zip, name, 144 * 1024 * 1024, signal)) {
    const data = tail + decoder.decode(chunk, { stream: true });
    let cursor = 0;
    for (let end = data.indexOf('\n'); end >= 0; end = data.indexOf('\n', cursor)) {
      const line = data.slice(cursor, end).trim();
      cursor = end + 1;
      const first = line.indexOf(' ');
      const second = line.indexOf(' ', first + 1);
      const x = Number(line.slice(0, first)) - 0.5;
      const y = Number(line.slice(first + 1, second)) - 0.5;
      if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error('Unexpected Berlin DGM XYZ lattice');
      if (!targetsX.has(x) || !targetsY.has(y)) continue;
      const z = Number(line.slice(second + 1));
      if (!Number.isFinite(z)) throw new Error('Invalid Berlin DGM XYZ height');
      if (z > 0) {
        const key = `${x},${y}`;
        if (result.has(key)) throw new Error('Repeated Berlin DGM XYZ sample');
        result.set(key, [x, y, z]);
      }
    }
    tail = data.slice(cursor);
    if (tail.length > 128) throw new Error('Berlin DGM XYZ row exceeds its format budget');
  }
  if ((tail + decoder.decode()).trim()) throw new Error('Incomplete Berlin DGM XYZ row');
  return result.values();
}

export async function loadDgmArchives(options: BerlinAreaOptions, signal: AbortSignal, extent: ContextBounds,
  xs: number[], ys: number[], sample: (x: number, y: number, z: number) => void) {
  const { client } = berlinRequest({ ...options, signal }, 5, LIMIT, 'no-cache');
  const reasons: string[] = [];
  const tiles: string[] = [];
  const [w, s, e, n] = extent;
  try {
    const raw = await client.get(DGM_ROOT + '0.atom');
    const feed = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    const ids = new Set([...feed.matchAll(/<link href="https:\/\/gdi\.berlin\.de\/data\/dgm1\/atom\/DGM1_(\d{3}_\d{4})\.zip" rel="section"/g)].map(m => m[1]));
    if (!ids.size) throw new Error('Invalid Berlin DGM ATOM inventory');
    for (let x = Math.floor(w / 2000) * 2; x < e / 1000; x += 2) {
      for (let y = Math.floor(s / 2000) * 2; y < n / 1000; y += 2) {
        const id = `${x}_${y}`;
        if (!ids.has(id)) {
          reasons.push(`Berlin DGM catalogue has no tile ${id}.`);
          continue;
        }
        try {
          const zip = await client.get(`${DGM_ROOT}DGM1_${id}.zip`);
          const tx = xs.filter(v => v >= x * 1000 && v < (x + 2) * 1000);
          const ty = ys.filter(v => v >= y * 1000 && v < (y + 2) * 1000);
          for (const point of await readArchive(zip, id, tx, ty, signal)) sample(...point);
          tiles.push(id);
        } catch (error) {
          signal.throwIfAborted();
          reasons.push(`Berlin DGM tile ${id} omitted: ${berlinError(error)}`);
        }
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    reasons.push(`Berlin DGM fallback unavailable: ${berlinError(error)}`);
  }
  return { reasons, tiles, usage: { requests: client.stats.requests, bytes: client.stats.bytes } };
}
