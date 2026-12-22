/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StringTable, EntityTableBuilder, IfcTypeEnum } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { DiscoveredColumns, ListDataProvider, ListDefinition } from '@ifc-lite/lists';
import { render, cleanup, click, type } from '@/test/render.js';
import { ListBuilder } from './ListBuilder.js';

function buildStore(): IfcDataStore {
  const strings = new StringTable();
  const builder = new EntityTableBuilder(3, strings);
  builder.add(1, 'IFCWALL', '1abcdefghijklmnopqrstu', 'Wall A', '', '', true, false);
  builder.add(2, 'IFCWALL', '2abcdefghijklmnopqrstu', 'Wall B', '', '', true, false);
  builder.add(3, 'IFCSLAB', '3abcdefghijklmnopqrstu', 'Slab A', '', '', true, false);
  return {
    fileSize: 0,
    schemaVersion: 'IFC4',
    entityCount: 3,
    parseTime: 0,
    source: new Uint8Array(0),
    entityIndex: { byId: new Map(), byType: new Map([['IFCWALL', [1, 2]], ['IFCSLAB', [3]]]) },
    strings,
    entities: builder.build(),
    properties: undefined,
    quantities: undefined,
    relationships: undefined,
    spatialHierarchy: undefined,
  } as unknown as IfcDataStore;
}

function makeProvider(discovered: DiscoveredColumns): ListDataProvider {
  return {
    getEntitiesByType: () => [],
    getEntityName: () => '',
    getEntityGlobalId: () => '',
    getEntityDescription: () => '',
    getEntityObjectType: () => '',
    getEntityTag: () => '',
    getEntityTypeName: () => '',
    getPropertySets: () => [],
    getQuantitySets: () => [],
    discoverAllColumns: () => discovered,
  };
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const btn = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
  assert.ok(btn, `Expected button containing "${text}"`);
  return btn;
}

function buttonByAria(root: ParentNode, label: string, index = 0): HTMLButtonElement {
  const matches = Array.from(root.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`));
  assert.ok(matches[index], `Expected button aria-label="${label}" at index ${index}`);
  return matches[index];
}

function inputByAria(root: ParentNode, label: string): HTMLInputElement {
  const input = root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  assert.ok(input, `Expected input aria-label="${label}"`);
  return input;
}

afterEach(cleanup);

describe('ListBuilder decomposed sections', () => {
  it('toggles entity-type scope chips and saves selected entity types', async () => {
    const store = buildStore();
    const provider = makeProvider({ attributes: [], properties: new Map(), quantities: new Map() });
    let saved: ListDefinition | null = null;

    const container = render(
      <ListBuilder
        providers={[provider]}
        stores={[store]}
        initial={null}
        onSave={(def) => { saved = def; }}
        onCancel={() => {}}
        onExecute={() => {}}
      />,
    );

    const wallChip = buttonByText(container, 'Wall');
    assert.equal(wallChip.getAttribute('aria-pressed'), 'false');
    await click(wallChip);
    assert.equal(wallChip.getAttribute('aria-pressed'), 'true');
    assert.ok(container.textContent?.includes('2 elements'));

    // Pick a common column so Save is enabled
    await click(buttonByText(container, 'Name'));
    await click(buttonByText(container, 'Save'));

    assert.ok(saved);
    const def = saved as ListDefinition;
    assert.deepEqual(def.entityTypes, [IfcTypeEnum.IfcWall]);
    assert.equal(def.columns.length, 1);
  });

  it('merges complete column discovery, adds discovered + custom regex columns, reorders and edits in place', async () => {
    const store = buildStore();
    const providerA = makeProvider({
      attributes: [],
      properties: new Map([['Pset_WallCommon', ['FireRating']]]),
      quantities: new Map(),
    });
    const providerB = makeProvider({
      attributes: [],
      properties: new Map([['Pset_WallCommon', ['IsExternal']]]),
      quantities: new Map([['Qto_WallBaseQuantities', ['NetVolume']]]),
    });
    let saved: ListDefinition | null = null;

    const container = render(
      <ListBuilder
        providers={[providerA, providerB]}
        stores={[store]}
        initial={null}
        onSave={(def) => { saved = def; }}
        onCancel={() => {}}
        onExecute={() => {}}
      />,
    );

    // Expand merged Pset_WallCommon group and add FireRating
    await click(buttonByText(container, 'Pset_WallCommon'));
    assert.ok(container.textContent?.includes('IsExternal'));
    await click(buttonByText(container, 'FireRating'));

    // Open Custom column editor and add a /regex/ property column
    await click(buttonByText(container, 'Custom column'));
    await type(inputByAria(container, 'Property set'), '/Pset_.*Common/');
    await type(inputByAria(container, 'Property name'), 'ThermalTransmittance');
    assert.ok(container.textContent?.includes('regex'));
    await click(buttonByAria(container, 'Add custom column'));

    // Reorder: move first column (FireRating) down so ThermalTransmittance is first
    await click(buttonByAria(container, 'Move down', 0));

    // Edit second column (FireRating) in place -> AcousticRating
    await click(buttonByAria(container, 'Edit column', 1));
    const propInputs = Array.from(container.querySelectorAll<HTMLInputElement>('input[aria-label="Property name"]'));
    await type(propInputs[0], 'AcousticRating');
    await click(buttonByAria(container, 'Save column'));

    await click(buttonByText(container, 'Save'));
    assert.ok(saved);
    const def = saved as ListDefinition;
    assert.equal(def.columns.length, 2);
    assert.equal(def.columns[0].psetName, '/Pset_.*Common/');
    assert.equal(def.columns[0].propertyName, 'ThermalTransmittance');
    assert.equal(def.columns[1].id, 'prop-pset_wallcommon-firerating');
    assert.equal(def.columns[1].propertyName, 'AcousticRating');
  });

  it('renders frozen snapshot scope message when initial expressIdsByModel is populated', () => {
    const store = buildStore();
    const provider = makeProvider({ attributes: [], properties: new Map(), quantities: new Map() });
    const initial: ListDefinition = {
      id: 'snap-1',
      name: 'Snapshot',
      createdAt: 1,
      updatedAt: 1,
      entityTypes: [],
      groups: [],
      expressIdsByModel: { m1: [1, 2] },
      columns: [{ id: 'col-name', source: 'attribute', propertyName: 'Name', label: 'Name' }],
    };

    const container = render(
      <ListBuilder
        providers={[provider]}
        stores={[store]}
        initial={initial}
        onSave={() => {}}
        onCancel={() => {}}
        onExecute={() => {}}
      />,
    );

    assert.ok(container.textContent?.includes('Filter snapshot'));
    assert.ok(container.textContent?.includes('2 elements · snapshot'));
  });
});
