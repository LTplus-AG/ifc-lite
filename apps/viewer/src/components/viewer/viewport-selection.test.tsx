/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PickResult } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { cleanupMouseControls, mountMouseControls, mousePointer } from '@/test/mouse-controls-fixture.js';
import { selectPickedGlobalId, toggleGlobalIdInSelection } from './viewport-selection.js';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanupMouseControls();
  useViewerStore.setState(originalState, true);
});

async function clickCanvas(
  canvas: HTMLCanvasElement,
  x: number,
  y: number,
  modifiers: { ctrlKey?: boolean } = {},
): Promise<void> {
  canvas.dispatchEvent(mousePointer('pointerdown', 0, x, y, modifiers));
  canvas.dispatchEvent(mousePointer('pointerup', 0, x, y, modifiers));
  canvas.dispatchEvent(new MouseEvent('click', {
    button: 0,
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  }));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function mountViewportSelection(pickByX: Record<number, PickResult | null>) {
  const pickOptions = { isStreaming: false, hiddenIds: new Set<number>(), isolatedIds: null };
  const { canvas, params } = mountMouseControls({
    handlePickForSelection: (pickResult) => selectPickedGlobalId(pickResult?.expressId ?? null),
    toggleSelection: (entityId) => toggleGlobalIdInSelection(entityId),
    getPickOptions: () => pickOptions,
  });
  const renderer = params.rendererRef.current;
  assert.ok(renderer, 'expected mounted renderer stub');
  renderer.pick = async (x) => pickByX[x] ?? null;
  return { canvas };
}

for (const mode of [
  {
    name: 'single-model',
    seed: () => {
      const m1 = fixtureModel('m1', {
        idOffset: 0,
        entities: [
          { expressId: 10, type: 'IfcWall', name: 'Wall A' },
          { expressId: 11, type: 'IfcWall', name: 'Wall B' },
        ],
      });
      useViewerStore.setState(fixtureModels(m1));
      return {
        idA: 10,
        idB: 11,
        refA: { modelId: 'm1', expressId: 10 },
        refB: { modelId: 'm1', expressId: 11 },
        keyA: 'm1:10',
        keyB: 'm1:11',
      };
    },
  },
  {
    name: 'federated',
    seed: () => {
      const m1 = fixtureModel('m1', {
        idOffset: 1000,
        entities: [{ expressId: 10, type: 'IfcWall', name: 'Wall A' }],
      });
      const m2 = fixtureModel('m2', {
        idOffset: 2000,
        entities: [{ expressId: 11, type: 'IfcWall', name: 'Wall B' }],
      });
      useViewerStore.setState(fixtureModels(m1, m2));
      return {
        idA: 1010,
        idB: 2011,
        refA: { modelId: 'm1', expressId: 10 },
        refB: { modelId: 'm2', expressId: 11 },
        keyA: 'm1:10',
        keyB: 'm2:11',
      };
    },
  },
] as const) {
  describe(`viewport-selection mounted Ctrl-click (${mode.name})`, () => {
    it('does not seed the stale selectedEntity after clicking empty space then Ctrl-clicking another element', async () => {
      const { idA, idB, refA, refB, keyB } = mode.seed();
      const { canvas } = mountViewportSelection({
        100: { expressId: idA },
        200: null,
        300: { expressId: idB },
      });

      // 1. Click element A.
      await clickCanvas(canvas, 100, 100);
      let state = useViewerStore.getState();
      assert.strictEqual(state.selectedEntityId, idA);
      assert.deepStrictEqual(state.selectedEntity, refA);

      // 2. Click empty space: nulls selectedEntityId while keeping selectedEntity.
      await clickCanvas(canvas, 200, 100);
      state = useViewerStore.getState();
      assert.strictEqual(state.selectedEntityId, null);
      assert.deepStrictEqual(state.selectedEntity, refA);

      // 3. Ctrl-click element B: both selection channels must contain only {B}.
      await clickCanvas(canvas, 300, 100, { ctrlKey: true });
      state = useViewerStore.getState();
      assert.deepStrictEqual([...state.selectedEntitiesSet], [keyB]);
      assert.deepStrictEqual(state.selectedEntity, refB);
      assert.deepStrictEqual([...state.selectedEntityIds], [idB]);
      assert.strictEqual(state.selectedEntityId, idB);
    });

    it('does not seed the stale selectedEntity after clearSelection() then Ctrl-clicking another element', async () => {
      const { idA, idB, refB, keyB } = mode.seed();
      const { canvas } = mountViewportSelection({
        100: { expressId: idA },
        300: { expressId: idB },
      });

      await clickCanvas(canvas, 100, 100);
      act(() => useViewerStore.getState().clearSelection());
      assert.strictEqual(useViewerStore.getState().selectedEntityId, null);

      await clickCanvas(canvas, 300, 100, { ctrlKey: true });
      const state = useViewerStore.getState();
      assert.deepStrictEqual([...state.selectedEntitiesSet], [keyB]);
      assert.deepStrictEqual(state.selectedEntity, refB);
      assert.deepStrictEqual([...state.selectedEntityIds], [idB]);
      assert.strictEqual(state.selectedEntityId, idB);
    });

    it('selects the same element in both channels on deselect then Ctrl-click', async () => {
      const { idA, refA, keyA } = mode.seed();
      const { canvas } = mountViewportSelection({
        100: { expressId: idA },
        200: null,
        300: { expressId: idA },
      });

      await clickCanvas(canvas, 100, 100);
      await clickCanvas(canvas, 200, 100);
      await clickCanvas(canvas, 300, 100, { ctrlKey: true });

      const state = useViewerStore.getState();
      assert.deepStrictEqual([...state.selectedEntitiesSet], [keyA]);
      assert.deepStrictEqual(state.selectedEntity, refA);
      assert.deepStrictEqual([...state.selectedEntityIds], [idA]);
      assert.strictEqual(state.selectedEntityId, idA);
    });

    it('keeps the active single selection when Ctrl-clicking a second element without deselecting', async () => {
      const { idA, idB, refB, keyA, keyB } = mode.seed();
      const { canvas } = mountViewportSelection({
        100: { expressId: idA },
        300: { expressId: idB },
      });

      await clickCanvas(canvas, 100, 100);
      await clickCanvas(canvas, 300, 100, { ctrlKey: true });

      const state = useViewerStore.getState();
      assert.deepStrictEqual([...state.selectedEntitiesSet].sort(), [keyA, keyB].sort());
      assert.deepStrictEqual(state.selectedEntity, refB);
      assert.deepStrictEqual([...state.selectedEntityIds].sort((a, b) => a - b), [idA, idB]);
      assert.strictEqual(state.selectedEntityId, idB);
    });

    it('toggles off an active single selection when Ctrl-clicking the same element', async () => {
      const { idA } = mode.seed();
      const { canvas } = mountViewportSelection({
        100: { expressId: idA },
        300: { expressId: idA },
      });

      await clickCanvas(canvas, 100, 100);
      await clickCanvas(canvas, 300, 100, { ctrlKey: true });

      const state = useViewerStore.getState();
      assert.deepStrictEqual([...state.selectedEntitiesSet], []);
      assert.strictEqual(state.selectedEntity, null);
      assert.deepStrictEqual([...state.selectedEntityIds], []);
      assert.strictEqual(state.selectedEntityId, null);
    });

    it('preserves the active highlight when selectedEntityIds already contains selectedEntityId', async () => {
      const { idA, idB, refA, refB, keyA, keyB } = mode.seed();
      useViewerStore.setState({
        selectedEntityId: idA,
        selectedEntity: refA,
        selectedEntityIds: new Set([idA]),
        selectedEntitiesSet: new Set(),
      });
      const { canvas } = mountViewportSelection({
        300: { expressId: idB },
      });

      await clickCanvas(canvas, 300, 100, { ctrlKey: true });

      const state = useViewerStore.getState();
      assert.deepStrictEqual([...state.selectedEntitiesSet].sort(), [keyA, keyB].sort());
      assert.deepStrictEqual(state.selectedEntity, refB);
      assert.deepStrictEqual([...state.selectedEntityIds].sort((a, b) => a - b), [idA, idB]);
      assert.strictEqual(state.selectedEntityId, idB);
    });
  });
}
