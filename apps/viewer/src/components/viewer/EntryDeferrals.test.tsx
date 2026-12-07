/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral tests for PR 8 entry deferrals (`SpaceMouseControlsHost`,
 * `FederationSetupControlsHost`, and deferred `useIfcServer`). Top-level
 * imports use only pre-existing modules for revert-oracle compatibility.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import { cleanup, render, waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { useIfcServer } from '@/hooks/useIfcServer';
import { ProcessedModelUnavailable } from '@/hooks/ingest/processedModel';

type SpaceMouseHostMod = typeof import('./SpaceMouseControlsHost');
type SpaceMouseWakeMod = typeof import('./spaceMouseWake');
type FederationHostMod = typeof import('./FederationSetupControlsHost');

const initialState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(initialState, true);
});

describe('PR 8 entry-chunk deferrals', () => {
  it('SpaceMouseControlsHost stays cold with no granted HID devices and wakes on panel request', async () => {
    const hostMod = await import('./SpaceMouseControlsHost').then((m) => m as SpaceMouseHostMod, () => null);
    const wakeMod = await import('./spaceMouseWake').then((m) => m as SpaceMouseWakeMod, () => null);
    assert.ok(hostMod && wakeMod, 'SpaceMouseControlsHost and spaceMouseWake must be present');

    wakeMod.resetSpaceMouseHostRequestForTests();
    const hid = Object.assign(new EventTarget(), {
      getDevices: async () => [],
      requestDevice: async () => [],
    });
    Object.defineProperty(navigator, 'hid', { value: hid, configurable: true });

    const canvas = document.createElement('canvas');
    const camera = new Camera();
    const renderer = {
      getCamera: () => camera,
      getCanvas: () => canvas,
      requestRender() {},
      getScene: () => ({ getMeshes: () => [], getBatchedMeshes: () => [], getInstancedEntityCount: () => 0 }),
    } as unknown as Renderer;

    render(
      <hostMod.SpaceMouseControlsHost
        rendererRef={{ current: renderer }}
        isInitialized
        geometryRef={{ current: null }}
        selectedEntityIdRef={{ current: null }}
        calculateScale={() => {}}
        getPickOptions={() => ({ isStreaming: false, hiddenIds: new Set(), isolatedIds: null })}
      />,
    );

    assert.equal(useViewerStore.getState().spaceMouseSupported, true, 'WebHID support is published without loading the runtime');
    assert.equal(useViewerStore.getState().spaceMouseConnect, null, 'WebHID session runtime stays unmounted when no device is granted');

    act(() => { wakeMod.requestSpaceMouseHost(); });
    await waitFor(
      () => useViewerStore.getState().spaceMouseConnect !== null,
      'waking the SpaceMouse host mounts useSpaceMouseControls and registers spaceMouseConnect',
    );
  });

  it('FederationSetupControlsHost clicks the setup picker synchronously and lazily mounts ModelTagsCommand', async () => {
    const hostMod = await import('./FederationSetupControlsHost').then((m) => m as FederationHostMod, () => null);
    assert.ok(hostMod, 'FederationSetupControlsHost must be present');

    const originalClick = HTMLInputElement.prototype.click;
    let clicked = false;
    let duringDispatch = false;
    let dispatching = false;
    HTMLInputElement.prototype.click = function () {
      if (this.type === 'file' && this.accept === '.json,application/json') {
        clicked = true;
        duringDispatch = dispatching;
      } else {
        originalClick.call(this);
      }
    };
    try {
      render(<hostMod.FederationSetupControlsHost />);
      dispatching = true;
      act(() => { window.dispatchEvent(new Event('ifc-lite:open-federation-setup')); });
      dispatching = false;
      assert.equal(clicked, true, 'open-federation-setup clicks the hidden JSON file input');
      assert.equal(duringDispatch, true, 'file input click happens synchronously inside the event gesture');
    } finally {
      HTMLInputElement.prototype.click = originalClick;
    }
  });

  it('useIfcServer short-circuits unreachable servers without loading server-client', async () => {
    const implMod = await import('@/hooks/ingest/loadFromServerImpl').then((m) => m, () => null);
    assert.ok(implMod && typeof implMod.loadFromServerImpl === 'function', 'loadFromServerImpl must be extracted');

    let api: ReturnType<typeof useIfcServer> | undefined;
    function Probe() { api = useIfcServer(); return null; }
    render(<Probe />);
    assert.ok(api);

    await assert.rejects(
      () => api!.loadFromServer({ sha256: 'a'.repeat(64), bytes: 10, serverUrl: '' }, new ArrayBuffer(0), undefined, undefined, 'm1'),
      (err: unknown) => err instanceof ProcessedModelUnavailable && err.reason === 'no-server',
    );
  });
});
