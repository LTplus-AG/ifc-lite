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

/** The finest tile over a city spans some hundred metres. Where Google has only coarse ground/ocean tiles, it spans kilometres. */
const COARSE_TILE_METRES = 1000;
/** On non-3D land, Google still subdivides flat draped satellite terrain down to ~25–32 m tiles (depth 25). */
const FINE_TILE_METRES = 200;
/** Upper bound on bounding-sphere radius considered "local" for triangle detail (skips continent/ocean ancestors). */
const MAX_LOCAL_TILE_METRES = 10_000;
/** Nearby 3D tiles within this horizontal distance keep flat spots inside a 3D city (lakes, parks, runways) photorealistic. */
const LOCAL_NEIGHBORHOOD_METRES = 3_000;
/** Real bare-earth tiles stay at <= 636 tris even on steep mountains; 3D city tiles/ancestors within 3 km reach >= 1,394 tris. */
const MIN_3D_TRIANGLES = 1000;
/** Bounds the per-session memory of observed rich tiles so long panning sessions stay O(1). */
const MAX_OBSERVED_RICH_TILES = 256;

type TileNode = {
  readonly boundingSphere: import('cesium').BoundingSphere;
  readonly children: readonly TileNode[];
  readonly content?: {
    readonly ready?: boolean;
    readonly trianglesLength?: number;
  } | null;
};

/** Compact snapshot of a loaded local tile whose mesh proved 3D detail exists near `center`. */
export interface ObservedGoogleTile {
  readonly center: import('cesium').Cartesian3;
  readonly radius: number;
  readonly trianglesLength: number;
}

/**
 * Horizontal distance from `center` to the outward radial line through `place`, ignoring altitude
 * differences (orthometric vs. ellipsoidal offsets or tall skyscrapers) while preserving Earth-centered
 * root tiles near `(0, 0, 0)`.
 */
function columnDistance(
  C: Cesium,
  center: import('cesium').Cartesian3,
  up: import('cesium').Cartesian3,
): number {
  const along = Math.max(0, C.Cartesian3.dot(center, up));
  const projected = C.Cartesian3.multiplyByScalar(up, along, new C.Cartesian3());
  return C.Cartesian3.distance(center, projected);
}

/** Treat unloaded placeholders, `Tileset3DTileContent` (`ready === false`), and `Empty3DTileContent` (`trianglesLength === 0`) as not yet loaded. */
function hasLoadedMesh(tile: TileNode): boolean {
  const { content } = tile;
  if (!content || content.ready === false) return false;
  return typeof content.trianglesLength === 'number' ? content.trianglesLength > 0 : true;
}

/**
 * Records a loaded local tile carrying 3D mesh detail so flat spots inside a 3D city stay
 * photorealistic even if CesiumJS later unloads or replaces coarse ancestor tiles.
 */
export function recordRichGoogleTile(
  observed: ObservedGoogleTile[],
  C: Cesium,
  tile: Pick<Tile, 'boundingSphere' | 'content'> | TileNode | undefined,
): void {
  if (!tile?.boundingSphere) return;
  const { center, radius } = tile.boundingSphere;
  if (!Number.isFinite(radius) || radius < 0 || radius > MAX_LOCAL_TILE_METRES) return;
  if (!hasLoadedMesh({ boundingSphere: tile.boundingSphere, children: [], content: tile.content })) return;
  const trianglesLength = tile.content?.trianglesLength;
  if (typeof trianglesLength !== 'number' || !Number.isFinite(trianglesLength) || trianglesLength < MIN_3D_TRIANGLES) return;
  if (observed.length >= MAX_OBSERVED_RICH_TILES) observed.shift();
  observed.push({ center: C.Cartesian3.clone(center), radius, trianglesLength });
}

/**
 * Returns `true` when finished Google tiles around `place` contain no local 3D mesh detail:
 * either only coarse ocean/globe tiles (`radius > 1 km`) cover `place`, or fully subdivided
 * local tiles (`radius <= 200 m`) carry triangle counts strictly below `MIN_3D_TRIANGLES` across
 * the 3 km neighborhood. Returns `false` while tiles are still loading or refining.
 */
export function lacksGoogleTiles(
  C: Cesium,
  tileset: Pick<Tileset, 'root'>,
  place: import('cesium').Cartesian3,
  observed: readonly ObservedGoogleTile[] = [],
): boolean {
  if (!tileset.root || C.Cartesian3.magnitudeSquared(place) === 0) return false;
  const up = C.Cartesian3.normalize(place, new C.Cartesian3());

  for (const entry of observed) {
    if (
      entry.radius <= MAX_LOCAL_TILE_METRES
      && entry.trianglesLength >= MIN_3D_TRIANGLES
      && columnDistance(C, entry.center, up) <= entry.radius + LOCAL_NEIGHBORHOOD_METRES
    ) {
      return false;
    }
  }

  let finestTerminalLoaded = Infinity;
  let hasUnloadedTerminal = false;
  let sawTriangleCount = false;
  let foundRichMesh = false;

  const visit = (tile: TileNode): boolean => {
    if (foundRichMesh) return false;
    const { center, radius } = tile.boundingSphere;
    const col = columnDistance(C, center, up);
    if (col > radius + LOCAL_NEIGHBORHOOD_METRES) return false;

    const coversPlace = col <= radius;
    const loaded = hasLoadedMesh(tile);
    const trianglesLength = tile.content?.trianglesLength;
    if (loaded && radius <= MAX_LOCAL_TILE_METRES && typeof trianglesLength === 'number') {
      sawTriangleCount = true;
      if (trianglesLength >= MIN_3D_TRIANGLES) {
        foundRichMesh = true;
        return coversPlace;
      }
    }
    let childCoversPlace = false;
    for (const child of tile.children) {
      if (visit(child)) childCoversPlace = true;
      if (foundRichMesh) return coversPlace;
    }
    if (coversPlace && !childCoversPlace) {
      if (loaded) finestTerminalLoaded = Math.min(finestTerminalLoaded, radius);
      else hasUnloadedTerminal = true;
    }
    return coversPlace;
  };

  visit(tileset.root as TileNode);

  if (foundRichMesh) return false;
  if (finestTerminalLoaded === Infinity) return false;
  if (hasUnloadedTerminal) return false;
  if (finestTerminalLoaded <= FINE_TILE_METRES) return sawTriangleCount;
  if (finestTerminalLoaded > COARSE_TILE_METRES) return true;
  return false;
}
