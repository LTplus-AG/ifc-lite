/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


export const VIENNA_DOWNLOADS = 'https://www.wien.gv.at/ma41datenviewer/downloads/geodaten/';
export const VIENNA_ZIP_RELAY_PATH = '/api/context/vienna';

export function viennaZipUrl(layer: string | null, sheet: string): string | undefined {
  if (layer === 'buildings' && /^\d{3}-\d{3}$/.test(sheet)) return VIENNA_DOWNLOADS + 'lod2_gml/' + sheet.replace('-', '') + '_lod2_gml.zip';
  if (layer === 'terrain' && /^\d{2}\/[1-4]$/.test(sheet)) return VIENNA_DOWNLOADS + 'dgm_tif/' + sheet.replace('/', '_') + '_dgm_tif.zip';
  return undefined;
}

/** Inject the viewer's same-origin ZIP route. The municipal catalogue remains a direct CORS request. */
export function createViennaSameOriginFetch(origin: string, fetchImpl: typeof fetch = globalThis.fetch): typeof fetch {
  const relay = new URL(VIENNA_ZIP_RELAY_PATH, origin);
  if (!['https:', 'http:'].includes(relay.protocol) || relay.username || relay.password) throw new TypeError('Invalid Vienna relay origin');
  return (input, init) => {
    const url = typeof input === 'string'
      ? new URL(input, relay)
      : input instanceof URL
        ? input
        : new URL(input.url, relay);
    if (!url.href.startsWith(VIENNA_DOWNLOADS)) return fetchImpl(input, init);
    const tail = url.href.slice(VIENNA_DOWNLOADS.length);
    const building = /^lod2_gml\/(\d{3})(\d{3})_lod2_gml\.zip$/.exec(tail);
    const terrain = /^dgm_tif\/(\d{2})_([1-4])_dgm_tif\.zip$/.exec(tail);
    if (!building && !terrain) throw new TypeError('Invalid Vienna ZIP sheet');
    const target = new URL(relay);
    target.searchParams.set('layer', building ? 'buildings' : 'terrain');
    if (building) target.searchParams.set('sheet', building[1] + '-' + building[2]);
    else if (terrain) target.searchParams.set('sheet', terrain[1] + '/' + terrain[2]);
    const forwarded: RequestInit = input instanceof Request
      ? {
        method: input.method,
        headers: new Headers(input.headers),
        signal: input.signal,
        ...(input.body !== null && (init?.method ?? input.method) !== 'GET' && (init?.method ?? input.method) !== 'HEAD'
          ? { body: input.body }
          : {}),
        ...init,
        cache: 'default',
        credentials: 'omit',
        redirect: 'error',
      }
      : { ...init, cache: 'default', credentials: 'omit', redirect: 'error' };
    return fetchImpl(target, forwarded);
  };
}
