/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSyncExternalStore } from 'react';

const KEY = 'ifc-lite:has-loaded-model';
const listeners = new Set<() => void>();
let loadedWithoutStorage = false;

function storageChanged(event: StorageEvent) {
  if (event.key !== KEY && event.key !== null) return;
  if (event.storageArea && event.storageArea !== window.localStorage) return;
  if (event.newValue === null || event.newValue === '1') loadedWithoutStorage = false;
  syncStorageListener();
  for (const notify of listeners) notify();
}

function syncStorageListener() {
  // The welcome screen unmounts while viewing a model. A clear in another
  // tab must still invalidate a memory-only success during that time.
  if (listeners.size || loadedWithoutStorage) window.addEventListener('storage', storageChanged);
  else window.removeEventListener('storage', storageChanged);
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  syncStorageListener();
  return () => {
    listeners.delete(notify);
    syncStorageListener();
  };
}

// Older browsers only have the Recent list. New picks enter that list before
// parsing, so preserve the pre-pick history until the loader reports success.
export function rememberInitialHistory(hadRecentFiles: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.localStorage.getItem(KEY) === null) {
      window.localStorage.setItem(KEY, hadRecentFiles ? '1' : '0');
    }
  } catch (error) {
    console.debug('[welcome] Could not initialize load history', error);
  }
}

export function rememberModelLoaded(): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.localStorage.getItem(KEY) !== '1') window.localStorage.setItem(KEY, '1');
    loadedWithoutStorage = false;
  } catch (error) {
    loadedWithoutStorage = true;
    console.debug('[welcome] Load history is limited to this tab', error);
  }
  syncStorageListener();
  for (const notify of listeners) notify();
}

export function useHasLoadedModel(hadRecentFiles: boolean): boolean {
  return useSyncExternalStore(subscribe, () => {
    if (loadedWithoutStorage) return true;
    try {
      const value = window.localStorage.getItem(KEY);
      return value === null ? hadRecentFiles : value !== '0';
    } catch {
      // swallow-ok: with unknown history, omit optional onboarding.
      return true;
    }
  }, () => true);
}
