/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The arrow beside the element name brings back what a click inside the Properties panel replaced (#14722). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { deferSelectionFrameWhileHeld } from '@/components/viewer/heldSelection';
import { PropertiesPanel } from '@/components/viewer/PropertiesPanel';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { useViewerStore } from '@/store';
import { entityRefToString } from '@/store/entity-ref';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { CameraViewpoint, EntityRef } from '@/store/types';
import { act } from 'react';
import { cleanup, click, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('walls.ifc','2020-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall A',$,$,$,$,$,.NOTDEFINED.);
#2=IFCWALL('0000000000000000000002',$,'Wall B',$,$,$,$,$,.NOTDEFINED.);
#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'Ground floor',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000004',$,$,$,(#1,#2),#3);
#5=IFCMATERIAL('Concrete',$,$);
#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1),#5);
#7=IFCELEMENTASSEMBLY('0000000000000000000007',$,'Frame',$,$,$,$,$,$,.NOTDEFINED.);
#8=IFCRELAGGREGATES('0000000000000000000008',$,$,$,#7,(#2));
#9=IFCPROJECT('0000000000000000000009',$,'Project',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
const WALL_A = 1, WALL_B = 2, STOREY = 3, MATERIAL = 5, ASSEMBLY = 7;
const north = (expressId: number): EntityRef => ({ modelId: 'north', expressId });
const south = (expressId: number): EntityRef => ({ modelId: 'south', expressId });

const initial = useViewerStore.getState();
let panel: HTMLElement;

const state = () => useViewerStore.getState();
const globalId = (ref: EntityRef) => toGlobalIdFromModels(state().models, ref.modelId, ref.expressId);
const arrow = () => panel.querySelector<HTMLButtonElement>('button[aria-label="Back to the previous selection"]');
const title = () => panel.querySelector('h2')?.textContent;

/** What a pick in the 3D view or a list leaves in the store. */
async function select(...refs: EntityRef[]) {
  act(() => {
    state().clearEntitySelection();
    state().setSelectedEntityIds(refs.map(globalId));
    if (refs.length > 1) state().addEntitiesToSelection(refs);
    else state().setSelectedEntity(refs[0]);
  });
  await settle();
}

async function press(button: Element | null | undefined) {
  assert.ok(button, 'the button is there');
  click(button);
  await settle();
}

const row = (text: string) => [...panel.querySelectorAll('button')].find((button) => button.textContent?.includes(text));

/** Follow the relationship row of `target`, opening the section if it is closed. */
async function follow(target: number) {
  if (!row(`#${target}`)) await press(row('Relationships'));
  await press(row(`#${target}`));
}

const pickFromList = (name: string) => press(panel.querySelector(`button[aria-label*="${name}"]`));

beforeEach(async () => {
  const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer);
  useViewerStore.setState(fixtureModels(
    { ...fixtureModel('north'), ifcDataStore: await parse(), idOffset: 0, maxExpressId: 100 },
    { ...fixtureModel('south'), ifcDataStore: await parse(), idOffset: 1000, maxExpressId: 100 },
  ));
  panel = render(<PropertiesPanel />);
});
afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
});

test('after following a relationship, the arrow returns to the element it started from', async () => {
  await select(south(WALL_A));
  assert.equal(arrow(), null, 'nothing to return to yet');
  await follow(STOREY);
  assert.equal(title(), 'Ground floor');
  await press(arrow());
  assert.equal(title(), 'Wall A');
  assert.deepEqual(state().selectedEntity, south(WALL_A));
  assert.deepEqual([...state().selectedEntityIds], [globalId(south(WALL_A))]);
  assert.equal(arrow(), null);
});

test('after picking one element of a multi-selection, the arrow brings the whole selection back', async () => {
  const refs = [north(WALL_A), south(WALL_B)];
  await select(...refs);
  await pickFromList('Wall A');
  assert.equal(title(), 'Wall A');
  await press(arrow());
  assert.match(title() ?? '', /^2 /);
  assert.deepEqual([...state().selectedEntitiesSet], refs.map(entityRefToString));
  assert.deepEqual(new Set(state().selectedEntityIds), new Set(refs.map(globalId)));
});

test('several steps are undone one at a time, through a material and an assembly', async () => {
  await select(north(WALL_B), north(WALL_A));
  await pickFromList('Wall A');
  await follow(MATERIAL);
  assert.equal(title(), 'Concrete');
  await press(arrow());
  assert.equal(title(), 'Wall A');
  await follow(STOREY);
  await follow(WALL_B);
  await press(row('Frame'));
  assert.deepEqual(state().selectedEntity, north(ASSEMBLY));
  for (const expected of ['Wall B', 'Ground floor', 'Wall A', '2 elements']) {
    await press(arrow());
    assert.equal(title()?.toLowerCase(), expected.toLowerCase());
  }
});

test('selecting something elsewhere retires the history, even when it is the same element', async () => {
  await select(north(WALL_A));
  await follow(STOREY);
  assert.ok(arrow());
  await select(north(STOREY));
  assert.equal(arrow(), null);
  await follow(WALL_B);
  await press(arrow());
  assert.equal(title(), 'Ground floor');
  assert.equal(arrow(), null, 'the retired steps do not come back');
});

test('each step back restores the view it was left from', async () => {
  const view = (x: number): CameraViewpoint => ({
    position: { x, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, fov: 45, projectionMode: 'perspective',
  });
  const cameraMoves = () => act(() => new Promise<void>((done) => { setTimeout(done, 80); }));
  await cameraMoves(); // Let a camera move left over from the previous test run out first.
  let current = view(1), tweening = false, framed = 0;
  useViewerStore.setState({ cameraCallbacks: {
    getViewpoint: () => current,
    applyViewpoint: (viewpoint) => { current = viewpoint; },
    isCameraTweening: () => tweening,
    frameSelection: () => { framed++; },
  } });
  await select(north(WALL_A));
  await follow(STOREY);
  current = view(2);
  await follow(WALL_B);
  current = view(3);
  tweening = true;
  await press(row('Frame'));
  tweening = false;
  await cameraMoves();
  assert.equal(framed, 3, 'following still frames the target');

  await press(arrow());
  await cameraMoves();
  assert.equal(framed, 4, 'left while the camera was moving: the element is framed');
  for (const expected of [view(2), view(1)]) {
    await press(arrow());
    await cameraMoves();
    assert.deepEqual(current, expected);
  }
  assert.equal(framed, 4);
});

test('a selection made right after going back keeps its own view', async () => {
  await act(() => new Promise<void>((done) => { setTimeout(done, 80); }));
  let restored = 0;
  useViewerStore.setState({ cameraCallbacks: {
    getViewpoint: () => ({
      position: { x: 1, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, fov: 45, projectionMode: 'perspective',
    }),
    applyViewpoint: () => { restored++; },
    frameSelection: () => {},
  } });
  await select(north(WALL_A));
  await follow(STOREY);
  const back = arrow();
  assert.ok(back);
  act(() => {
    back.click();
    state().setSelectedEntityIds([globalId(north(WALL_B))]);
    state().setSelectedEntity(north(WALL_B));
  });
  await act(() => new Promise<void>((done) => { setTimeout(done, 80); }));
  assert.equal(title(), 'Wall B');
  assert.equal(restored, 0);
});

// The first Back comes after the step's frame was queued, the second before its 50 ms timer has run.
for (const [when, wait] of [['after', 80], ['before', 0]] as const) {
  test(`#16015 going back ${when} the followed element's frame is queued keeps the restored view when the geometry arrives`, async () => {
    const pause = (ms: number) => act(() => new Promise<void>((done) => { setTimeout(done, ms); }));
    await pause(80); // Let a camera move left over from the previous test run out first.
    const hold = (held: boolean) => act(() => state().updateModel('north', { geometryRestorePending: held }));
    const moves: string[] = [];
    useViewerStore.setState({ cameraCallbacks: {
      getViewpoint: () => ({
        position: { x: 1, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, fov: 45, projectionMode: 'perspective',
      }),
      applyViewpoint: () => { moves.push('restore'); },
      frameSelection: (duration) => { if (!deferSelectionFrameWhileHeld(duration)) moves.push('frame'); },
    } });
    await select(north(WALL_A));
    if (!row(`#${STOREY}`)) await press(row('Relationships'));
    hold(true);
    const target = row(`#${STOREY}`);
    assert.ok(target);
    click(target);
    if (wait > 0) await pause(wait);
    const back = arrow();
    assert.ok(back);
    click(back);
    await pause(80);
    assert.equal(title(), 'Wall A');
    assert.deepEqual(moves, ['restore']);
    hold(false);
    assert.deepEqual(moves, ['restore'], 'the end of the hold must not move the camera again');
  });
}

test('a deleted element is skipped', async () => {
  await select(north(WALL_A));
  await follow(STOREY);
  await follow(WALL_B);
  const view = getOrCreateMutationView(useViewerStore, 'north');
  assert.ok(view);
  view.deleteEntity(STOREY);
  act(() => useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1 })));
  await settle();
  await press(arrow());
  assert.equal(title(), 'Wall A');
});

test('elements of a removed model are left out of what comes back', async () => {
  await select(south(WALL_A), north(WALL_A), north(WALL_B));
  await pickFromList('Wall B');
  act(() => state().removeModel('south'));
  await settle();
  await press(arrow());
  assert.deepEqual([...state().selectedEntitiesSet], [north(WALL_A), north(WALL_B)].map(entityRefToString));
  assert.deepEqual(new Set(state().selectedEntityIds), new Set([WALL_A, WALL_B]));
});

test('there is no arrow when every other element is gone', async () => {
  await select(south(WALL_A), north(WALL_B));
  await pickFromList('Wall B');
  assert.ok(arrow());
  act(() => state().removeModel('south'));
  await settle();
  assert.equal(title(), 'Wall B');
  assert.equal(arrow(), null);
});
