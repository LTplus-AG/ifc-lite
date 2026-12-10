/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Centralised toast phrasing for the extensions / flavors surfaces.
 * Keeps tone, capitalisation, and trailing-punctuation consistent
 * across call sites.
 *
 * Callers pass the result to `toast.success` / `toast.info` /
 * `toast.error` so the colour mapping stays at the call site.
 */

export function failed(operation: string, err: unknown): string {
  const cause = err instanceof Error ? err.message : String(err);
  return `${operation} failed — ${cause}`;
}
