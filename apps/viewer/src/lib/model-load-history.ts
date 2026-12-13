/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSyncExternalStore } from 'react';

const KEY = 'ifc-lite:has-loaded-model';
const listeners = new Set<() => void>();
let loadedWithoutStorage = false;

function subscribe(notify: () => void) {
  const changed = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) notify();
  };
  listeners.add(notify);
  window.addEventListener('storage', changed);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', changed);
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
  if (typeof window === 'undefined' || loadedWithoutStorage) return;
  try {
    if (window.localStorage.getItem(KEY) === '1') return;
    window.localStorage.setItem(KEY, '1');
  } catch (error) {
    loadedWithoutStorage = true;
    console.debug('[welcome] Load history is limited to this tab', error);
  }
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
