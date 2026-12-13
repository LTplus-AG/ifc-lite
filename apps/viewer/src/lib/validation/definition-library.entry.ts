/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Default (eager) entry for Node tests; Vite aliases this to `definition-library.lazy.ts`. */

import { optionalLocalStorage } from '../storage/unreadable-entry.js';
import { DEFINITION_LIBRARY_KEY } from './definition-library-core.js';

export * from './definition-library.js';
export function isDefinitionLibraryRuntimeLoaded(): boolean { return true; }
export function hasStoredDefinitionLibrary(): boolean {
  try { return optionalLocalStorage()?.getItem(DEFINITION_LIBRARY_KEY) != null; }
  catch (error) { console.warn('[validation] Could not inspect saved check storage:', error); return true; }
}
export function ensureDefinitionLibraryRuntime(): Promise<void> { return Promise.resolve(); }
