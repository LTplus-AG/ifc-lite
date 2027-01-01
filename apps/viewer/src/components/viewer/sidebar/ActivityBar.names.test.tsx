/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { installLayout } from '@/test/dom-layout.js';
import { CURATED_RAIL_IDS } from '@/lib/panels/registry';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { ActivityBar } from './ActivityBar.js';

const seed = (pinned: typeof CURATED_RAIL_IDS | null) => useViewerStore.setState({
  ...fixtureModels(fixtureModel('m')), sidebarMode: 'expanded', sidebarCustomizing: false, sidebarHiddenIds: [],
  sidebarPinnedIds: pinned && [...pinned],
});
const icons = (ui: HTMLElement) => [...ui.querySelectorAll<HTMLElement>('button[data-tour^="activity-"]')];
const nameOf = (icon: HTMLElement) => icon.querySelector('[data-rail-name]')?.textContent ?? null;

let restore: (() => void) | undefined;
/** The rail reads its own height; `installLayout` restores the original on teardown. */
function windowHeight(px: number): void {
  restore = installLayout();
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => px });
}
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
  useViewerStore.setState({ models: new Map(), sidebarPinnedIds: [...CURATED_RAIL_IDS], sidebarNames: null });
});

describe('the names on the activity rail', () => {
  it('shows every everyday panel with its name, and a worded way to the rest', () => {
    windowHeight(760);
    seed(CURATED_RAIL_IDS);
    const ui = render(<ActivityBar />);
    assert.equal(icons(ui).length >= CURATED_RAIL_IDS.length, true);
    for (const icon of icons(ui)) assert.equal(nameOf(icon), icon.getAttribute('aria-label'));
    assert.equal(ui.querySelector('[data-rail-overflow]')?.textContent, 'All panels');
  });

  it('keeps all everyday icons, without names, in a window too low for both', () => {
    windowHeight(360);
    seed(CURATED_RAIL_IDS);
    const ui = render(<ActivityBar />);
    for (const id of CURATED_RAIL_IDS) assert.ok(ui.querySelector(`button[data-tour="activity-${id}"]`), `${id} stays on the rail`);
    assert.equal(icons(ui).some((icon) => nameOf(icon) !== null), false);
  });

  it('leaves the full legacy rail as bare icons', () => {
    windowHeight(760);
    seed(null);
    const ui = render(<ActivityBar />);
    assert.equal(icons(ui).length > CURATED_RAIL_IDS.length, true);
    assert.equal(icons(ui).some((icon) => nameOf(icon) !== null), false);
  });

  it('follows "Show names" over the height of the window and the arrangement', () => {
    windowHeight(360);
    seed(null);
    const ui = render(<ActivityBar />);
    act(() => useViewerStore.getState().setSidebarNames(true));
    assert.ok(icons(ui).length > 0);
    for (const icon of icons(ui)) assert.equal(nameOf(icon), icon.getAttribute('aria-label'));
    assert.ok(ui.querySelector('[data-rail-overflow]'), 'what has no room waits under "All panels"');
    act(() => useViewerStore.getState().setSidebarNames(false));
    assert.equal(icons(ui).some((icon) => nameOf(icon) !== null), false);
    act(() => useViewerStore.getState().resetSidebarLayout());
    assert.equal(useViewerStore.getState().sidebarNames, null);
  });
});
