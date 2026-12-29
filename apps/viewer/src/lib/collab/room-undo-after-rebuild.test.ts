/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14874: quantities, renames, sets with units or lists, and moves can be undone after the model of a shared room was
 * built again. What someone else changed since stays, and a step that has no way back says so.
 *
 * Real parts throughout: the viewer store joins, edits and rebuilds through its own actions, on a real room document.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { replayWorkspaceHistory } from '@/lib/model-placement/history.js';
import { useViewerStore } from '@/store';
import { modelEditTarget, recordModellingCommit, recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath } from './entity-paths.js';

const WALL = '0wall00000000000000000', OTHER = '1wall00000000000000000', MINE = '2wall00000000000000000', NEST = '0relnew000000000000000';
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  "#30=IFCBUILDINGSTOREY('0storey000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$,$);`, `#51=IFCWALL('${OTHER}',$,'Other wall',$,$,$,$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51),#30);",
  "#60=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#61=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Own',$,(#60));",
  "#62=IFCRELDEFINESBYPROPERTIES('0relps0000000000000000',$,$,$,(#50,#51),#61);",
]);
const state = () => useViewerStore.getState();

async function join() {
  const { doc, modelId } = await joinRoom(STEP);
  const dataStore = () => state().models.get(modelId)!.ifcDataStore!;
  const id = (guid: string) => entityForPath(dataStore(), roomPath(guid))!;
  assert.ok(id(WALL));
  /** Someone else makes `change`, which is here at once. Nothing is built again before this returns. */
  const peer = (change: (doc: RoomDoc) => void) => {
    const other: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(other, roomYjs.encodeStateAsUpdate(doc));
    change(other);
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(other));
  };
  return {
    doc, modelId, id,
    view: () => state().getMutationView(modelId)!,
    peer,
    /** Someone else adds an element and makes `change`, and this model is built again. */
    rebuild: async (change: (doc: RoomDoc) => void = () => {}) => {
      const before = dataStore();
      peer((other) => {
        collab.createEntity(other, roomPath(`new-${Math.random()}`), { ifcClass: 'IfcWall' });
        change(other);
      });
      for (const end = Date.now() + 30_000; dataStore() === before;) {
        assert.ok(Date.now() < end, 'the model was not built again');
        await new Promise((next) => setTimeout(next, 20));
      }
      modelEditTarget(state(), modelId);
    },
    undo: () => state().undo(modelId),
    redo: () => state().redo(modelId),
    canUndo: () => state().canUndo(modelId),
  };
}
type Room = Awaited<ReturnType<typeof join>>;

/** Everything the room has in the sets of an element: value, type and unit. An empty set is none. */
function held(room: Room, guid = WALL): Record<string, unknown> {
  const path = roomPath(guid), entity = collab.entityToJSON(collab.getEntity(room.doc, path)!), out: Record<string, unknown> = {};
  for (const [set, properties] of Object.entries(entity.psets)) {
    for (const [name, { type, value, unit }] of Object.entries(properties)) out[`${set}.${name}`] = { type: type.toUpperCase(), value, unit };
  }
  for (const [set, quantities] of Object.entries(entity.quantities)) {
    for (const [name, value] of Object.entries(quantities)) out[`${set}.${name}`] = { value, is: collab.declaredQuantity(room.doc, path, set, name, value) };
  }
  return out;
}

/** What this person sees of one value; undefined when it is not there. */
function seen(room: Room, set: string, name: string): unknown {
  const property = room.view().getPropertyValue(room.id(WALL), set, name);
  return property ?? room.view().getQuantitiesForEntity(room.id(WALL)).find((each) => each.name === set)
    ?.quantities.find((each) => each.name === name)?.value;
}

/** An edit as the modelling tools make it: it is sent, and it is one step. */
const edit = (room: Room, change: (view: MutablePropertyView, wall: number) => void, guid = WALL) =>
  recordModellingEdit(useViewerStore, room.modelId, (_methods, draft) => { change(draft.getMutationView(), room.id(guid)); });
const setStatus = (room: Room, guid: string, value: string) =>
  state().setProperty(room.modelId, room.id(guid), 'Pset_Own', 'Status', value, PropertyValueType.Label);
const status = (room: Room, guid: string) => collab.getPropertyValue(room.doc, roomPath(guid), 'Pset_Own', 'Status')?.value;

const giveArea = (value: number) => (doc: RoomDoc) =>
  collab.setQuantityValue(doc, roomPath(WALL), 'Qto', 'NetArea', value, { type: 'IfcQuantityArea' });
const give = (set: string, name: string, value: string | number, type = 'IfcLabel', unit?: string) => (doc: RoomDoc) =>
  collab.setPropertyValue(doc, roomPath(WALL), set, name, { type, value, ...(unit && { unit }) });

interface Case {
  kind: string;
  /** What the room has before the edit, beside the file. */
  given?: (doc: RoomDoc) => void;
  edit: (view: MutablePropertyView, wall: number) => void;
  /** One value with what this person sees of it before and after the edit, in a rebuilt model. */
  value: [set: string, name: string, before: unknown, after: unknown];
  /** Someone else changes what the edit wrote. */
  theirs: (doc: RoomDoc) => void;
}
const CASES: Case[] = [
  { kind: 'a changed quantity', given: giveArea(10), value: ['Qto', 'NetArea', 10, 12], theirs: giveArea(20),
    edit: (view, wall) => { view.setQuantity(wall, 'Qto', 'NetArea', 12, QuantityType.Area); } },
  { kind: 'a new quantity', value: ['Qto', 'NetArea', undefined, 12], theirs: giveArea(20),
    edit: (view, wall) => { view.setQuantity(wall, 'Qto', 'NetArea', 12, QuantityType.Area); } },
  { kind: 'a deleted quantity', given: giveArea(10), value: ['Qto', 'NetArea', 10, undefined], theirs: giveArea(20),
    edit: (view, wall) => { view.deleteQuantity(wall, 'Qto', 'NetArea'); } },
  { kind: 'a new quantity set', value: ['Qto', 'NetArea', undefined, 12], theirs: giveArea(20),
    edit: (view, wall) => { view.createQuantitySet(wall, 'Qto', [{ name: 'NetArea', value: 12, quantityType: QuantityType.Area }, { name: 'Count', value: 2, quantityType: QuantityType.Count }]); } },
  { kind: 'a renamed property', value: ['Pset_Own', 'State', undefined, 'New'], theirs: give('Pset_Own', 'State', 'Theirs'),
    edit: (view, wall) => view.renameProperty([wall], { psetName: 'Pset_Own', propName: 'Status' }, { psetName: 'Pset_Own', propName: 'State' }) },
  { kind: 'a renamed set', value: ['Pset_Named', 'Status', undefined, 'New'], theirs: give('Pset_Named', 'Status', 'Theirs'),
    edit: (view, wall) => view.renameProperty([wall], { psetName: 'Pset_Own' }, { psetName: 'Pset_Named' }) },
  { kind: 'a new set with a unit', value: ['Pset_Unit', 'Span', undefined, 3], theirs: give('Pset_Unit', 'Span', 4, 'IfcReal', 'm'),
    edit: (view, wall) => { view.createPropertySet(wall, 'Pset_Unit', [{ name: 'Span', value: 3, type: PropertyValueType.Real, unit: 'm' }]); } },
  { kind: 'a deleted set with a unit', given: give('Pset_Unit', 'Span', 3, 'IfcReal', 'm'), value: ['Pset_Unit', 'Span', 3, undefined],
    theirs: give('Pset_Unit', 'Span', 4, 'IfcReal', 'm'), edit: (view, wall) => { view.deletePropertySet(wall, 'Pset_Unit'); } },
  { kind: 'a new set with a list', value: ['Pset_List', 'Layers', undefined, '["a","b"]'], theirs: give('Pset_List', 'Layers', '["c"]'),
    edit: (view, wall) => { view.createPropertySet(wall, 'Pset_List', [{ name: 'Layers', value: ['a', 'b'], type: PropertyValueType.List }]); } },
];

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); mesher.restore(); leaveRoom(); });

describe('a sent edit after the model was built again (#14874)', () => {
  for (const { kind, given, edit: change, value: [set, name, before, after], theirs } of CASES) {
    it(`${kind}: undo and redo give everyone exactly what was there`, async () => {
      const room = await join();
      if (given) await room.rebuild(given);
      const old = held(room);
      edit(room, change);
      const made = held(room);
      assert.notDeepEqual(made, old, 'the edit was sent');
      await room.rebuild();
      assert.deepEqual([seen(room, set, name), held(room)], [after, made]);
      room.undo();
      assert.deepEqual([seen(room, set, name), held(room)], [before, old]);
      await room.rebuild();
      assert.deepEqual([seen(room, set, name), held(room)], [before, old]);
      room.redo();
      assert.deepEqual([seen(room, set, name), held(room)], [after, made]);
      for (let count = 0; count < 2; count++) await room.rebuild();
      room.undo();
      assert.deepEqual([seen(room, set, name), held(room)], [before, old]);
      assert.equal(room.canUndo(), false);
    });

    it(`${kind}: a newer change by someone else stays, and undo says so`, async () => {
      const room = await join();
      if (given) await room.rebuild(given);
      setStatus(room, OTHER, 'Mine');
      edit(room, change);
      await room.rebuild(theirs);
      const now = held(room);
      room.undo();
      assert.deepEqual([held(room), status(room, OTHER)], [now, 'Mine'], 'nothing changed');
      assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
      room.undo();
      assert.deepEqual([held(room), status(room, OTHER)], [now, 'New'], 'the older edit of another wall');
    });
  }

  it('several edits of one quantity go back one at a time', async () => {
    const room = await join();
    await room.rebuild(giveArea(10));
    for (const value of [11, 12, 13]) edit(room, (view, wall) => { view.setQuantity(wall, 'Qto', 'NetArea', value, QuantityType.Area); });
    await room.rebuild();
    const area = () => collab.getQuantityValue(room.doc, roomPath(WALL), 'Qto', 'NetArea');
    for (const value of [12, 11, 10]) { room.undo(); assert.equal(area(), value); }
    await room.rebuild();
    for (const value of [11, 12, 13]) { room.redo(); assert.equal(area(), value); }
  });

  it('undo and redo of a deleted quantity leave a newer value of another quantity of its set', async () => {
    const room = await join();
    const gross = (value: number) => (doc: RoomDoc) => collab.setQuantityValue(doc, roomPath(WALL), 'Qto', 'GrossArea', value, { type: 'IfcQuantityArea' });
    await room.rebuild((doc) => { giveArea(10)(doc); gross(12)(doc); });
    edit(room, (view, wall) => { view.deleteQuantity(wall, 'Qto', 'NetArea'); });
    await room.rebuild(gross(20));
    const areas = () => ['NetArea', 'GrossArea'].map((name) => [seen(room, 'Qto', name), collab.getQuantityValue(room.doc, roomPath(WALL), 'Qto', name)]);
    room.undo();
    assert.deepEqual(areas(), [[10, 10], [20, 20]]);
    room.redo();
    assert.deepEqual(areas(), [[undefined, undefined], [20, 20]]);
  });
});

describe('a quantity written by the store itself after the model was built again (#14874)', () => {
  const area = (value: number) => ({ name: 'NetArea', value, quantityType: QuantityType.Area });
  const WRITES: Array<[kind: string, write: (modelId: string, wall: number) => unknown]> = [
    ['setQuantity', (modelId, wall) => state().setQuantity(modelId, wall, 'Qto', 'NetArea', 12, QuantityType.Area)],
    ['createQuantitySet', (modelId, wall) => state().createQuantitySet(modelId, wall, 'Qto', [area(12), { name: 'Count', value: 2, quantityType: QuantityType.Count }])],
  ];
  for (const [kind, write] of WRITES) {
    for (const given of [undefined, giveArea(10)]) {
      it(`${kind}, ${given ? 'over a value of the room' : 'where there was none'}: undo and redo give everyone what was there`, async () => {
        const room = await join();
        if (given) await room.rebuild(given);
        const old = held(room);
        assert.ok(write(room.modelId, room.id(WALL)));
        const made = held(room);
        assert.notDeepEqual(made, old, 'the edit was sent');
        await room.rebuild();
        room.undo();
        assert.deepEqual([held(room), seen(room, 'Qto', 'NetArea')], [old, given && 10]);
        await room.rebuild();
        room.redo();
        assert.deepEqual([held(room), seen(room, 'Qto', 'NetArea')], [made, 12]);
      });
    }
  }
});

describe('an edit in the properties panel after the model was built again (#14874)', () => {
  const span = give('Pset_Span', 'Span', 2, 'IfcReal');
  const EDITS: Array<{ kind: string; given?: (doc: RoomDoc) => void; edit: (room: Room) => unknown }> = [
    { kind: 'a property', given: span, edit: ({ modelId, id }) => state().setProperty(modelId, id(WALL), 'Pset_Span', 'Span', 3, PropertyValueType.Real) },
    { kind: 'a new property', given: give('Pset_Span', 'Width', 1, 'IfcReal'),
      edit: ({ modelId, id }) => state().setProperty(modelId, id(WALL), 'Pset_Span', 'Span', 3, PropertyValueType.Real) },
    { kind: 'a new set', edit: ({ modelId, id }) => state().createPropertySet(modelId, id(WALL), 'Pset_Span', [{ name: 'Span', value: 3, type: PropertyValueType.Real }]) },
  ];
  const THEIRS: Array<[what: string, change: (doc: RoomDoc) => void]> = [
    ['type', give('Pset_Span', 'Span', 3, 'IfcLengthMeasure')], ['unit', give('Pset_Span', 'Span', 3, 'IfcReal', 'm')],
  ];
  for (const { kind, given, edit: change } of EDITS) {
    for (const [what, theirs] of THEIRS) {
      it(`${kind}: someone else changes only the ${what}, which stays, and there is nothing to undo`, async () => {
        const room = await join();
        if (given) await room.rebuild(given);
        change(room);
        const mine = held(room);
        await room.rebuild(theirs);
        const now = held(room);
        assert.notDeepEqual(now, mine);
        assert.match(String(state().collabGeometryNotice), /history was cleared/, 'said at once, as no older step is left');
        assert.equal(room.canUndo(), false);
        room.undo();
        assert.deepEqual(held(room), now);
      });
    }

    it(`${kind}: nobody changes it, and undo and redo give back value, type and unit`, async () => {
      const room = await join();
      if (given) await room.rebuild(given);
      const old = held(room);
      change(room);
      const mine = held(room);
      await room.rebuild();
      room.undo();
      assert.deepEqual(held(room), old);
      await room.rebuild();
      room.redo();
      assert.deepEqual(held(room), mine);
    });
  }

  it('an edit that sent another type than the file has is not taken for a change by someone else', async () => {
    const room = await join(), old = held(room);
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'Mine', PropertyValueType.Text);
    const mine = held(room);
    assert.deepEqual(mine['Pset_Own.Status'], { type: 'IFCTEXT', value: 'Mine', unit: undefined });
    await room.rebuild();
    room.undo();
    assert.deepEqual(held(room), old);
    room.redo();
    assert.deepEqual(held(room), mine);
  });

  /** Capture the room before and after each edit, including any chosen change of type. */
  const twice = async (set: string, name: string, type: PropertyValueType, values: [string | number, string | number], given?: (doc: RoomDoc) => void, dataType?: string) => {
    const room = await join();
    if (given) await room.rebuild(given);
    const had = [held(room)];
    for (const value of values) {
      state().setProperty(room.modelId, room.id(WALL), set, name, value, type, dataType);
      had.push(held(room));
    }
    return { room, had };
  };

  it('two edits of a label, sent as text, go back one at a time and forward again', async () => {
    const { room, had: [old, one, two] } = await twice('Pset_Own', 'Status', PropertyValueType.Text, ['One', 'Two']);
    assert.deepEqual([old, one, two].map((each) => each['Pset_Own.Status']), [
      { type: 'IFCLABEL', value: 'New', unit: undefined }, { type: 'IFCTEXT', value: 'One', unit: undefined }, { type: 'IFCTEXT', value: 'Two', unit: undefined },
    ]);
    await room.rebuild();
    assert.deepEqual(held(room), two);
    for (const want of [one, old]) { room.undo(); assert.deepEqual(held(room), want); }
    for (const want of [one, two]) { room.redo(); assert.deepEqual(held(room), want); }
  });

  it('two edits of a label, the second undone before the rebuild: the first goes back too', async () => {
    const { room, had: [old, one, two] } = await twice('Pset_Own', 'Status', PropertyValueType.Text, ['One', 'Two']);
    room.undo();
    assert.deepEqual(held(room), one);
    await room.rebuild();
    assert.deepEqual(held(room), one);
    room.undo();
    assert.deepEqual(held(room), old);
    for (const want of [one, two]) { room.redo(); assert.deepEqual(held(room), want); }
  });

  it('plain numeric edits retain the room measure and unit through rebuilt undo and redo (#15790)', async () => {
    const { room, had: [old, one, two] } = await twice('Pset_Span', 'Span', PropertyValueType.Real, [3, 4],
      give('Pset_Span', 'Span', 2, 'IfcLengthMeasure', 'm'));
    assert.deepEqual([old, one, two].map(each => each['Pset_Span.Span']),
      [2, 3, 4].map(value => ({ type: 'IFCLENGTHMEASURE', value, unit: 'm' })));
    await room.rebuild();
    for (const want of [one, old]) { room.undo(); assert.deepEqual(held(room), want); }
    await room.rebuild();
    for (const want of [one, two]) { room.redo(); assert.deepEqual(held(room), want); }
  });

  it('two edits of a length, sent as a number, go back and forward again over rebuilds', async () => {
    const { room, had: [old, one, two] } = await twice('Pset_Span', 'Span', PropertyValueType.Real, [3, 4], give('Pset_Span', 'Span', 2, 'IfcLengthMeasure'), 'IfcReal');
    assert.deepEqual([old, one, two].map((each) => each['Pset_Span.Span']), [
      { type: 'IFCLENGTHMEASURE', value: 2, unit: undefined }, { type: 'IFCREAL', value: 3, unit: undefined }, { type: 'IFCREAL', value: 4, unit: undefined },
    ]);
    await room.rebuild();
    for (const want of [one, old]) { room.undo(); assert.deepEqual(held(room), want); }
    await room.rebuild();
    assert.deepEqual(held(room), old);
    for (const want of [one, two]) { room.redo(); assert.deepEqual(held(room), want); }
  });

  it('an edit and then the deletion of a label go back one at a time', async () => {
    const room = await join(), old = held(room);
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'One');
    const one = held(room);
    state().deleteProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status');
    assert.equal(status(room, WALL), undefined);
    await room.rebuild();
    for (const want of [one, old]) { room.undo(); assert.deepEqual(held(room), want); }
  });

  it('an edit by a modelling tool, which keeps the type of the file, goes back below one in the panel', async () => {
    const room = await join(), old = held(room);
    edit(room, (view, wall) => { view.setProperty(wall, 'Pset_Own', 'Status', 'One'); });
    const one = held(room);
    assert.deepEqual(one['Pset_Own.Status'], { type: 'IFCLABEL', value: 'One', unit: undefined });
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'Two');
    await room.rebuild();
    for (const want of [one, old]) { room.undo(); assert.deepEqual(held(room), want); }
  });
});

describe('a move after the model was built again (#14874)', () => {
  /** A wall of one's own. It has the records that a move writes, which the walls of the room do not have here. */
  const addMine = (room: Room) => recordModellingCommit(useViewerStore, room.modelId, (editor) => {
    const point = editor.addEntity('IfcCartesianPoint', [[1, 2, 0]]).expressId;
    const axis = editor.addEntity('IfcAxis2Placement3D', [`#${point}`, null, null]).expressId;
    const placement = editor.addEntity('IfcLocalPlacement', [null, `#${axis}`]).expressId;
    editor.addEntity('IfcWall', [MINE, null, 'Mine', null, null, `#${placement}`, null, null, null]);
  });
  /** Puts one wall of the file under the other. */
  const nestWalls = (room: Room) => recordModellingCommit(useViewerStore, room.modelId, (editor) => {
    editor.addEntity('IfcRelAggregates', [NEST, null, null, null, `#${room.id(WALL)}`, [`#${room.id(OTHER)}`]]);
  });
  /** An attribute edit recorded without its prior value has no way back after a rebuild. */
  const editWithoutPrior = (room: Room) => {
    assert.ok(state().setAttribute(room.modelId, room.id(OTHER), 'Description', 'WithoutPrior'));
  };
  const descriptionOf = (room: Room, guid: string) =>
    collab.entityToJSON(collab.getEntity(room.doc, roomPath(guid))!).attributes['bsi::ifc::prop::Description'];
  const place = (doc: RoomDoc) => {
    const { location, refDirection: [x, y] = [1, 0] } = collab.getEntityPlacement(doc, roomPath(MINE))!;
    const rounded = (value: number) => Math.round(value * 1e6) / 1e6;
    // The default +X direction can give atan2 a -0 yaw. Undoing a turn can give +0 for the same direction.
    return [...location.map(rounded), rounded(Math.atan2(y, x)) + 0];
  };
  const moveTo = (x: number) => (doc: RoomDoc) => {
    const now = collab.getEntityPlacement(doc, roomPath(MINE))!;
    collab.setEntityPlacement(doc, roomPath(MINE), { ...now, location: [x, 0, 0] });
  };
  /** The wall was moved by (1, 0, 0), then by (0, 2, 0) and then turned. The room had these places after each. */
  const moved = async () => {
    const room = await join(), places: number[][] = [];
    addMine(room);
    assert.ok(state().translateEntity(room.modelId, room.id(MINE), [1, 0, 0]).ok);
    places.push(place(room.doc));
    assert.ok(state().translateEntity(room.modelId, room.id(MINE), [0, 2, 0]).ok);
    places.push(place(room.doc));
    assert.ok(state().rotateEntity(room.modelId, room.id(MINE), 0.5).ok);
    places.push(place(room.doc));
    assert.equal(new Set(places.map(String)).size, 3, 'each one was sent');
    return { room, places };
  };

  it('moves and turns go back one at a time, and forward again after another rebuild', async () => {
    const { room, places } = await moved();
    await room.rebuild();
    await settleRemesh();
    const meshed = mesher.requests.length;
    assert.deepEqual(place(room.doc), places[2]);
    room.undo();
    await settleRemesh();
    assert.equal(mesher.requests.length, meshed, 'no element is meshed by the number it had before');
    assert.deepEqual(place(room.doc), places[1]);
    room.undo();
    assert.deepEqual(place(room.doc), places[0]);
    room.undo();
    const [x, ...rest] = places[0];
    assert.deepEqual(place(room.doc), [x - 1, ...rest], 'where it was made');
    await room.rebuild();
    room.redo();
    assert.deepEqual(place(room.doc), places[0]);
    room.redo();
    assert.deepEqual(place(room.doc), places[1]);
    room.redo();
    assert.deepEqual(place(room.doc), places[2]);
  });

  it('a turn of an element with a tilted axis goes back to exactly where it was, and forward again', async () => {
    const room = await join(), path = roomPath(MINE);
    addMine(room);
    // As a sloped beam has it. The local X axis is not in the plane of the tilt.
    room.peer((doc) => collab.setEntityPlacement(doc, path, { location: [1, 2, 0], axis: [0.6, 0, 0.8], refDirection: [1, 1, 0] }));
    const whole = () => {
      const { location, axis, refDirection } = collab.getEntityPlacement(room.doc, path)!;
      return [...location, ...axis!, ...refDirection!].map((value) => Math.round(value * 1e6) / 1e6 + 0);
    };
    const places = [whole()];
    assert.deepEqual(places[0].slice(3, 6), [0.6, 0, 0.8]);
    assert.ok(state().rotateEntity(room.modelId, room.id(MINE), 1).ok);
    places.push(whole());
    assert.ok(state().translateEntity(room.modelId, room.id(MINE), [0, 3, 0]).ok);
    places.push(whole());
    assert.equal(new Set(places.map(String)).size, 3, 'each one was sent');
    assert.deepEqual(places[1].slice(3, 6), [0.6, 0, 0.8], 'still tilted');
    await room.rebuild();
    useViewerStore.setState({ collabGeometryNotice: null });
    for (const want of [places[1], places[0]]) { room.undo(); assert.deepEqual(whole(), want); }
    for (const want of [places[1], places[2]]) { room.redo(); assert.deepEqual(whole(), want); }
    await room.rebuild();
    for (const want of [places[1], places[0]]) { room.undo(); assert.deepEqual(whole(), want); }
    assert.doesNotMatch(String(state().collabGeometryNotice), /can no longer be undone/);
  });

  it('a newer move by someone else stays, and ends all steps of the wall at once', async () => {
    const { room } = await moved();
    await room.rebuild(moveTo(9));
    const theirs = place(room.doc);
    assert.match(String(state().collabGeometryNotice), /history was cleared/);
    assert.equal(room.canUndo(), false);
    room.undo();
    assert.deepEqual(place(room.doc), theirs);
  });

  it('a move by someone else that builds nothing again is not undone either', async () => {
    const { room } = await moved();
    await room.rebuild();
    room.peer(moveTo(9));
    const theirs = place(room.doc);
    room.undo();
    assert.deepEqual(place(room.doc), theirs);
  });

  it('the new wall itself goes back too, below its moves', async () => {
    const { room } = await moved();
    await room.rebuild();
    for (let count = 0; count < 3; count++) room.undo();
    assert.ok(collab.hasEntity(room.doc, roomPath(MINE)));
    room.undo();
    assert.equal(collab.hasEntity(room.doc, roomPath(MINE)), false);
  });

  it('a wall put under another goes back and forward after a rebuild', async () => {
    const room = await join();
    setStatus(room, WALL, 'Mine');
    nestWalls(room);
    await room.rebuild();
    assert.ok(collab.hasEntity(room.doc, roomPath(NEST)));
    room.undo();
    assert.equal(collab.hasEntity(room.doc, roomPath(NEST)), false);
    assert.equal(status(room, WALL), 'Mine');
    await room.rebuild();
    room.redo();
    assert.ok(collab.hasEntity(room.doc, roomPath(NEST)));
    room.undo();
    assert.equal(collab.hasEntity(room.doc, roomPath(NEST)), false);
    room.undo();
    assert.equal(status(room, WALL), 'New');
  });

  it('an attribute edited without its prior has no way back: undo says so, and then goes on with the older step', async () => {
    const room = await join();
    setStatus(room, WALL, 'Mine');
    editWithoutPrior(room);
    await room.rebuild();
    room.undo();
    assert.equal(descriptionOf(room, OTHER), 'WithoutPrior', 'the edit stays');
    assert.equal(status(room, WALL), 'Mine');
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    room.undo();
    assert.equal(status(room, WALL), 'New');
  });

  for (const older of [true, false]) {
    it(`an edit that someone else ended is named after a rebuild too, ${older ? 'before an older move of the model' : 'with nothing older'}`, async () => {
      const room = await join();
      const modelMove = { id: 1, timestamp: 0, before: new Map(), after: new Map() };
      useViewerStore.setState({ activeModelId: room.modelId, modelPlacement: { ...state().modelPlacement, undo: older ? [modelMove] : [] } });
      editWithoutPrior(room);
      setStatus(room, WALL, 'Mine');
      room.peer(give('Pset_Own', 'Status', 'Theirs'));
      await room.rebuild();
      useViewerStore.setState({ collabGeometryNotice: null });
      replayWorkspaceHistory(state(), 'undo');
      assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
      assert.deepEqual(state().modelPlacement.undo, older ? [modelMove] : [], 'the older move stays');
      assert.equal(status(room, WALL), 'Theirs');
      assert.equal(room.canUndo(), false);
    });
  }

  it('undo says so too when nothing older is left', async () => {
    const room = await join();
    editWithoutPrior(room);
    await room.rebuild();
    assert.ok(room.canUndo(), 'the button is there to say it');
    await room.rebuild();
    assert.ok(room.canUndo(), 'also after one more rebuild');
    room.undo();
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    assert.equal(descriptionOf(room, OTHER), 'WithoutPrior');
    assert.equal(room.canUndo(), false);
  });

  it('a gap sitting on an absorbed move record still reports after a rebuild', async () => {
    const room = await join();
    addMine(room);
    room.peer((doc) => collab.setEntityPlacement(doc, roomPath(MINE), { location: [1, 2, 0] }));
    const before = place(room.doc);
    setStatus(room, WALL, 'Mine');
    assert.ok(state().rotateEntity(room.modelId, room.id(MINE), 0.5).ok);
    const turned = place(room.doc);
    assert.deepEqual(turned, [1, 2, 0, 0.5], 'the rotation changes only the yaw by half a radian');
    assert.notDeepEqual(turned, before);
    room.undo();
    assert.deepEqual(place(room.doc), before, 'one undo reverses the whole rotation batch');
    const rotationRecords = state().redoStacks.get(room.modelId)!.length;
    assert.ok(rotationRecords > 1, 'rotation left noted and absorbed records on redo');
    room.undo();
    room.peer(give('Pset_Own', 'Status', 'Theirs'));
    assert.equal(state().redoStacks.get(room.modelId)!.length, rotationRecords, 'peer edit removed only the status step above the rotation');
    await room.rebuild();
    useViewerStore.setState({ collabGeometryNotice: null });
    room.redo();
    assert.match(String(state().collabGeometryNotice), /can no longer be redone/);
    assert.deepEqual(place(room.doc), before, 'rotation stays undone until the lost-step notice is consumed');
    useViewerStore.setState({ collabGeometryNotice: null });
    room.redo();
    assert.equal(state().collabGeometryNotice, null);
    assert.deepEqual(place(room.doc), turned, 'next redo replays the rotation');
  });

  it('a durable split sitting on an absorbed move record keeps same-tag runs separate after a rebuild', async () => {
    const room = await join();
    addMine(room);
    room.peer((doc) => collab.setEntityPlacement(doc, roomPath(MINE), { location: [1, 2, 0] }));
    const before = place(room.doc);
    setStatus(room, WALL, 'SameTag');
    const older = state().undoStacks.get(room.modelId)!.at(-1)!;
    setStatus(room, OTHER, 'Middle');
    assert.ok(state().rotateEntity(room.modelId, room.id(MINE), 0.5).ok);
    const turned = place(room.doc);
    assert.deepEqual(turned, [1, 2, 0, 0.5], 'the rotation changes only the yaw by half a radian');
    const rotBatch = state().mutationBatchTags.get(state().undoStacks.get(room.modelId)!.at(-1)!.id)!;
    assert.ok(rotBatch, 'rotation carries a batch tag');
    state().tagMutationBatch([older.id], rotBatch);

    room.undo();
    assert.deepEqual(place(room.doc), before, 'one undo reverses the whole rotation batch');
    const rotationRecords = state().redoStacks.get(room.modelId)!.length;
    assert.ok(rotationRecords > 1, 'rotation left noted and absorbed records on redo');
    room.undo();
    room.undo();
    room.peer((doc) => collab.setPropertyValue(doc, roomPath(OTHER), 'Pset_Own', 'Status', { type: 'IfcLabel', value: 'Theirs' }));
    assert.equal(state().redoStacks.get(room.modelId)!.length, rotationRecords + 1);

    // Redo the newer run and consume the one-shot gap notice so only the durable split stays on the absorbed top record.
    room.redo();
    assert.equal(status(room, WALL), 'SameTag');
    assert.deepEqual(place(room.doc), before);
    useViewerStore.setState({ collabGeometryNotice: null });
    room.redo();
    assert.match(String(state().collabGeometryNotice), /can no longer be redone/);
    assert.deepEqual(place(room.doc), before);
    room.undo();
    assert.equal(status(room, WALL), 'New');
    assert.equal(state().redoStacks.get(room.modelId)!.length, rotationRecords + 1);

    await room.rebuild();
    useViewerStore.setState({ collabGeometryNotice: null });
    room.redo();
    assert.equal(status(room, WALL), 'SameTag', 'first redo replays only the newer same-tag run');
    assert.deepEqual(place(room.doc), before, 'rotation beneath the durable split stays undone');
    assert.equal(state().collabGeometryNotice, null, 'consumed gap notice does not fire again');
    room.redo();
    assert.deepEqual(place(room.doc), turned, 'second redo replays the rotation');
  });

  it('a small move at large coordinates still undoes and redoes after a rebuild', async () => {
    const room = await join(), path = roomPath(MINE);
    addMine(room);
    room.peer((doc) => collab.setEntityPlacement(doc, path, { location: [5_000_000, 0, 0] }));
    const start = collab.getEntityPlacement(room.doc, path)!.location;
    assert.deepEqual(start, [5_000_000, 0, 0]);
    assert.ok(state().translateEntity(room.modelId, room.id(MINE), [0.001, 0, 0]).ok);
    const movedLocation = collab.getEntityPlacement(room.doc, path)!.location;
    assert.ok(Math.abs(movedLocation[0] - 5_000_000.001) < 1e-9, 'small move at large coordinate was sent');
    await room.rebuild();
    useViewerStore.setState({ collabGeometryNotice: null });
    room.undo();
    assert.deepEqual(collab.getEntityPlacement(room.doc, path)!.location, start, 'undo restores large coordinate before the 1 mm move');
    assert.equal(state().collabGeometryNotice, null);
    room.redo();
    assert.deepEqual(collab.getEntityPlacement(room.doc, path)!.location, movedLocation, 'redo restores the 1 mm move at large coordinate');
    assert.equal(state().collabGeometryNotice, null);
  });
});
