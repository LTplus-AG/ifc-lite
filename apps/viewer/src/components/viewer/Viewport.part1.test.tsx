/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from '@ifc-lite/renderer/core';
import { getGlobalRenderer, isGlobalRendererConfigured } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { cleanup, render, waitFor } from '@/test/render.js';
import { Viewport } from './Viewport.js';

const initialState = useViewerStore.getState();

function makeMesh(expressId: number, ifcType: string, x0: number, x1: number): MeshData {
  return {
    expressId,
    ifcType,
    color: [0.6, 0.6, 0.6, 1],
    positions: new Float32Array([x0, 0, 0, x1, 0, 0, x0, 3, 1]),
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

describe('Viewport Part 1 extracted renderer configuration and camera callbacks', () => {
  it('marks renderer configured and registers projection/viewpoint callbacks on init', async () => {
    stubRendererInit();
    const healthEvents: string[] = [];
    const wall = makeMesh(101, 'IfcWall', 2, 6);

    render(<Viewport geometry={[wall]} onRendererHealthChange={(status) => healthEvents.push(status)} />);

    await waitFor(
      () => Boolean(useViewerStore.getState().cameraCallbacks.setProjectionMode),
      'camera callbacks registered after renderer init',
    );

    const renderer = getGlobalRenderer();
    assert.ok(renderer, 'global renderer ref should be set');
    assert.equal(isGlobalRendererConfigured(renderer), true);
    assert.deepEqual(healthEvents, ['ready']);

    const { cameraCallbacks } = useViewerStore.getState();
    cameraCallbacks.setProjectionMode?.('orthographic');
    assert.equal(cameraCallbacks.getProjectionMode?.(), 'orthographic');

    useViewerStore.setState({ projectionMode: 'orthographic' });
    cameraCallbacks.applyViewpoint?.(
      {
        position: { x: 10, y: 12, z: 14 },
        target: { x: 4, y: 1.5, z: 0.5 },
        up: { x: 0, y: 1, z: 0 },
        fov: Math.PI / 4,
        projectionMode: 'perspective',
      },
      false,
    );
    assert.equal(useViewerStore.getState().projectionMode, 'perspective');
    assert.equal(cameraCallbacks.getViewpoint?.()?.projectionMode, 'perspective');
  });

  it('computes selection bounds and frames building extent excluding IfcSite', async () => {
    stubRendererInit();
    const wall = makeMesh(101, 'IfcWall', 2, 6);
    const site = makeMesh(202, 'IfcSite', 500, 600);
    useViewerStore.setState({
      selectedEntityId: 101,
      selectedEntityIds: new Set([101]),
      models: new Map(),
    });

    render(<Viewport geometry={[wall, site]} />);

    await waitFor(
      () => Boolean(useViewerStore.getState().cameraCallbacks.frameBuildingExtent),
      'frameBuildingExtent callback registered',
    );

    const { cameraCallbacks } = useViewerStore.getState();
    const bounds = cameraCallbacks.selectionBounds?.();
    assert.ok(bounds, 'selectionBounds should return bounds for selected wall');
    assert.deepEqual(bounds, {
      min: { x: 2, y: 0, z: 0 },
      max: { x: 6, y: 3, z: 1 },
    });

    const renderer = getGlobalRenderer();
    assert.ok(renderer, 'renderer should exist');
    const framedBoxes: Array<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }> = [];
    mock.method(renderer.getCamera(), 'frameBounds', (min: { x: number; y: number; z: number }, max: { x: number; y: number; z: number }) => {
      framedBoxes.push({ min, max });
    });

    cameraCallbacks.frameBuildingExtent?.();
    assert.equal(framedBoxes.length, 1);
    assert.deepEqual(framedBoxes[0], {
      min: { x: 2, y: 0, z: 0 },
      max: { x: 6, y: 3, z: 1 },
    });
  });

  it('frames the element clicked after a clash, and the clash pair when nothing is selected (#13864)', async () => {
    stubRendererInit();
    const pair = [makeMesh(101, 'IfcWall', 2, 6), makeMesh(102, 'IfcWall', 5, 9)];
    render(<Viewport geometry={[...pair, makeMesh(103, 'IfcWall', 20, 24)]} />);
    await waitFor(
      () => Boolean(useViewerStore.getState().cameraCallbacks.selectionBounds),
      'camera callbacks registered after renderer init',
    );
    const xRange = () => {
      const b = useViewerStore.getState().cameraCallbacks.selectionBounds?.();
      return b && [b.min.x, b.max.x];
    };
    act(() => useViewerStore.getState().setClashHighlightColors(new Map([[101, [1, 0.6, 0, 1]], [102, [0, 0.8, 1, 1]]])));
    assert.deepEqual(xRange(), [2, 9], 'no selection: the glowing pair');
    act(() => useViewerStore.getState().setSelectedEntityId(103));
    assert.deepEqual(xRange(), [20, 24], 'the clicked element, not the pair that still glows');
  });
});
