/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

type StorageArea = 'localStorage' | 'sessionStorage';

/** Returns null for a missing key or unavailable browser storage. */
export function safeStorageGet(key: string, area: StorageArea = 'localStorage'): string | null {
  try {
    return globalThis[area]?.getItem(key) ?? null;
  } catch {
    // swallow-ok: browsers can deny storage access; callers use their defaults
    return null;
  }
}

/** Returns null for unavailable storage, a missing key, or malformed JSON. */
export function safeStorageGetJson(key: string): unknown {
  const raw = safeStorageGet(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    // swallow-ok: invalid persisted JSON is unusable; callers use their defaults
    return null;
  }
}

/** Returns whether the storage write completed. */
export function safeStorageSet(key: string, value: string, area: StorageArea = 'localStorage'): boolean {
  try {
    const storage = globalThis[area];
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    // swallow-ok: quota or storage restrictions prevent persistence; callers can keep in-memory state
    return false;
  }
}

/** Best-effort removal for callers whose in-memory state is already cleared. */
export function safeStorageRemove(key: string): void {
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // swallow-ok: blocked browser storage prevents removing the persisted copy
  }
}
