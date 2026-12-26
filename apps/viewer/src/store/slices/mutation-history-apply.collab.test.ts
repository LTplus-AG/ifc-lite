/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo publish to the collab room what the forward edit published (#10695). Without this, a peer keeps
 * the value the local user just undid.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';
import { useViewerStore } from '@/store';
import { WALL_ID, model, parseHelloWall, parseStep, seed } from '@/test/agent-tools-fixture';
import { createMutateAdapter } from '@/sdk/adapters/mutate-adapter';

const initial = useViewerStore.getState();
/** A fresh session handle: undo replays inside its transaction. */
const session = () => ({ roomId: 'room-a', transact: (run: () => void) => run() }) as never;
let mirrored: unknown[][];
beforeEach(async () => {
  seed([model('hello', await parseHelloWall())]);
  mirrored = [];
  useViewerStore.setState({
    // 'hello' is the room's model, so its edits are mirrored; the mirrors are spies.
    collabRoomId: 'room-a', collabSession: session(), collabRoomModels: new Map([['hello', { slotId: 'm0', pathPrefix: '/m0' }]]),
    mirrorPropertyEdit: (...args) => { mirrored.push(['edit', ...args]); },
    mirrorPropertyDelete: (...args) => { mirrored.push(['delete', ...args]); },
    mirrorPropertySet: (...args) => { mirrored.push(['set', ...args]); },
    mirrorAttributeEdit: (...args) => { mirrored.push(['attribute', ...args]); },
    mirrorPlacementEdit: (...args) => { mirrored.push(['placement', ...args]); },
  });
});
afterEach(() => useViewerStore.setState(initial));
const state = () => useViewerStore.getState();
/** The mirror calls an action made, cleared for the next step. */
const take = () => mirrored.splice(0);

describe('undo and redo publish what the forward edit published (#10695)', () => {
  it('restoring a class choice adds no attribute edit to Undo or the room (#15380)', () => {
    const writer = new MutablePropertyView(null, 'hello');
    const choice = writer.setEntityType(WALL_ID, 'IfcSlab', 'BASESLAB', 'IfcWall');
    const options = { sourceContentHash: 'a'.repeat(64) };
    const history = { undo: [choice.id], redo: [], groups: [], parked: [] };
    const saved = snapshotOverlay(writer, { ...options, history });
    const view = state().getMutationView('hello')!;
    const opened = restoreOverlay(view, saved, options);
    assert.deepEqual(opened.history, history);
    const journal = view.getMutations();
    assert.deepEqual(journal.map(row => row.id), [choice.id]);
    useViewerStore.setState({ undoStacks: new Map([['hello', journal]]) });
    const choices = () => view.getAttributeMutationsForEntity(WALL_ID).filter(row => row.name === 'PredefinedType');
    assert.deepEqual(choices(), [{ name: 'PredefinedType', value: 'BASESLAB' }]);
    state().undo('hello');
    assert.equal(view.getEntityTypeMutation(WALL_ID), null);
    assert.deepEqual(choices(), []);
    assert.equal(state().undoStacks.get('hello')?.length ?? 0, 0);
    state().redo('hello');
    assert.deepEqual(choices(), [{ name: 'PredefinedType', value: 'BASESLAB' }]);
    assert.deepEqual(take(), []);
    // A real edit in this session must still reach the same room.
    state().setAttribute('hello', WALL_ID, 'Name', 'Renamed', 'Before');
    assert.deepEqual(take(), [['attribute', 'hello', WALL_ID, 'Name', 'Renamed']]);
    state().undo('hello');
    assert.deepEqual(take(), [['attribute', 'hello', WALL_ID, 'Name', 'Before']]);
  });

  it('a property update: undo restores the old value, redo the new one', () => {
    state().setProperty('hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI30', PropertyValueType.String);
    state().setProperty('hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI60', PropertyValueType.String);
    take();
    state().undo('hello');
    assert.deepEqual(take(), [['edit', 'hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI30', PropertyValueType.String, undefined]]);
    state().redo('hello');
    assert.deepEqual(take(), [['edit', 'hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI60', PropertyValueType.String, undefined]]);
  });

  it('a created property is removed on undo, and a deleted one returns with its own type', () => {
    state().setProperty('hello', WALL_ID, 'Pset_Custom', 'IsLoadBearing', true, PropertyValueType.Boolean);
    take();
    state().undo('hello');
    assert.deepEqual(take(), [['delete', 'hello', WALL_ID, 'Pset_Custom', 'IsLoadBearing']]);
    state().redo('hello');
    take();
    state().deleteProperty('hello', WALL_ID, 'Pset_Custom', 'IsLoadBearing');
    take();
    state().undo('hello');
    assert.deepEqual(take(), [['edit', 'hello', WALL_ID, 'Pset_Custom', 'IsLoadBearing', true, PropertyValueType.Boolean, undefined]]);
    state().redo('hello');
    assert.deepEqual(take(), [['delete', 'hello', WALL_ID, 'Pset_Custom', 'IsLoadBearing']]);
  });

  it('an attribute edit: undo restores the recorded prior value, redo the new one', () => {
    state().setAttribute('hello', WALL_ID, 'Name', 'Renamed', 'Before');
    take();
    state().undo('hello');
    assert.deepEqual(take(), [['attribute', 'hello', WALL_ID, 'Name', 'Before']]);
    state().redo('hello');
    assert.deepEqual(take(), [['attribute', 'hello', WALL_ID, 'Name', 'Renamed']]);
    // With no recorded prior value the original is not known here: the undo stays local and says so.
    useViewerStore.setState({ collabGeometryNotice: null });
    state().setAttribute('hello', WALL_ID, 'Description', 'Typed');
    take();
    state().undo('hello');
    assert.deepEqual(take(), []);
    assert.match(state().collabGeometryNotice ?? '', /undo was applied locally, but could not be shared/);
  });

  it('an edit the room never received is not published on undo', () => {
    // Written straight to the view, as a draft-editor command does: nothing was mirrored, so nothing is undone remotely.
    const view = state().getMutationView('hello')!;
    const mutation = view.setProperty(WALL_ID, 'Pset_Custom', 'Note', 'local', PropertyValueType.String);
    useViewerStore.setState({ undoStacks: new Map([['hello', [mutation]]]) });
    state().undo('hello');
    assert.deepEqual(take(), []);
  });

  it('after leaving the session, even to rejoin the same room, an earlier edit is undone locally only', () => {
    state().setProperty('hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI30', PropertyValueType.String);
    take();
    // A rejoin is a new session: peers may have changed the value meanwhile, without invalidating this history.
    useViewerStore.setState({ collabSession: session() });
    state().undo('hello');
    assert.deepEqual(take(), []);
  });

  it('a publication the room refuses does not stop the undo', () => {
    state().setProperty('hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI30', PropertyValueType.String);
    state().setProperty('hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI60', PropertyValueType.String);
    useViewerStore.setState({ mirrorPropertyEdit: () => { throw new Error('the room rejects this value'); }, collabGeometryNotice: null });
    state().undo('hello');
    assert.equal(state().undoStacks.get('hello')?.length, 1);
    assert.equal(state().redoStacks.get('hello')?.length, 1, 'the step moved to the redo stack');
    const restored = state().getMutationView('hello')!.getForEntity(WALL_ID).find(set => set.name === 'Pset_Custom')?.properties.find(p => p.name === 'FireRating');
    assert.equal(restored?.value, 'REI30', 'the local undo applied');
    assert.match(state().collabGeometryNotice ?? '', /undo was applied locally, but could not be shared/);
  });

  it('an edit made outside a room is not published when undone later in one', () => {
    const live = state().collabSession;
    useViewerStore.setState({ collabRoomId: null, collabSession: null });
    state().setProperty('hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI30', PropertyValueType.String);
    take();
    useViewerStore.setState({ collabRoomId: 'room-a', collabSession: live });
    state().undo('hello');
    assert.deepEqual(take(), []);
  });

  it('a participant who can no longer edit undoes locally only', () => {
    state().setProperty('hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI30', PropertyValueType.String);
    take();
    useViewerStore.setState({ canCollabEdit: () => false });
    state().undo('hello');
    assert.deepEqual(take(), []);
  });
});

describe('undo and redo the room did not get, or got differently (#10810)', () => {
  const view = () => state().getMutationView('hello')!;

  it('an edit to an unset attribute: undo publishes it unset, and drops the local overlay', () => {
    state().setAttribute('hello', WALL_ID, 'Description', 'Typed', null);
    take();
    state().undo('hello');
    assert.deepEqual(take(), [['attribute', 'hello', WALL_ID, 'Description', '$']]);
    assert.deepEqual(view().getAttributeMutationsForEntity(WALL_ID), []);
  });

  it('an SDK attribute edit: undo publishes the value it replaced', () => {
    useViewerStore.setState({ editEnabled: true });
    createMutateAdapter(useViewerStore).setAttribute({ modelId: 'hello', expressId: WALL_ID }, 'Name', 'Renamed');
    take();
    state().undo('hello');
    assert.deepEqual(take(), [['attribute', 'hello', WALL_ID, 'Name', 'Wall']]);
  });

  it('an SDK attribute edit in the legacy store: undo restores the session edit it replaced', async () => {
    // The legacy store has its data store and view but no `models` entry.
    useViewerStore.setState({ editEnabled: true, models: new Map(), ifcDataStore: await parseHelloWall(), mutationViews: new Map(), undoStacks: new Map() });
    const sdk = createMutateAdapter(useViewerStore), wall = { modelId: 'legacy', expressId: WALL_ID };
    sdk.setAttribute(wall, 'Name', 'First');
    sdk.setAttribute(wall, 'Name', 'Second');
    state().undo('__legacy__');
    assert.deepEqual(state().mutationViews.get('__legacy__')?.getAttributeMutationsForEntity(WALL_ID), [{ name: 'Name', value: 'First' }]);
    // The first edit's prior is the source Name, as for a federated model.
    assert.equal(state().undoStacks.get('__legacy__')?.at(-1)?.oldValue, 'Wall');
  });

  it('an SDK edit of a Description the source writes as \'\' or $: undo publishes it as written', async () => {
    const step = (description: string) => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('d','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'P',$,$,$,$,$,$);
#2=IFCWALL('0Wall00000000000000001',$,'W',${description},$,$,$,$,$);
ENDSEC;END-ISO-10303-21;
`;
    const published: unknown[] = [];
    for (const description of ["''", '$']) {
      seed([model('d', await parseStep(new TextEncoder().encode(step(description))))]);
      useViewerStore.setState({ editEnabled: true, collabRoomId: 'room-a', collabSession: session(), collabRoomModels: new Map([['d', { slotId: 'm0', pathPrefix: '/m0' }]]),
        mirrorAttributeEdit: (...args) => { mirrored.push(['attribute', ...args]); } });
      createMutateAdapter(useViewerStore).setAttribute({ modelId: 'd', expressId: 2 }, 'Description', 'Typed');
      take();
      state().undo('d');
      published.push(take().map(call => call[4]));
    }
    assert.deepEqual(published, [[''], ['$']]);
  });

  it('a move: undo moves the room copy back, redo forward again', () => {
    const moved = state().translateEntity('hello', WALL_ID, [1, 0, 0]);
    assert.ok(moved.ok, 'reason' in moved ? moved.reason : '');
    assert.deepEqual(take().filter(call => call[0] === 'placement'), [['placement', 'hello', WALL_ID, [1, 0, 0]]]);
    state().undo('hello');
    assert.deepEqual(take(), [['placement', 'hello', WALL_ID, [-1, -0, -0]]]);
    state().redo('hello');
    assert.deepEqual(take(), [['placement', 'hello', WALL_ID, [1, 0, 0]]]);
  });

  it('undoing a property delete restores its type locally too, not text', () => {
    state().deleteProperty('hello', WALL_ID, 'Pset_WallCommon', 'IsExternal');
    take();
    state().undo('hello');
    assert.deepEqual(take(), [['edit', 'hello', WALL_ID, 'Pset_WallCommon', 'IsExternal', true, PropertyValueType.Boolean, 'IFCBOOLEAN']]);
    const row = view().getForEntity(WALL_ID).find(set => set.name === 'Pset_WallCommon')?.properties.find(p => p.name === 'IsExternal');
    assert.equal(row?.type, PropertyValueType.Boolean);
  });

  it('undoing a property delete restores its unit too', () => {
    view().setProperty(WALL_ID, 'Pset_Test', 'Width', 200, PropertyValueType.Real, 'mm', true, 'IFCLENGTHMEASURE');
    state().deleteProperty('hello', WALL_ID, 'Pset_Test', 'Width');
    state().undo('hello');
    const row = view().getForEntity(WALL_ID).find(set => set.name === 'Pset_Test')?.properties.find(p => p.name === 'Width');
    assert.deepEqual([row?.value, row?.unit], [200, 'mm']);
  });

  it('redoing an edit that cleared an attribute clears it again, never the text \'null\'', () => {
    state().setAttribute('hello', WALL_ID, 'Description', null as unknown as string, 'Before');
    state().undo('hello');
    take();
    state().redo('hello');
    assert.deepEqual(take(), [['attribute', 'hello', WALL_ID, 'Description', '$']]);
    assert.deepEqual(view().getAttributeMutationsForEntity(WALL_ID), [{ name: 'Description', value: '$' }]);
  });
});

describe('a whole property set reaches the room (#14867)', () => {
  it('a deleted property set, its undo and its redo', () => {
    state().setProperty('hello', WALL_ID, 'Pset_Custom', 'FireRating', 'REI30', PropertyValueType.String);
    assert.equal(take().length, 1);
    assert.ok(state().deletePropertySet('hello', WALL_ID, 'Pset_Custom'));
    assert.ok(!state().getMutationView('hello')!.getForEntity(WALL_ID).some(set => set.name === 'Pset_Custom'));
    const sent = [['set', 'hello', WALL_ID, 'Pset_Custom']];
    assert.deepEqual(take(), sent);
    state().undo('hello');
    assert.deepEqual(take(), sent);
    state().redo('hello');
    assert.deepEqual(take(), sent);
  });

  it('a new property set, its undo and its redo', () => {
    assert.ok(state().createPropertySet('hello', WALL_ID, 'Pset_New', [{ name: 'A', value: 'b', type: PropertyValueType.String }]));
    const sent = [['set', 'hello', WALL_ID, 'Pset_New']];
    assert.deepEqual(take(), sent);
    state().undo('hello');
    assert.deepEqual(take(), sent);
    state().redo('hello');
    assert.deepEqual(take(), sent);
  });
});
