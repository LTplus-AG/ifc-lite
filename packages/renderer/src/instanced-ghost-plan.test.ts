/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ghosting decision, tested as a decision (#2606 review).
 *
 * `scene-instanced-ghosting.test.ts` asserts the same behaviour through the
 * bytes actually written to the instance colour lane, which is the proof that
 * matters. These are here because the fast path and the forced re-apply are
 * cheaper to pin down directly than to infer from a write log, and because the
 * planner is the part that can be reasoned about without a device at all.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { planInstancedGhosting, type InstancedGhostInputs } from './instanced-ghost-plan.js';
import { DEFAULT_GHOST_ALPHA, shouldRouteBatchTransparent, shouldRouteMeshTransparent } from './overlay-routing.js';
import { XRayAlpha } from './xray-alpha.js';
import type { RenderOptions } from './types.js';

/** `ids` faded at the default ghost alpha. */
const faded = (ids: number[], alpha = 0.12) => new Map(ids.map((id) => [id, alpha] as const));

function plan(over: Partial<InstancedGhostInputs> = {}) {
  return planInstancedGhosting({
    ghostExceptIds: new Set([1]),
    selectedIds: null,
    instancedIds: new Set([1, 2, 3]),
    current: new Map<number, number>(),
    ghostAlpha: 0.12,
    dirty: false,
    ...over,
  });
}

describe('planInstancedGhosting', () => {
  it('ghosts everything outside the except-set', () => {
    const p = plan();
    assert.deepEqual([...p.next.keys()].sort(), [2, 3]);
    assert.deepEqual(p.toFade.sort(), [2, 3]);
    assert.deepEqual(p.toRestore, []);
  });

  it('treats null as no X-Ray and an empty set as ghost-everything', () => {
    assert.deepEqual([...plan({ ghostExceptIds: null }).next.keys()], []);
    assert.deepEqual([...plan({ ghostExceptIds: new Set() }).next.keys()].sort(), [1, 2, 3]);
  });

  it('exempts the selection', () => {
    assert.deepEqual([...plan({ selectedIds: new Set([2]) }).next.keys()], [3]);
  });

  it('reports no change when membership is stable', () => {
    const p = plan({ current: faded([2, 3]) });
    assert.equal(p.changed, false);
    assert.deepEqual(p.toFade, []);
    assert.deepEqual(p.toRestore, []);
  });

  it('re-fades everything still ghosted when the bytes went dirty', () => {
    // Not just the delta: an override drop or a new shard may have overwritten
    // occurrences the membership diff considers untouched.
    const p = plan({ current: faded([2, 3]), dirty: true });
    assert.equal(p.changed, true);
    assert.deepEqual(p.toFade.sort(), [2, 3]);
  });

  it('re-fades everything still ghosted when the alpha changes', () => {
    const p = plan({ current: faded([2, 3]), ghostAlpha: 0.5 });
    assert.deepEqual(p.toFade.sort(), [2, 3]);
  });

  it('does not treat an alpha change as work when nothing is ghosted', () => {
    const p = plan({ ghostExceptIds: null, ghostAlpha: 0.5 });
    assert.equal(p.changed, false);
  });

  it('still reports a change when a dirty pass has nothing to write', () => {
    // Nothing is ghosted and nothing was, but the bytes went dirty. Both lists
    // come back empty, and `changed` must still be true: the caller clears the
    // dirty flag on the strength of it, and a `changed` derived from the list
    // lengths would leave the flag set forever, forcing a full rewrite on
    // every subsequent frame.
    const p = plan({ ghostExceptIds: null, dirty: true });
    assert.equal(p.changed, true);
    assert.deepEqual(p.toFade, []);
    assert.deepEqual(p.toRestore, []);
  });

  it('restores ids that left the ghost set', () => {
    const p = plan({ ghostExceptIds: new Set([1, 2]), current: faded([2, 3]) });
    assert.deepEqual(p.toRestore, [2]);
    assert.deepEqual(p.toFade, [], 'id 3 is already faded and nothing forced a rewrite');
  });

  describe('per-element alphas (#13179)', () => {
    it('fades only the overridden ids, at their own alpha, with no X-Ray', () => {
      const p = plan({ ghostExceptIds: null, overrides: new Map([[2, 0.3]]) });
      assert.deepEqual([...p.next], [[2, 0.3]]);
      assert.deepEqual(p.toFade, [2]);
    });

    it('lets an override win over the ghost alpha, and an opaque override keep an id solid', () => {
      const p = plan({ ghostExceptIds: new Set([1]), overrides: new Map([[2, 0.5], [3, 1]]) });
      assert.deepEqual([...p.next], [[2, 0.5]]);
    });

    it('skips an override whose id has no instanced occurrence', () => {
      assert.equal(plan({ ghostExceptIds: null, overrides: new Map([[99, 0.3]]) }).next.size, 0);
    });

    it('exempts the selection from an override too', () => {
      assert.equal(plan({ ghostExceptIds: null, overrides: new Map([[2, 0.3]]), selectedIds: new Set([2]) }).next.size, 0);
    });

    it('re-fades an id whose alpha changed and restores one whose override was dropped', () => {
      const p = plan({ ghostExceptIds: null, overrides: new Map([[2, 0.5]]), current: new Map([[2, 0.3], [3, 0.3]]) });
      assert.deepEqual(p.toFade, [2]);
      assert.deepEqual(p.toRestore, [3]);
    });
  });

  describe('colour overrides under X-Ray (#13209)', () => {
    const RED = [1, 0, 0, 1] as const;
    const LENS_GHOST = [0.6, 0.6, 0.6, 0.15] as const; // ghost-tier lens colour, below OVERRIDE_PROMOTION_MIN_ALPHA

    it('restores an occurrence once a deliberate override lands on it', () => {
      const p = plan({ colorOverrides: new Map([[2, RED]]), current: faded([2, 3]), dirty: true });
      assert.deepEqual(p.toRestore, [2]);
    });

    /**
     * The defect itself: the same entity, drawn flat or instanced, has to land
     * on the same side of the opaque/transparent split at the same alpha. The
     * flat verdict is the renderer's own composition (XRayAlpha, then the
     * overlay routing), so this pins the instanced plan to it rather than to a
     * restated rule. Overrides are opaque here: one below full alpha draws
     * translucent instanced but opaque flat with or without X-Ray, a separate
     * gap this ghost plan does not decide.
     */
    it('matches the flat path for every X-Ray, override and selection combination', () => {
      const colorOverrides = new Map<number, readonly [number, number, number, number]>([
        [2, RED], [3, LENS_GHOST], [4, RED], [5, RED], [6, RED],
      ]);
      const transparencyOverrides = new Map([[4, 0.3], [7, 0.5], [8, 1]]);
      const selected = new Set([5]);
      const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
      for (const ghostExceptIds of [new Set([1, 6]), new Set<number>(), null]) {
        const options: RenderOptions = { ghostExceptIds, transparencyOverrides, ghostAlpha: DEFAULT_GHOST_ALPHA };
        const xray = new XRayAlpha(options, selected);
        const instanced = plan({
          ghostExceptIds, overrides: transparencyOverrides, colorOverrides, selectedIds: selected,
          instancedIds: new Set(ids), ghostAlpha: DEFAULT_GHOST_ALPHA,
        }).next;
        for (const id of ids) {
          const alpha = xray.forEntity(id, 1);
          const mesh = shouldRouteMeshTransparent(alpha, 0, id, colorOverrides, xray.fades);
          const batch = shouldRouteBatchTransparent(alpha, [id], colorOverrides, xray.fades);
          const label = `id ${id}, except ${ghostExceptIds ? `[${[...ghostExceptIds]}]` : 'null'}`;
          assert.equal(mesh, batch, `${label}: flat mesh and batch routing agree`);
          assert.equal(instanced.has(id), mesh, `${label}: instanced fades exactly when flat draws transparent`);
          if (mesh) assert.equal(instanced.get(id), alpha, `${label}: at the same alpha`);
        }
      }
    });
  });
});
