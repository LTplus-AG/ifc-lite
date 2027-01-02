/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light lazy bridge for `lib/document/persistence.ts` so `documentSlice`
 * stays off document schema validators, migration codecs, receipt decoders,
 * and cross-package report validators (`@ifc-lite/ids`, `@ifc-lite/charts`,
 * `@ifc-lite/lists`, `@ifc-lite/sdk/review`) during cold startup.
 */

import type { ContentDefinition } from '../storage/content-migration.js';
import type { DocumentSpec } from './types.js';

export type DocumentPersistenceModule = typeof import('./persistence.js');

let loadedContent: ContentDefinition<DocumentSpec> | null = null;
let loadingPromise: Promise<DocumentPersistenceModule> | null = null;

/** Registered once when `lib/document/persistence.ts` evaluates. */
export function registerDocumentContent(content: ContentDefinition<DocumentSpec>): void {
  loadedContent = content;
}

/** Synchronously returns the document codec if `persistence.ts` is already loaded. */
export function getLoadedDocumentContent(): ContentDefinition<DocumentSpec> | null {
  return loadedContent;
}

/** Load `lib/document/persistence.ts` on demand, clearing the cached promise on failure so retries succeed. */
export function loadDocumentPersistence(): Promise<DocumentPersistenceModule> {
  if (loadedContent && loadingPromise) return loadingPromise;
  loadingPromise ??= import('./persistence.js')
    .then((mod) => {
      loadedContent = mod.documentContent;
      return mod;
    })
    .catch((error: unknown) => {
      loadingPromise = null;
      throw error;
    });
  return loadingPromise;
}
