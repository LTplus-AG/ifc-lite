/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A floating panel is created 460px tall; maximize must let it take the whole
 * free-floating area (a long clash list wants the window) and keep taking it as
 * the window grows. It is a render-time override: the stored rect and snap are
 * untouched, so restore brings both back; a snap button or a drag ends maximize,
 * a drag at the panel's normal size.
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
        onFocus={() => {}} onDock={() => {}} onPopOut={() => {}} onClose={() => {}}
      >
        <div />
      </FloatingPanel>
    );
  }
  let ui!: HTMLElement;
  act(() => { ui = render(<Harness />); });
  const button = ui.querySelector<HTMLButtonElement>('[data-floating-maximize]');
  assert.ok(button, 'a maximize control in the title bar');
  // What the user sees: the panel element's own left/top/width/height.
  const shownRect = (): Rect => {
    const el = ui.querySelector<HTMLElement>('[data-floating-maximize]')!.closest<HTMLElement>('.absolute.pointer-events-auto')!;
    const px = (v: string) => Number.parseFloat(v);
    return { x: px(el.style.left), y: px(el.style.top), w: px(el.style.width), h: px(el.style.height) };
  };
  const stored = (): Rect => ({ x: live.panel.x, y: live.panel.y, w: live.panel.w, h: live.panel.h });
  return { ui, button: button!, live, shownRect, stored };
}

describe('FloatingPanel maximize', () => {
  it('fills the floating area, and restore shows the previous rect again', () => {
    const { button, shownRect, stored } = mount();
    click(button);
    assert.deepEqual(shownRect(), { x: 0, y: 48, w: 1280, h: 672 });
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(stored(), { x: 80, y: 96, w: 360, h: 460 }, 'the stored rect is untouched');
    click(button);
    assert.deepEqual(shownRect(), { x: 80, y: 96, w: 360, h: 460 });
    assert.equal(button.getAttribute('aria-pressed'), 'false');
  });

  it('follows the window while maximized', () => {
    const { button, live, shownRect } = mount();
    click(button);
    act(() => live.setArea({ width: 1440, height: 900, top: 48 }));
    assert.deepEqual(shownRect(), { x: 0, y: 48, w: 1440, h: 852 });
  });

  it('keeps the snap mode an edge-snapped panel had', () => {
    const { button, live } = mount({ ...START, snap: 'left' } as FloatingPanelState);
    click(button);
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    click(button);
    assert.equal(live.panel.snap, 'left');
    assert.equal(live.panel.w, 360);
  });

  it('a snap button ends maximize, so the next click maximizes again', () => {
    const { ui, button, live, shownRect } = mount();
    click(button);
    click(ui.querySelector<HTMLButtonElement>('button[aria-label="Snap left (overlay)"]')!);
    assert.equal(live.panel.snap, 'left');
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    click(button);
    assert.deepEqual(shownRect(), { x: 0, y: 48, w: 1280, h: 672 });
  });

  it('dragging a maximized panel ends maximize at its normal size', () => {
    const { ui, button, stored } = mount();
    click(button);
    const titleBar = ui.querySelector<HTMLElement>('.cursor-move')!;
    mouseDown(titleBar, { clientX: 400, clientY: 60 });
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    assert.equal(stored().w, 360);
    assert.equal(stored().h, 460);
    act(() => { window.dispatchEvent(new window.MouseEvent('mouseup')); });
  });

  it('Free float while maximized returns to the saved size', () => {
    const { ui, button, shownRect } = mount();
    click(button);
    click(ui.querySelector<HTMLButtonElement>('button[aria-label="Free float"]')!);
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(shownRect(), { x: 80, y: 96, w: 360, h: 460 });
  });

  it('resizing a maximized panel starts from its maximized size without a jump', () => {
    const { ui, button, stored } = mount();
    click(button);
    const handle = ui.querySelector<HTMLElement>('.cursor-nwse-resize')!;
    mouseDown(handle, { clientX: 1270, clientY: 710 });
    act(() => { window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 1270, clientY: 709 })); });
    act(() => { window.dispatchEvent(new window.MouseEvent('mouseup')); });
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(stored(), { x: 0, y: 48, w: 1280, h: 671 }, 'a 1px upward move changes only the height by 1px');
  });
});
