/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How often an appearance preview was cancelled (#14770). A preview hides instanced shapes in the scene alone, and
 * cancelling it shows them again there: nothing in the store changes, so whoever was refused meanwhile watches this.
 */
let ends = 0;
const listeners = new Set<() => void>();

export const appearancePreviewEnds = (): number => ends;

export function subscribeAppearancePreviewEnds(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function noteAppearancePreviewEnd(): void {
  ends++;
  for (const listener of listeners) listener();
}
