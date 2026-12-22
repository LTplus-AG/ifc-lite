/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14108: whatever row hid a grid, Show on any other row about it must bring
 * its lines back. The grid lines are drawn unless the axis or its grid is
 * hidden, so each step asks the overlay's own predicate.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, test } from 'node:test';
import { act } from 'react';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer/core';
import { makeHiddenOwnerPredicate } from '@/hooks/symbolic-owner-visibility.js';
import { setLocale } from '@/i18n';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { HierarchyPanel } from './HierarchyPanel.js';

for (const [name, value] of [['offsetHeight', 600], ['offsetWidth', 400], ['clientHeight', 600], ['clientWidth', 400]] as const) {
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
}

const FIXTURE = new URL('../../../../../rust/processing/tests/fixtures/issue_14108_indexed_grid.ifc', import.meta.url);
const AXES = [52, 55, 58, 62];
const originalState = useViewerStore.getState();

/** Alpha is the second model registered, so its global ids differ from its express ids. */
let offset = 0;

beforeEach(() => {
  setLocale('en');
  useViewerStore.setState(originalState, true);
  federationRegistry.clear();
  federationRegistry.registerModel('First', 1000);
  offset = federationRegistry.registerModel('Alpha', 99);
  assert.ok(offset > 0);
});
afterEach(() => { cleanup(); federationRegistry.clear(); useViewerStore.setState(originalState, true); });

async function mountGrid() {
  const bytes = await readFile(FIXTURE);
  const ifcDataStore = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
  // The slab's mesh: the class tree lists grids once a model's geometry has loaded.
  const slab: MeshData = {
    expressId: offset + 96, positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), color: [1, 1, 1, 1],
  };
  const geometryResult: GeometryResult = {
    meshes: [slab], totalTriangles: 0, totalVertices: 0,
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
      shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
      hasLargeCoordinates: false,
    },
  };
  const model = { ...fixtureModel('Alpha', { idOffset: offset }), ifcDataStore, geometryResult, maxExpressId: 99 };
  useViewerStore.setState({ ...originalState, ...fixtureModels(model), hierarchyMode: 'type' }, true);
  await settle();
  const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);
  const press = async (label: string) => {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    assert.ok(button, `${label} in ${[...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')).join(', ')}`);
    click(button);
    await settle();
  };
  /** Express ids of the axes whose lines the overlay draws. */
  const drawn = () => {
    const { hiddenEntities } = useViewerStore.getState();
    const hidden = makeHiddenOwnerPredicate(
      { store: ifcDataStore, modelId: 'Alpha', idOffset: offset, translation: [0, 0, 0] },
      { global: hiddenEntities, lens: new Set() },
    );
    return AXES.filter((id) => !hidden?.(id));
  };
  const mode = async (hierarchyMode: 'type' | 'spatial') => { act(() => useViewerStore.setState({ hierarchyMode })); await settle(); };
  /** Whether the row that offers `label` is styled as hidden. */
  const dimmed = (label: string) =>
    container.querySelector(`button[aria-label="${label}"]`)?.closest('[role="treeitem"]')?.classList.contains('grayscale');
  /** The names of the rows styled as not drawn in the viewport, hidden or outside the isolation. */
  const faded = () => [...container.querySelectorAll('[role="treeitem"].opacity-50')]
    .map((row) => row.querySelector('button[aria-label^="Hide "], button[aria-label^="Show "]')?.getAttribute('aria-label')?.slice(5));
  return { press, drawn, mode, dimmed, faded };
}

test('#14108 hide the grid row, then Show the class: the lines come back', async () => {
  const { press, drawn } = await mountGrid();
  await press('Expand IfcGrid');
  await press('Hide Grid');
  assert.deepEqual(drawn(), []);
  await press('Show IfcGrid');
  assert.deepEqual(drawn(), AXES);
  assert.equal(useViewerStore.getState().hiddenEntities.size, 0);
  await press('Hide IfcGrid');
  assert.deepEqual(drawn(), []);
  await press('Show Grid');
  assert.deepEqual(drawn(), AXES);
});

test('#14108 Show on one axis of a hidden grid brings back that axis alone', async () => {
  const { press, drawn } = await mountGrid();
  await press('Expand IfcGrid');
  await press('Expand Grid');
  await press('Hide IfcGrid');
  await press('Show B');
  assert.deepEqual(drawn(), [55]);
  await press('Show IfcGrid');
  assert.deepEqual(drawn(), AXES);
});

test('#14108 a grid hidden by its own id alone, as a storey hides it, is shown from the class row', async () => {
  const { press, drawn } = await mountGrid();
  act(() => useViewerStore.getState().hideEntities([offset + 80]));
  await settle();
  assert.deepEqual(drawn(), []);
  await press('Show IfcGrid');
  assert.deepEqual(drawn(), AXES);
});

test('#14108 a grid hidden in the class tree is shown from its spatial row', async () => {
  const { press, drawn, mode } = await mountGrid();
  await press('Hide IfcGrid');
  await mode('spatial');
  await press('Show Grid');
  assert.deepEqual(drawn(), AXES);
});

test('#14108 hide the grid in Spatial, then Show one axis in Class: its siblings stay hidden', async () => {
  const { press, drawn, mode } = await mountGrid();
  await mode('spatial');
  await press('Hide Grid');
  assert.deepEqual(drawn(), []);
  await mode('type');
  await press('Expand IfcGrid');
  await press('Expand Grid');
  await press('Show B');
  assert.deepEqual(drawn(), [55]);
  await press('Show 1');
  assert.deepEqual(drawn(), [55, 58]);
  await press('Show Grid');
  assert.deepEqual(drawn(), AXES);
  assert.equal(useViewerStore.getState().hiddenEntities.size, 0);
});

test('#14108 a grid hidden by its id alone: every row about it reads hidden, and Show on one axis keeps the others hidden', async () => {
  const { press, drawn, dimmed } = await mountGrid();
  await press('Expand IfcGrid');
  await press('Expand Grid');
  act(() => useViewerStore.getState().hideEntities([offset + 80]));
  await settle();
  for (const name of ['IfcGrid', 'Grid', 'A', 'B', '1', '2']) assert.equal(dimmed(`Show ${name}`), true, name);
  await press('Show B');
  assert.deepEqual(drawn(), [55]);
  assert.equal(dimmed('Show Grid'), false, 'a partly shown grid is not styled as hidden');
  assert.equal(dimmed('Show A'), true);
});

test('#14108 hide every axis in Class, then switch to Spatial: the grid row offers Show and restores them', async () => {
  const { press, drawn, mode, dimmed } = await mountGrid();
  await press('Expand IfcGrid');
  await press('Expand Grid');
  for (const axis of ['A', 'B', '1', '2']) await press(`Hide ${axis}`);
  assert.deepEqual(drawn(), []);
  await mode('spatial');
  assert.equal(dimmed('Show Grid'), true);
  await press('Show Grid');
  assert.deepEqual(drawn(), AXES);
  await press('Hide Grid');
  assert.deepEqual(drawn(), []);
});

test('#14108 isolating another element leaves the grid rows undimmed, since isolation leaves the lines drawn', async () => {
  const { press, mode, faded } = await mountGrid();
  await press('Expand IfcGrid');
  await press('Expand Grid');
  const isolate = async (id: number) => { act(() => useViewerStore.getState().isolateEntities([offset + id])); await settle(); };
  await isolate(96);
  assert.deepEqual(faded(), []);
  await isolate(80);
  assert.deepEqual(faded(), ['IfcSlab'], 'an element with a mesh still dims');
  await isolate(96);
  await press('Hide B');
  assert.deepEqual(faded(), ['B'], 'a hide still dims');
  await mode('spatial');
  assert.deepEqual(faded(), []);
});
