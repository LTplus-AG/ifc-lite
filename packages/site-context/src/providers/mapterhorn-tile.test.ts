/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import * as siteContext from '../index.js';

/** 512 x 512 pixels at 408.5 m, but the last one at 1000 m. */
function pixels(): Uint8ClampedArray {
  const out = new Uint8ClampedArray(512 * 512 * 4);
  const put = (at: number, metres: number) => { const v = metres + 32768; out.set([v >> 8, v & 255, (v % 1) * 256, 255], at * 4); };
  for (let i = 0; i < 512 * 512; i++) put(i, 408.5);
  put(512 * 512 - 1, 1000);
  return out;
}
const answer = (status: number) => vi.fn(async (_url: string) => new Response(status === 200 ? new Uint8Array(8) : null, { status, headers: { 'content-type': 'image/webp' } }));

describe('one terrain tile', () => {
  it('gives the height above sea level at each pixel and returns null for transparent or out-of-range nodata', async () => {
    expect(siteContext.readTerrainTile, 'no reader for one terrain tile').toBeTypeOf('function');
    const fetch = answer(200);
    const data = pixels();
    data[7] = 0; // transparent pixel at (1, 0) carrying valid 408.5 m RGB channels
    data.set([0, 0, 0, 255], 8); // opaque -32768 m damaged/nodata pixel at (2, 0)
    const tile = await siteContext.readTerrainTile(12, 2145, 1434, { fetch, decodeTile: async () => data });
    expect(fetch.mock.calls[0][0]).toBe('https://tiles.mapterhorn.com/12/2145/1434.webp');
    expect([tile?.size, tile?.heightAt(0, 0), tile?.heightAt(1, 0), tile?.heightAt(2, 0), tile?.heightAt(511, 511)])
      .toEqual([512, 408.5, null, null, 1000]);
  });

  it('tells a tile that is not published from a service that fails', async () => {
    const decodeTile = async () => pixels();
    expect(await siteContext.readTerrainTile(13, 1, 1, { fetch: answer(404), decodeTile })).toBeNull();
    await expect(siteContext.readTerrainTile(13, 1, 1, { fetch: answer(503), decodeTile })).rejects.toThrow('HTTP 503');
  });

  it('does not ask for a tile outside the published zooms or the world', async () => {
    const fetch = answer(200), decodeTile = async () => pixels();
    for (const [zoom, x, y] of [[18, 0, 0], [3, 8, 0], [3, 0, -1], [2.5, 0, 0]]) {
      await expect(siteContext.readTerrainTile(zoom, x, y, { fetch, decodeTile })).rejects.toThrow('No such terrain tile');
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
