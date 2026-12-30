/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14903: someone who joined a shared room places an opening in a slab, one of the file or one they drew. The owner's
 * file gets what it gets when the owner places it, and an opening whose slab changed is kept but not shown.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { OPENING_PLACE } from '@/lib/commands/modeling/commands/hosted-place.js';
import type { CommandContext, Workplane } from '@/lib/commands/modeling/types.js';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, parseStep, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { deletedRoomEntity, noteDeletedRoomEntity } from './deleted-room-entities.js';
import { entityForPath, pathForEntity } from './entity-paths.js';
import { roomStepExportSource } from './room-step-export.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from './schema-attribute-names.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
type Room = Awaited<ReturnType<typeof joinRoom>>;
const STOREY = '0storey000000000000000', SLAB = '0slab00000000000000000';
const PROP = 'bsi::ifc::prop::';

/**
 * A slab of 4 m by 3 m, 0.2 m thick, with its corner at (1, 2) of a storey that is moved and turned. Its solid is #209,
 * its outline a rectangle or a polyline.
 */
function fileOf(schema: Schema = 'IFC4', unit: 'metre' | 'millimetre' = 'metre', outline: 'rectangle' | 'polyline' = 'rectangle'): string {
  const length = (metres: number) => (metres * (unit === 'metre' ? 1 : 1000)).toFixed(3);
  const point = (id: number, ...at: number[]) => `#${id}=IFCCARTESIANPOINT((${at.map(length).join(',')}));`;
  return stepFile([
    "#1=IFCPROJECT('0proj00000000000000000',#2,'P',$,$,$,$,(#7),#9);",
    '#2=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,1700000000);', '#3=IFCPERSONANDORGANIZATION(#30,#31,$);', "#30=IFCPERSON($,'Doe','Jo',$,$,$,$,$);",
    "#31=IFCORGANIZATION($,'Office',$,$,$);", "#4=IFCAPPLICATION(#31,'1','Tool','tool');",
    '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
    "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
    `#8=IFCSIUNIT(*,.LENGTHUNIT.,${unit === 'metre' ? '$' : '.MILLI.'},.METRE.);`, '#9=IFCUNITASSIGNMENT((#8));',
    "#70=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#7,$,.MODEL_VIEW.,$);",
    point(10, 10, 20, 0), '#11=IFCAXIS2PLACEMENT3D(#10,$,$);', '#12=IFCLOCALPLACEMENT($,#11);',
    point(13, 0, 0, 3), '#14=IFCDIRECTION((0.,0.,1.));', '#15=IFCDIRECTION((0.,1.,0.));',
    '#16=IFCAXIS2PLACEMENT3D(#13,#14,#15);', '#17=IFCLOCALPLACEMENT(#12,#16);',
    "#40=IFCBUILDING('0bldg00000000000000000',#2,'House',$,$,#12,$,$,.ELEMENT.,$,$,$);",
    `#41=IFCBUILDINGSTOREY('${STOREY}',#2,'Placed',$,$,#17,$,$,.ELEMENT.,${length(3)});`,
    "#50=IFCRELAGGREGATES('0relagg000000000000000',#2,$,$,#1,(#40));",
    "#51=IFCRELAGGREGATES('1relagg000000000000000',#2,$,$,#40,(#41));",
    point(206, 1, 2, 0), '#207=IFCAXIS2PLACEMENT3D(#206,$,$);', '#208=IFCLOCALPLACEMENT(#17,#207);',
    `#209=IFCEXTRUDEDAREASOLID(#214,#6,#14,${length(0.2)});`,
    `#210=IFCSLAB('${SLAB}',#2,'Floor',$,$,#208,#216,$,.FLOOR.);`,
    "#211=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relslab00000000000000',#2,$,$,(#210),#41);",
    ...(outline === 'rectangle'
      ? [point(212, 2, 1.5), '#213=IFCAXIS2PLACEMENT2D(#212,$);', `#214=IFCRECTANGLEPROFILEDEF(.AREA.,$,#213,${length(4)},${length(3)});`]
      : [point(220, 0, 0), point(221, 4, 0), point(222, 4, 3), point(223, 0, 3),
        '#213=IFCPOLYLINE((#220,#221,#222,#223,#220));', '#214=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#213);']),
    "#215=IFCSHAPEREPRESENTATION(#70,'Body','SweptSolid',(#209));",
    '#216=IFCPRODUCTDEFINITIONSHAPE($,$,(#215));',
  ], schema);
}

const SHAFT = { kind: 'opening', params: { Position: [2, 1.5] as [number, number], Width: 1, Depth: 0.8, Name: 'Shaft' } } as const;
const state = () => useViewerStore.getState();
const pathsOf = (room: Room) => [...room.doc.getMap('entities').keys()].sort();

/** Places the opening in the slab and returns its room path. */
async function place(room: Room, slab = room.id(SLAB)): Promise<string> {
  const result = state().addHostedFill(room.modelId, slab, SHAFT);
  assert.ok('expressId' in result, 'error' in result ? result.error : '');
  const path = pathForEntity(room.store(), result.expressId)!;
  await settleRemesh();
  return path;
}

/** A record with everything it refers to in place of the references, and without identities of its own. */
function written(file: IfcDataStore, id: number): unknown {
  const record = file.getEntity(id);
  assert.ok(record, `#${id} is in the file`);
  const names = attributeNamesForStore(file, record.type), refers = referenceAttributeSlotsForStore(file, record.type);
  const expand = (value: unknown): unknown => typeof value === 'number' ? written(file, value) : Array.isArray(value) ? value.map(expand) : value;
  return [record.type.toUpperCase(), ...record.attributes.map((value, i) => names[i] === 'GlobalId' ? 'guid' : refers[i] ? expand(value) : value)];
}

/** The one void of the file, with its slab and its opening written out. */
function voidIn(file: IfcDataStore): unknown {
  const voids = file.getEntitiesByType('IFCRELVOIDSELEMENT');
  assert.equal(voids.length, 1);
  assert.equal(file.getEntitiesByType('IFCOPENINGELEMENT').length, 1);
  return written(file, voids[0].expressId);
}

/** The IFC file that someone who joined saves of the whole room. */
async function guestFile(room: Room, schema: Schema, warning?: RegExp): Promise<IfcDataStore> {
  const result = await exportModelStep({
    modelId: room.modelId, dataStore: room.store(), options: { schema, applyMutations: true }, scheduleState: null,
  });
  if (warning) assert.match(result.stats.warnings.join('\n'), warning);
  else assert.doesNotMatch(result.stats.warnings.join('\n'), /still in the room/);
  return parseStep(typeof result.content === 'string' ? result.content : new TextDecoder().decode(result.content));
}

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); leaveRoom(); mesher.restore(); });

describe('someone who joined a shared room places an opening in a slab (#14903)', () => {
  for (const [schema, unit, outline] of [
    ['IFC2X3', 'millimetre', 'rectangle'], ['IFC4', 'metre', 'polyline'], ['IFC4X3', 'millimetre', 'polyline'],
  ] as const) {
    it(`${schema} in ${unit}, ${outline}: the owner's file gets what it gets when the owner places it`, async () => {
      const file = fileOf(schema, unit, outline), joined = await joinRoom(file, { schema });
      const path = await place(joined);
      const byJoiner = await joined.file();
      assert.equal(byJoiner.getEntitiesByType('IFCRELVOIDSELEMENT')[0]?.attributes[4], 210, 'it is in the slab of the file');
      const expected = voidIn(byJoiner);
      await joined.rebuilt();
      for (const model of [joined.store(), await joined.late()]) {
        const opening = entityForPath(model, path);
        assert.ok(opening, 'everyone has it');
        assert.equal(model.entities.getName(opening), 'Shaft');
      }
      assert.deepEqual(voidIn(await guestFile(joined, schema)), expected, 'the joiner saves the same');
      leaveRoom();
      const owner = await joinRoom(file, { schema, owner: true });
      await place(owner);
      assert.deepEqual(voidIn(await owner.file()), expected);
    });
  }

  for (const outline of ['rectangle', 'polyline'] as const) {
    it(`the opening tool finds the slab under the cursor before and after the room refreshes, ${outline}`, async () => {
      const room = await joinRoom(fileOf('IFC4', 'millimetre', outline));
      for (const rebuilt of [false, true]) {
        if (rebuilt) { await place(room); await room.rebuilt(); }
        const storeyId = room.id(STOREY);
        const ctx: CommandContext = {
          get: state, modelId: room.modelId, storeyId,
          workplane: {
            spec: { kind: 'storey', storeyId, offset: 0 }, modelId: room.modelId,
            localToRender: ([x, y, z]) => [x, z, -y], renderToLocal: ([x, y, z]) => [x, -z, y],
            plane: { origin: [0, 0, 0], normal: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] }, intersectRay: () => null,
          } satisfies Workplane,
        };
        const at = (x: number, y: number) =>
          OPENING_PLACE.pointerMove(OPENING_PLACE.init(ctx), { local: [x, y], winner: null, guides: [], locked: false }, ctx);
        const over = at(3, 3.5);
        assert.equal(over.host?.expressId, room.id(SLAB));
        assert.deepEqual(over.position?.map((v) => Number(v.toFixed(6))), [2, 1.5], 'metres from the corner of the slab');
        assert.deepEqual(OPENING_PLACE.validate!(over, ctx), { ok: true });
        assert.equal(at(8, 8).host, null, 'beside the slab there is none');
      }
    });
  }

  it('in a slab they drew themselves, before and after the room refreshes', async () => {
    for (const rebuilt of [false, true]) {
      const room = await joinRoom(fileOf());
      const drawn = state().addSlab(room.modelId, room.id(STOREY), { Position: [10, 2, 0], Width: 4, Depth: 3, Thickness: 0.2, Name: 'Drawn' });
      assert.ok('expressId' in drawn, 'error' in drawn ? drawn.error : '');
      const slab = pathForEntity(room.store(), drawn.expressId)!;
      await settleRemesh();
      if (rebuilt) await room.rebuilt();
      await place(room, entityForPath(room.store(), slab)!);
      const file = await room.file();
      const [cut] = file.getEntitiesByType('IFCRELVOIDSELEMENT');
      assert.equal(file.entities.getName(Number(cut.attributes[4])), 'Drawn');
      leaveRoom();
    }
  });

  it('takes it back with one Undo and brings it back with Redo, also after the room refreshes', async () => {
    const room = await joinRoom(fileOf()), before = pathsOf(room);
    await place(room);
    const placed = pathsOf(room), expected = voidIn(await room.file());
    assert.ok(placed.length > before.length);
    for (const rebuilt of [false, true]) {
      if (rebuilt) await room.rebuilt();
      state().undo(room.modelId);
      assert.deepEqual(pathsOf(room), before);
      assert.equal((await room.file()).getEntitiesByType('IFCRELVOIDSELEMENT').length, 0);
      if (rebuilt) await room.rebuilt();
      state().redo(room.modelId);
      assert.deepEqual(pathsOf(room), placed);
      assert.deepEqual(voidIn(await room.file()), expected);
    }
  });
});

describe('a room without the bodies of its slabs (#14903)', () => {
  /** As a version shared it that gave a room the records of storeys and walls only. */
  const olderRoom = (doc: RoomDoc) => {
    for (const name of ['ObjectPlacement', 'Representation']) collab.deleteAttribute(doc, roomPath(SLAB), PROP + name);
    for (const id of [206, 207, 208, 209, 212, 213, 214, 215, 216]) collab.deleteEntity(doc, roomPath(`ifc-lite-ref-${id}`));
  };

  it('says that the file has to be shared again, and adds nothing', async () => {
    const room = await joinRoom(fileOf(), { changeRoom: olderRoom }), before = pathsOf(room);
    const result = state().addHostedFill(room.modelId, room.id(SLAB), SHAFT);
    assert.match('error' in result ? result.error : 'placed', /share it again in a new room/);
    assert.deepEqual(pathsOf(room), before);
    assert.equal(state().mutationViews.get(room.modelId)!.getNewEntities().length, 0);
  });

  it('still knows the slab as an element that a type or material can be given to', async () => {
    const room = await joinRoom(fileOf(), { changeRoom: olderRoom });
    assert.equal(room.store().sharedFile?.records.get(room.id(SLAB))?.type.toUpperCase(), 'IFCSLAB');
  });
});

describe('the planes of a roof in a shared room (#14903)', () => {
  const PLANE = '0plane0000000000000000', REFUSED = /Only the person who shared the file can place openings in the planes of a roof/;
  /** The file with a roof by footprint, as the roof tool writes it: the slab #310 is its one plane. */
  const withRoof = () => fileOf().replace('\nENDSEC;\nEND-ISO', `\n${[
    '#300=IFCLOCALPLACEMENT(#17,#6);', "#301=IFCROOF('0roof00000000000000000',#2,'Roof',$,$,#300,$,$,.FLAT_ROOF.);",
    '#302=IFCLOCALPLACEMENT(#300,#6);', '#303=IFCEXTRUDEDAREASOLID(#214,#6,#14,0.2);',
    "#304=IFCSHAPEREPRESENTATION(#70,'Body','SweptSolid',(#303));", '#305=IFCPRODUCTDEFINITIONSHAPE($,$,(#304));',
    `#310=IFCSLAB('${PLANE}',#2,'Roof plane 0',$,'IfcLite_RoofPlane',#302,#305,'-1',.ROOF.);`,
    "#311=IFCRELAGGREGATES('2relagg000000000000000',#2,'Footprint roof planes',$,#301,(#310));",
    "#312=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relroof00000000000000',#2,$,$,(#301),#41);",
  ].join('\n')}\nENDSEC;\nEND-ISO`);
  /** The opening is refused, and neither the room nor the model of the joiner gets anything. */
  const refuses = (room: Room, plane: number) => {
    const paths = pathsOf(room), added = () => state().mutationViews.get(room.modelId)!.getNewEntities().length, before = added();
    const result = state().addHostedFill(room.modelId, plane, SHAFT);
    assert.match('error' in result ? result.error : 'placed', REFUSED);
    assert.deepEqual(pathsOf(room), paths);
    assert.equal(added(), before);
  };

  it('refuses an opening in a plane of the file, whose ObjectType is not an edit in the export', async () => {
    const room = await joinRoom(withRoof());
    refuses(room, room.id(PLANE));
    assert.equal(state().mutationViews.get(room.modelId)!.getNewEntities().length, 0);
    const saved = roomStepExportSource(room.store(), undefined, room.modelId);
    assert.ok(saved);
    assert.deepEqual(saved.mutationView?.getAttributeMutationsForEntity(310) ?? [], []);
    assert.equal(saved.dataStore.getEntity(310)?.attributes[4], 'IfcLite_RoofPlane');
  });

  it('refuses an opening in a plane of a roof drawn in the room, before and after the room refreshes', async () => {
    const room = await joinRoom(fileOf());
    const roof = state().addRoof(room.modelId, room.id(STOREY), {
      Position: [10, 2, 0], Width: 4, Depth: 3, Thickness: 0.2, EdgeSlopes: Array(4).fill(Math.PI / 6), Name: 'Drawn roof',
    });
    assert.ok('expressId' in roof, 'error' in roof ? roof.error : '');
    const [plane] = state().mutationViews.get(room.modelId)!.getNewEntitiesOfType('IfcSlab');
    assert.ok(plane, 'the roof has planes');
    const path = pathForEntity(room.store(), plane.expressId)!;
    await settleRemesh();
    refuses(room, plane.expressId);
    await room.rebuilt();
    refuses(room, entityForPath(room.store(), path)!);
  });
});

describe('an opening whose slab changed (#14903)', () => {
  /** A colleague's copy of the room; `send` gives this room what they did. */
  const colleague = (room: Room) => {
    const doc = collab.createCollabDoc();
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room.doc));
    return { doc, send: () => roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(doc)) };
  };
  const NAMED = /Shaft.*left out of the export/;

  it('is held while the slab has another thickness, and comes back with the first one', async () => {
    const room = await joinRoom(fileOf()), path = await place(room);
    const { doc, send } = colleague(room), solid = roomPath('ifc-lite-ref-209');
    const thickness = (depth: number) => { collab.setAttribute(doc, solid, `${PROP}Depth`, depth); send(); };
    thickness(0.4);
    assert.match(state().collabGeometryNotice ?? '', NAMED);
    await room.rebuilt();
    assert.equal(entityForPath(room.store(), path), null);
    thickness(0.2);
    await room.rebuilt();
    assert.ok(entityForPath(room.store(), path));
    assert.equal((await guestFile(room, 'IFC4')).getEntitiesByType('IFCOPENINGELEMENT').length, 1);
  });

  it('is left out with a deleted slab, and comes back with it', async () => {
    const room = await joinRoom(fileOf()), path = await place(room), slab = roomPath(SLAB);
    const { doc, send } = colleague(room);
    noteDeletedRoomEntity(doc, slab);
    collab.deleteEntity(doc, slab);
    send();
    const owners = await room.file(NAMED);
    await room.rebuilt();
    assert.equal(entityForPath(room.store(), path), null);
    for (const file of [owners, await guestFile(room, 'IFC4', NAMED)]) {
      for (const type of ['IFCSLAB', 'IFCOPENINGELEMENT', 'IFCRELVOIDSELEMENT']) assert.equal(file.getEntitiesByType(type).length, 0, type);
    }
    collab.createEntity(doc, slab, deletedRoomEntity(doc, slab)!);
    send();
    await room.rebuilt();
    assert.ok(entityForPath(room.store(), path));
    assert.equal((await guestFile(room, 'IFC4')).getEntitiesByType('IFCRELVOIDSELEMENT').length, 1);
  });
});
