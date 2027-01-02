/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14903: the walls that someone who joined a shared room draws or copies join each other and end on the walls of the
 * file. A join never changes a wall of the file, and a door stays in a wall whose ends a join moves.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { readWallJoinRels, readWallJoinTarget } from '@ifc-lite/create';
import type { IfcDataStore } from '@ifc-lite/parser';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { useViewerStore } from '@/store';
import { ELEMENT_OFFSET } from '@/lib/commands/modeling/commands/element-offset.js';
import { WALL_PLACE } from '@/lib/commands/modeling/commands/wall-place.js';
import { runTransaction } from '@/lib/commands/modeling/transaction.js';
import type { CommandContext, ModelingCommand, Workplane } from '@/lib/commands/modeling/types.js';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, parseStep, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { entityForPath, pathForEntity } from './entity-paths.js';

type Room = Awaited<ReturnType<typeof joinRoom>>;
type At = readonly [number, number];
const STOREY = '0storey000000000000000', WALL = '0wall00000000000000000', PROP = 'bsi::ifc::prop::';
const NOTICE = /is not joined to the wall of the shared file it meets/, HELD = /Door.*left out of the export/;

/** A wall of 6 m from the origin of the storey along x, 0.2 m thick: body #209, shape #216, Axis #219, all of the file. */
const FILE = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));',
  "#70=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#7,$,.MODEL_VIEW.,$);",
  '#12=IFCLOCALPLACEMENT($,#6);', '#14=IFCDIRECTION((0.,0.,1.));', '#15=IFCDIRECTION((1.,0.,0.));', '#17=IFCLOCALPLACEMENT(#12,#6);',
  "#40=IFCBUILDING('0bldg00000000000000000',$,'House',$,$,#12,$,$,.ELEMENT.,$,$,$);",
  `#41=IFCBUILDINGSTOREY('${STOREY}',$,'Ground',$,$,#17,$,$,.ELEMENT.,0.);`,
  "#50=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#40));", "#51=IFCRELAGGREGATES('1relagg000000000000000',$,$,$,#40,(#41));",
  '#207=IFCAXIS2PLACEMENT3D(#5,#14,#15);', '#208=IFCLOCALPLACEMENT(#17,#207);', '#209=IFCEXTRUDEDAREASOLID(#214,#6,#14,2.5);',
  `#210=IFCWALL('${WALL}',$,'Existing',$,$,#208,#216,$,.NOTDEFINED.);`,
  "#211=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relwall00000000000000',$,$,$,(#210),#41);",
  '#212=IFCCARTESIANPOINT((3.,0.));', '#213=IFCAXIS2PLACEMENT2D(#212,$);', '#214=IFCRECTANGLEPROFILEDEF(.AREA.,$,#213,6.,0.2);',
  "#215=IFCSHAPEREPRESENTATION(#70,'Body','SweptSolid',(#209));", '#216=IFCPRODUCTDEFINITIONSHAPE($,$,(#215,#219));',
  '#217=IFCCARTESIANPOINT((0.,0.));', '#218=IFCCARTESIANPOINT((6.,0.));', '#220=IFCPOLYLINE((#217,#218));',
  "#219=IFCSHAPEREPRESENTATION(#7,'Axis','Curve2D',(#220));",
]);

const state = () => useViewerStore.getState();
const guidOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const walls = (file: IfcDataStore) => file.getEntitiesByType('IFCWALL');
const joins = (file: IfcDataStore) => readWallJoinRels(file, null).map(rel => [rel.relatingConnection, rel.relatedConnection].sort().join(' '));

// A T can be written in either relationship order. Keep each connection with its own wall (#14903).
function assertTJoins(file: IfcDataStore, ...terminating: string[]) {
  const byId = new Map(walls(file).map(wall => [wall.expressId, wall.attributes[0]]));
  const ends = readWallJoinRels(file, null).map(rel => {
    const throughRelates = byId.get(rel.relatingId) === WALL;
    assert.equal(byId.get(throughRelates ? rel.relatingId : rel.relatedId), WALL);
    assert.equal(throughRelates ? rel.relatingConnection : rel.relatedConnection, 'ATPATH');
    assert.equal(throughRelates ? rel.relatedConnection : rel.relatingConnection, 'ATEND');
    return byId.get(throughRelates ? rel.relatedId : rel.relatingId);
  });
  assert.deepEqual(ends.sort(), terminating.map(guidOf).sort());
}

function contextOf(room: Room): CommandContext {
  const storeyId = room.id(STOREY);
  return {
    get: state, modelId: room.modelId, storeyId,
    workplane: {
      spec: { kind: 'storey', storeyId, offset: 0 }, modelId: room.modelId,
      localToRender: ([x, y, z]) => [x, z, -y], renderToLocal: ([x, y, z]) => [x, -z, y],
      plane: { origin: [0, 0, 0], normal: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] }, intersectRay: () => null,
    } satisfies Workplane,
  };
}

/** Commits `gesture` with the command that takes it, as one transaction. */
function commit<G>(command: ModelingCommand<G>, gesture: G, ctx: CommandContext) {
  const { id, labelKey, snap } = command;
  const once: ModelingCommand = {
    id, labelKey, snap, hud: {}, init: () => null, pointerMove: (g) => g, pointerDown: (g) => g,
    commit: (_g, tx) => command.commit(gesture, tx),
  };
  return runTransaction(useViewerStore, once, null, ctx);
}

/** Draws a wall with the wall tool and returns its room path. */
async function draw(room: Room, from: At, to: At): Promise<string> {
  state().setAuthoringDefaults({ wallTop: 'fixed', wallAlign: 'centre', chain: true });
  const outcome = commit(WALL_PLACE, { chain: [from], cursor: to, length: null, angle: null, walls: [] }, contextOf(room));
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason);
  await settleRemesh();
  return pathForEntity(room.store(), outcome.result.created[0])!;
}

async function placeDoor(room: Room, wall: string, offset = 2): Promise<string> {
  const door = state().addHostedFill(room.modelId, entityForPath(room.store(), wall)!, {
    kind: 'door', params: { Offset: offset, Width: 0.9, Height: 2.1, Name: 'Door' },
  });
  assert.ok('expressId' in door, 'error' in door ? door.error : '');
  const path = pathForEntity(room.store(), door.expressId)!;
  await settleRemesh();
  return path;
}

/** The IFC file that someone who joined saves. */
async function guestFile(room: Room, warning?: RegExp): Promise<IfcDataStore> {
  const { content, stats } = await exportModelStep({
    modelId: room.modelId, dataStore: room.store(), options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
  });
  if (warning) assert.match(stats.warnings.join('\n'), warning);
  else assert.doesNotMatch(stats.warnings.join('\n'), /still in the room/);
  return parseStep(typeof content === 'string' ? content : new TextDecoder().decode(content));
}

const targetOf = (file: IfcDataStore, path: string) =>
  readWallJoinTarget(file, null, walls(file).find(wall => wall.attributes[0] === guidOf(path))!.expressId, 1)!;
/** The plan of the wall with this path: its axis, thickness and end cuts. */
const planOf = (file: IfcDataStore, path: string) => targetOf(file, path).wall;

/** Shape representations that no product shape has (IfcShapeModel.WR11). */
function looseShapes(file: IfcDataStore): number {
  const used = new Set(file.getEntitiesByType('IFCPRODUCTDEFINITIONSHAPE').flatMap(shape => shape.attributes[2] as number[]));
  return file.getEntitiesByType('IFCSHAPEREPRESENTATION').filter(({ expressId }) => !used.has(expressId)).length;
}

/** The wall of the file as it was shared, with every record of its shape. */
function assertFileWallKept(room: Room, file: IfcDataStore) {
  assert.deepEqual(file.getEntity(216)?.attributes[2], [215, 219]);
  assert.equal(file.getEntity(209)?.attributes[0], 214);
  for (const id of [214, 217, 218, 219, 220]) {
    assert.ok(file.getEntity(id), `#${id} is still in the file`);
    assert.ok(room.doc.getMap('entities').has(roomPath(`ifc-lite-ref-${id}`)), `#${id} is still in the room`);
  }
}

/** A colleague's copy of the room; `send` gives this room what they did. */
function colleague(room: Room) {
  const doc: RoomDoc = collab.createCollabDoc();
  roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room.doc));
  return { doc, send: () => roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(doc)) };
}

const notices = () => getToasts().map(({ message }) => message).join('\n');
let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); for (const { id } of getToasts()) dismiss(id); });
afterEach(async () => { await settleRemesh(); leaveRoom(); mesher.restore(); });

describe('someone who joined a shared room draws walls that meet (#14903)', () => {
  for (const rebuilt of [false, true]) {
    const when = rebuilt ? 'after the room refreshes' : 'at once';

    it(`joins two walls drawn in the room at their corner, ${when}`, async () => {
      const room = await joinRoom(FILE), first = await draw(room, [10, 0], [14, 0]);
      if (rebuilt) await room.rebuilt();
      const second = await draw(room, [14, 0], [14, 4]);
      const byOwner = await room.file();
      assert.deepEqual(joins(byOwner), ['ATEND ATSTART']);
      assert.equal(looseShapes(byOwner), 0, 'the replaced axes are gone');
      assert.ok(planOf(byOwner, first).endCut, 'the first wall runs into the corner');
      await room.rebuilt();
      const byGuest = await guestFile(room);
      assert.deepEqual(joins(byGuest), ['ATEND ATSTART']);
      for (const path of [first, second]) assert.deepEqual(planOf(byGuest, path), planOf(byOwner, path));
    });

    it(`ends a new wall on the side of a wall of the file without changing that one, ${when}`, async () => {
      const room = await joinRoom(FILE);
      if (rebuilt) { await draw(room, [20, 0], [24, 0]); await room.rebuilt(); }
      const stem = await draw(room, [3, 4], [3, 0]);
      assert.doesNotMatch(notices(), NOTICE);
      const file = await room.file();
      assertTJoins(file, stem);
      assertFileWallKept(room, file);
      assert.equal(looseShapes(file), 0);
    });
  }

  it('leaves a new wall unjoined at the corner of a wall of the file, and says so', async () => {
    const room = await joinRoom(FILE), path = await draw(room, [6, 0], [6, 4]);
    assert.match(notices(), NOTICE);
    const file = await room.file();
    assert.equal(walls(file).length, 2);
    assert.deepEqual(joins(file), []);
    assertFileWallKept(room, file);
    const { start, end, startCut } = planOf(file, path);
    assert.deepEqual([start, end, startCut], [[6, 0], [6, 4], undefined], 'it stands where it was drawn');
    await room.rebuilt();
    assert.equal(walls(await guestFile(room)).length, 2);
  });

  it('joins an offset copy to the wall it ends on, and keeps it at a corner of the file', async () => {
    const room = await joinRoom(FILE);
    const offset = async (wall: string, distance: number) => {
      const ids = [entityForPath(room.store(), wall)!], ctx = contextOf(room);
      const outcome = commit(ELEMENT_OFFSET, {
        selection: { modelId: room.modelId, ids, movedGlobalIds: [], refusal: null },
        plane: ctx.workplane, storey: ctx.storeyId, start: [0, 0], normal: [1, 0], distance, side: 1,
      }, ctx);
      assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason);
      await settleRemesh();
      return pathForEntity(room.store(), outcome.result.created[0])!;
    };
    const drawn = await draw(room, [2, 4], [2, 0]);
    const copy = await offset(drawn, 2);
    assertTJoins(await room.file(), drawn, copy);
    await offset(drawn, 4);
    const file = await room.file();
    assert.equal(walls(file).length, 4, 'the copy at the corner is kept');
    assertTJoins(file, drawn, copy);
    assert.match(notices(), NOTICE);
    assertFileWallKept(room, file);
  });
});

describe('a door in a wall whose ends a join moves (#14903)', () => {
  /** The files have the door in its wall, and nothing names it as hidden. Whoever joined can save one once the room refreshed. */
  async function shows(room: Room, door: string, refreshed = true) {
    for (const file of [await room.file(), ...(refreshed ? [await guestFile(room)] : [])]) {
      assert.deepEqual(file.getEntitiesByType('IFCDOOR').map(({ attributes }) => attributes[0]), [guidOf(door)]);
      assert.equal(file.getEntitiesByType('IFCRELVOIDSELEMENT').length, 1);
    }
  }

  it('stays through the join, its undo and its redo', async (t) => {
    const room = await joinRoom(FILE), wall = await draw(room, [10, 0], [14, 0]);
    await room.rebuilt();
    const door = await placeDoor(room, wall);
    await room.rebuilt();
    const plan = planOf(await room.file(), wall);
    await draw(room, [14, 0], [14, 4]);
    await shows(room, door, false);
    // The Axis of the rebuilt wall, which the join deleted, has no published id: neither step may ask for one.
    const errors: string[] = [];
    t.mock.method(console, 'error', (message: unknown) => { errors.push(String(message)); });
    state().undo(room.modelId);
    assert.deepEqual(errors, []);
    const undone = await room.file();
    assert.deepEqual(joins(undone), []);
    assert.deepEqual(planOf(undone, wall), plan, 'the wall has its old ends');
    assert.notEqual(targetOf(undone, wall).axisRepId, null, 'and its old Axis');
    assert.equal(looseShapes(undone), 0);
    await shows(room, door, false);
    errors.length = 0; // only what the step itself reports, not a mesh that came in meanwhile
    state().redo(room.modelId);
    assert.deepEqual(errors, []);
    assert.deepEqual(joins(await room.file()), ['ATEND ATSTART']);
    await shows(room, door, false);
    await room.rebuilt();
    assert.ok(entityForPath(room.store(), door));
    await shows(room, door);
  });

  /** A door placed at the moment a colleague, who does not have it yet, changes the body of the wall. */
  async function race(offset: number, scale = 1) {
    const file = scale === 1 ? FILE : FILE.replace('.LENGTHUNIT.,$,.METRE.', '.LENGTHUNIT.,.MILLI.,.METRE.');
    const room = await joinRoom(file), wall = await draw(room, [10, 0], [14, 0]);
    await room.rebuilt();
    const { doc, send } = colleague(room), row = (path: string) => doc.getMap('entities').get(path) as { get(key: string): { get(key: string): unknown } };
    const at = (path: string, name: string) => row(path).get('attributes').get(PROP + name), link = 'ifc-lite::entityPath';
    const linked = (value: unknown) => (value as Record<string, string>)[link], first = (list: unknown) => (list as unknown[])[0];
    const shape = linked(at(wall, 'Representation'));
    const body = linked(first(at(shape, 'Representations')));
    const solid = linked(first(at(body, 'Items')));
    /** Gives the wall another rectangle that ends at `length`, under a path of its own, as a join does. */
    const endAt = (metres: number) => {
      const length = metres / scale;
      const [point, position, profile] = ['p', 'a', 'r'].map(key => roomPath(`ifc-lite-store-${key}${length * 10}`));
      const add = (path: string, code: string, values: Record<string, unknown>) => {
        collab.createEntity(doc, path, { ifcClass: code, meta: { 'ifc-lite::stepRecord': 1 } });
        for (const [name, value] of Object.entries(values)) collab.setAttribute(doc, path, PROP + name, value);
      };
      add(point, 'IfcCartesianPoint', { Coordinates: [length / 2, 0] });
      add(position, 'IfcAxis2Placement2D', { Location: { [link]: point }, RefDirection: null });
      add(profile, 'IfcRectangleProfileDef', { ProfileType: '.AREA.', ProfileName: null, Position: { [link]: position }, XDim: length, YDim: 0.2 / scale });
      collab.setAttribute(doc, solid, `${PROP}SweptArea`, { [link]: profile });
    };
    const door = await placeDoor(room, wall, offset);
    return { room, door, send, endAt, solid, doc };
  }

  for (const scale of [1, 0.001]) {
    it(`allows exactly 1 mm at the end of a wall in ${scale === 1 ? 'metres' : 'millimetres'} (#14903)`, async () => {
      const { room, door, send, endAt } = await race(2, scale);
      // The 0.9 m opening centred at 2 m ends at 2.45 m.
      endAt(2.445);
      send();
      await room.rebuilt();
      assert.equal(entityForPath(room.store(), door), null, '5 mm beyond the wall');
      endAt(2.449);
      send();
      await room.rebuilt();
      assert.ok(entityForPath(room.store(), door), '1 mm beyond the wall');
    });
  }

  it('stays when a colleague moves an end of the wall at the same moment', async () => {
    const { room, door, send, endAt } = await race(1);
    endAt(3.9);
    send();
    await room.rebuilt();
    assert.ok(entityForPath(room.store(), door));
    await shows(room, door);
  });

  it('is held while the wall ends before the door or has another height, and comes back', async () => {
    const { room, door, send, endAt, solid, doc } = await race(3);
    endAt(2);
    send();
    await room.rebuilt();
    assert.equal(entityForPath(room.store(), door), null);
    await room.file(HELD);
    endAt(4.1);
    send();
    await room.rebuilt();
    assert.ok(entityForPath(room.store(), door));
    const height = (doc.getMap('entities').get(solid) as { get(key: string): { get(key: string): unknown } }).get('attributes').get(`${PROP}Depth`);
    collab.setAttribute(doc, solid, `${PROP}Depth`, 9);
    send();
    await room.rebuilt();
    assert.equal(entityForPath(room.store(), door), null);
    collab.setAttribute(doc, solid, `${PROP}Depth`, height);
    send();
    await room.rebuilt();
    assert.ok(entityForPath(room.store(), door));
  });
});
