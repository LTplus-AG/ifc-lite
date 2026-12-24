/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Browser boot-light shell for `definition-library.ts`. */

import { startupRefusal } from '../startup-refusals.js';
import { refusalFrom, type Refusal } from '../refusal.js';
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

export function saveDefinitionLibrary(library: DefinitionLibrary, writable: boolean): Refusal | null {
  const codec = getDefinitionLibraryCodec();
  if (codec) return codec.save(library, writable);
  if (!writable) return startupRefusal('library.unreadable');
  if (!freshSessionOwnedStorage && hasStoredDefinitionLibrary()) {
    void ensureDefinitionLibraryRuntime().catch((error: unknown) => console.warn('[validation] Failed to load definition codec:', error));
    return startupRefusal('library.stillLoading');
  }
  if (library.entries.some(entry => entry.kind === 'rules')) {
    void ensureDefinitionLibraryRuntime().catch((error: unknown) => console.warn('[validation] Failed to load definition codec:', error));
    return startupRefusal('library.codecLoading');
  }
  try {
    const storage = optionalLocalStorage();
    if (!storage) return startupRefusal('library.noStorage');
    storage.setItem(DEFINITION_LIBRARY_KEY, encodeDefinitionLibrary(library));
    freshSessionOwnedStorage = true;
    return null;
  } catch (error) {
    console.warn('[ifc-lite] validation definition library could not be saved.', error);
    return error instanceof Error ? startupRefusal('library.notSavedBecause', { reason: refusalFrom(error) }) : startupRefusal('library.notSaved');
  }
}
