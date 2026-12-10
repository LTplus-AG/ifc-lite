/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Browser boot-light shell for `definition-library.ts`. */

import { optionalLocalStorage } from '../storage/unreadable-entry.js';
import {
  DEFINITION_LIBRARY_KEY, emptyDefinitionLibrary, encodeDefinitionLibrary, getDefinitionLibraryCodec,
  type DefinitionLibrary, type DefinitionLibraryRead,
} from './definition-library-core.js';

export * from './definition-library-core.js';

let loading: Promise<void> | null = null;
let freshSessionOwnedStorage = false;

export function isDefinitionLibraryRuntimeLoaded(): boolean { return getDefinitionLibraryCodec() !== null; }

export function ensureDefinitionLibraryRuntime(): Promise<void> {
  if (getDefinitionLibraryCodec()) return Promise.resolve();
  loading ??= import('./definition-library.js').then(() => undefined, (error: unknown) => { loading = null; throw error; });
  return loading;
}

export function hasStoredDefinitionLibrary(): boolean {
  try { return optionalLocalStorage()?.getItem(DEFINITION_LIBRARY_KEY) != null; }
  catch (error) { console.warn('[validation] Could not inspect saved check storage:', error); return true; }
}

export function loadDefinitionLibrary(): DefinitionLibraryRead {
  const codec = getDefinitionLibraryCodec();
  if (codec) return codec.load();
  if (hasStoredDefinitionLibrary()) {
    return { library: emptyDefinitionLibrary(), error: null, writable: false, hydrating: true };
  }
  return { library: emptyDefinitionLibrary(), error: null, writable: true };
}

export function saveDefinitionLibrary(library: DefinitionLibrary, writable: boolean): string | null {
  const codec = getDefinitionLibraryCodec();
  if (codec) return codec.save(library, writable);
  if (!writable) return 'Saved checks could not be read or backed up. Existing storage has been preserved.';
  if (!freshSessionOwnedStorage && hasStoredDefinitionLibrary()) {
    void ensureDefinitionLibraryRuntime().catch((error: unknown) => console.warn('[validation] Failed to load definition codec:', error));
    return 'Saved checks are still loading; existing storage has been preserved.';
  }
  if (library.entries.some(entry => entry.kind === 'rules')) {
    void ensureDefinitionLibraryRuntime().catch((error: unknown) => console.warn('[validation] Failed to load definition codec:', error));
    return 'Validation codec is still loading; retry saving once ready.';
  }
  try {
    const storage = optionalLocalStorage();
    if (!storage) return 'Checks remain available in this session, but browser storage is unavailable.';
    storage.setItem(DEFINITION_LIBRARY_KEY, encodeDefinitionLibrary(library));
    freshSessionOwnedStorage = true;
    return null;
  } catch (error) {
    console.warn('[ifc-lite] validation definition library could not be saved.', error);
    return error instanceof Error ? `Checks remain available in this session, but could not be saved: ${error.message}` : 'Checks could not be saved.';
  }
}
