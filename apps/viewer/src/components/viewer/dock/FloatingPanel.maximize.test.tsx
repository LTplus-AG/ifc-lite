/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A floating panel is created 460px tall; maximize must let it take the whole
 * free-floating area (a long clash list wants the window) and keep taking it as
 * the window grows. Restore must put back both the rect and the snap mode; a snap
 * button or a drag ends maximize, a drag at the panel's normal size.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { cleanup, click, mouseDown, render } from '@/test/render.js';
import type { FloatingPanelState, SnapZone } from '@/store';
import { FloatingPanel } from './FloatingPanel.js';

afterEach(cleanup);

type Rect = Pick<FloatingPanelState, 'x' | 'y' | 'w' | 'h'>;
const START = { id: 'clash', snap: 'free', x: 80, y: 96, w: 360, h: 460 } as unknown as FloatingPanelState;
const AREA = { width: 1280, height: 720, top: 48 };

/** Holds the panel and area in state, as `FloatingPanelHost` does, and exposes them to the test. */
function mount(start: FloatingPanelState = START) {
  const live: { panel: FloatingPanelState; setArea: (a: typeof AREA) => void } = { panel: start, setArea: () => {} };
  function Harness() {
    const [panel, setPanel] = useState(start);
    const [area, setArea] = useState(AREA);
    live.panel = panel;
    live.setArea = setArea;
    return (
      <FloatingPanel
        panel={panel} title="Clash" zIndex={1} bounds={null} area={area}
        onRect={(r) => setPanel((p) => ({ ...p, ...r }))}
        onSnap={(snap: SnapZone) => setPanel((p) => ({ ...p, snap }))}
        onFocus={() => {}} onDock={() => {}} onClose={() => {}}
      >
        <div />
      </FloatingPanel>
    );
  }
  let ui!: HTMLElement;
  act(() => { ui = render(<Harness />); });
  const button = ui.querySelector<HTMLButtonElement>('[data-floating-maximize]');
  assert.ok(button, 'a maximize control in the title bar');
  const rect = (): Rect => ({ x: live.panel.x, y: live.panel.y, w: live.panel.w, h: live.panel.h });
  return { ui, button: button!, live, rect };
}

describe('FloatingPanel maximize', () => {
  it('fills the floating area, and restore returns the previous rect', () => {
    const { button, rect } = mount();
    click(button);
    assert.deepEqual(rect(), { x: 0, y: 48, w: 1280, h: 672 });
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    click(button);
    assert.deepEqual(rect(), { x: 80, y: 96, w: 360, h: 460 });
    assert.equal(button.getAttribute('aria-pressed'), 'false');
  });

  it('follows the window while maximized', () => {
    const { button, live, rect } = mount();
    click(button);
    act(() => live.setArea({ width: 1440, height: 900, top: 48 }));
    assert.deepEqual(rect(), { x: 0, y: 48, w: 1440, h: 852 });
  });

  it('restores the snap mode an edge-snapped panel had', () => {
    const { button, live } = mount({ ...START, snap: 'left' } as FloatingPanelState);
    click(button);
    assert.equal(live.panel.snap, 'free');
    click(button);
    assert.equal(live.panel.snap, 'left');
    assert.equal(live.panel.w, 360);
  });

  it('a snap button ends maximize, so the next click maximizes again', () => {
    const { ui, button, live, rect } = mount();
    click(button);
    click(ui.querySelector<HTMLButtonElement>('button[title="Snap left (overlay)"]')!);
    assert.equal(live.panel.snap, 'left');
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    click(button);
    assert.deepEqual(rect(), { x: 0, y: 48, w: 1280, h: 672 });
  });

  it('dragging a maximized panel ends maximize at its normal size', () => {
    const { ui, button, rect } = mount();
    click(button);
    const titleBar = ui.querySelector<HTMLElement>('.cursor-move')!;
    mouseDown(titleBar, { clientX: 400, clientY: 60 });
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    assert.equal(rect().w, 360);
    assert.equal(rect().h, 460);
    act(() => { window.dispatchEvent(new window.MouseEvent('mouseup')); });
  });
});
