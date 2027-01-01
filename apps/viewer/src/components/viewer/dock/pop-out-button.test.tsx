/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Docked and floating panels offer the separate window from their own title bar. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { TooltipProvider } from '@/components/ui/tooltip';
import { activate, cleanup, click, render, settle } from '@/test/render.js';
import { closeAllPanelWindows } from '@/services/panel-windows.js';
import { SidebarPanelHost } from '../sidebar/SidebarPanelHost.js';
import { FloatingPanelHost } from './FloatingPanelHost.js';

const initial = useViewerStore.getState();
const realOpen = window.open;
afterEach(() => { act(() => closeAllPanelWindows()); cleanup(); window.open = realOpen; useViewerStore.setState(initial, true); });

/** A stand-in child window: happy-dom's `window.open` loads no document. */
function stubWindowOpen(): void {
  window.open = (() => Object.assign(new window.EventTarget(), {
    document: document.implementation.createHTMLDocument(''), closed: false, close() {}, focus() {},
  })) as unknown as typeof window.open;
}

const popOutButton = (root: Element) => root.querySelector('button[aria-label="Pop out to another screen"]');

const panelMenu = (root: Element) => root.querySelector('[data-panel-title-row] [data-panel-overflow]');

it('pops the docked panel out from its own bar', async () => {
  stubWindowOpen();
  const ui = render(<TooltipProvider><SidebarPanelHost /></TooltipProvider>);
  const menu = panelMenu(ui);
  assert.ok(menu, 'the docked bar has its menu');
  activate(menu as HTMLElement);
  await settle();
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.includes('Pop out to another screen'));
  assert.ok(item, 'the menu must offer the separate window');
  click(item);
  await settle();
  assert.deepEqual(useViewerStore.getState().poppedOutIds, ['properties']);
  assert.equal(panelMenu(ui), null, 'the panel left the dock');
});

it('pops a floating panel out and stops floating it', async () => {
  stubWindowOpen();
  act(() => useViewerStore.getState().floatPanel('properties'));
  const ui = render(<TooltipProvider><FloatingPanelHost /></TooltipProvider>);
  const button = popOutButton(ui);
  assert.ok(button, 'the floating title bar must offer the separate window');
  click(button);
  await settle();
  assert.deepEqual(useViewerStore.getState().poppedOutIds, ['properties']);
  assert.deepEqual(useViewerStore.getState().floatingPanels, []);
});
