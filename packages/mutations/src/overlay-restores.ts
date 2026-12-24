/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MutablePropertyView } from './mutable-property-view.js';

const restores = new WeakMap<MutablePropertyView, number>();

/** How often `restoreOverlay` has replaced the edits of `view`, directly or inside `runAtomic`. Restored edits keep
 * their mutation ids, so what a host noted about an id (that it was undone, say) no longer holds once this changes. */
export function overlayRestoreCount(view: MutablePropertyView): number { return restores.get(view) ?? 0; }

/** @internal Call before publishing, which notifies readers. */
export function countOverlayRestores(view: MutablePropertyView, added = 1): void {
  if (added > 0) restores.set(view, overlayRestoreCount(view) + added);
}
