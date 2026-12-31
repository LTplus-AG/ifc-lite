/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { STREETSCAPE_ZOOM } from '@ifc-lite/site-context';

/**
 * Sharp satellite and aerial images with the deployment's own ArcGIS key, for places without open ones.
 *
 * Esri bills by the token of a request: with the key itself it counts images, with a session token it
 * counts sessions. Its free images cover more visits than its free sessions, so no session is started
 * here. The address of the images comes from Esri's style, as Esri asks. All globes of a page share it,
 * and reading it is free.
 *
 * This holds only while the account's pay-as-you-go is off. Above the free limits a visit costs about 25
 * times as much by image as by session, so go back to sessions before it is turned on.
 */

const STYLE = 'https://basemapstyles-api.arcgis.com/arcgis/rest/services/styles/v2/styles/arcgis/imagery/standard';
const IMAGE_PIXELS = 256;
/** A service that is blocked here may never answer, and the street map is waiting. */
const TIMEOUT_MS = 20_000;
const DEFAULT_CREDIT = 'Esri, Vantor, Earthstar Geographics, and the GIS User Community';

/**
 * The deployment's ArcGIS key, or empty: then the open images are the only ones. Anyone can read it
 * in the built page, so it must be limited to the site's own address.
 */
export const arcgisKey = (): string => import.meta.env?.VITE_ARCGIS_API_KEY?.trim() ?? '';

/**
 * `limit` where Esri says so. With pay-as-you-go off, an account that has used up its free images loses
 * access, and Esri does not document how that differs from a wrong key: that is `refused`.
 */
export type SatelliteRefusal = 'limit' | 'refused' | 'unavailable';

/** The service does not serve this page. ArcGIS also says so in the body of an answer with status 200. */
class Refused extends Error {
  constructor(message: string, readonly reason: SatelliteRefusal = 'unavailable') { super(message); }
}

const REFUSALS: Readonly<Record<number, SatelliteRefusal>> = { 401: 'refused', 403: 'refused', 429: 'limit', 498: 'refused', 499: 'refused' };
const refusedWith = (code: number) => new Refused(`Satellite images: code ${code}`, REFUSALS[code]);

interface Source { url: string; credit: string }
let source: { key: string; found: Promise<Source> } | null = null;
/** Asking again on every tile would help nobody, so a refusal holds until the page is loaded again. */
let refusedKey: string | null = null;

export interface SatelliteHost {
  signal: AbortSignal;
  /** The first image is on its way: the globe owes the provider its credit, which is plain text. */
  onShown: (credit: string) => void;
  /** Called once per page. */
  onRefused: (reason: SatelliteRefusal) => void;
}

/** A tile of the ground, or `null` where there is no image and the street map has to do. */
export type SatelliteTile = (x: number, y: number, level: number) => Promise<HTMLCanvasElement | null>;

async function readSource(key: string): Promise<Source> {
  const style = new URL(STYLE);
  style.searchParams.set('token', key);
  const answer = await fetch(style, { credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!answer.ok) throw refusedWith(answer.status);
  const { error, sources } = await answer.json();
  if (error) throw refusedWith(Number(error.code));
  for (const { type, tiles, attribution } of Object.values(sources ?? {}) as Array<{ type?: string; tiles?: string[]; attribution?: string }>) {
    if (type !== 'raster' || !tiles?.[0]) continue;
    const [address, query = ''] = tiles[0].split('?');
    // The key goes to Esri only, whatever the style says.
    if (!/^https:\/\/[\w-]+\.arcgis\.com\//.test(address)) break;
    // `blankTile=false`: an honest 404 instead of a grey "no data" picture.
    const wanted = new URLSearchParams(query);
    wanted.set('token', key);
    wanted.set('blankTile', 'false');
    const credit = new DOMParser().parseFromString(attribution ?? '', 'text/html').body.textContent?.trim();
    return { url: `${address}?${wanted}`, credit: credit || DEFAULT_CREDIT };
  }
  throw new Refused('Satellite images: the style names no image tiles');
}

function sourceFor(key: string): Promise<Source> {
  if (source?.key !== key) {
    source = { key, found: readSource(key) };
    source.found.catch(() => { /* swallow-ok: every tile that waits for it reports it */ });
  }
  return source.found;
}

export function createSatelliteTiles(key: string, host: SatelliteHost): SatelliteTile {
  let shown = false;

  /** One image of the service, or `null` where it has none. */
  const image = async (z: number, x: number, y: number): Promise<ImageBitmap | null> => {
    const { url } = await sourceFor(key);
    const answer = await fetch(url.replace('{z}', String(z)).replace('{y}', String(y)).replace('{x}', String(x)),
      // The globe asks for many images again. Esri counts none that the browser still has.
      { signal: AbortSignal.any([host.signal, AbortSignal.timeout(TIMEOUT_MS)]), credentials: 'omit', cache: 'force-cache' });
    if (answer.status in REFUSALS) throw refusedWith(answer.status);
    if (answer.status === 404) return null;
    if (!answer.ok) throw new Error(`Satellite images unavailable (HTTP ${answer.status})`);
    if (/json/.test(answer.headers.get('content-type') ?? '')) throw refusedWith(Number((await answer.json()).error?.code));
    return createImageBitmap(await answer.blob());
  };

  const draw = async (x: number, y: number, level: number): Promise<HTMLCanvasElement | null> => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2 * IMAGE_PIXELS;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Satellite images need a 2D canvas');
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]];
    const answers = await Promise.allSettled(corners.map(([right, down]) => image(level + 1, 2 * x + right, 2 * y + down)));
    const fine = answers.map((answer) => (answer.status === 'fulfilled' ? answer.value : null));
    const failures = answers.flatMap((answer) => (answer.status === 'rejected' ? [answer.reason] : []));
    if (failures.length) {
      for (const part of fine) part?.close();
      // A refusal says more than an image that got lost beside it.
      throw failures.find((failure) => failure instanceof Refused) ?? failures[0];
    }
    const complete = fine.every((part) => part !== null);
    fine.forEach((part, index) => {
      const [right, down] = corners[index];
      if (complete && part) context.drawImage(part, right * IMAGE_PIXELS, down * IMAGE_PIXELS, IMAGE_PIXELS, IMAGE_PIXELS);
      part?.close();
    });
    if (complete) return canvas;
    // No finer images here: a piece of the finest one there is.
    for (let z = level; z >= STREETSCAPE_ZOOM; z--) {
      const pieces = 2 ** (level - z), whole = await image(z, Math.floor(x / pieces), Math.floor(y / pieces)), size = IMAGE_PIXELS / pieces;
      if (whole) {
        context.drawImage(whole, x % pieces * size, y % pieces * size, size, size, 0, 0, canvas.width, canvas.height);
        whole.close();
        return canvas;
      }
    }
    return null;
  };

  return async (x, y, level) => {
    if (refusedKey === key) return null;
    try {
      const tile = await draw(x, y, level);
      if (tile && !shown) {
        shown = true;
        host.onShown((await sourceFor(key)).credit);
      }
      return tile;
    } catch (error) {
      // Before the first image any failure counts: a service that is blocked here never answers.
      if (host.signal.aborted || (shown && !(error instanceof Refused))) throw error;
      if (refusedKey !== key) {
        refusedKey = key;
        console.warn('[globe] satellite images unavailable:', error);
        host.onRefused(error instanceof Refused ? error.reason : 'unavailable');
      }
      return null;
    }
  };
}
