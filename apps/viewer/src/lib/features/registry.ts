/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSyncExternalStore } from 'react';
import { isFeatureEnabled } from './index';

const STORAGE_KEY = 'ifc-lite:feature:oci-registry';
const CHANGE_EVENT = 'ifc-lite:oci-registry-changed';

export function isRegistryAvailable(): boolean {
  return isFeatureEnabled('files.sources') && isFeatureEnabled('files.oci-registry');
}

export function isLocalRegistryConfigured(): boolean {
  return Boolean(import.meta.env?.VITE_REGISTRY_ADDRESS);
}

export function isRegistryEnabled(): boolean {
  if (!isRegistryAvailable()) return false;
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === 'true';
  } catch (error) {
    console.warn('[registry] Could not read the feature flag', error);
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) onChange();
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

export function useRegistryEnabled(): boolean {
  return useSyncExternalStore(subscribe, isRegistryEnabled);
}

export function saveRegistryEnabled(enabled: boolean): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(enabled));
  } catch (error) {
    console.warn('[registry] Could not save the feature flag', error);
    return false;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return true;
}
