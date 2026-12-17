/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral coverage for HierarchyPanel's extracted empty/split/group
 * layouts and row visibility actions (#13380).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setLocale } from '@/i18n';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { HierarchyPanel } from './HierarchyPanel.js';

Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 600 });
Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 400 });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 });

const originalState = useViewerStore.getState();

beforeEach(() => {
  setLocale('en');
  useViewerStore.setState(originalState, true);
});

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

describe('HierarchyPanel extracted layouts and actions (#13380)', () => {
  it('renders the empty view with the hierarchy tour anchor when no model is loaded', () => {
    useViewerStore.setState({ ...originalState, models: new Map(), ifcDataStore: null }, true);

    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);

    assert.ok(container.querySelector('[data-tour="hierarchy-panel"]'), 'empty view keeps hierarchy tour anchor');
    assert.equal(container.querySelector('[role="tree"]'), null, 'no tree renders without models');
  });

  it('renders the multi-model split layout and toggles model visibility via useHierarchyActions', async () => {
    useViewerStore.setState({
      ...originalState,
      ...fixtureModels(
        fixtureModel('Alpha'),
        fixtureModel('Beta', { idOffset: 100_000 }),
      ),
      hierarchyMode: 'spatial',
    }, true);
    await settle();

    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);

    assert.ok(container.querySelector('[data-tour="hierarchy-panel"]'), 'split layout keeps hierarchy tour anchor');
    assert.ok(container.querySelector('[role="tree"][aria-label="Building Storeys"]'), 'storeys tree renders');
    assert.ok(container.querySelector('[role="tree"][aria-label="Models"]'), 'models tree renders');
    assert.ok(
      container.querySelector('[role="separator"][aria-orientation="horizontal"]'),
      'resizable split separator renders',
    );

    const hideButton = container.querySelector<HTMLButtonElement>('button[aria-label="Hide model Alpha"]');
    assert.ok(hideButton, 'model visibility toggle renders for Alpha');
    click(hideButton);
    await settle();

    assert.equal(useViewerStore.getState().models.get('Alpha')?.visible, false);
    const showButton = container.querySelector<HTMLButtonElement>('button[aria-label="Show model Alpha"]');
    assert.ok(showButton, 'toggle updates aria-label to Show model Alpha');

    click(showButton);
    await settle();
    assert.equal(useViewerStore.getState().models.get('Alpha')?.visible, true);
  });

  it('renders and toggles group sub-filter chips in groups mode', async () => {
    useViewerStore.setState({
      ...originalState,
      ...fixtureModels(fixtureModel('Alpha')),
      hierarchyMode: 'groups',
    }, true);
    await settle();

    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);

    const chip = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
        (btn) => btn.textContent?.trim() === label,
      );

    const allChip = chip('All');
    const systemsChip = chip('Systems');
    assert.ok(allChip && systemsChip, 'group filter chips render');
    assert.equal(allChip.getAttribute('aria-pressed'), 'true');
    assert.equal(systemsChip.getAttribute('aria-pressed'), 'false');

    click(systemsChip);
    assert.equal(systemsChip.getAttribute('aria-pressed'), 'true');
    assert.equal(allChip.getAttribute('aria-pressed'), 'false');
  });

  it('retains focus on the search input across split-to-flat mode switches and multi-to-single model changes', async () => {
    useViewerStore.setState({
      ...originalState,
      ...fixtureModels(
        fixtureModel('Alpha'),
        fixtureModel('Beta', { idOffset: 100_000 }),
      ),
      hierarchyMode: 'spatial',
    }, true);
    await settle();

    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);

    const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="Search hierarchy"]');
    assert.ok(searchInput, 'search input renders in multi-model spatial split layout');
    searchInput.focus();
    assert.equal(document.activeElement, searchInput, 'search input is focused initially');

    // Switching Spatial -> Class switches from split content to flat tree; search input must stay mounted and focused.
    useViewerStore.setState({ hierarchyMode: 'type' });
    await settle();
    assert.equal(document.activeElement, searchInput, 'search input keeps focus when switching from split spatial to flat type');

    // Switching back Class -> Spatial must also preserve focus.
    useViewerStore.setState({ hierarchyMode: 'spatial' });
    await settle();
    assert.equal(document.activeElement, searchInput, 'search input keeps focus when returning to split spatial');

    // Dropping from two models to one transitions split -> single layout; focus must stay on the search input.
    useViewerStore.setState({ ...fixtureModels(fixtureModel('Alpha')) });
    await settle();
    assert.equal(document.activeElement, searchInput, 'search input keeps focus when dropping from two models to one');
  });
});
