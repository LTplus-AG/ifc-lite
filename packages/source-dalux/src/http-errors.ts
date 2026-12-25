/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Thrown when Dalux's bookmark pagination looks broken in a way that can't
 * be reconciled with "the listing is simply done": a `nextPage` link with no
 * bookmark, or a bookmark that repeats while the page carrying it still has
 * items on it (see {@link fetchPage}). Callers must not treat this as "no
 * more data": it means the listing is truncated and the caller should say
 * so, not report a clean success with fewer rows than actually exist
 * upstream. */
export class DaluxPaginationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DaluxPaginationError';
  }
}

/** Thrown for a non-2xx Dalux API response. Carries the actual HTTP status
 * so callers that need to branch on it (auth-failure detection in
 * `testConnection`, for one) match on `status` rather than on substrings of
 * the interpolated error message — a truncated upstream body can contain
 * digits that happen to look like a status code without being one. */
export class DaluxHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'DaluxHttpError';
  }
}

/** Errors `fetch` itself rejected with. They are plain TypeErrors, which a malformed answer can
 * cause too while it is decoded, so the client notes which ones came from the connection. */
const connectionErrors = new WeakSet<TypeError>();

/** Passes on, unchanged, what `fetch` or reading its body rejected with. */
export function rethrowTransportError(error: unknown): never {
  if (error instanceof TypeError) connectionErrors.add(error);
  throw error;
}

/** Whether the connection failed before the whole answer arrived. */
export function isConnectionError(error: unknown): boolean {
  return error instanceof TypeError && connectionErrors.has(error);
}

/** Parse a `Retry-After` header (whole seconds or HTTP-date) into ms; undefined for anything else. */
export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  // `Date.parse` also reads "-1" and "junk 1" as dates. An HTTP-date is what `toUTCString` writes for a
  // four-digit year: always 29 characters.
  if (trimmed.length !== 29) return undefined;
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs) || new Date(dateMs).toUTCString() !== trimmed) return undefined;
  return Math.max(0, dateMs - Date.now());
}
