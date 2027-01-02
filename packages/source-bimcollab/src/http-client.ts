/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PluginContext } from '@ifc-lite/plugin-api';
import type { BimcollabSession } from './types.js';
import { writeDebug } from './stderr-log.js';

export class BimcollabHttpError extends Error {
  readonly reauthenticationRequired: boolean;
  constructor(readonly status: number, readonly downloadUnavailable = false, indexTooLarge = false) {
    super(status === 401 ? 'BIMcollab session expired or not accepted; sign in again.'
      : status === 403 ? 'BIMcollab: no document access in this space.'
      : downloadUnavailable ? 'BIMcollab: no download URL available for this document.'
      : indexTooLarge ? 'BIMcollab legacy download: a location index exceeds the 5,000-document limit; download it in BIMcollab.'
      : `BIMcollab request failed (${status}).`);
    this.name = 'BimcollabHttpError';
    this.reauthenticationRequired = status === 401;
  }
}

export interface BimcollabTransport {
  docs(ctx: PluginContext, session: BimcollabSession, path: string, signal?: AbortSignal): Promise<Response>;
  index(ctx: PluginContext, session: BimcollabSession, locationId: number, signal?: AbortSignal): Promise<Response>;
  download(ctx: PluginContext, session: BimcollabSession, versionId: number, signal?: AbortSignal): Promise<Response>;
}

export async function checked(response: Response): Promise<Response> {
  if (response.ok) return response;
  let body = '';
  if (response.status === 404 || response.status === 502) {
    try {
      body = await response.text();
    } catch (error) {
      if ((error instanceof DOMException || error instanceof Error) && error.name === 'AbortError') throw error;
      writeDebug('[source-bimcollab] failed to read error response body', error instanceof Error ? error.name : error);
    }
  }
  const unavailable = response.status === 404 && /No download URL available for this document/i.test(body);
  const indexTooLarge = response.status === 502 && /index_too_large/i.test(body);
  throw new BimcollabHttpError(response.status, unavailable, indexTooLarge);
}

/**
 * BIMcollab's Documents hosts, one per region. A Documents host only ever comes
 * from this list; the relay holds the same two (`server/sources/bimcollab-relay.ts`).
 */
const DOCUMENTS_ORIGINS = { eu: 'https://api.eu.bimcollab.com', uk: 'https://api.uk.bimcollab.com' } as const;
type Region = keyof typeof DOCUMENTS_ORIGINS;
const STRUCTURE = 'project-structure';

type Send = (region: Region, path: string, signal?: AbortSignal) => Promise<Response>;

/** Waits for shared work: an abort releases this caller and leaves the work to the others. */
function abortable<T>(shared: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return shared;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void shared.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/**
 * Finds the region that serves a space and remembers it for the transport's
 * lifetime. No token claim or URL we have seen names the region, so EU is asked
 * first, and UK only when EU answers `project-structure` with 404 or 403. That
 * path names nothing but the space, so a 404 means EU does not have it.
 * A 403 is what an EU user without document access gets, but EU might also give
 * it for a UK space: UK is then asked once, and EU's answer stands unless UK
 * serves the space. A 401, a server error or a network failure from EU never
 * sends the request, or its bearer, to UK.
 */
class SpaceRegions {
  private readonly known = new Map<string, Region>();
  private readonly askingUk = new Map<string, Promise<string>>();
  constructor(private readonly pinned?: Region) {}

  async request(spaceGuid: string, path: string, send: Send, signal?: AbortSignal): Promise<Response> {
    const space = spaceGuid.toLowerCase();
    const known = this.pinned ?? this.known.get(space);
    if (known) return send(known, path, signal);
    let euError: BimcollabHttpError;
    try {
      const response = await send('eu', path, signal);
      this.known.set(space, 'eu');
      return response;
    } catch (error) {
      // "No download URL" names a document EU found, so the space is there.
      if (!(error instanceof BimcollabHttpError) || error.downloadUnavailable || ![403, 404].includes(error.status)) throw error;
      euError = error;
    }
    // A host can sync or download before listing projects. EU's answer may then
    // be about the document, so ask about the space. That only settles the
    // region: if it fails, the caller still gets the answer about the document.
    if (path !== STRUCTURE && !this.known.has(space)) {
      try {
        await (await this.request(spaceGuid, STRUCTURE, send, signal)).body?.cancel();
      } catch (error) {
        signal?.throwIfAborted();
        writeDebug('[source-bimcollab] region of the space not settled', error instanceof Error ? error.name : error);
        throw euError;
      }
    }
    // Also settled if a parallel request got there while EU was answering this one.
    const settled = this.known.get(space);
    if (settled === 'uk') return send('uk', path, signal);
    if (settled === 'eu') throw euError;
    try {
      const structure = await abortable(this.askUk(space, euError.status === 403, send), signal);
      return new Response(structure, { headers: { 'content-type': 'application/json' } });
    } catch (ukError) {
      signal?.throwIfAborted();
      throw euError.status === 403 ? euError : ukError;
    }
  }

  /**
   * UK's `project-structure`. Parallel requests share one question, so it takes
   * no caller's signal, and its text, because a body can be read only once.
   */
  private askUk(space: string, euRefused: boolean, send: Send): Promise<string> {
    const asking = this.askingUk.get(space) ?? send('uk', STRUCTURE).then(async (response) => {
      const structure = await response.text();
      this.known.set(space, 'uk');
      return structure;
    }).catch((error: unknown) => {
      // Do not send an EU user's token to UK again on every request.
      if (euRefused) this.known.set(space, 'eu');
      throw error;
    }).finally(() => this.askingUk.delete(space));
    this.askingUk.set(space, asking);
    return asking;
  }
}

export class RelayBimcollabTransport implements BimcollabTransport {
  private readonly base: string;
  private readonly regions = new SpaceRegions();
  /** fetchFn must be a host-approved same-origin fetch, not the upstream-rewriting ctx.fetch. */
  constructor(baseUrl = '/api/bimcollab', private readonly fetchFn?: typeof fetch) {
    if (!baseUrl.startsWith('/') || baseUrl.startsWith('//') || /[?#\\]/.test(baseUrl)) {
      throw new Error('BIMcollab relay must be a same-origin absolute path.');
    }
    this.base = baseUrl.replace(/\/+$/, '');
  }
  private async request(ctx: PluginContext, session: BimcollabSession, path: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const token = await session.getAccessToken();
    signal?.throwIfAborted();
    return checked(await (this.fetchFn ?? ctx.fetch)(`${this.base}/${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal, credentials: 'omit', redirect: 'error',
    }));
  }
  docs(ctx: PluginContext, s: BimcollabSession, path: string, signal?: AbortSignal) {
    // EU keeps the unprefixed route, so it works against a relay that predates `docs/uk/`.
    return this.regions.request(s.spaceGuid, path, (region, docsPath, sendSignal) =>
      this.request(ctx, s, `docs/${region === 'uk' ? 'uk/' : ''}${encodeURIComponent(s.spaceGuid)}/${docsPath}`, sendSignal), signal);
  }
  index(ctx: PluginContext, s: BimcollabSession, locationId: number, signal?: AbortSignal) {
    return this.request(ctx, s, `space/${encodeURIComponent(s.spaceLabel)}/index?locationId=${locationId}`, signal);
  }
  download(ctx: PluginContext, s: BimcollabSession, versionId: number, signal?: AbortSignal) {
    return this.request(ctx, s, `space/${encodeURIComponent(s.spaceLabel)}/download/${versionId}`, signal);
  }
}

/** Node/CLI public API transport. Legacy web-app downloads require a relay. */
export class DirectBimcollabTransport implements BimcollabTransport {
  private readonly regions: SpaceRegions;
  /** `origin` pins one of the two Documents hosts; without it the region is found per space. */
  constructor(private readonly fetchFn: typeof fetch, origin?: string) {
    const pinned = origin === undefined ? undefined
      : (Object.keys(DOCUMENTS_ORIGINS) as Region[]).find(region => DOCUMENTS_ORIGINS[region] === new URL(origin).origin);
    if (origin !== undefined && !pinned) {
      throw new Error(`BIMcollab Documents origin must be one of ${Object.values(DOCUMENTS_ORIGINS).join(', ')}.`);
    }
    this.regions = new SpaceRegions(pinned);
  }
  docs(_ctx: PluginContext, s: BimcollabSession, path: string, signal?: AbortSignal) {
    return this.regions.request(s.spaceGuid, path, async (region, docsPath, sendSignal) => {
      sendSignal?.throwIfAborted();
      const token = await s.getAccessToken();
      return checked(await this.fetchFn(`${DOCUMENTS_ORIGINS[region]}/spaces/${encodeURIComponent(s.spaceGuid)}/documents/v1/${docsPath}`, {
        headers: { Authorization: `Bearer ${token}` }, signal: sendSignal, credentials: 'omit', redirect: 'error',
      }));
    }, signal);
  }
  async index(): Promise<Response> { throw new Error('Legacy BIMcollab download requires a relay transport.'); }
  async download(): Promise<Response> { throw new Error('Legacy BIMcollab download requires a relay transport.'); }
}
