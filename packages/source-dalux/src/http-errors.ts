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

/** Parse a `Retry-After` header (non-negative seconds or HTTP-date) into ms. */
export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const dateMs = Date.parse(trimmed);
  return Number.isNaN(dateMs) ? undefined : Math.max(0, dateMs - Date.now());
}
