/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, describe, it, mock } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from '@ifc-lite/renderer/core';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { cleanup, render, waitFor } from '@/test/render.js';
import { Viewport } from './Viewport.js';

const initialState = useViewerStore.getState();

function makeWall(): MeshData {
  return {
    expressId: 101,
    ifcType: 'IfcWall',
    color: [0.6, 0.6, 0.6, 1],
    positions: new Float32Array([0, 0, 0, 4, 0, 0, 0, 3, 1]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

function stubRendererInit(): void {
  mock.method(Renderer.prototype, 'init', async function () {
    return;
  });
  mock.method(Renderer.prototype, 'enableQuantizedBatches', async function () {
    return false;
  });
  mock.method(Renderer.prototype, 'render', function () {
    return;
  });
  mock.method(Renderer.prototype, 'requestRender', function () {
    return;
  });
}

afterEach(() => {
  cleanup();
  mock.restoreAll();
  useViewerStore.setState(initialState, true);
});

describe('Viewport Part 2 extracted lighting, controller-refs, and runtime hooks', () => {
  it('syncs instanced visibility, walk first-person mode, and selection render updates after init', async () => {
    stubRendererInit();
    useViewerStore.setState({
      hasTypeGeometry: true,
      typeViewMode: 'types',
      activeTool: 'select',
      selectedEntityId: null,
    });

    render(<Viewport geometry={[makeWall()]} />);

    await waitFor(
      () => Boolean(useViewerStore.getState().cameraCallbacks.setProjectionMode),
      'renderer initialized',
    );

    const renderer = getGlobalRenderer();
    assert.ok(renderer, 'global renderer should exist');

    // 1. useViewportLighting: switching typeViewMode toggles scene instanced visibility.
    const instancedVisibilityCalls: boolean[] = [];
    mock.method(renderer.getScene(), 'setInstancedVisible', (visible: boolean) => {
      instancedVisibilityCalls.push(visible);
    });
    act(() => {
      useViewerStore.setState({ typeViewMode: 'model' });
    });
    assert.deepEqual(instancedVisibilityCalls, [true]);

    // 2. useViewportControllerRefs: switching activeTool to 'walk' enables camera first-person mode.
    const firstPersonCalls: boolean[] = [];
    mock.method(renderer.getCamera(), 'enableFirstPersonMode', (enabled: boolean) => {
      firstPersonCalls.push(enabled);
    });
    act(() => {
      useViewerStore.setState({ activeTool: 'walk' });
    });
    assert.deepEqual(firstPersonCalls, [true]);

    // 3. useViewportRuntimeHooks: changing selection requests a render via useRenderUpdates.
    let renderRequests = 0;
    mock.method(renderer, 'requestRender', () => {
      renderRequests += 1;
    });
    act(() => {
      useViewerStore.setState({ selectedEntityId: 101 });
    });
    assert.ok(renderRequests > 0, 'selection change should request a render via useRenderUpdates');
  });
});
