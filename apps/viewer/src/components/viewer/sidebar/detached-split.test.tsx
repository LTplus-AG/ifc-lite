/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lower split panel while the upper one has its own window (#14731): the
 * rail and its menu act on the panel the pane shows, a click on the icon of a
 * detached lower panel docks it again, and a blocked window is reported.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { getToasts, dismiss } from '@/components/ui/toast-store';
import { TooltipProvider } from '@/components/ui/tooltip';
import { activate, cleanup, click, render, settle } from '@/test/render.js';
import { closeAllPanelWindows, openPanelWindow } from '@/services/panel-windows.js';
import { ActivityBar } from './ActivityBar.js';

const initial = useViewerStore.getState();
const realOpen = window.open;
let opened: { closed: boolean }[] = [];

beforeEach(() => {
  opened = [];
  // A stand-in child window: happy-dom's `window.open` loads no document.
  window.open = (() => {
    const win = Object.assign(new window.EventTarget(), {
      document: document.implementation.createHTMLDocument(''), closed: false, close() { win.closed = true; }, focus() {},
    });
    opened.push(win);
    return win;
  }) as unknown as typeof window.open;
  act(() => {
    const s = useViewerStore.getState();
    // The empty start screen folds the pane; an open Lens panel lifts that.
    s.setSidebarMode('expanded');
    s.showWorkspacePanel('properties');
    s.setSidebarSecondaryPanel('lens');
  });
});
afterEach(() => {
  act(() => closeAllPanelWindows());
  cleanup();
  for (const { id } of [...getToasts()]) dismiss(id);
  window.open = realOpen;
  useViewerStore.setState(initial, true);
});

const popOut = async (id: 'properties' | 'lens') => { await act(async () => { await openPanelWindow(id); }); };
const lensIcon = (root: Element) => {
  const icon = root.querySelector('button[aria-label^="Color by"]');
  assert.ok(icon, 'the rail shows the Lens icon');
  return icon;
};

it('marks the lower panel as the one shown once the upper one has its own window', async () => {
  await popOut('properties');
  const bar = render(<TooltipProvider><ActivityBar /></TooltipProvider>);
  assert.equal(lensIcon(bar).getAttribute('aria-current'), 'page');
});

it('floats the panel the pane shows, not the one already in its own window', async () => {
  await popOut('properties');
  const bar = render(<TooltipProvider><ActivityBar /></TooltipProvider>);
  const menu = bar.querySelector<HTMLElement>('button[aria-label="Sidebar options"]');
  assert.ok(menu);
  activate(menu);
  await settle();
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === 'Float current panel');
  assert.ok(item);
  click(item);
  await settle();
  assert.deepEqual(useViewerStore.getState().floatingPanels.map((p) => p.id), ['lens']);
  assert.deepEqual(useViewerStore.getState().poppedOutIds, ['properties']);
});

it('docks a popped-out lower panel again when its icon is clicked', async () => {
  await popOut('properties');
  await popOut('lens');
  const bar = render(<TooltipProvider><ActivityBar /></TooltipProvider>);
  click(lensIcon(bar));
  await settle();
  assert.deepEqual(useViewerStore.getState().poppedOutIds, ['properties'], 'Lens left its window');
  assert.equal(opened[1].closed, true, 'and the window closed');
  assert.equal(lensIcon(bar).getAttribute('aria-current'), 'page', 'and the pane shows it');
});

it('says so when the browser blocks the window, and leaves the panel docked', async () => {
  window.open = () => null;
  await popOut('lens');
  assert.deepEqual(useViewerStore.getState().poppedOutIds, []);
  assert.deepEqual(getToasts().map((toast) => toast.message), [
    'The browser blocked the new window. Allow pop-ups for this site and try again.',
  ]);
});
