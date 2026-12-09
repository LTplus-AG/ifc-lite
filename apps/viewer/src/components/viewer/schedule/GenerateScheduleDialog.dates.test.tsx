/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import type { IfcDataStore } from '@ifc-lite/parser';
import { cleanup, render, type } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { GenerateScheduleDialog } from './GenerateScheduleDialog.js';

const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

function oneStoreyStore(): IfcDataStore {
  return {
    spatialHierarchy: {
      project: { expressId: 0, type: 0, name: 'Project', children: [], elements: [] },
      byStorey: new Map([[100, [1]]]),
      byBuilding: new Map([[99, [1]]]),
      bySite: new Map(),
      bySpace: new Map(),
      storeyElevations: new Map([[100, 0]]),
      storeyHeights: new Map(),
      elementToStorey: new Map(),
      getStoreyElements: () => [],
      getStoreyByElevation: () => null,
      getContainingSpace: () => null,
      getPath: () => [],
    },
    entities: {
      getName: (id: number) => (id === 100 ? 'Ground' : 'Wall A'),
      getGlobalId: (id: number) => (id === 100 ? 'storey-0000' : 'wall-A'),
    },
  } as unknown as IfcDataStore;
}

it('#13128 says dates past year 9999 cannot be scheduled instead of throwing', () => {
  useViewerStore.setState({ ifcDataStore: oneStoreyStore() });
  render(<GenerateScheduleDialog open onOpenChange={() => {}} />);
  type(document.body.querySelector<HTMLInputElement>('#gen-duration')!, '999999999');
  assert.match(document.body.textContent ?? '', /These dates can't be scheduled/);
  const generate = [...document.body.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Generate schedule')!;
  assert.equal(generate.disabled, true);
});
