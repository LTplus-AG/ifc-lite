/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Best-effort localStorage write. Persistence here is an optimisation (caches,
 * "already downloaded" markers), never load-bearing — a `QuotaExceededError`
 * or a locked-down/private-mode storage must degrade to "not persisted this
 * session" with a warning, not abort the sync or download that triggered it.
 */
export function tryWrite(key: string, value: string, what: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`[sources] Failed to persist ${what} (quota exceeded or storage unavailable)`, err);
    return false;
  }
}
