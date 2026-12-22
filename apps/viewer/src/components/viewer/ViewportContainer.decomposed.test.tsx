/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, describe, it } from 'node:test';
import { StringTable, EntityTableBuilder } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { cleanup, click, render, waitFor } from '@/test/render';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { getWebGPUStatus } from '@/hooks/useWebGPU';
import { ViewportContainer } from './ViewportContainer';

const initialState = useViewerStore.getState();
const originalIsSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
const originalGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');

function setGpu(gpu: unknown): void {
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'gpu', { value: gpu, configurable: true });
}

function makeMinimalStore(): IfcDataStore {
  const strings = new StringTable();
  const builder = new EntityTableBuilder(0, strings);
  return {
    fileSize: 0,
    schemaVersion: 'IFC4',
    entityCount: 0,
    parseTime: 0,
    source: new Uint8Array(0),
    entityIndex: { byId: new Map(), byType: new Map() },
    strings,
    entities: builder.build(),
    properties: undefined,
    quantities: undefined,
    relationships: undefined,
    spatialHierarchy: undefined,
  } as unknown as IfcDataStore;
}

afterEach(() => {
  cleanup();
  useViewerStore.setState(initialState, true);
  if (originalIsSecureContext) Object.defineProperty(window, 'isSecureContext', originalIsSecureContext);
  else Reflect.deleteProperty(window, 'isSecureContext');
  if (originalGpu) Object.defineProperty(navigator, 'gpu', originalGpu);
  else Reflect.deleteProperty(navigator, 'gpu');
});

describe('ViewportContainer decomposed hooks and empty state', () => {
  it('publishes Cesium availability and sourceModelId from legacy georeference mutations', async () => {
    setGpu(undefined);
    useViewerStore.setState({
      ifcDataStore: makeMinimalStore(),
      georefMutations: new Map([[
        '__legacy__',
        {
          projectedCRS: { name: 'EPSG:2056' },
          mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 400, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
        },
      ]]),
    });

    render(<ViewportContainer />);

    await waitFor(
      () => useViewerStore.getState().cesiumAvailable && useViewerStore.getState().cesiumSourceModelId === '__legacy__',
      'georef hook should publish cesiumAvailable and cesiumSourceModelId',
    );
    assert.equal(useViewerStore.getState().cesiumAvailable, true);
    assert.equal(useViewerStore.getState().cesiumSourceModelId, '__legacy__');
  });

  it('surfaces a visible rejection toast when an unsupported file format is picked via file input', async () => {
    setGpu({ requestAdapter: async () => ({}) });
    const host = render(<ViewportContainer />);
    await waitFor(() => getWebGPUStatus().supported, 'WebGPU probe should settle as supported');

    const input = host.querySelector<HTMLInputElement>('input[type="file"]');
    assert.ok(input, 'hidden file input should be mounted in empty state');
    const rejected = new File(['skp'], 'building.skp', { type: 'application/octet-stream' });
    Object.defineProperty(input, 'files', { value: [rejected], configurable: true });
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });

    await waitFor(() => Boolean(host.textContent?.includes('building.skp')), 'rejection toast should render for .skp');
    assert.ok(host.textContent?.includes('building.skp'));
  });

  it('toggles unsupported-WebGPU troubleshooting details open and closed in ViewportEmptyState', async () => {
    setGpu(undefined);
    const host = render(<ViewportContainer />);

    const showLabel = resolve('viewportLighting.container.emptyState.webgpuBanner.showTroubleshooting');
    const hideLabel = resolve('viewportLighting.container.emptyState.webgpuBanner.hideTroubleshooting');
    const findToggle = (label: string) =>
      Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);

    await waitFor(() => Boolean(findToggle(showLabel)), 'troubleshooting button should render');
    assert.equal(host.querySelectorAll('h3').length, 0);

    click(findToggle(showLabel)!);
    assert.ok(host.querySelectorAll('h3').length > 0);
    assert.ok(findToggle(hideLabel));

    click(findToggle(hideLabel)!);
    assert.equal(host.querySelectorAll('h3').length, 0);
  });
});
