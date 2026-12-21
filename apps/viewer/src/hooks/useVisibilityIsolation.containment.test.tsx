/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A containment edit written straight to a model's mutation view (the path of
 * raw SDK, skip-history and remote writes) moves the view's revision but not
 * `mutationVersion` and not the `mutationViews` Map. The mounted hook the
 * viewport reads must still draw the new membership while a storey is isolated
 * (#14246 review), and must watch nothing when no storey is.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, Fragment, type ReactNode } from 'react';
import { MutablePropertyView } from '@ifc-lite/mutations';
import * as store from '@/store';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import {
  FIXTURE_REL_CONTAINED_2, FIXTURE_STOREY_1, FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C, parseFixtureModel,
} from '../components/viewer/anonymized-export/anonymized-export-fixture.test-support';
import { useVisibilityIsolation } from './useVisibilityIsolation.js';

/** The viewport's live scope (#10535), looked up by name as `useStoreyContext.test.tsx` does: without it a store change is deferred. */
const ViewportScope: (props: { children: ReactNode }) => ReactNode =
  (store as { LiveViewerScope?: (props: { children: ReactNode }) => ReactNode }).LiveViewerScope ?? Fragment;

let isolation: Set<number> | null = null;
let renders = 0;
function Probe() {
  isolation = useVisibilityIsolation();
  renders++;
  return null;
}

/** Counts the view's subscriptions: `live` are not yet unsubscribed. */
function watchSubscriptions(view: MutablePropertyView): { total: number; live: number } {
  const count = { total: 0, live: 0 };
  const subscribe = view.subscribeOverlayChanges.bind(view);
  view.subscribeOverlayChanges = (listener) => {
    count.total++; count.live++;
    const stop = subscribe(listener);
    let stopped = false;
    return () => { if (!stopped) { stopped = true; count.live--; } stop(); };
  };
  return count;
}

const initial = useViewerStore.getState();
let view: MutablePropertyView;
let subscriptions: { total: number; live: number };

beforeEach(async () => {
  const store = await parseFixtureModel();
  const { models } = fixtureModels({ ...fixtureModel('m'), ifcDataStore: store });
  view = new MutablePropertyView(null, 'm');
  subscriptions = watchSubscriptions(view);
  useViewerStore.setState({ models, mutationViews: new Map([['m', view]]), selectedStoreys: new Set(), isolatedEntities: null });
  isolation = null;
  renders = 0;
});

afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
});

/** The write the review named: the view's revision moves, the store's inputs do not. */
function moveStorey2MembersToStorey1(): void {
  view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', '#' + FIXTURE_STOREY_1);
}

describe('useVisibilityIsolation follows a containment edit written to the view (#14246)', () => {
  it('draws the moved members with mutationVersion and the views Map unchanged', () => {
    useViewerStore.setState({ selectedStoreys: new Set([FIXTURE_STOREY_1]) });
    render(<ViewportScope><Probe /></ViewportScope>);
    assert.deepEqual(isolation, new Set([FIXTURE_WALL_A]));

    const before = useViewerStore.getState();
    const revision = view.getMutationRevision();
    act(() => { moveStorey2MembersToStorey1(); });
    const after = useViewerStore.getState();

    assert.ok(view.getMutationRevision() > revision, 'the write advanced the view revision');
    assert.equal(after.mutationVersion, before.mutationVersion, 'no store notification');
    assert.equal(after.mutationViews, before.mutationViews, 'the views Map is the same Map');
    assert.deepEqual(isolation, new Set([FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C]));
  });

  it('still recomputes from mutationVersion alone, for an element authored in place', () => {
    // The view's own subscription is silenced, so only the store's version can
    // move the result: an authored element joins its storey this way (#6232).
    view.subscribeOverlayChanges = () => () => {};
    useViewerStore.setState({ selectedStoreys: new Set([FIXTURE_STOREY_1]) });
    render(<ViewportScope><Probe /></ViewportScope>);
    moveStorey2MembersToStorey1();
    assert.deepEqual(isolation, new Set([FIXTURE_WALL_A]), 'a silent write schedules no render');
    act(() => { useViewerStore.getState().bumpMutationVersion(); });
    assert.deepEqual(isolation, new Set([FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C]));
  });

  it('watches no view and renders nothing for a write while no storey is isolated', () => {
    render(<ViewportScope><Probe /></ViewportScope>);
    assert.equal(subscriptions.total, 0);
    const drawn = renders;
    act(() => { moveStorey2MembersToStorey1(); });
    assert.equal(renders, drawn, 'a write with no isolation schedules no render');
    assert.equal(subscriptions.total, 0);
  });

  it('subscribes when a storey is isolated and releases the view when it is cleared or unmounted', () => {
    render(<ViewportScope><Probe /></ViewportScope>);
    act(() => { useViewerStore.setState({ selectedStoreys: new Set([FIXTURE_STOREY_1]) }); });
    assert.equal(subscriptions.live, 1);

    act(() => { useViewerStore.setState({ selectedStoreys: new Set() }); });
    assert.equal(subscriptions.live, 0, 'cleared selection unsubscribes');

    act(() => { useViewerStore.setState({ selectedStoreys: new Set([FIXTURE_STOREY_1]) }); });
    assert.equal(subscriptions.live, 1);
    cleanup();
    assert.equal(subscriptions.live, 0, 'unmount unsubscribes');
  });
});
