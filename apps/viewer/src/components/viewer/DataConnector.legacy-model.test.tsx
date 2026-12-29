/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral coverage for DataConnector's extracted target-model hook
 * (`useDataConnectorModel`) exercising legacy single-model fallback (`__legacy__`).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { act, useRef } from 'react';
import type { CsvConnector } from '@ifc-lite/mutations';
import type { GeometryResult } from '@ifc-lite/geometry';
import { setLocale } from '@/i18n';
import { useViewerStore } from '@/store';
import { advance, cleanup, click, render } from '@/test/render.js';
import { fixtureDataStore } from '@/test/store-fixture.js';
import { DataConnector } from './DataConnector.js';
import { useDataConnectorModel } from './useDataConnectorModel.js';

const GUID_LEGACY = '2O2Fr$t4X7Zf8NOew3FLOH';
const originalState = useViewerStore.getState();

function emptyGeometryResult(): GeometryResult {
  const zero = { x: 0, y: 0, z: 0 };
  return {
    meshes: [],
    totalTriangles: 0,
    totalVertices: 0,
    coordinateInfo: {
      originShift: zero,
      originalBounds: { min: zero, max: zero },
      shiftedBounds: { min: zero, max: zero },
      hasLargeCoordinates: false,
    },
  };
}

function seedLegacySingleModel() {
  const dataStore = fixtureDataStore([
    { expressId: 42, type: 'IfcWall', name: 'Legacy Wall', globalId: GUID_LEGACY },
  ]);
  useViewerStore.setState({
    ...originalState,
    models: new Map(),
    activeModelId: null,
    ifcDataStore: dataStore,
    geometryResult: emptyGeometryResult(),
    mutationViews: new Map(),
    collabRole: null,
    editEnabled: true,
  });
}

async function uploadCsv(text: string, name = 'legacy.csv') {
  const input = document.body.querySelector<HTMLInputElement>('input[type="file"]');
  assert.ok(input, 'CSV file input renders');
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new File([text], name, { type: 'text/csv' })],
  });
  act(() => {
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  await advance(50);
}

beforeEach(() => {
  setLocale('en');
  seedLegacySingleModel();
});

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

describe('DataConnector legacy single-model fallback (#13380)', () => {
  it('selects synthetic Current Model, initializes its mutation view, and matches legacy entities', async () => {
    const container = render(<DataConnector trigger={<button>Open</button>} />);
    click([...container.querySelectorAll('button')].find((b) => b.textContent === 'Open')!);
    await advance(0);

    // Ensure the synthetic legacy mutation view was initialized on open.
    assert.ok(
      useViewerStore.getState().mutationViews.has('__legacy__'),
      'legacy single-model fallback initializes __legacy__ mutation view',
    );

    await uploadCsv(`GlobalId,FireRating\n${GUID_LEGACY},REI60\n`);

    const previewBtn = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Preview Matches'),
    );
    assert.ok(previewBtn && !previewBtn.disabled, 'Preview Matches is enabled for legacy model');
    click(previewBtn);
    await advance(20);

    assert.ok(document.body.textContent?.includes('1 matched'), 'legacy model matches uploaded CSV row');
  });

  it('passes schemaVersion to CsvConnector so a created IFC2X3 record matches by its IFC2X3 Name (#14984)', async () => {
    const ifc2x3Store = {
      ...fixtureDataStore([
        { expressId: 42, type: 'IfcWall', name: 'Legacy Wall', globalId: GUID_LEGACY },
      ]),
      schemaVersion: 'IFC2X3' as const,
    };
    useViewerStore.setState({
      ...originalState,
      models: new Map(),
      activeModelId: null,
      ifcDataStore: ifc2x3Store,
      geometryResult: emptyGeometryResult(),
      mutationViews: new Map(),
      collabRole: null,
      editEnabled: true,
    });

    let latestConnector: CsvConnector | null = null;
    const readConnector = (): CsvConnector | null => latestConnector;
    function Probe() {
      const fileReadGeneration = useRef(0);
      const { csvConnector } = useDataConnectorModel({ open: true, draftGeneration: 0, fileReadGeneration });
      latestConnector = csvConnector;
      return null;
    }

    render(<Probe />);
    await advance(0);

    const view = useViewerStore.getState().mutationViews.get('__legacy__');
    assert.ok(view, 'legacy mutation view initialized');
    const connector = readConnector();
    assert.ok(connector, 'CsvConnector constructed for IFC2X3 model');
    const created = view.createEntity('IfcApproval', [null, '#8', null, null, null, 'Permit', 'A1']).expressId;

    const matches = connector.match(
      [{ Name: 'Permit' }, { Name: '#8' }],
      { matchStrategy: { type: 'name', column: 'Name' }, propertyMappings: [] },
    );
    assert.deepEqual(matches[0].matchedEntityIds, [created]);
    assert.deepEqual(matches[1].matchedEntityIds, []);
  });
});
