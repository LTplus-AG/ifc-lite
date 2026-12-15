/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The server keepalive period and its validation. Split out of `server.ts`. */

/**
 * Application-level keepalive period. Must stay comfortably under
 * y-websocket's hardcoded 30s `messageReconnectTimeout`; 15s matches the
 * awareness renewal cadence the client's watchdog was written around.
 * See `Room.sendKeepalive`.
 */
const KEEPALIVE_INTERVAL_MS = 15_000;

/**
 * The watchdog this keepalive exists to feed. y-websocket closes a connection
 * after this long with no inbound message, and it is a module-level const there
 * with no per-provider override, so we cannot widen it.
 */
const CLIENT_RECONNECT_TIMEOUT_MS = 30_000;

/**
 * Largest keepalive period that can actually keep a connection alive.
 *
 * Merely being under {@link CLIENT_RECONNECT_TIMEOUT_MS} is not enough. A
 * period of 29_999ms against a 30_000ms watchdog leaves 1ms for timer
 * scheduling, serialisation and network transit, so the frame routinely lands
 * after the deadline and the client disconnects anyway. The margin below has
 * to cover a slow hop and an event loop that is busy, or the keepalive is
 * configured and still useless.
 */
const MAX_KEEPALIVE_INTERVAL_MS = 25_000;

/**
 * Validate a configured keepalive period, rejecting values that would silently
 * defeat it in EITHER direction.
 *
 * Too small is the classic footgun: `setInterval` coerces 0, negative and
 * non-finite delays to about 1ms, so a typo turns the keepalive into a flood.
 * Too large is the subtler one and is specific to this feature: a period that
 * does not clear the client's watchdog with margin leaves the server looking
 * correctly configured while the disconnect loop it exists to prevent comes
 * back. Both fail loudly instead.
 */
export function resolveKeepaliveMs(configured: number | undefined): number {
  if (configured === undefined) return KEEPALIVE_INTERVAL_MS;
  if (
    !Number.isFinite(configured) ||
    configured <= 0 ||
    configured > MAX_KEEPALIVE_INTERVAL_MS
  ) {
    throw new Error(
      `[collab-server] keepaliveIntervalMs must be a finite number in (0, ${MAX_KEEPALIVE_INTERVAL_MS}]; ` +
        `got ${configured}. The client closes after ${CLIENT_RECONNECT_TIMEOUT_MS}ms of silence, ` +
        'so the period must clear that with margin for transit and scheduling.',
    );
  }
  return configured;
}
