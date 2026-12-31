/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Google's Photorealistic 3D Tiles with the deployment's own key.
 *
 * Google counts requests of the root file only, and one of them is good for at least three hours of
 * tiles. A page therefore asks once and gives the same answer to every globe it builds. Nothing is
 * kept beyond the page.
 */

type Cesium = typeof import('cesium');
type Tileset = import('cesium').Cesium3DTileset;
type Tile = import('cesium').Cesium3DTile;

/** Why the globe has to do without Google. */
export type GoogleTilesRefusal = 'limit' | 'unavailable';

export class GoogleTilesError extends Error {
  constructor(readonly refusal: GoogleTilesRefusal) { super(`Google Maps: ${refusal}`); }
}

const ROOT = 'https://tile.googleapis.com/v1/3dtiles/root.json';
/** A little less than the three hours Google promises. */
const ROOT_LIFETIME_MS = 165 * 60_000;
/** A service that is blocked here may never answer, and the open globe is waiting. */
const ROOT_TIMEOUT_MS = 20_000;

let root: { key: string; at: number; file: Promise<object> } | null = null;

export const googleRootExpired = (): boolean => !root || Date.now() - root.at > ROOT_LIFETIME_MS;

export function forgetGoogleRoot(): void { root = null; }

async function requestRoot(key: string): Promise<object> {
  const answer = await fetch(`${ROOT}?key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(ROOT_TIMEOUT_MS), credentials: 'omit' });
  if (answer.ok) return answer.json();
  // Google limits root requests per day, and also per minute, which its explanation names.
  const daily = answer.status === 429 && !/per minute/i.test(await answer.text());
  throw new GoogleTilesError(daily ? 'limit' : 'unavailable');
}

function rootFile(key: string): Promise<object> {
  if (googleRootExpired() || root?.key !== key) {
    const asked = { key, at: Date.now(), file: requestRoot(key) };
    root = asked;
    asked.file.catch(() => { if (root === asked) root = null; });
  }
  return root!.file;
}

export async function loadGoogleTiles(C: Cesium, key: string): Promise<Tileset> {
  const file = await rootFile(key);
  /** Answers for the root file from memory; everything below it is an ordinary request. */
  class RootResource extends C.Resource {
    override getDerivedResource(options: Parameters<import('cesium').Resource['getDerivedResource']>[0]): import('cesium').Resource {
      return options?.url === undefined ? this : super.getDerivedResource(options);
    }
    override fetchJson() { return Promise.resolve(structuredClone(file)); }
  }
  return C.Cesium3DTileset.fromUrl(new RootResource({ url: ROOT, queryParameters: { key } }), { showCreditsOnScreen: true });
}

/**
 * Whether a failed tile means that Google serves this page no longer. CesiumJS passes the HTTP status
 * on as text only. The daily limit counts root requests, so a tile never tells of it.
 */
export const tileRefused = (message: string): boolean => /Status Code: (400|401|403|429)\b/.test(message);

/** The finest tile over a city spans some hundred metres. Where Google has the bare ground only, it spans kilometres. */
const COARSE_TILE_METRES = 1000;

/**
 * Radius of the finest tile over `place`, `Infinity` where there is none, and 0 while finer ones may
 * still load. Reads which tiles exist, never what they contain.
 */
function finestTile(C: Cesium, tile: Tile, place: import('cesium').Cartesian3): number {
  const { center, radius } = tile.boundingSphere;
  if (C.Cartesian3.distance(center, place) > radius) return Infinity;
  if (!tile.children.length) return tile.content ? radius : 0;
  const inner = Math.min(...tile.children.map((child) => finestTile(C, child, place)));
  return inner === Infinity ? radius : inner;
}

export const lacksGoogleTiles = (C: Cesium, tileset: Pick<Tileset, 'root'>, place: import('cesium').Cartesian3): boolean =>
  finestTile(C, tileset.root, place) > COARSE_TILE_METRES;
