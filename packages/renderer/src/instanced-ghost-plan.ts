/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deciding which instanced occurrences should be faded, separately from doing
 * it.
 *
 * The write side has to live in `Scene` — it owns the instance buffers — but
 * the decision does not, and the decision is where the bugs were: a membership
 * diff that could not see an override being dropped, a shard streaming in, or
 * the alpha changing (#2606 review). Pulled out here so it can be tested as a
 * function rather than through a GPU-shaped mock, and so `scene.ts` grows by a
 * call rather than by another stateful subsystem.
 */

import { OPAQUE_ALPHA_CUTOFF, isDeliberateOverride, type RGBAOverrideMap } from './overlay-routing.js';

export interface InstancedGhostInputs {
  /** Everything NOT in this set fades. `null`/`undefined` means no X-Ray. */
  ghostExceptIds: ReadonlySet<number> | null | undefined;
  /**
   * Per-entity alpha (`RenderOptions.transparencyOverrides`, #13179). An entry
   * wins over the ghost alpha, as on the flat path (`XRayAlpha.forEntity`);
   * one at or above `OPAQUE_ALPHA_CUTOFF` keeps the occurrence solid.
   */
  overrides?: ReadonlyMap<number, number> | null;
  /** Active colour overrides; a deliberate one is not ghosted (`isDeliberateOverride`). */
  colorOverrides?: RGBAOverrideMap | null;
  /** Exempt from fading, matching the flat path. */
  selectedIds: ReadonlySet<number> | null | undefined;
  /** Every instanced express id currently in the scene (the scene's entity map). */
  instancedIds: { keys(): Iterable<number>; has(id: number): boolean };
  /** The ids faded right now, with the alpha each was written with. */
  current: ReadonlyMap<number, number>;
  /** Alpha for ids faded by the ghost set. */
  ghostAlpha: number;
  /**
   * Something other than the inputs above changed the instance colour bytes —
   * a shard landing, an override applied or dropped. The diff cannot see
   * those, so they force a full re-apply.
   */
  dirty: boolean;
}

export interface InstancedGhostPlan {
  /** The ids that should be faded after this pass, and their alpha. */
  next: Map<number, number>;
  /** Ids to write their `next` alpha onto. */
  toFade: number[];
  /** Ids to put back — to their override if one is active, else their own colour. */
  toRestore: number[];
  /** False when there is provably nothing to do, so the caller can return early. */
  changed: boolean;
}

/**
 * Note the asymmetry in `toFade`: an unchanged plan with `dirty` re-fades
 * EVERYTHING still faded, not just ids whose alpha moved, because the bytes
 * underneath may have been overwritten since they were last set.
 */
export function planInstancedGhosting(input: InstancedGhostInputs): InstancedGhostPlan {
  const { ghostExceptIds, overrides, colorOverrides, selectedIds, instancedIds, current, ghostAlpha, dirty } = input;

  const next = new Map<number, number>();
  const fade = (eid: number, alpha: number | undefined) => {
    if (alpha !== undefined && alpha < OPAQUE_ALPHA_CUTOFF && !selectedIds?.has(eid)) next.set(eid, alpha);
  };
  if (ghostExceptIds != null) {
    // X-Ray names what stays solid, so every instanced id has to be visited.
    for (const eid of instancedIds.keys()) {
      const ghosted = !ghostExceptIds.has(eid) && !isDeliberateOverride(colorOverrides?.get(eid));
      fade(eid, overrides?.get(eid) ?? (ghosted ? ghostAlpha : undefined));
    }
  } else if (overrides != null) {
    // Overrides alone: visit only the overridden ids, not the whole scene, every frame.
    for (const [eid, alpha] of overrides) if (instancedIds.has(eid)) fade(eid, alpha);
  }

  if (!dirty && next.size === current.size) {
    let same = true;
    for (const [eid, alpha] of next) {
      if (current.get(eid) !== alpha) { same = false; break; }
    }
    if (same) return { next, toFade: [], toRestore: [], changed: false };
  }

  const toRestore: number[] = [];
  for (const eid of current.keys()) {
    if (!next.has(eid)) toRestore.push(eid);
  }

  const toFade: number[] = [];
  for (const [eid, alpha] of next) {
    if (dirty || current.get(eid) !== alpha) toFade.push(eid);
  }

  return { next, toFade, toRestore, changed: true };
}
