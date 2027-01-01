/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Measure tool: no keyboard shortcut wipes every measurement (#5598).
 *
 * Measurements are not part of workspace undo.
 * Ctrl/Cmd+C used to clear them (a user copying a value out of the panel lost
 * everything), and so did Delete/Backspace with no entity selected. Clearing
 * is now only the explicit "Clear all" button, whose message offers Undo.
 */

import '@/test/setup-dom.js';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { render, cleanup, click } from '@/test/render.js';
import { Toaster } from '@/components/ui/toast';
import { useViewerStore } from '@/store/index.js';
import type { Measurement } from '@/store/types.js';
import { useKeyboardShortcuts } from './useKeyboardShortcuts.js';
import { MeasureOverlay } from '@/components/viewer/tools/MeasurePanel.js';
import { ViewportHud } from '@/components/viewport-ui/hud/ViewportHud.js';

function ShortcutsHost() {
  useKeyboardShortcuts();
  return null;
}

const point = (x: number) => ({ x, y: 0, z: 0, screenX: x, screenY: 0 });
const MEASUREMENT: Measurement = { id: 'm1', start: point(0), end: point(2), distance: 2 };

function press(key: string, init: KeyboardEventInit = {}): void {
  act(() => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  });
}

beforeEach(() => {
  useViewerStore.setState({
    activeTool: 'measure',
    selectedEntityId: null,
    measurements: [MEASUREMENT],
    activeMeasurement: null,
    activePolyline: null,
    activeAngle: null,
    activeRadius: null,
  });
});

afterEach(() => {
  cleanup();
});

describe('Measure tool keyboard shortcuts do not clear measurements (#5598)', () => {
  it('Ctrl+C keeps every measurement', () => {
    render(<ShortcutsHost />);
    press('c', { ctrlKey: true });
    assert.deepEqual(useViewerStore.getState().measurements, [MEASUREMENT]);
  });

  it('Cmd+C keeps every measurement', () => {
    render(<ShortcutsHost />);
    press('c', { metaKey: true });
    assert.deepEqual(useViewerStore.getState().measurements, [MEASUREMENT]);
  });

  it('Delete and Backspace with nothing selected keep every measurement', () => {
    render(<ShortcutsHost />);
    press('Delete');
    press('Backspace');
    assert.deepEqual(useViewerStore.getState().measurements, [MEASUREMENT]);
  });
});

describe('Measure bar "Clear all" can be taken back (#5598)', () => {
  it('clears without a question, and Undo brings every measurement back', async () => {
    // The bar portals into the HUD host (#5502), so both mount together.
    const container = render(<><ViewportHud /><MeasureOverlay /><Toaster /></>);
    const button = container.querySelector('button[title="Clear all"]');
    assert.ok(button, 'measure bar has no "Clear all" button');
    click(button);
    assert.equal(document.querySelector('[role="alertdialog"]'), null);
    assert.deepEqual(useViewerStore.getState().measurements, []);

    const undo = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent === 'Undo');
    assert.ok(undo, 'the notice offers no Undo');
    click(undo);
    assert.deepEqual(useViewerStore.getState().measurements, [MEASUREMENT]);
  });
});
