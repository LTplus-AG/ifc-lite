/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-element transparency (#13179), driven through the real ribbon, context
 * menu and palette commands, and read back where the renderer reads it
 * (`viewportRenderOptions().transparencyOverrides`).
 */

import '@/test/setup-dom.js';
import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store/index.js';
import type { FederatedModel } from '@/store/types.js';
import { visibilityTeardown } from '@/store/slices/visibilitySlice.teardown.js';
import { EntityContextMenu } from './EntityContextMenu.js';
import { ElementsTab } from './ribbon/tabs/ElementsTab.js';
import { TooltipProvider } from '@/components/ui/tooltip.js';
import { surfaceCommand } from './surface-commands.js';
import { runSurfaceCommand } from './surface-command-run.js';
import { viewportRenderOptions } from './viewport-render-options.js';
import { palettePrerequisites } from './palette-availability.js';
import type { UseAnimationLoopParams } from './useAnimationLoop.js';
import { parseFixtureModel, FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C } from './anonymized-export/anonymized-export-fixture.test-support.js';

const OFFSET = 1_000_000;
const A = FIXTURE_WALL_A + OFFSET;
const B = FIXTURE_WALL_B + OFFSET;
const C = FIXTURE_WALL_C + OFFSET;

const mounted: Array<{ root: Root; container: HTMLElement }> = [];
function render(): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(<TooltipProvider><ElementsTab /><EntityContextMenu /></TooltipProvider>); });
  mounted.push({ root, container });
  return container;
}
function unmountAll(): void {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
}
after(unmountAll);

/** What the renderer is handed on the next frame. */
function rendererOverrides(): Map<number, number> | null | undefined {
  const renderer = { getScene: () => ({ getColorOverrides: () => null }) } as unknown as Renderer;
  // Every ref empty except the section plane, which the clip builder dereferences.
  const refs = new Proxy({}, {
    get: (_target, key) => ({ current: key === 'sectionPlaneRef' ? useViewerStore.getState().sectionPlane : null }),
  }) as UseAnimationLoopParams;
  return viewportRenderOptions(renderer, refs, false).transparencyOverrides;
}

function select(...ids: number[]): void {
  act(() => { useViewerStore.setState({ selectedEntityId: ids[0] ?? null, selectedEntityIds: new Set(ids) }); });
}

function click(element: HTMLElement | null | undefined, what: string): void {
  assert.ok(element, `${what} is rendered`);
  act(() => { element.click(); });
}

const menuRow = (id: string) => document.querySelector<HTMLButtonElement>(`[role="menu"] [data-command-id="${id}"]`);

beforeEach(async () => {
  unmountAll();
  const store = await parseFixtureModel();
  useViewerStore.setState({
    models: new Map([['m1', {
      id: 'm1', name: 'm1.ifc', ifcDataStore: store, geometryResult: null, visible: true, collapsed: false,
      schemaVersion: 'IFC4', loadedAt: 1, fileSize: 0, idOffset: OFFSET, maxExpressId: 100_000,
    } as FederatedModel]]),
    selectedEntityId: null, selectedEntityIds: new Set<number>(), elementOpacity: new Map(), collabRole: null,
  });
  useViewerStore.getState().closeContextMenu();
});

describe('per-element transparency (#13179)', () => {
  it('the ribbon toggle makes the selection see-through, clears it, and toggles back once reselected', () => {
    const container = render();
    const toggle = () => container.querySelector<HTMLButtonElement>('[data-command-id="vis:transparent"]');
    assert.equal(toggle()?.disabled, true, 'nothing selected, nothing to act on');
    assert.equal(rendererOverrides(), null, 'no override reaches the renderer by default');

    select(A, B);
    click(toggle(), 'the Transparent ribbon button');
    assert.deepEqual(rendererOverrides(), new Map([[A, 0.3], [B, 0.3]]));
    assert.equal(useViewerStore.getState().selectedEntityIds.size, 0,
      'the selection is cleared, since the renderer draws selected elements solid');

    select(A);
    click(toggle(), 'the Transparent ribbon button');
    assert.deepEqual(rendererOverrides(), new Map([[B, 0.3]]), 'A is solid again, B untouched');
  });

  it('the ribbon Opacity menu applies a preset, and Reset transparency clears every element', () => {
    const container = render();
    select(C);
    const trigger = container.querySelector<HTMLButtonElement>('[data-command-id="vis:opacity-menu"]');
    assert.ok(trigger);
    act(() => {
      trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    click(document.querySelector<HTMLElement>('[role="menu"] [data-command-id="vis:opacity-70"]'), 'the 70% preset');
    assert.deepEqual(rendererOverrides(), new Map([[C, 0.7]]));

    click(container.querySelector<HTMLButtonElement>('[data-command-id="vis:reset-transparency"]'), 'Reset transparency');
    assert.equal(rendererOverrides(), null);
  });

  it('the context menu acts on the whole selection inside it, and on just the entity outside it', () => {
    render();
    select(A, B);
    act(() => { useViewerStore.getState().openContextMenu(C, 10, 10); });
    click(menuRow('vis:transparent'), 'the context Make transparent row');
    assert.deepEqual(rendererOverrides(), new Map([[C, 0.3]]), 'outside the selection: only the clicked entity');
    assert.deepEqual(useViewerStore.getState().selectedEntityIds, new Set([A, B]), 'and the selection is kept');

    act(() => { useViewerStore.getState().openContextMenu(A, 10, 10); });
    click(document.querySelector<HTMLElement>('[role="menu"] [data-command-disclosure="vis:opacity"]'), 'the Opacity submenu');
    click(menuRow('vis:opacity-10'), 'the 10% preset');
    assert.deepEqual(rendererOverrides(), new Map([[A, 0.1], [B, 0.1], [C, 0.3]]));
  });

  it('Reset Colors also makes transparent elements solid', () => {
    select(B);
    runSurfaceCommand(surfaceCommand('vis:transparent', 'palette'), { surface: 'palette' });
    assert.deepEqual(rendererOverrides(), new Map([[B, 0.3]]));
    runSurfaceCommand(surfaceCommand('vis:reset-colors', 'palette'), { surface: 'palette', execute: () => {} });
    assert.equal(rendererOverrides(), null);
  });

  it('an open palette re-reads availability when opacity changes (Reset transparency enables)', () => {
    const before = palettePrerequisites(useViewerStore.getState());
    useViewerStore.getState().setElementOpacity([B], 0.3);
    const after = palettePrerequisites(useViewerStore.getState());
    assert.ok(Object.keys(after).some((key) => !Object.is(before[key as keyof typeof before], after[key as keyof typeof after])),
      'the shallow snapshot the palette subscribes to must change');
  });

  it('a non-finite opacity makes the element solid instead of storing NaN', () => {
    useViewerStore.getState().setElementOpacity([B], 0.3);
    useViewerStore.getState().setElementOpacity([A, B], Number.NaN);
    assert.equal(useViewerStore.getState().elementOpacity.size, 0);
  });

  it('removing a model drops only its entities from the override map', () => {
    const state = { elementOpacity: new Map([[A, 0.3], [5, 0.5]]) };
    const patch = visibilityTeardown.teardown({ kind: 'model-removed', modelId: 'm1', nextActiveModelId: null, isStale: (id) => id >= OFFSET }, state);
    assert.deepEqual(patch.elementOpacity, new Map([[5, 0.5]]));
  });
});
