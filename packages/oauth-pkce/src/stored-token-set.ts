/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TokenSet } from './types.js';

/**
 * Whether a value round-tripped through `JSON.parse` is actually a usable
 * `TokenSet`, rather than merely valid JSON.
 *
 * `JSON.parse(raw) as TokenSet` is a compile-time assertion about a value
 * that came from outside the program — a `localStorage` entry another script
 * wrote, a key collision with a different writer, an entry truncated by a
 * quota error mid-write, or a `TokenSet` written by a future version of this
 * package with a different shape. TypeScript checks none of that at runtime,
 * so without this guard a well-formed-JSON-but-wrong-shape entry flowed
 * straight through `getValidAccessToken()` to the caller's request layer:
 * `{"refreshToken":"…","expiresAt":<future>}` produced the literal header
 * `Authorization: Bearer undefined`, a numeric `accessToken` produced
 * `Bearer 12345`, and an empty one produced `Bearer `. Each of those is a
 * request the provider answers with a 401 the caller cannot attribute to
 * anything, at a point far away from the storage entry that caused it.
 *
 * The check mirrors what `requestToken` in `token-exchange.ts` establishes
 * about a `TokenSet` this package obtained from a provider — a non-empty
 * string `accessToken`, a finite numeric `expiresAt`, and string-or-absent
 * optional fields — so a refresh's own write cannot fail it. That alignment
 * is a property to keep, not a given: it was false until `requestToken`
 * began validating the optional fields, and while it was false a provider
 * sending `"refresh_token": 12345` made a *successful* sign-in read back
 * here as "never signed in", with each retry reproducing it. Anything
 * loosened on either side has to be loosened on both.
 *
 * The one writer this cannot speak for is `setTokens`, whose argument is
 * caller-supplied and checked only by the type system: a caller reaching it
 * from untyped JavaScript can still store an entry this guard rejects, and
 * it will read back as "no session".
 *
 * `expiresAt` matters as much as `accessToken`: it is the input to the
 * freshness comparison, and a `NaN` there makes `expiresAt - skew > now`
 * false, which reads as "expired" and quietly routes a possibly-fine token
 * into a refresh instead of being caught. `accessToken` is checked for
 * non-whitespace rather than merely non-empty, because `"   "` is just as
 * unusable as `""` — it produces the header `Authorization: Bearer    ` and
 * the same 401 the caller cannot attribute to anything.
 *
 * Fails closed: a value that doesn't pass is reported as *no* stored token,
 * so the caller re-authenticates rather than sending a broken header.
 */
function isTokenSet(value: unknown): value is TokenSet {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.accessToken !== 'string' || candidate.accessToken.trim().length === 0) return false;
  if (typeof candidate.expiresAt !== 'number' || !Number.isFinite(candidate.expiresAt)) return false;
  for (const key of ['refreshToken', 'scope', 'tokenType'] as const) {
    if (candidate[key] !== undefined && typeof candidate[key] !== 'string') return false;
  }
  return true;
}

/**
 * Parses a stored JSON payload into a validated `TokenSet`, failing closed to
 * `undefined` on malformed JSON or an invalid shape.
 */
export function parseStoredTokenSet(raw: string): TokenSet | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // swallow-ok: malformed JSON in persisted storage is treated as signed out
    return undefined;
  }
  return isTokenSet(parsed) ? parsed : undefined;
}
