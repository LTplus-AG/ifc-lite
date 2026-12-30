/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSyncExternalStore } from 'react';
import { loadEpsgIndexByCode, type EpsgIndexEntry } from '@ifc-lite/data';

export type EpsgIndex = ReadonlyMap<string, EpsgIndexEntry>;

let loaded: EpsgIndex | null = null;
let loading = false;
const listeners = new Set<() => void>();

/** The first reader starts the load. After a failure, the next one to appear tries again. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!loaded && !loading) {
    loading = true;
    loadEpsgIndexByCode().then(
      entries => { loaded = entries; for (const notify of [...listeners]) notify(); },
      (error: unknown) => { console.warn('[epsg] The coordinate system index could not be loaded:', error); },
    ).finally(() => { loading = false; });
  }
  return () => { listeners.delete(listener); };
}

const current = () => loaded;

/** The bundled EPSG index, which loads on demand; null until it is there, or when it cannot be had. */
export function useEpsgIndex(): EpsgIndex | null {
  return useSyncExternalStore(subscribe, current, current);
}

const codeOf = (crs: string) => /^EPSG:(\d+)$/i.exec(crs.trim())?.[1];

/** `NGF-IGN69 height (EPSG:5720)` where the index has the code, else `crs` as it is. */
export function crsLabel(index: EpsgIndex | null, crs: string): string {
  const name = index?.get(codeOf(crs) ?? '')?.name;
  return name ? `${name} (${crs})` : crs;
}

/** A well-formed EPSG code that names no system with map coordinates. False while the index is not there. */
export function isUnknownMapCrs(index: EpsgIndex | null, crs: string): boolean {
  const code = codeOf(crs);
  if (!index || !code) return false;
  const entry = index.get(code);
  return !entry || entry.kind === 'Vertical';
}
