/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral tests for PR 8 entry deferrals (`SpaceMouseControlsHost`,
 * `FederationSetupControlsHost`, deferred walk controller, and deferred
 * `useIfcServer`). Top-level imports use only pre-existing modules for
 * revert-oracle compatibility.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useRef } from 'react';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import { cleanup, render, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { useIfcServer } from '@/hooks/useIfcServer';
import { ProcessedModelUnavailable } from '@/hooks/ingest/processedModel';
import { useKeyboardControls, type UseKeyboardControlsParams } from './useKeyboardControls.js';
import { startWalkAt, takeWalkStart } from './walk/walkStart.js';
import { walkStatusStore } from './walk/walkStatusStore.js';

type SpaceMouseHostMod = typeof import('./SpaceMouseControlsHost');
type SpaceMouseWakeMod = typeof import('./spaceMouseWake');
type FederationHostMod = typeof import('./FederationSetupControlsHost');

const initialState = useViewerStore.getState();
const originalHidDescriptor = Object.getOwnPropertyDescriptor(navigator, 'hid');
let resetSpaceMouseWake: (() => void) | null = null;

afterEach(() => {
  cleanup();
  resetSpaceMouseWake?.();
  if (originalHidDescriptor) {
    Object.defineProperty(navigator, 'hid', originalHidDescriptor);
  } else {
    delete (navigator as { hid?: unknown }).hid;
  }
  takeWalkStart();
  useViewerStore.setState(initialState, true);
});

describe('PR 8 entry-chunk deferrals', () => {
  it('SpaceMouseControlsHost stays cold with no granted HID devices and wakes on panel request', async () => {
    const hostMod = await import('./SpaceMouseControlsHost').then((m) => m as SpaceMouseHostMod, () => null);
    const wakeMod = await import('./spaceMouseWake').then((m) => m as SpaceMouseWakeMod, () => null);
    assert.ok(hostMod && wakeMod, 'SpaceMouseControlsHost and spaceMouseWake must be present');
    resetSpaceMouseWake = wakeMod.resetSpaceMouseHostRequestForTests;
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

    useViewerStore.setState({
      ...fixtureModels(fixtureModel('TaggedModel.ifc')),
      activeModelId: 'TaggedModel.ifc',
    });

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

      act(() => { window.dispatchEvent(new Event('ifc-lite:edit-model-tags')); });
      await waitFor(
        () => Boolean(document.querySelector('[role="dialog"]')?.textContent?.includes('TaggedModel.ifc')),
        'ifc-lite:edit-model-tags lazily mounts ModelTagsCommand and opens the tag editor for the active model',
      );
    } finally {
      HTMLInputElement.prototype.click = originalClick;
    }
  });

  it('downloads both cold Federation Setup Save snapshots in dispatch order (#13051)', async (test) => {
    const hostMod = await import('./FederationSetupControlsHost').then((m) => m, () => null);
    assert.ok(hostMod, 'FederationSetupControlsHost must be present');

    const blobs: Blob[] = [];
    test.mock.method(URL, 'createObjectURL', (blob: Blob) => {
      blobs.push(blob);
      return `blob:http://localhost/${blobs.length}`;
    });
    const filenames: string[] = [];
    test.mock.method(HTMLAnchorElement.prototype, 'click', function (this: HTMLAnchorElement) {
      filenames.push(this.download);
    });
    const modelA = { ...fixtureModel('A.ifc'), fileSize: 42, collapsed: false };
    const modelB = { ...fixtureModel('B.ifc'), fileSize: 73, collapsed: true };
    useViewerStore.setState({ ...fixtureModels(modelA), anchorModelIdOverride: modelA.id });
    render(<hostMod.FederationSetupControlsHost />);

    act(() => {
      window.dispatchEvent(new Event('ifc-lite:save-federation-setup'));
      useViewerStore.setState({ ...fixtureModels(modelB), anchorModelIdOverride: modelB.id });
      window.dispatchEvent(new Event('ifc-lite:save-federation-setup'));
    });
    assert.deepEqual(filenames, [], 'both requests were dispatched before the controls mounted');
    await waitFor(() => filenames.length === 2, 'each Save must download its own setup');
    assert.deepEqual(filenames, ['A.ifc.federation.json', 'B.ifc.federation.json']);

    const setups = await Promise.all(blobs.map(async (blob) => JSON.parse(await blob.text())));
    assert.deepEqual(setups.map((setup) => setup.slots), [
      [{ name: 'A.ifc', fileSize: 42, fingerprintHex: null, visible: true, collapsed: false, anchor: true, tagIds: [] }],
      [{ name: 'B.ifc', fileSize: 73, fingerprintHex: null, visible: true, collapsed: true, anchor: true, tagIds: [] }],
    ]);
  });

  it('opens the model selected at the cold Model Tags request even if the active model changes (#13051)', async () => {
    const hostMod = await import('./FederationSetupControlsHost').then((m) => m, () => null);
    assert.ok(hostMod, 'FederationSetupControlsHost must be present');

    useViewerStore.setState(fixtureModels(fixtureModel('A.ifc'), fixtureModel('B.ifc')));
    render(<hostMod.FederationSetupControlsHost />);
    act(() => {
      window.dispatchEvent(new Event('ifc-lite:edit-model-tags'));
      useViewerStore.setState({ activeModelId: 'B.ifc' });
    });
    await waitFor(() => document.querySelector('[role="dialog"]') !== null, 'the tag editor opens after the request');
    const dialog = document.querySelector('[role="dialog"]');
    assert.match(dialog?.textContent ?? '', /A\.ifc/);
    assert.doesNotMatch(dialog?.textContent ?? '', /B\.ifc/);
  });

  it('useKeyboardControls clears pending walkStart on walk->select cancel and applies queued collision toggles on spawn', async () => {
    const pose = { position: { x: 0, y: 1.6, z: 0 }, target: { x: 0, y: 1.6, z: 5 } };
    const scene = {
      getAllMeshDataExpressIds: () => [], getBatchedMeshes: () => [], getMeshes: () => [], getInstancedEntityCount: () => 0,
    };
    const renderer = {
      getCamera: () => ({
        setPosition: (x: number, y: number, z: number) => { pose.position = { x, y, z }; },
        setTarget: (x: number, y: number, z: number) => { pose.target = { x, y, z }; },
        getPosition: () => ({ ...pose.position }),
        getTarget: () => ({ ...pose.target }),
        getUp: () => ({ x: 0, y: 1, z: 0 }),
        setUp: () => {},
        pan: () => {},
        stopInertia: () => {},
        getRotation: () => ({ azimuth: 0, elevation: 0 }),
      }),
      getScene: () => scene,
      requestRender: () => {},
    } as unknown as UseKeyboardControlsParams['rendererRef']['current'];

    const activeToolRef = { current: 'select' };
    function WalkHarness() {
      useKeyboardControls({
        rendererRef: useRef(renderer),
        isInitialized: true,
        keyboardHandlersRef: useRef({ handleKeyDown: null, handleKeyUp: null }),
        firstPersonModeRef: useRef(false),
        geometryBoundsRef: useRef({ min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } }),
        coordinateInfoRef: useRef(undefined),
        geometryRef: useRef([]),
        selectedEntityIdRef: useRef(null),
        hiddenEntitiesRef: useRef(new Set()),
        isolatedEntitiesRef: useRef(null),
        selectedModelIndexRef: useRef(undefined),
        clearColorRef: useRef([0, 0, 0, 1]),
        activeToolRef,
        sectionPlaneRef: useRef(null as never),
        sectionRangeRef: useRef(null),
        updateCameraRotationRealtime: () => {},
        calculateScale: () => {},
      });
      return null;
    }

    render(<WalkHarness />);
    // Abandoning a placed walk start clears walkStart so a later walk does not teleport.
    startWalkAt({ point: { x: 99, y: 99, z: 99 }, normal: { x: 0, y: 1, z: 0 }, look: { x: 0, y: 0, z: 1 } });
    act(() => {
      activeToolRef.current = 'walk';
      useViewerStore.setState({ activeTool: 'walk' });
      activeToolRef.current = 'select';
      useViewerStore.setState({ activeTool: 'select' });
    });
    assert.equal(takeWalkStart(), null, 'leaving walk mode clears any unconsumed walkStart');

    // Entering walk mode and pressing collision toggle (`g`) before the first tick applies after spawn.
    act(() => {
      activeToolRef.current = 'walk';
      useViewerStore.setState({ activeTool: 'walk' });
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true }));
    });
    await waitFor(() => walkStatusStore.get().active, 'walk controller activates asynchronously');
    await waitFor(() => walkStatusStore.get().physics === false, 'pre-load/pre-spawn collision toggle applies once spawned');
  });

  it('useIfcServer short-circuits unreachable servers before loading loadFromServerImpl', async () => {
    let api: ReturnType<typeof useIfcServer> | undefined;
    function Probe() { api = useIfcServer(); return null; }
    render(<Probe />);
    assert.ok(api);

    // Local upload with unreachable/empty server URL returns false without throwing.
    const localResult = await api.loadFromServer(
      new File(['ISO-10303-21;'], 'local.ifc'),
      new ArrayBuffer(12),
      undefined,
      undefined,
      'm-local',
    );
    assert.equal(localResult, false);

    // Processed model with empty server URL throws ProcessedModelUnavailable('no-server').
    await assert.rejects(
      () => api!.loadFromServer({ sha256: 'a'.repeat(64), bytes: 10, serverUrl: '' }, new ArrayBuffer(0), undefined, undefined, 'm1'),
      (err: unknown) => err instanceof ProcessedModelUnavailable && err.reason === 'no-server',
    );

    // Verify the extracted lazy runtime exists (revert-oracle witness).
    const implMod = await import('@/hooks/ingest/loadFromServerImpl').then((m) => m, () => null);
    assert.ok(implMod && typeof implMod.loadFromServerImpl === 'function', 'loadFromServerImpl must be extracted');
  });
});
