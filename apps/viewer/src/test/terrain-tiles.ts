/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The open terrain tiles, served flat at one height, with the two browser image APIs that decode them.
 * Only the network and the image codec are replaced: the tile search, the height arithmetic and the
 * privacy gate are the production ones.
 */

const TILES = 'https://tiles.mapterhorn.com/';
const SIZE = 512;

export interface TerrainTiles {
  /** Zoom levels asked for, in order. */
  zooms: number[];
  restore(): void;
}

/** `height` null publishes no tile. `other` answers every request that is not a terrain tile. */
export function stubTerrainTiles(height: number | null, { zoom = 12, status = 404, answer, other }: {
  zoom?: number;
  /** Holds every tile back until it settles, or for good: a slow or silent host. */
  answer?: Promise<void>;
  /** Status of the tiles that are not served. */
  status?: number;
  other?: (url: string, init?: RequestInit) => Response | Promise<Response>;
} = {}): TerrainTiles {
  const saved = { fetch: globalThis.fetch, createImageBitmap: globalThis.createImageBitmap, OffscreenCanvas: globalThis.OffscreenCanvas };
  const zooms: number[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(TILES)) return other ? other(url, init) : new Response('', { status: 404 });
    init?.signal?.throwIfAborted();
    const asked = Number(url.slice(TILES.length).split('/')[0]);
    zooms.push(asked);
    if (answer) {
      await Promise.race([answer, new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      })]);
    }
    return height !== null && asked === zoom ? new Response(new Uint8Array([1])) : new Response(null, { status });
  }) as typeof fetch;
  globalThis.createImageBitmap = (async () => ({ width: SIZE, height: SIZE, close() {} })) as unknown as typeof createImageBitmap;
  const code = Math.round(((height ?? 0) + 32_768) * 256);
  globalThis.OffscreenCanvas = class {
    getContext() {
      return {
        drawImage() {},
        getImageData() {
          const data = new Uint8ClampedArray(SIZE * SIZE * 4);
          for (let i = 0; i < data.length; i += 4) data.set([code >> 16, code >> 8 & 0xff, code & 0xff, 255], i);
          return { data };
        },
      };
    }
  } as unknown as typeof OffscreenCanvas;
  return { zooms, restore: () => { Object.assign(globalThis, saved); } };
}
