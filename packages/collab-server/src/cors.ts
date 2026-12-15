/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** CORS headers and preflight policy for the collab-server HTTP routes. Split out of `server.ts`. */

import type * as http from 'node:http';

/**
 * Cross-origin policy for the HTTP routes (`/blobs`, `/collab/*`, `/healthz`,
 * `/metrics`). The viewer is typically served from a different origin than the
 * collab-server, so a browser `fetch()`/`PUT` to the blob route needs
 * `Access-Control-Allow-*` headers and an `OPTIONS` preflight response —
 * without them the WebSocket doc syncs but geometry blobs are blocked, so
 * recipients see an empty model.
 */
export interface CorsOptions {
  /**
   * Allowed origin(s). `'*'` or omitted reflects whatever `Origin` the
   * request carries (permissive — fine for dev and same-trust deployments).
   * An explicit string or array restricts to those origins; a non-matching
   * origin gets no CORS headers (and the browser blocks the request).
   */
  origin?: '*' | string | string[];
}

/** Headers a browser blob client (`HttpBlobStore`) sends; allowed on preflight. */
const CORS_ALLOW_HEADERS = 'Content-Type, Authorization, Accept, X-Blob-Hash';
const CORS_ALLOW_METHODS = 'GET, HEAD, PUT, POST, DELETE, OPTIONS';
const CORS_EXPOSE_HEADERS = 'X-Blob-Hash, Content-Length';

/**
 * Resolve the `Access-Control-Allow-Origin` value for a request, or `null`
 * when the origin isn't allowed (no CORS headers are then written).
 */
function resolveAllowedOrigin(
  cors: CorsOptions | false | undefined,
  requestOrigin: string | undefined,
): string | null {
  if (cors === false) return null;
  const origin = cors?.origin;
  // The default reflects the caller's Origin and uses '*' when no Origin is
  // sent. Cross-origin requests must omit credentials because the response
  // does not send Access-Control-Allow-Credentials.
  if (origin === undefined || origin === '*') return requestOrigin ?? '*';
  const allow = Array.isArray(origin) ? origin : [origin];
  if (requestOrigin && allow.includes(requestOrigin)) return requestOrigin;
  return null;
}

/** Write CORS headers onto a response. Returns true if cross-origin is allowed. */
export function applyCors(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cors: CorsOptions | false | undefined,
): boolean {
  const allowed = resolveAllowedOrigin(cors, req.headers.origin);
  if (allowed === null) return false;
  res.setHeader('Access-Control-Allow-Origin', allowed);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', CORS_ALLOW_METHODS);
  res.setHeader('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
  res.setHeader('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
  res.setHeader('Access-Control-Max-Age', '86400');
  // Lets the blob bytes be read by a COEP `credentialless`/`require-corp` page.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  return true;
}
