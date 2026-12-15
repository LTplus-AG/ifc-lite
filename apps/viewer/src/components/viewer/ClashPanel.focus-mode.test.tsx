/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pins the Clash panel's "On select" control (#13703 follow-up, #13380): one
 * button per focus mode in the slice's `CLASH_FOCUS_MODES`, in that order, and
 * a press selects that mode. That a new mode gets a label is a compile-time
 * check in `clash/focus-mode.ts`; this file guards the rendering of it.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { CLASH_FOCUS_MODES } from '@/store/slices/clashSlice.types';
import { cleanup, click, render } from '@/test/render.js';
import { ClashPanel } from './ClashPanel.js';

Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { get: () => 600, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600, configurable: true });

const initial = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
});

async function mountWithResult(): Promise<HTMLElement> {
  useViewerStore.setState({
    clashResult: {
      clashes: [{
        id: 'c1', a: { key: 'c1-a', ref: 1, model: 'm', tag: 'IfcWall' }, b: { key: 'c1-b', ref: 2, model: 'm', tag: 'IfcColumn' },
        rule: 'hard-clash', status: 'hard', distance: -0.05, point: [0, 0, 0], bounds: { min: [0, 0, 0], max: [1, 1, 1] }, severity: 'major',
      }],
      summary: { total: 1, byRule: { 'hard-clash': 1 }, byTypePair: {}, bySeverity: { critical: 0, major: 1, minor: 0, info: 0 } },
      rulesRun: [{ id: 'rule-0', name: 'Rule 0', a: 'IfcWall', b: 'IfcSlab', mode: 'hard' }],
      settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
    },
    clashGroups: [],
    clashHideTouching: false,
    clashReviews: new Map(),
  });
  let ui!: HTMLElement;
  await act(async () => { ui = render(<ClashPanel />); });
  return ui;
}

function focusModeButtons(ui: HTMLElement): HTMLButtonElement[] {
  const control = ui.querySelector('[data-tour="clash-focus-mode"]');
  assert.ok(control, 'the On select control is rendered');
  return [...control.querySelectorAll<HTMLButtonElement>('button')];
}

describe('Clash panel on-select focus mode', () => {
  it('offers one button per focus mode, in the slice order', async () => {
    const ui = await mountWithResult();
    const labels = focusModeButtons(ui).map((b) => b.textContent?.trim() ?? '');
    assert.equal(labels.length, CLASH_FOCUS_MODES.length, `one button per mode, got ${JSON.stringify(labels)}`);
    assert.deepEqual(labels, ['Highlight', 'Isolate', 'Ghost'], 'the buttons follow CLASH_FOCUS_MODES order');
  });

  it('pressing a button selects its mode and marks only it as pressed', async () => {
    const ui = await mountWithResult();
    for (const [index, mode] of CLASH_FOCUS_MODES.entries()) {
      await act(async () => { click(focusModeButtons(ui)[index]); });
      assert.equal(useViewerStore.getState().clashFocusMode, mode, `button ${index} selects ${mode}`);
      const pressed = focusModeButtons(ui).map((b) => b.getAttribute('aria-pressed'));
      assert.deepEqual(pressed, CLASH_FOCUS_MODES.map((m) => String(m === mode)), `only ${mode} is pressed`);
    }
  });
});
