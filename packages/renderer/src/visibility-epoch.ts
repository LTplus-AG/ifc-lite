/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Content-based change tracking for the per-frame hide/isolate sets.
 *
 * The renderer caches per-batch visibility keyed by the version this tracker
 * produces, so correctness demands the version bumps EXACTLY when the
 * effective filter changes:
 * - Callers may mutate the SAME Set object in place between frames (the
 *   per-mesh filters read the live set every frame, so a reference-compare
 *   epoch would silently diverge from them) — content comparison against a
 *   snapshot catches this.
 * - Callers may pass a FRESH Set with identical content every frame (zustand
 *   slices rebuild the Set on every action) — content comparison avoids a
 *   needless cache rebuild that a reference compare would force.
 */
export class VisibilityEpochTracker {
  private version = 0;
  // Snapshots (copies) of the last-seen effective sets. Copies, not the
  // caller's references — an in-place mutation of the caller's Set must
  // compare against what we saw LAST frame, not against itself.
  private hiddenSnapshot: ReadonlySet<number> | null = null;
  private isolatedSnapshot: ReadonlySet<number> | null = null;

  /**
   * Feed the sets passed to render(); returns the current version, bumped when
   * the content changed since the previous call. An EMPTY hidden set is
   * equivalent to no hidden filter; an EMPTY isolated set is NOT equivalent to
   * null (it isolates nothing, i.e. hides everything). Cost is
   * O(|hidden| + |isolated|) membership checks per call — strictly below the
   * O(scene elements) per-batch scan this version key lets the renderer skip.
   */
  update(
    hiddenIds: ReadonlySet<number> | null | undefined,
    isolatedIds: ReadonlySet<number> | null | undefined,
  ): number {
    const hidden = hiddenIds && hiddenIds.size > 0 ? hiddenIds : null;
    const isolated = isolatedIds ?? null;
    const hiddenChanged = !entityIdSetsEqual(hidden, this.hiddenSnapshot);
    const isolatedChanged = !entityIdSetsEqual(isolated, this.isolatedSnapshot);
    if (hiddenChanged || isolatedChanged) {
      this.version++;
      if (hiddenChanged) this.hiddenSnapshot = hidden ? new Set(hidden) : null;
      if (isolatedChanged) this.isolatedSnapshot = isolated ? new Set(isolated) : null;
    }
    return this.version;
  }

  getVersion(): number {
    return this.version;
  }
}

export function entityIdSetsEqual(
  live: ReadonlySet<number> | null,
  snapshot: ReadonlySet<number> | null,
): boolean {
  if (live === snapshot) return true; // covers null === null
  if (live === null || snapshot === null) return false;
  if (live.size !== snapshot.size) return false;
  for (const id of live) {
    if (!snapshot.has(id)) return false;
  }
  return true;
}

/**
 * Whether a frame changed the hide/isolate sets for good (#12126): a capture
 * frame swaps them for that frame only, and the next normal frame that shows
 * the sets from before the capture is no change either. Only frames whose
 * epoch moved pay for a content comparison.
 */
export class LastingVisibility {
  private version = 0;
  private hidden: ReadonlySet<number> | null = null;
  private isolated: ReadonlySet<number> | null = null;

  changed(version: number, hiddenIds: ReadonlySet<number> | null | undefined,
    isolatedIds: ReadonlySet<number> | null | undefined, transient: boolean): boolean {
    if (transient || version === this.version) return false;
    this.version = version;
    const hidden = hiddenIds && hiddenIds.size > 0 ? hiddenIds : null, isolated = isolatedIds ?? null;
    if (entityIdSetsEqual(hidden, this.hidden) && entityIdSetsEqual(isolated, this.isolated)) return false;
    this.hidden = hidden && new Set(hidden);
    this.isolated = isolated && new Set(isolated);
    return true;
  }

  /** Latest lasting hide/isolate sets from the last non-transient render frame. */
  current(): { hiddenIds: ReadonlySet<number> | undefined; isolatedIds: ReadonlySet<number> | null } {
    return {
      hiddenIds: this.hidden ?? undefined,
      isolatedIds: this.isolated,
    };
  }
}
