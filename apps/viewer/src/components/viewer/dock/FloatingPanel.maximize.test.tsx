/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A floating panel is created 460px tall; maximize must let it take the whole
 * free-floating area (a long clash list wants the window), restore must put it back.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render } from '@/test/render.js';
import type { FloatingPanelState } from '@/store';
import { FloatingPanel } from './FloatingPanel.js';

afterEach(cleanup);

const PANEL = { id: 'clash', snap: 'free', x: 80, y: 96, w: 360, h: 460 } as unknown as FloatingPanelState;
const AREA = { width: 1280, height: 720, top: 48 };

describe('FloatingPanel maximize', () => {
  it('fills the floating area, and restore returns the previous rect', async () => {
    const rects: Array<Record<string, number>> = [];
    let ui!: HTMLElement;
    await act(async () => {
      ui = render(
        <FloatingPanel
          panel={PANEL} title="Clash" zIndex={1} bounds={null} area={AREA}
          onRect={(r) => rects.push(r as Record<string, number>)}
          onSnap={() => {}} onFocus={() => {}} onDock={() => {}} onClose={() => {}}
        >
          <div />
        </FloatingPanel>,
      );
    });
    const button = ui.querySelector<HTMLButtonElement>('[data-floating-maximize]');
    assert.ok(button, 'a maximize control in the title bar');
    click(button!);
    assert.deepEqual(rects.at(-1), { x: 0, y: 48, w: 1280, h: 672 });
    assert.equal(button!.getAttribute('aria-pressed'), 'true');
    click(button!);
    assert.equal(rects.length, 2, 'restore issues one more rect');
    assert.equal(button!.getAttribute('aria-pressed'), 'false');
  });
});
