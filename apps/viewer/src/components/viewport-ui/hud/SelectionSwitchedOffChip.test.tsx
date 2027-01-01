/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { ViewportHud } from './ViewportHud';
import { SelectionSwitchedOffChip } from './SelectionSwitchedOffChip';

const initial = useViewerStore.getState();
const WALL = 1, ROOM = 2, OTHER_ROOM = 3, VOID = 4;
const select = (...ids: number[]) => act(() => useViewerStore.setState({ selectedEntities: ids.map((expressId) => ({ modelId: 'b', expressId })) }));

beforeEach(() => act(() => {
  const entities = [{ expressId: WALL, type: 'IfcWall' }, { expressId: ROOM, type: 'IfcSpace' },
    { expressId: OTHER_ROOM, type: 'IfcSpace' }, { expressId: VOID, type: 'IfcOpeningElement' }];
  useViewerStore.setState(fixtureModels(fixtureModel('a'), fixtureModel('b', { idOffset: 1000, entities })));
  useViewerStore.getState().resetTypeVisibility();
}));
afterEach(() => { cleanup(); act(() => useViewerStore.setState(initial, true)); });

it('#307 says which class is switched off when nothing selected can show, and switches it on', () => {
  const container = render(<><ViewportHud /><SelectionSwitchedOffChip /></>);
  assert.equal(container.querySelector('output'), null, 'silent without a selection');

  select(ROOM, OTHER_ROOM);
  assert.match(container.textContent ?? '', /Switched off: Spaces/);
  select(ROOM, WALL);
  assert.equal(container.querySelector('output'), null, 'the wall marks something in the model');

  select(ROOM, VOID);
  assert.match(container.textContent ?? '', /Switched off: Spaces, Openings/);
  click(container.querySelector('output button')!);
  const { spaces, openings, virtualElements } = useViewerStore.getState().typeVisibility;
  assert.deepEqual({ spaces, openings, virtualElements }, { spaces: true, openings: true, virtualElements: false });
  assert.equal(container.querySelector('output'), null);
});
