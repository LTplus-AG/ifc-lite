/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { TooltipProvider } from '@/components/ui/tooltip';
import { installLayout } from '@/test/dom-layout.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { CURATED_RAIL_IDS } from '@/lib/panels/registry';
import { DEFAULT_SIDEBAR_ORDER } from '@/lib/panels/layout-migration';
import { LAYOUT_BACKUP_KEY, readLayoutBackup, SIDEBAR_LAYOUT_KEY } from '@/lib/panels/layout-persistence';
import { resetFeaturesForTest } from '@/lib/features';
import { useViewerStore } from '@/store';
import { applyLayoutPreset, previewLayoutPreset, restoreLayoutBeforePreset, useLayoutPreset } from '@/store/layoutPreset';
import { resetLayout } from '@/store/layoutReset';
import { usePanelControls } from '@/hooks/usePanelControls';
import { getTour } from '@/lib/tours/registry';
import { useTourStore } from '@/lib/tours/tour-store';
import { cleanup, click, press, render, settle, waitFor } from '@/test/render.js';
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
  Object.defineProperty(event, 'dataTransfer', { value: { effectAllowed: 'none', setData: (k: string, v: string) => { setDataCalls.push([k, v]); } } });
  return { event, setDataCalls };
}

beforeEach(() => {
  restoreLayout = installLayout(); localStorage.clear(); resetFeaturesForTest(); resetLayout();
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('m')), sidebarMode: 'expanded', sidebarCustomizing: false,
    sidebarOrder: [...DEFAULT_SIDEBAR_ORDER], sidebarHiddenIds: [], floatingPanels: [], poppedOutIds: [],
  });
});

afterEach(() => {
  cleanup(); resetLayout();
  useTourStore.setState({ status: 'idle', tourId: null, stepIndex: 0 });
  useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: null, isMobile: false, leftPanelCollapsed: false });
  localStorage.clear(); resetFeaturesForTest();
  restoreLayout?.(); restoreLayout = null;
});

describe('CustomizeSidebar & curated rail regressions (#13299, #13301)', () => {
  it('exposes keyboard tooltips and routes Escape through the sidebar command (#13381)', async () => {
    function Host() {
      const [open, setOpen] = useState(true);
      return open ? <CustomizeSidebar onClose={() => setOpen(false)} /> : null;
    }
    const ui = render(<Host />);
    const hide = ui.querySelector<HTMLButtonElement>('button[aria-label="Hide Clash detection"]');
    assert.ok(hide);
    await act(async () => { hide.focus(); });
    assert.equal(document.querySelector('[role="tooltip"]')?.textContent, 'Hide from sidebar');
    press(hide, 'Escape');
    assert.equal(ui.contains(hide), false);
    assert.ok(!document.querySelector('[role="tooltip"]'));
  });

  it('closes on Escape from the activity bar while a sidebar tooltip is hovered (#13953)', async () => {
    function Host() {
      const [open, setOpen] = useState(true);
      return <TooltipProvider delayDuration={0}>
        <div data-activity-bar=""><button type="button">Activity</button></div>
        {open && <CustomizeSidebar onClose={() => setOpen(false)} />}
      </TooltipProvider>;
    }
    const ui = render(<Host />);
    const outside = ui.querySelector<HTMLButtonElement>('[data-activity-bar] button')!;
    const hide = ui.querySelector<HTMLButtonElement>('button[aria-label="Hide Clash detection"]')!;
    act(() => {
      outside.focus();
      hide.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
    });
    await waitFor(() => document.querySelector('[role="tooltip"]')?.textContent === 'Hide from sidebar', 'hover tooltip');
    assert.ok(document.activeElement === outside);
    press(outside, 'Escape');
    assert.equal(ui.contains(hide), false);
    assert.ok(!document.querySelector('[role="tooltip"]'));
  });

  it('moves a directory panel into Hidden and restores it without pinning (#13381)', () => {
    const ui = render(<CustomizeSidebar onClose={() => {}} />);
    const find = (label: string) => ui.querySelector<HTMLButtonElement>(`button[aria-label="${label} Clash detection"]`);
    const hide = find('Hide');
    assert.ok(hide);
    click(hide);
    assert.ok(!find('Hide'));
    const show = find('Show');
    assert.ok(show);
    click(show);
    assert.ok(!find('Show'));
    assert.ok(find('Hide'));
    assert.ok(ui.querySelector('button[aria-label="Pin Clash detection to rail"]'));
  });

  it('entering customize, unpinning, pinning, and reordering keep curated pins without exploding to 36 icons', async () => {
    const view = render(<ActivityBar />);
    await settle();
    assert.deepEqual(iconsOf(view), [...CURATED_RAIL_IDS]);

    // Entering customize keeps only pinned icons on the rail (no 36-icon explosion), while keeping tour anchor + overflow live.
    act(() => { useViewerStore.getState().setSidebarCustomizing(true); });
    await settle();
    assert.equal(railIcons().length, CURATED_RAIL_IDS.length);
    const clashStep = getTour('clash')!.steps.findIndex((s) => s.anchor === 'activity-clash');
    act(() => { useTourStore.setState({ status: 'running', tourId: 'clash', stepIndex: clashStep }); });
    await settle();
    assert.ok(view.querySelector('[data-activity-bar] button[data-tour="activity-clash"]'), 'tour anchor stays live while customizing');
    assert.ok(view.querySelector('[data-rail-overflow]'), 'overflow stays reachable while customizing');
    act(() => { useTourStore.setState({ status: 'idle', tourId: null, stepIndex: 0 }); });
    await settle();
    await waitFor(() => view.querySelector('[aria-label="Customize sidebar panels"]') !== null, 'CustomizeSidebar mounts in ActivityBar');
    const measRail = view.querySelector<HTMLButtonElement>('[data-activity-bar] button[data-tour="activity-measurements"]')!;
    act(() => { measRail.focus(); });
    assert.equal(document.activeElement, measRail);
    click(measRail); await settle();
    assert.equal(document.activeElement?.getAttribute('aria-label'), 'Pin Measurements to rail');
    click(document.activeElement as HTMLButtonElement); await settle();
    assert.equal(document.activeElement?.getAttribute('aria-label'), 'Unpin Measurements from rail');
    cleanup();
    const customizer = render(<CustomizeSidebar onClose={() => {}} />);
    await settle();
    assert.equal(customizer.querySelector('[aria-label*="Room"]'), null);
    const unpinMeas = customizer.querySelector<HTMLButtonElement>('button[aria-label="Unpin Measurements from rail"]')!;
    act(() => { unpinMeas.focus(); }); click(unpinMeas); await settle();
    assert.equal(document.activeElement?.getAttribute('aria-label'), 'Pin Measurements to rail');
    const pinClash = customizer.querySelector<HTMLButtonElement>('button[aria-label="Pin Clash detection to rail"]')!;
    act(() => { pinClash.focus(); }); click(pinClash); await settle();
    assert.equal(document.activeElement?.getAttribute('aria-label'), 'Unpin Clash detection from rail');
    click(customizer.querySelector<HTMLButtonElement>('button[aria-label="Move Clash detection up"]')!); await settle();
    cleanup();
    act(() => { useViewerStore.getState().setSidebarCustomizing(false); });
    const updatedBar = render(<ActivityBar />); await settle();
    assert.deepEqual(iconsOf(updatedBar), ['hierarchy', 'properties', 'review', 'bcf', 'clash', 'lists']);
    assert.equal(readRailSurface(updatedBar).where.get('measurements'), 'more', 'unpinned panel stays accessible in Panels directory');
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
    act(() => { useViewerStore.getState().setPanelShownInSidebar('hierarchy', false); applyLayoutPreset('idsStudio'); });
    assert.deepEqual(useViewerStore.getState().sidebarPinnedIds, ['properties', 'idsStudio', 'validation', 'assistant']);
    assert.deepEqual(previewLayoutPreset('idsStudio').changes, [], 're-previewing applied preset with hidden Hierarchy reports no pending rail change');

    // When preset features are disabled, CustomizeSidebar hides unavailable presets.
    cleanup();
    resetFeaturesForTest({ default: 'none' });
    const restrictedCustomizer = render(<CustomizeSidebar onClose={() => {}} />);
    await settle();
    assert.equal(restrictedCustomizer.querySelector('[data-layout-preset-apply]'), null);
  });

  it('closePanel closes flag-free side panels and defers mobile Hierarchy reopen until returning to desktop', () => {
    let closePanel!: (id: 'measurements') => void;
    const Probe = () => { closePanel = usePanelControls().closePanel; return null; };
    render(<Probe />);
    act(() => { useViewerStore.getState().openPanelInHome('measurements', 'rail'); });
    assert.equal(useViewerStore.getState().sidebarActivePanel, 'measurements');
    act(() => { closePanel('measurements'); });
    assert.equal(useViewerStore.getState().sidebarActivePanel, 'properties');

    const s = () => useViewerStore.getState();
    act(() => { s().setPanelShownInSidebar('hierarchy', false); });
    assert.equal(s().leftPanelCollapsed, true);
    act(() => { useViewerStore.setState({ isMobile: true }); s().setPanelShownInSidebar('hierarchy', true); });
    assert.equal(s().leftPanelCollapsed, true, 'restoring hierarchy while mobile keeps mobile drawer closed');
    act(() => { useViewerStore.setState({ isMobile: false }); });
    assert.equal(s().leftPanelCollapsed, false, 'returning to desktop reopens restored hierarchy slot');
    act(() => { s().setLeftPanelCollapsed(true); useViewerStore.setState({ isMobile: true }); });
    act(() => { useViewerStore.setState({ isMobile: false }); });
    assert.equal(s().leftPanelCollapsed, true, 'manual collapse on desktop is not overridden');
  });

  it('applyLayoutPreset and restoreLayoutBeforePreset throw atomically without partial state, and legacy null rail can unpin', async () => {
    const withRejectedWrites = (fn: () => void) => {
      const desc = Object.getOwnPropertyDescriptor(window, 'localStorage'); const orig = window.localStorage;
      Object.defineProperty(window, 'localStorage', { configurable: true, value: {
        get length() { return orig.length; }, key: (i: number) => orig.key(i), getItem: (k: string) => orig.getItem(k),
        removeItem: (k: string) => orig.removeItem(k), clear: () => orig.clear(), setItem: () => { throw new DOMException('QuotaExceededError', 'QuotaExceededError'); },
      } });
      try { fn(); } finally { if (desc) Object.defineProperty(window, 'localStorage', desc); }
    };
    withRejectedWrites(() => {
      assert.throws(() => applyLayoutPreset('idsStudio'), /Cannot persist/);
      assert.deepEqual(useViewerStore.getState().sidebarPinnedIds, [...CURATED_RAIL_IDS]);
    });
    act(() => { useViewerStore.getState().setSidebarSecondaryPanel('clash'); useViewerStore.getState().setSidebarSplitRatio(0.35); applyLayoutPreset('idsStudio'); });
    act(() => { useViewerStore.getState().setSidebarSplitRatio(0.6); });
    const [appliedPins, appliedSec, appliedSplit] = [useViewerStore.getState().sidebarPinnedIds, useViewerStore.getState().sidebarSecondaryPanel, useViewerStore.getState().sidebarSplitRatio];
    assert.ok(appliedSec !== 'clash' && appliedSplit === 0.6, 'post-apply state differs from pre-preset values before failing restore');
    withRejectedWrites(() => {
      assert.throws(() => restoreLayoutBeforePreset(), /Cannot persist/);
      assert.deepEqual(useViewerStore.getState().sidebarPinnedIds, appliedPins);
      assert.equal(useViewerStore.getState().sidebarSecondaryPanel, appliedSec);
      assert.equal(useViewerStore.getState().sidebarSplitRatio, appliedSplit);
      assert.ok(useLayoutPreset.getState().record !== null);
    });
    act(() => { useViewerStore.setState({ sidebarPinnedIds: null }); });
    const legacyUi = render(<CustomizeSidebar onClose={() => {}} />); await settle();
    const legacyUnpin = legacyUi.querySelector<HTMLButtonElement>('button[aria-label="Unpin Clash detection from rail"]')!;
    act(() => { legacyUnpin.focus(); }); click(legacyUnpin); await settle();
    const afterPins = useViewerStore.getState().sidebarPinnedIds;
    assert.ok(Array.isArray(afterPins) && afterPins.includes('properties') && !afterPins.includes('clash'));
    assert.equal(document.activeElement?.getAttribute('aria-label'), 'Pin Clash detection to rail');
  });
});
