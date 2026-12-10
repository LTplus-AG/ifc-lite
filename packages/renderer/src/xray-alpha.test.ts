/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #4129: `transparencyOverrides` names ENTITIES, so resolution and the batch
 * partition that carries it to the GPU have to be per entity. These are the
 * pure halves — the draw path that consumes them is pinned end-to-end in
 * renderer-render-paths.test.ts.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { XRayAlpha, XRayEpochTracker, MAX_ALPHA_GROUPS_PER_BATCH, alphaSlotSuffix, ALPHA_SLOT_KEY, type AlphaBatchLike } from './xray-alpha.js';
import { DEFAULT_GHOST_ALPHA } from './overlay-routing.js';
import type { RenderOptions } from './types.js';

const NONE: ReadonlySet<number> = new Set<number>();

/** A grey, fully opaque batch holding `ids` — the roof-slab shape from #4129. */
function batchOf(...ids: number[]): AlphaBatchLike {
    return { expressIds: ids, color: [0.5, 0.5, 0.5, 1] };
}

function groupAlphas(groups: { alpha: number; ids: Set<number> }[] | null): [number, number[]][] {
    assert.ok(groups != null, 'expected a split');
    return groups.map((g) => [g.alpha, [...g.ids].sort((a, b) => a - b)]);
}

describe('XRayAlpha.fades (#13179)', () => {
  it('is true only for an unselected id the overrides fade', () => {
    const xray = new XRayAlpha({ transparencyOverrides: new Map([[1, 0.3], [2, 0.3], [3, 1]]) }, new Set([2]));
    assert.deepEqual([1, 2, 3, 4].map(xray.fades!), [true, false, false, false]);
    assert.equal(new XRayAlpha({ ghostExceptIds: new Set([1]) }, NONE).fades, undefined, 'an X-Ray ghost is not a user fade');
  });
  it('holdsFade is true for a batch holding a user-faded id', () => {
    const xray = new XRayAlpha({ transparencyOverrides: new Map([[3, 0.3]]) }, NONE);
    assert.equal(xray.holdsFade({ expressIds: [1, 2] }), false);
    assert.equal(xray.holdsFade({ expressIds: [2, 3] }), true);
    assert.equal(new XRayAlpha({}, NONE).holdsFade({ expressIds: [3] }), false, 'no overrides, no fade');
  });
});

describe('XRayAlpha resolves alpha per entity', () => {
    it('fades the named entity and leaves its colour batchmates alone (#4129)', () => {
        const xray = new XRayAlpha({ transparencyOverrides: new Map([[1, 0.18]]) }, NONE);
        assert.strictEqual(xray.forEntity(1, 1), 0.18);
        assert.strictEqual(xray.forEntity(2, 1), 1, 'a batchmate the caller never named stays solid');
        assert.deepStrictEqual(groupAlphas(xray.groupsForBatch(batchOf(1, 2), 1)), [
            [0.18, [1]],
            [1, [2]],
        ]);
    });

    it('leaves a batch whose entities all resolve alike unsplit', () => {
        const xray = new XRayAlpha({ transparencyOverrides: new Map([[1, 0.18], [2, 0.18]]) }, NONE);
        assert.strictEqual(xray.groupsForBatch(batchOf(1, 2), 1), null, 'nothing to gain from a split');
        assert.strictEqual(xray.forBatch(batchOf(1, 2), 1), 0.18);
    });

    it('is inert with no override and no ghost set', () => {
        const xray = new XRayAlpha({}, NONE);
        assert.strictEqual(xray.active, false);
        assert.strictEqual(xray.forEntity(1, 0.3), 0.3);
        assert.strictEqual(xray.forBatch(batchOf(1, 2), 0.3), 0.3);
        assert.strictEqual(xray.groupsForBatch(batchOf(1, 2), 0.3), null);
    });

    it('exempts selected entities, so a selected id joins the un-faded group', () => {
        const overrides = new Map([[1, 0.18], [2, 0.18]]);
        const xray = new XRayAlpha({ transparencyOverrides: overrides }, new Set([2]));
        assert.strictEqual(xray.forEntity(2, 1), 1, 'the highlight pass owns a selected entity');
        assert.deepStrictEqual(groupAlphas(xray.groupsForBatch(batchOf(1, 2), 1)), [
            [0.18, [1]],
            [1, [2]],
        ]);
    });

    it('keeps a ghost-excepted entity solid inside a ghosted batch without co-selecting it', () => {
        // Pre-#4129 the excepted id faded with its batch unless it was also in
        // selectedIds — the caveat the clash viewer had to work around.
        const xray = new XRayAlpha({ ghostExceptIds: new Set([2]) }, NONE);
        assert.deepStrictEqual(groupAlphas(xray.groupsForBatch(batchOf(1, 2), 1)), [
            [DEFAULT_GHOST_ALPHA, [1]],
            [1, [2]],
        ]);
    });

    it('does not split a batch that is entirely ghosted', () => {
        const xray = new XRayAlpha({ ghostExceptIds: new Set([99]) }, NONE);
        assert.strictEqual(xray.groupsForBatch(batchOf(1, 2), 1), null);
        assert.strictEqual(xray.forBatch(batchOf(1, 2), 1), DEFAULT_GHOST_ALPHA);
    });

    it('lets an explicit override win over the ghost alpha', () => {
        const xray = new XRayAlpha(
            { ghostExceptIds: new Set([2]), transparencyOverrides: new Map([[1, 0.5]]) },
            NONE,
        );
        assert.deepStrictEqual(groupAlphas(xray.groupsForBatch(batchOf(1, 2, 3), 1)), [
            [DEFAULT_GHOST_ALPHA, [3]],
            [0.5, [1]],
            [1, [2]],
        ]);
    });

    it('falls back to the batch-wide minimum when the distinct alphas exceed the cap', () => {
        const overrides = new Map<number, number>();
        const ids: number[] = [];
        for (let i = 0; i <= MAX_ALPHA_GROUPS_PER_BATCH; i++) {
            overrides.set(i + 1, 0.1 + i * 0.05);
            ids.push(i + 1);
        }
        const xray = new XRayAlpha({ transparencyOverrides: overrides }, NONE);
        assert.strictEqual(xray.groupsForBatch(batchOf(...ids), 1), null, 'too many sub-batches to be worth it');
        assert.strictEqual(xray.forBatch(batchOf(...ids), 1), 0.1, 'whole batch takes the minimum');
    });

    it('resolves the fallback-path minimum over overridden ids only', () => {
        // A glass batch (native alpha 0.3) with one id pushed to 0.8: the id
        // that carries no entry must not drag the minimum up to its own colour.
        const xray = new XRayAlpha({ transparencyOverrides: new Map([[1, 0.8]]) }, NONE);
        assert.strictEqual(xray.forBatch({ expressIds: [1, 2], color: [0, 0, 0, 0.3] }, 0.3), 0.8);
        // …and each split group still resolves to its own alpha.
        assert.deepStrictEqual(groupAlphas(xray.groupsForIds([1, 2], 0.3)), [
            [0.3, [2]],
            [0.8, [1]],
        ]);
    });

    it('groups an arbitrary id subset (the visible subset of a hidden-filtered batch)', () => {
        const xray = new XRayAlpha({ transparencyOverrides: new Map([[1, 0.18], [3, 0.18]]) }, NONE);
        assert.deepStrictEqual(groupAlphas(xray.groupsForIds([2, 3], 1)), [
            [0.18, [3]],
            [1, [2]],
        ]);
    });

    it('snapshots the caller map, so a mid-frame mutation cannot desync a frame', () => {
        const overrides = new Map([[1, 0.18]]);
        const xray = new XRayAlpha({ transparencyOverrides: overrides }, NONE);
        overrides.set(2, 0.18);
        overrides.delete(1);
        assert.strictEqual(xray.forEntity(1, 1), 0.18);
        assert.strictEqual(xray.forEntity(2, 1), 1);
    });
});

describe('XRayAlpha.isGhostBatch picks out context ghosts', () => {
    it('is true only when every id is outside the ghost exceptions', () => {
        const xray = new XRayAlpha({ ghostExceptIds: new Set([3]) }, NONE);
        assert.strictEqual(xray.isGhostBatch(batchOf(1, 2)), true);
        assert.strictEqual(xray.isGhostBatch(batchOf(1, 3)), false, 'one excepted id keeps full shading');
        assert.strictEqual(xray.isGhostBatch(batchOf()), false, 'an empty batch is not a ghost');
    });

    it('excludes selected and overridden ids, and answers false without a ghost set', () => {
        const ghosting = { ghostExceptIds: new Set([3]), transparencyOverrides: new Map([[2, 0.3]]) };
        assert.strictEqual(new XRayAlpha(ghosting, new Set([1])).isGhostBatch(batchOf(1)), false, 'selected');
        assert.strictEqual(new XRayAlpha(ghosting, NONE).isGhostBatch(batchOf(2)), false, 'overridden');
        assert.strictEqual(new XRayAlpha({ transparencyOverrides: new Map([[1, 0.04]]) }, NONE).isGhostBatch(batchOf(1)), false);
    });

    it('snapshots the ghost set, like the alpha resolution', () => {
        const except = new Set([3]);
        const xray = new XRayAlpha({ ghostExceptIds: except }, NONE);
        except.add(1);
        assert.strictEqual(xray.isGhostBatch(batchOf(1)), true);
    });
});

describe('XRayEpochTracker invalidates the sub-batch cache by CONTENT', () => {
    const tracker = () => new XRayEpochTracker();

    it('does not bump for a fresh Map with identical content', () => {
        const t = tracker();
        const v = t.update({ transparencyOverrides: new Map([[1, 0.18]]) });
        assert.strictEqual(t.update({ transparencyOverrides: new Map([[1, 0.18]]) }), v);
    });

    it('bumps when an alpha changes for the same id', () => {
        const t = tracker();
        const v = t.update({ transparencyOverrides: new Map([[1, 0.18]]) });
        assert.notStrictEqual(t.update({ transparencyOverrides: new Map([[1, 0.4]]) }), v);
    });

    it('sees an IN-PLACE mutation of the caller Map', () => {
        const t = tracker();
        const live = new Map([[1, 0.18]]);
        const options: RenderOptions = { transparencyOverrides: live };
        const v = t.update(options);
        live.set(2, 0.18);
        assert.notStrictEqual(t.update(options), v);
    });

    it('treats an empty Map, undefined and null as the same inactive state', () => {
        const t = tracker();
        const v = t.update({});
        assert.strictEqual(t.update({ transparencyOverrides: new Map() }), v);
        assert.strictEqual(t.update({ transparencyOverrides: null }), v);
    });

    it('bumps on a ghost set change and on a ghost alpha change', () => {
        const t = tracker();
        const v0 = t.update({ ghostExceptIds: new Set([1]) });
        const v1 = t.update({ ghostExceptIds: new Set([2]) });
        assert.notStrictEqual(v1, v0);
        assert.strictEqual(t.update({ ghostExceptIds: new Set([2]) }), v1);
        assert.notStrictEqual(t.update({ ghostExceptIds: new Set([2]), ghostAlpha: 0.3 }), v1);
    });

    it('distinguishes an empty ghost set from no ghosting (empty ghosts everything)', () => {
        const t = tracker();
        const v = t.update({});
        assert.notStrictEqual(t.update({ ghostExceptIds: new Set() }), v);
    });

    it('bumps when SELECTION changes while X-Ray is active', () => {
        // Selection exempts an entity from fading, so it decides which group an
        // id lands in. The cache's epoch fast path never re-reads the id set, so
        // an unbumped epoch shows up as a stale subset on screen.
        const t = tracker();
        const overrides = () => new Map([[1, 0.18], [2, 0.18]]);
        const v = t.update({ transparencyOverrides: overrides() }, new Set([1]));
        assert.notStrictEqual(t.update({ transparencyOverrides: overrides() }, new Set()), v);
    });

    it('with overrides only, bumps for a selection change that touches an overridden id and no other (#13179)', () => {
        // A per-element opacity can stay on all session; a click on an untouched
        // element must not rebuild every partial sub-batch.
        const t = tracker();
        const overrides = () => new Map([[1, 0.3]]);
        const v = t.update({ transparencyOverrides: overrides() }, new Set([5]), 1);
        assert.strictEqual(t.update({ transparencyOverrides: overrides() }, new Set([6]), 2), v);
        assert.notStrictEqual(t.update({ transparencyOverrides: overrides() }, new Set([1]), 3), v);
    });

    it('does NOT bump when selection changes while X-Ray is off', () => {
        // Without X-Ray, selection changes no subset — bumping here would rebuild
        // every hide/isolate sub-batch on each click, for nothing.
        const t = tracker();
        const v = t.update({}, new Set([1]));
        assert.strictEqual(t.update({}, new Set([2])), v);
        assert.strictEqual(t.update({}, new Set()), v);
    });

    it('keeps the selection snapshot current while inactive, so activating settles in one bump', () => {
        const t = tracker();
        t.update({}, new Set([1]));
        t.update({}, new Set([7]));              // no bump, but the snapshot must follow
        const active = t.update({ transparencyOverrides: new Map([[1, 0.18]]) }, new Set([7]));
        // Same state again: nothing changed, so nothing may bump — a stale
        // snapshot would report a phantom selection change on this frame.
        assert.strictEqual(t.update({ transparencyOverrides: new Map([[1, 0.18]]) }, new Set([7])), active);
    });
});

describe('alpha-split slot keys', () => {
    it('marks the slots it mints, and only those', () => {
        assert.match(`grey:7${alphaSlotSuffix(0)}`, ALPHA_SLOT_KEY);
        assert.match(`grey:7${alphaSlotSuffix(11)}`, ALPHA_SLOT_KEY);
        // The promotion split appends after the alpha suffix, so the marker is a
        // segment rather than a tail.
        assert.match(`grey:7${alphaSlotSuffix(1)}:promoted`, ALPHA_SLOT_KEY);
    });

    it('does not match the plain batch slot the sun shadow pass asks for', () => {
        // The retire sweep frees every matching slot the colour pass did not
        // request this frame. The shadow pass requests `${colorKey}:${id}` and
        // runs EARLIER in the frame, so matching that shape would free a clone
        // another pass is drawing from.
        assert.doesNotMatch('grey:7', ALPHA_SLOT_KEY);
        assert.doesNotMatch('grey:7:promoted', ALPHA_SLOT_KEY);
        assert.doesNotMatch('grey:7:remaining', ALPHA_SLOT_KEY);
    });

    it('is stateless across calls (a /g regex would alternate)', () => {
        const key = `grey:7${alphaSlotSuffix(0)}`;
        assert.match(key, ALPHA_SLOT_KEY);
        assert.match(key, ALPHA_SLOT_KEY);
    });
});

describe('XRayAlpha on a batch that gains ids', () => {
    it('resolves a grown batch again instead of answering for its first ids', () => {
        // A compact page (compact-store.ts) is one batch object whose id list grows while a model streams.
        const xray = new XRayAlpha({ ghostExceptIds: new Set([7]) }, NONE);
        const page = batchOf(1, 2);
        assert.strictEqual(xray.isGhostBatch(page), true);
        assert.strictEqual(xray.groupsForBatch(page, 1), null);
        (page.expressIds as number[]).push(7);
        assert.strictEqual(xray.isGhostBatch(page), false, 'id 7 is not a ghost');
        assert.strictEqual(xray.groupsForBatch(page, 1)?.length, 2, 'the page now needs a split');
    });
});
