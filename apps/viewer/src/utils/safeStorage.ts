/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Best-effort browser `localStorage` accessors that tolerate private browsing,
 * blocked storage, SSR/worker environments, and quota exhaustion without
 * scattering silent `try { localStorage.* } catch {}` blocks across slices.
 */

export function safeStorageGet(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    // swallow-ok: localStorage access can throw in private browsing or blocked-storage contexts
    return null;
  }
}

export function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    // swallow-ok: localStorage writes can fail under private browsing or quota exhaustion; in-memory state still applies
  }
}

export function safeStorageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch {
    // swallow-ok: localStorage removal can fail in private browsing or blocked-storage contexts
  }
}
