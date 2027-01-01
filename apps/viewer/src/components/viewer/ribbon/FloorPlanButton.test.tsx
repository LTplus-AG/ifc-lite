/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render, settle } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { FloorPlanButton } from './FloorPlanButton';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); act(() => useViewerStore.setState(initial, true)); });

/** A legacy store with these storeys, and a model 10 m high. */
function load(storeys: [id: number, elevation: number][]): void {
  const ifcDataStore = {
    entityIndex: { byType: new Map() },
    entities: { getName: (id: number) => `Level ${id}` },
    spatialHierarchy: {
      storeyElevations: new Map(storeys), byStorey: new Map(storeys.map(([id]) => [id, []])),
      elementToStorey: new Map(), project: { children: [] },
    },
  };
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } };
  const geometryResult = {
    meshes: [],
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
  };
  act(() => useViewerStore.setState({ ifcDataStore, geometryResult } as never));
}
const button = (root: ParentNode) => root.querySelector<HTMLButtonElement>('[data-ribbon-content-id="panel:floor-plan"]')!;
const cut = () => useViewerStore.getState().sectionPlane;

it('asks for the storey and cuts that one 1.2 m above its floor', async () => {
  load([[1, 0], [2, 3]]);
  const root = render(<FloorPlanButton />);
  act(() => { button(root).dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 })); });
  await settle();
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  assert.deepEqual(items.map((item) => item.querySelector('span span')?.textContent), ['Level 2', 'Level 1'], 'top storey first, as in the tree');
  click(items[1]);
  await settle();
  assert.deepEqual([cut().axis, cut().enabled, Math.round(cut().position * 10) / 10], ['down', true, 12]);
});

it('opens right away when there is only one storey', () => {
  load([[1, 0]]);
  const root = render(<FloorPlanButton />);
  click(button(root));
  assert.equal(document.querySelector('[role="menu"]'), null);
  assert.deepEqual([cut().axis, cut().enabled], ['down', true]);
});

it('says why it is unavailable in a model without storeys', () => {
  load([]);
  const root = render(<FloorPlanButton />);
  assert.equal(button(root).getAttribute('aria-disabled'), 'true');
  assert.match(root.textContent ?? '', /no storey/);
});
