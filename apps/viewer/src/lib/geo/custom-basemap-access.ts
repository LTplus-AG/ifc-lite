/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CustomBasemap } from './custom-basemap';

export const PLACEHOLDER_RE = /\{([^}]*)\}/g;

import { startupRefusal } from '@/lib/startup-refusals';
import type { Refusal } from '@/lib/refusal';

// ─── Browser access (CORS) ──────────────────────────────────────────────────

export interface TileAccessResult {
  /** Whether a browser may read this server's tiles at all (the CORS verdict). */
  status: 'ok' | 'blocked';
  refusal?: Refusal;
  httpStatus?: number;
  /**
   * True when the message reports a problem the user should act on, even
   * though CORS itself is fine — a 401/403 says the key is missing or wrong.
   * Kept separate from `status` because the two verdicts are independent.
   */
  concerning?: boolean;
}

/** One object, so the banner can tell this warning from any other by identity. */
export const BROWSER_ACCESS_BLOCKED = startupRefusal('map.blocked');

/**
 * Substitute a concrete z0 tile so the template can be fetched once. Every
 * placeholder that survives validation is numeric (`{s}` is rejected), so a
 * flat `0` is a well-formed tile address for all of them.
 */
export function firstTileUrl(basemap: CustomBasemap): string {
  return basemap.url.replace(PLACEHOLDER_RE, '0');
}

/**
 * Ask the tile server for one tile and report whether a browser may read it.
 *
 * The discrimination is not the status code: a cross-origin response that
 * reaches JavaScript **at all** has already passed the CORS check, so any
 * readable response — including a 404 from a server whose pyramid starts below
 * z0 — proves browser access works. Only a rejected `fetch` (the opaque
 * `TypeError` the platform gives for a blocked or unreachable request) means
 * the layer would silently render nothing. `mode: 'cors'` is load-bearing:
 * a `no-cors` request resolves opaquely and would report success for exactly
 * the server this check exists to catch.
 */
/**
 * How long the probe waits for the zero tile before giving up.
 *
 * A `fetch` that is refused rejects promptly; a host that completes the
 * handshake and then never answers does not reject at all, and the probe runs
 * on the user's Save path — so without a bound, Save spins with no verdict and
 * no way to tell a slow check from a hung one. Ten seconds is well past any
 * tile server worth configuring and well short of the point where a user
 * concludes the button is broken.
 *
 * Overridable per call so the tests can exercise the bound without waiting on
 * it; the shipped default is what production uses.
 */
export const TILE_PROBE_TIMEOUT_MS = 10_000;

/**
 * Distinct from {@link BROWSER_ACCESS_BLOCKED} because it is a different claim.
 * "This server does not allow browser access" is specific and actionable, and
 * it would be the wrong thing to tell someone whose host is merely slow — the
 * tiles may serve perfectly once the globe is up, and the user would be sent to
 * fix a CORS configuration that is fine.
 */
function tileProbeTimedOutMessage(timeoutMs: number): Refusal {
  // Derived from the bound actually applied, not written out beside it: a
  // message naming a duration the code no longer uses is worse than none.
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  return startupRefusal('map.timeout', { count: seconds });
}

export async function probeTileAccess(
  basemap: CustomBasemap,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = TILE_PROBE_TIMEOUT_MS,
): Promise<TileAccessResult> {
  const url = firstTileUrl(basemap);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (response.ok) return { status: 'ok', httpStatus: response.status };
    // "Normal for a deeper-starting pyramid" is true of a 404 and false of an
    // auth refusal: a 401/403 means every tile at every zoom will be refused,
    // so reassuring wording there would be actively wrong. CORS is fine either
    // way — the response reached JavaScript — which is why `status` stays 'ok'.
    if (response.status === 401 || response.status === 403) {
      return {
        status: 'ok',
        httpStatus: response.status,
        concerning: true,
        refusal: startupRefusal('map.unauthorised', { status: response.status }),
      };
    }
    return {
      status: 'ok',
      httpStatus: response.status,
      refusal: startupRefusal('map.answered', { status: response.status }),
    };
  } catch {
    // Our own abort is the one rejection that is NOT evidence about CORS: the
    // request never got an answer either way. Everything else reaching here is
    // the opaque `TypeError` the platform gives for a blocked or unreachable
    // request, which is exactly the finding.
    if (controller.signal.aborted) {
      return { status: 'blocked', refusal: tileProbeTimedOutMessage(timeoutMs) };
    }
    return { status: 'blocked', refusal: BROWSER_ACCESS_BLOCKED };
  } finally {
    clearTimeout(timer);
  }
}

/** The slice of a Cesium imagery provider this module needs to wrap. */
export interface RequestImageProvider {
  requestImage: (...args: never[]) => unknown;
}

/**
 * Make the browser-access banner retractable.
 *
 * `classifyTileProviderError` raises the banner from a **single** failed tile,
 * which one ad-blocker rule or one DNS blip is enough to produce. Without a way
 * back down, that transient failure leaves "this server does not allow browser
 * access" sitting permanently over a basemap that is drawing fine.
 *
 * Cesium signals recovery internally (`TileProviderError.reportSuccess`) but
 * exposes no success event, so the evidence is taken from the request itself: a
 * `requestImage` promise that RESOLVES means a cross-origin tile was read by
 * this browser — which is precisely the claim the banner denies, and therefore
 * precisely what retracts it. Nothing else is retracted: a successful tile
 * disproves "no browser access" and says nothing about any other warning.
 *
 * `requestImage` returns `undefined` when Cesium throttles the request; that is
 * not a failure and not a success, so it is passed through untouched.
 */
export function attachTileSuccessRetraction(
  provider: RequestImageProvider,
  setWarning: (update: (current: Refusal | null) => Refusal | null) => void,
): void {
  const original = provider.requestImage.bind(provider) as (...args: unknown[]) => unknown;
  provider.requestImage = ((...args: unknown[]) => {
    const pending = original(...args);
    if (pending && typeof (pending as PromiseLike<unknown>).then === 'function') {
      Promise.resolve(pending).then(
        () => setWarning((current) => (current === BROWSER_ACCESS_BLOCKED ? null : current)),
        () => { /* failures belong to the errorEvent listener, not here */ },
      );
    }
    return pending;
  }) as RequestImageProvider['requestImage'];
}

/**
 * Classify a Cesium `TileProviderError` raised on `imageryProvider.errorEvent`.
 *
 * Cesium rejects a failed tile request with a `RequestErrorEvent`
 * (`{ statusCode, response, responseHeaders }`). A CORS refusal never produces
 * a response, so `statusCode` is undefined — that absence is what separates
 * "the browser was refused" from "that particular tile is missing", which is a
 * normal and uninteresting event at the edge of a pyramid. Returns null when
 * there is nothing worth telling the user, so the caller never guesses.
 */
export function classifyTileProviderError(event: unknown): Refusal | null {
  if (typeof event !== 'object' || event === null) return null;
  const inner = (event as { error?: unknown }).error;
  if (typeof inner !== 'object' || inner === null) return null;
  if (inner instanceof Error) return null;
  if (!('statusCode' in inner)) return null;
  const statusCode = (inner as { statusCode?: unknown }).statusCode;
  if (statusCode === undefined) return BROWSER_ACCESS_BLOCKED;
  return null;
}
