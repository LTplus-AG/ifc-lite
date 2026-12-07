/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ToolOverlays` places the active tool's `TOOL_HUD` row through the HUD
 * (#5503): the bar lands in the top-center region, the hint in the
 * bottom-center region, and the scene layer under the ambient
 * `SceneOverlayRoot`. Asserted through the HUD's real region nodes — a bar
 * that rendered anywhere else (its own `absolute` card, say) would leave
 * the region empty and fail here.
 *
 * `ToolOverlays` no longer mounts its own `SceneOverlayRoot` (#5512):
 * `ViewportContainer` mounts ONE root for the whole viewport (every sibling
 * overlay migrated onto the kernel by #5511/#5512), so this test supplies
 * one itself, the way `ViewportContainer` does in production, and asserts
 * there is exactly one — not the zero a missing ancestor would leave, and
 * not the two a reverted consolidation would produce.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, render, click } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { en } from '@/i18n/en';
import { ViewportHud } from '../viewport-ui/hud/ViewportHud.js';
import { SceneOverlayRoot } from '../viewport-ui/scene';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { installManualFrames } from '@/test/manual-frames';
import { LocalTab } from './placement/LocalTab';
import { dispatchKeyboardDown } from '@/lib/commands/dispatcher';
import { loadRepositionTool, ToolOverlays } from './ToolOverlays.js';
import * as toolHudRegistry from '@/lib/viewport-ui/tool-hud-registry';
import { registerModelingCommand } from '@/lib/commands/modeling/registry';
import { seedModelingSession } from '@/test/modeling-session-fixture';

const region = (name: string) => document.querySelector(`[data-hud-region="${name}"]`) as HTMLElement;

beforeEach(() => {
  useViewerStore.setState({
    activeTool: 'select',
    repositionOpen: false,
    cameraCallbacks: { projectToScreen: () => null, getViewpoint: () => null },
  } as unknown as Partial<ReturnType<typeof useViewerStore.getState>>);
});

afterEach(() => {
  cleanup();
  useViewerStore.setState({ activeTool: 'select' });
});

describe('ToolOverlays on the TOOL_HUD table (#5503)', () => {
  it('renders under exactly one ambient scene overlay root and leaves the HUD regions empty for the Select tool', () => {
    render(<ViewportHud />);
    const ui = render(<SceneOverlayRoot><ToolOverlays /></SceneOverlayRoot>);
    assert.equal(ui.querySelectorAll('[data-scene-overlay-root]').length, 1);
    assert.equal(region('top-center').querySelectorAll('[data-hud-item]').length, 0);
    assert.equal(region('bottom-center').querySelectorAll('[data-hud-item]').length, 0);
    // Mutation check: reverting `ToolOverlays` to mount its own inner
    // `SceneOverlayRoot` (pre-#5512) would leave TWO
    // `[data-scene-overlay-root]` nodes here, not one.
  });

  it('loads Reposition on first open and restores the controls synchronously on reopen (#11746)', async () => {
    const previous = useViewerStore.getState();
    const frames = installManualFrames();
    try {
      useViewerStore.setState({ ...fixtureModels(fixtureModel('ifc')), editEnabled: true });
      const ui = render(<SceneOverlayRoot><ToolOverlays /><LocalTab /></SceneOverlayRoot>);
      const source = () => ui.querySelector<HTMLButtonElement>('button[aria-label="Pick source point"]')
        ?? [...ui.querySelectorAll('button')].find(button => button.textContent === 'Pick source point');
      act(() => useViewerStore.getState().openReposition(['ifc']));
      assert.ok(!source(), 'the cold session waits for its runtime');
      assert.ok(ui.querySelector('button[aria-label="' + en['repositionPanel.cancelAriaLabel'] + '"]'));
      act(() => { dispatchKeyboardDown(new KeyboardEvent('keydown', { key: 'Escape' })); });
      assert.equal(useViewerStore.getState().repositionOpen, false);
      await act(async () => { await loadRepositionTool(); });
      assert.equal(useViewerStore.getState().modelPlacement.preview, null);
      assert.ok(!source(), 'finishing the import leaves the cancelled session closed');
      act(() => useViewerStore.getState().openReposition(['ifc']));
      assert.ok(source(), 'the downloaded runtime mounts on the next open');
      click(source()!);
      assert.match(ui.textContent ?? '', /Pick a source point/);
      act(() => useViewerStore.getState().closeReposition());
      assert.ok(!source());
      act(() => useViewerStore.getState().openReposition(['ifc']));
      assert.ok(source(), 'a warm session mounts immediately');
    } finally {
      cleanup();
      frames.restore();
      useViewerStore.setState(previous, true);
    }
  });

  it('places a running command\'s bar top-center and its hint bottom-center, and removes both when the tool changes', async () => {
    await seedModelingSession();
    // Back in Select the Model workspace shows its one-time hint (#6232 M2.1);
    // a returning user has seen it, and it is not the command's hint.
    localStorage.setItem('ifc-lite:model-hint-seen', '1');
    const unregister = registerModelingCommand<null>({
      id: 'test.hud', labelKey: 'splitTool.barLabel', hud: { hint: () => 'splitTool.hint' }, snap: 'modeling',
      init: () => null, pointerMove: (g) => g, pointerDown: (g) => g, commit: () => ({ created: [], deleted: [], remesh: [] }),
    });
    try {
      await (toolHudRegistry as { loadCommandHud?: () => Promise<void> }).loadCommandHud?.();
      render(<ViewportHud />);
      render(<SceneOverlayRoot><ToolOverlays /></SceneOverlayRoot>);
      act(() => useViewerStore.getState().startCommand('test.hud'));

      const bar = region('top-center').querySelector('[data-hud-item]');
      assert.ok(bar, 'the command bar is a top-center HUD item');
      assert.match(bar.textContent ?? '', new RegExp(en['splitTool.barLabel']));
      const hint = region('bottom-center').querySelector('[data-hud-item] [role="status"]');
      assert.ok(hint, 'the command hint is a bottom-center HUD item');
      assert.equal(hint.firstElementChild?.textContent, en['splitTool.hint']);
      // Under it, how to aim through to the workplane (#9201): this command places a point.
      assert.equal(hint.querySelector('[data-aim-hint]')?.getAttribute('data-aim-hint'), 'offer');

      act(() => useViewerStore.getState().setActiveTool('select'));
      assert.equal(region('top-center').querySelectorAll('[data-hud-item]').length, 0);
      assert.equal(region('bottom-center').querySelectorAll('[data-hud-item]').length, 0);
    } finally {
      useViewerStore.getState().exitModelWorkspace();
      unregister();
      localStorage.removeItem('ifc-lite:model-hint-seen');
    }
  });
});
