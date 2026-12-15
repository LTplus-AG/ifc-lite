/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Bearer-token check for the `/metrics` diagnostics endpoint. Split out of `server.ts`. */

import { createHash, timingSafeEqual } from 'node:crypto';
import type * as http from 'node:http';

/**
 * Lift the bearer credential from a diagnostics request — `Authorization`
 * header only. Plain-HTTP diagnostics endpoints (`/metrics`) deliberately do
 * NOT accept `?token=`: a query-string secret leaks via access logs, reverse
 * proxies, traces, and copied URLs. (The WebSocket path keeps its `?token=`
 * fallback because browsers can't set custom handshake headers.)
 */
function extractDiagToken(req: http.IncomingMessage): string | undefined {
  const header = req.headers['authorization'];
  if (typeof header === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (m) return m[1];
  }
  return undefined;
}

/**
 * Constant-time check that the request carries the configured metrics
 * token. Callers gate this on `metricsToken` being set.
 */
export function isMetricsAuthorized(
  req: http.IncomingMessage,
  metricsToken: string,
): boolean {
  const presented = extractDiagToken(req);
  if (typeof presented !== 'string') return false;
  // Compare in constant time WITHOUT branching on length first: returning early
  // on a length mismatch is a timing/length oracle. Hash both sides to a fixed
  // 32-byte digest so `timingSafeEqual` always runs on equal-length buffers and
  // the comparison time is independent of the presented token's length/content.
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(metricsToken).digest();
  return timingSafeEqual(a, b);
}
