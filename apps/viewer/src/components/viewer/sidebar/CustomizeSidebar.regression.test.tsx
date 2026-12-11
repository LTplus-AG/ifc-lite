/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { installLayout } from '@/test/dom-layout.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { CURATED_RAIL_IDS } from '@/lib/panels/registry';
import { DEFAULT_SIDEBAR_ORDER } from '@/lib/panels/layout-migration';
import { LAYOUT_BACKUP_KEY, readLayoutBackup, SIDEBAR_LAYOUT_KEY } from '@/lib/panels/layout-persistence';
import { resetFeaturesForTest } from '@/lib/features';
import { useViewerStore } from '@/store';
import { applyLayoutPreset, restoreLayoutBeforePreset, useLayoutPreset } from '@/store/layoutPreset';
import { resetLayout } from '@/store/layoutReset';
import { usePanelControls } from '@/hooks/usePanelControls';
import { cleanup, click, render, settle } from '@/test/render.js';
import { readRailSurface } from '@/test/rail-surface.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { ActivityBar } from './ActivityBar.js';
import { CustomizeSidebar } from './CustomizeSidebar.js';

let restoreLayout: (() => void) | null = null;

const railIcons = () => [...document.querySelectorAll<HTMLElement>('[data-activity-bar] button[data-tour^="activity-"]')];
const iconsOf = (el: HTMLElement) => [...readRailSurface(el).where.entries()].filter(([, w]) => w === 'icon').map(([id]) => id);

function createDragEvent(type: 'dragstart' | 'drop'): { event: Event; setDataCalls: Array<[string, string]> } {
  const setDataCalls: Array<[string, string]> = [];
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { effectAllowed: 'none', setData: (k: string, v: string) => { setDataCalls.push([k, v]); } },
  });
  return { event, setDataCalls };
}

beforeEach(() => {
  restoreLayout = installLayout();
  localStorage.clear();
  resetFeaturesForTest();
  resetLayout();
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('m')),
    sidebarMode: 'expanded', sidebarCustomizing: false, sidebarOrder: [...DEFAULT_SIDEBAR_ORDER],
    sidebarHiddenIds: [], floatingPanels: [], poppedOutIds: [],
  });
});

afterEach(() => {
  cleanup(); resetLayout();
  useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: null });
  localStorage.clear(); resetFeaturesForTest();
  restoreLayout?.(); restoreLayout = null;
});

describe('CustomizeSidebar & curated rail regressions', () => {
  it('entering customize, unpinning, pinning, and reordering keep curated pins without exploding to 36 icons', async () => {
    const view = render(<ActivityBar />);
    await settle();
    assert.deepEqual(iconsOf(view), [...CURATED_RAIL_IDS]);

    // Entering customize keeps only pinned icons on the rail (no 36-icon explosion).
    act(() => { useViewerStore.getState().setSidebarCustomizing(true); });
    await settle();
    assert.equal(railIcons().length, CURATED_RAIL_IDS.length);

    cleanup();
    const customizer = render(<CustomizeSidebar onClose={() => {}} />);
    await settle();

    // Collab ("Room") is not offered by default and must not appear in CustomizeSidebar.
    assert.equal(customizer.querySelector('[aria-label*="Room"]'), null);

    // Unpin Measurements, pin Clash detection, and move Clash detection up one slot.
    click(customizer.querySelector<HTMLButtonElement>('button[aria-label="Unpin Measurements from rail"]')!);
    await settle();
    click(customizer.querySelector<HTMLButtonElement>('button[aria-label="Pin Clash detection to rail"]')!);
    await settle();
    click(customizer.querySelector<HTMLButtonElement>('button[aria-label="Move Clash detection up"]')!);
    await settle();

    cleanup();
    act(() => { useViewerStore.getState().setSidebarCustomizing(false); });
    const updatedBar = render(<ActivityBar />);
    await settle();
    const afterSurface = readRailSurface(updatedBar);
    assert.deepEqual(iconsOf(updatedBar), ['hierarchy', 'properties', 'review', 'bcf', 'clash', 'lists']);
    assert.equal(afterSurface.where.get('measurements'), 'more', 'unpinned panel stays accessible in Panels directory');
  });

  it('populates dataTransfer on dragStart in both ActivityBar and CustomizeSidebar for Firefox compatibility', async () => {
    act(() => { useViewerStore.getState().setSidebarCustomizing(true); });
    const bar = render(<ActivityBar />);
    await settle();

    const firstRailIcon = bar.querySelector<HTMLButtonElement>('[data-activity-bar] button[data-tour="activity-bcf"]')!;
    const barDrag = createDragEvent('dragstart');
    act(() => { firstRailIcon.dispatchEvent(barDrag.event); });
    assert.deepEqual(barDrag.setDataCalls, [['text/plain', 'bcf']]);

    cleanup();
    const customizer = render(<CustomizeSidebar onClose={() => {}} />);
    await settle();
    const draggableRow = customizer.querySelector<HTMLElement>('[draggable="true"]')!;
    const rowDrag = createDragEvent('dragstart');
    act(() => { draggableRow.dispatchEvent(rowDrag.event); });
    assert.equal(rowDrag.setDataCalls.length, 1);
    assert.equal(rowDrag.setDataCalls[0][0], 'text/plain');
  });

  it('presets keep directory order clean, avoid clobbering migration backup, honor feature flags, and restore pins', async () => {
    // Seed an existing migration backup and an unmigrated v1 stored layout to prove preset apply keeps backup untouched.
    localStorage.setItem(LAYOUT_BACKUP_KEY, JSON.stringify({ reason: 'migration', savedAt: '2026-01-01T00:00:00Z', raw: '{"sentinel":true}' }));
    localStorage.setItem(SIDEBAR_LAYOUT_KEY, JSON.stringify({ order: ['ids', 'properties'], hiddenIds: [], mode: 'expanded', widthPct: 24 }));
    act(() => { applyLayoutPreset('idsStudio'); });
    await settle();

    const bar = render(<ActivityBar />);
    await settle();
    assert.deepEqual(iconsOf(bar), ['hierarchy', 'properties', 'idsStudio', 'validation', 'assistant']);
    assert.equal(readLayoutBackup()?.raw, '{"sentinel":true}', 'preset apply must not clobber migration backup');

    act(() => { restoreLayoutBeforePreset(); });
    await settle();
    assert.deepEqual(iconsOf(bar), [...CURATED_RAIL_IDS]);

    // When preset features are disabled, CustomizeSidebar hides unavailable presets.
    cleanup();
    resetFeaturesForTest({ default: 'none' });
    const restrictedCustomizer = render(<CustomizeSidebar onClose={() => {}} />);
    await settle();
    assert.equal(restrictedCustomizer.querySelector('[data-layout-preset-apply]'), null);
  });

  it('closePanel closes flag-free side panels such as measurements back to properties', () => {
    let closePanel!: (id: 'measurements') => void;
    function Probe() {
      closePanel = usePanelControls().closePanel;
      return null;
    }
    render(<Probe />);
    act(() => { useViewerStore.getState().openPanelInHome('measurements', 'rail'); });
    assert.equal(useViewerStore.getState().sidebarActivePanel, 'measurements');
    act(() => { closePanel('measurements'); });
    assert.equal(useViewerStore.getState().sidebarActivePanel, 'properties');
  });

  it('applyLayoutPreset and restoreLayoutBeforePreset throw atomically without partial state on storage write failure', () => {
    const desc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    const orig = window.localStorage;
    const rejectWrites = () => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
          get length() { return orig.length; },
          key: (index: number) => orig.key(index),
          getItem: (key: string) => orig.getItem(key),
          removeItem: (key: string) => orig.removeItem(key),
          clear: () => orig.clear(),
          setItem: () => { throw new DOMException('QuotaExceededError', 'QuotaExceededError'); },
        },
      });
    };
    const restoreStorage = () => { if (desc) Object.defineProperty(window, 'localStorage', desc); };

    rejectWrites();
    try {
      assert.throws(() => applyLayoutPreset('idsStudio'), /Cannot persist/);
      assert.deepEqual(useViewerStore.getState().sidebarPinnedIds, [...CURATED_RAIL_IDS]);
    } finally { restoreStorage(); }

    act(() => {
      useViewerStore.getState().setSidebarSecondaryPanel('clash');
      useViewerStore.getState().setSidebarSplitRatio(0.35);
      applyLayoutPreset('idsStudio');
    });
    const appliedPins = useViewerStore.getState().sidebarPinnedIds;
    const appliedSecondary = useViewerStore.getState().sidebarSecondaryPanel;
    const appliedSplit = useViewerStore.getState().sidebarSplitRatio;
    rejectWrites();
    try {
      assert.throws(() => restoreLayoutBeforePreset(), /Cannot persist/);
      assert.deepEqual(useViewerStore.getState().sidebarPinnedIds, appliedPins);
      assert.equal(useViewerStore.getState().sidebarSecondaryPanel, appliedSecondary);
      assert.equal(useViewerStore.getState().sidebarSplitRatio, appliedSplit);
      assert.ok(useLayoutPreset.getState().record !== null);
    } finally { restoreStorage(); }
  });
});
