/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MutablePropertyView } from './mutable-property-view.js';

const restores = new WeakMap<MutablePropertyView, { current: number; highest: number }>();

/**
 * Tells whether `restoreOverlay` has replaced the edits of `view`, directly or inside `runAtomic` or a committed
 * `prepareAtomic`: every restore raises it. Restored edits keep their mutation ids, so what a host noted about an id
 * (that it was undone, say) no longer holds once this changes. Rolling a prepared transaction back brings the earlier
 * edits back and with them the earlier number, so older notes hold again. No later restore uses a number twice.
 */
export function overlayRestoreCount(view: MutablePropertyView): number { return restores.get(view)?.current ?? 0; }

/** @internal Call before publishing, which notifies readers. */
export function countOverlayRestores(view: MutablePropertyView, added = 1): void {
  if (added <= 0) return;
  const next = (restores.get(view)?.highest ?? 0) + added;
  restores.set(view, { current: next, highest: next });
}

/** @internal The edits of the time of `count` are back. Call before publishing. */
export function returnToOverlayRestoreCount(view: MutablePropertyView, count: number): void {
  const entry = restores.get(view);
  if (entry) entry.current = count;
}
