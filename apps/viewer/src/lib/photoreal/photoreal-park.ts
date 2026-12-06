/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps one stopped Render session warm for a while (#12386).
 *
 * Stopping and starting Render again is common: compare with the raster
 * view, change a setting with the panel open, press Render twice. A new
 * session spends most of a second on a worker, a GPU device and the scene's
 * BVH before its first image. A parked session keeps all of that and only
 * resyncs, so pressing Render again shows an image at once. It is disposed
 * after `ms`, when another one is parked, or when its owner goes away.
 */
export class PhotorealParking<T extends { dispose(): void }, K> {
  private parked: { item: T; owner: K; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(private readonly ms: number) {}

  /** Park `item` for `owner`; replaces (and disposes) anything parked before. */
  park(item: T, owner: K): void {
    this.clear();
    const timer = setTimeout(() => {
      if (this.parked?.item !== item) return;
      this.parked = null;
      item.dispose();
    }, this.ms);
    this.parked = { item, owner, timer };
  }

  /** The parked item for `owner`, removed from parking; null when there is none. */
  take(owner: K): T | null {
    const parked = this.parked;
    if (!parked) return null;
    this.parked = null;
    clearTimeout(parked.timer);
    if (parked.owner === owner) return parked.item;
    parked.item.dispose();
    return null;
  }

  /** Dispose what is parked. */
  clear(): void {
    const parked = this.parked;
    if (!parked) return;
    this.parked = null;
    clearTimeout(parked.timer);
    parked.item.dispose();
  }
}
