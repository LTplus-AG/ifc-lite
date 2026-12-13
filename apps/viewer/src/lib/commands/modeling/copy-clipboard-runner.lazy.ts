/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Browser boot-light shim for `copySelectionToClipboard`. */

import { getCopySelectionRunner, type CopySelectionRunner } from './copy-clipboard-store.js';

export const getRegisteredCopySelection = getCopySelectionRunner;

export function loadCopySelection(): Promise<CopySelectionRunner> {
  const existing = getCopySelectionRunner();
  if (existing) return Promise.resolve(existing);
  return import('./copy-clipboard.js').then((mod) => mod.copySelectionToClipboard);
}
