/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { registerLocale, setLocale } from '@/i18n/registry';
import de from '@/i18n/locales/de';
import { HUNG_SLAB, MESH_WALL, MODEL_ID, ROTATED_BEAM, seedModelingSession } from '@/test/modeling-session-fixture';
import { cleanup, click, renderCommits, settle } from '@/test/render.js';
import { MultiSelectionInspector } from './MultiSelectionInspector';

// #15259: a pointer update must not send every selected element back through React.
const state = useViewerStore.getState;
const initial = state();
registerLocale('de', de);
beforeEach(async () => {
  await seedModelingSession();
  state().setSelectedEntityIds([MESH_WALL, ROTATED_BEAM]);
});
afterEach(() => {
  cleanup();
  setLocale('en');
  useViewerStore.setState(initial, true);
});

it('leaves the rows alone on hover, camera and visibility writes, but follows selection and language', () => {
  const { container, during } = renderCommits(<MultiSelectionInspector />, el => el.textContent);
  const rows = () => [...container.querySelectorAll('li button')].map(button => button.textContent);
  assert.deepEqual(rows(), ['mesh wall · IfcWall #130', 'rotated beam · IfcBeam #80']);
  assert.deepEqual(during(() => state().setHoverState({ entityId: HUNG_SLAB, screenX: 12, screenY: 4 })), []);
  assert.deepEqual(during(() => state().setCameraRotation({ azimuth: 1, elevation: 0.4 })), []);
  // Rows include hidden elements and have no visibility indicator.
  assert.deepEqual(during(() => state().hideEntities([MESH_WALL])), []);
  assert.deepEqual(during(() => state().isolateEntities([ROTATED_BEAM])), []);
  during(() => state().setSelectedEntityIds([HUNG_SLAB, MESH_WALL]));
  assert.deepEqual(rows(), ['hung slab · IfcSlab #100', 'mesh wall · IfcWall #130']);
  during(() => setLocale('de'));
  assert.equal(container.querySelector('h2')!.textContent, '2 ausgewählte Bauteile');
  click(container.querySelector('li button')!);
  assert.equal(state().selectedEntityId, HUNG_SLAB);
});

it('rechecks edit permission and resolves the same selection as a second model comes and goes', () => {
  const { container, during } = renderCommits(<MultiSelectionInspector />, el => el.textContent);
  const readOnly = () => container.querySelector('input')!.readOnly;
  assert.equal(readOnly(), false);
  during(() => useViewerStore.setState({ editEnabled: false }));
  assert.equal(readOnly(), true);
  during(() => useViewerStore.setState({ editEnabled: true }));
  assert.equal(readOnly(), false);
  const models = state().models;
  const other = { ...models.get(MODEL_ID)!, id: 'other', idOffset: 1_000_000 };
  const both = new Map(models).set(other.id, other);
  const second = toGlobalIdFromModels(both, other.id, ROTATED_BEAM);
  during(() => state().setSelectedEntityIds([MESH_WALL, second]));
  assert.equal(container.querySelectorAll('li button').length, 1);
  assert.equal(readOnly(), true);
  during(() => useViewerStore.setState({ models: both }));
  assert.equal(container.querySelectorAll('li button').length, 2);
  assert.equal(readOnly(), true, 'a mixed-model selection stays read-only');
  during(() => useViewerStore.setState({ models }));
  assert.equal(container.querySelectorAll('li button').length, 1);
});

it('publishes in-place edits and undo, and reads the current mutation view', async () => {
  let commits = 0;
  const { container, during } = renderCommits(<MultiSelectionInspector />, () => ++commits);
  const name = () => container.querySelector('li button')!.textContent;
  const edit = async (write: () => void) => {
    const before = commits;
    act(write);
    await settle();
    assert.ok(commits > before, 'the edit reached the panel');
  };
  await edit(() => { assert.ok(state().setAttribute(MODEL_ID, MESH_WALL, 'Name', 'East', 'mesh wall')); });
  assert.match(name(), /^East /);
  const mutationViews = state().mutationViews;
  during(() => useViewerStore.setState({ mutationViews: new Map() }));
  assert.match(name(), /^mesh wall /);
  during(() => useViewerStore.setState({ mutationViews }));
  assert.match(name(), /^East /);
  await edit(() => { state().undo(MODEL_ID); });
  assert.match(name(), /^mesh wall /);
  await edit(() => { assert.ok(state().setProperty(MODEL_ID, MESH_WALL, 'Pset_WallCommon', 'FireRating', 'EI60')); });
  await edit(() => { state().undo(MODEL_ID); });
  assert.match(name(), /^mesh wall /);
});
