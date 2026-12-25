/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14972: what only the merged room belonged to was lost. In the saved file the
 * room that takes over its area is in its zones, is served by its systems and
 * has its boundaries, except those between the two.
 */

import { describe, expect, it } from 'vitest';
import type { IfcAttributeValue } from '@ifc-lite/data';
import { StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { MODEL, STOREY, candidate, face, missingRefs, open, type Session } from './__test__/room-relations.oracle.js';
import { moveSpaceBoundaries } from './edit/space-boundaries.js';
import { removeProductRecorded } from './product-removal.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { syncRoomLayoutInStore } from './room-store.js';
import { addSpaceToStore } from './space.js';
import { addWallToStore } from './wall.js';

type Point = [number, number, number];
const WALLS = { partition: [24, 20, 24, 23], north: [20, 23, 34, 23], west: [20, 20, 20, 23], next: [34, 20, 34, 23], stub: [22, 20, 22, 21] } as const;
type Wall = keyof typeof WALLS;
type Records = Map<number, { type: string; args: string[] }>;

/** `a,(b,c)` as ['a', '(b,c)']. */
function split(list: string): string[] {
  const out = [''];
  let depth = 0;
  for (const char of list) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) out.push(''); else out[out.length - 1] += char;
  }
  return out;
}
const read = (text: string): Records => new Map([...text.matchAll(/^#(\d+)=([A-Z0-9]+)\((.*)\);\r?$/gm)].map(([, id, type, args]) => [Number(id), { type, args: split(args) }]));
const ref = (value: string) => Number(value.slice(1));
const list = (value: string) => split(value.slice(1, -1));

/** The small room is merged into the large one; the next room stays. The small room is placed at its own corner. */
async function start(origin: 'session' | 'file', arrange: (m: Model) => void, unit = 1) {
  const text = MODEL.replace('$,.METRE.', unit === 1 ? '$,.METRE.' : '.MILLI.,.METRE.');
  const s = await open(text), { editor } = s, anchor = resolveSpatialAnchor(s.store, STOREY, s.view);
  const room = (x0: number, x1: number, at: [number, number]) => addSpaceToStore(editor, anchor, {
    Profile: 'polygon', OuterCurve: [[x0, 20], [x1, 20], [x1, 23], [x0, 23]].map(([x, y]): [number, number] => [x - at[0], y - at[1]]), Position: [...at, 0], Height: 3,
  }).spaceId;
  const small = room(20, 24, [20, 20]), large = room(24, 34, [0, 0]), next = room(34, 40, [0, 0]);
  const walls = Object.fromEntries(Object.entries(WALLS).map(([name, [ax, ay, bx, by]]) =>
    [name, addWallToStore(editor, anchor, { Start: [ax, ay, 0], End: [bx, by, 0], Thickness: 0.2, Height: 3 }).wallId])) as Record<Wall, number>;
  let guid = 0;
  const add = (type: string, attributes: IfcAttributeValue[]) => editor.addEntity(type, attributes).expressId;
  const root = (type: string, attributes: IfcAttributeValue[]) => add(type, [`0000000000000000R${String(guid++).padStart(5, '0')}`, null, null, null, ...attributes]);
  const model = { s, unit, small, large, next, walls, add, root,
    boundary: (space: number, element: number, side = 'INTERNAL', surface: string | null = null) =>
      root('IfcRelSpaceBoundary', [`#${space}`, `#${element}`, surface && `#${add('IfcConnectionSurfaceGeometry', [surface, null])}`, '.PHYSICAL.', `.${side}.`]) };
  arrange(model);
  return { ...model, s: origin === 'session' ? s : await open(s.save()) };
}
type Model = { s: Session; unit: number; small: number; large: number; next: number; walls: Record<Wall, number>;
  add(type: string, attributes: IfcAttributeValue[]): number; root(type: string, attributes: IfcAttributeValue[]): number;
  boundary(space: number, element: number, side?: string, surface?: string | null): number };

const merge = ({ s: { store, view }, small, large, next }: Model, draft = view) => syncRoomLayoutInStore(store, new StoreEditor(store, draft),
  [candidate(1, 20, 24, small), candidate(2, 24, 34, large), candidate(3, 34, 40, next)], [face(2, 20, 34), face(3, 34, 40)]);
function mergedFile(m: Model): Records {
  expect(merge(m).deleted).toEqual([m.small]);
  const text = m.s.save();
  expect(missingRefs(text)).toEqual([]);
  return read(text);
}
/** [space, element] of every boundary in the file. */
const boundaries = (records: Records) => [...records.values()].filter(({ type }) => type.startsWith('IFCRELSPACEBOUNDARY')).map(({ args }) => [ref(args[4]), ref(args[5])]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
const sorted = (pairs: number[][]) => pairs.sort((a, b) => a[1] - b[1] || a[0] - b[0]);

describe.each(['session', 'file'] as const)('#14972 merging a room, with a model from the %s', origin => {
  it('puts the remaining room where the merged one was, once', async () => {
    const ids: Record<string, number> = {};
    const m = await start(origin, ({ root, add, small, large, next, walls }) => {
      const zone = () => root('IfcZone', [null, null]), system = root('IfcSystem', [null]), other = root('IfcSystem', [null]);
      const region = add('IfcSpatialZone', ['0000000000000000Z00000', null, null, null, null, null, null, null, null]);
      const covering = add('IfcCovering', ['0000000000000000C00000', null, null, null, null, null, null, null, null]);
      Object.assign(ids, {
        covering,
        only: root('IfcRelAssignsToGroup', [[`#${small}`], null, `#${zone()}`]),
        both: root('IfcRelAssignsToGroup', [[`#${small}`, `#${next}`, `#${large}`], null, `#${zone()}`]),
        served: root('IfcRelServicesBuildings', [`#${system}`, [`#${next}`, `#${small}`]]),
        otherwise: root('IfcRelServicesBuildings', [`#${other}`, [`#${next}`]]),
        region: root('IfcRelReferencedInSpatialStructure', [[`#${small}`], `#${region}`]),
        reaching: root('IfcRelReferencedInSpatialStructure', [[`#${walls.north}`, `#${walls.west}`], `#${small}`]),
        reached: root('IfcRelReferencedInSpatialStructure', [[`#${walls.north}`], `#${large}`]),
        finish: root('IfcRelCoversSpaces', [`#${small}`, [`#${covering}`]]),
      });
      const twice = zone();
      ids.first = root('IfcRelAssignsToGroup', [[`#${small}`], null, `#${twice}`]);
      ids.second = root('IfcRelAssignsToGroupByFactor', [[`#${large}`], null, `#${twice}`, 0.5]);
    });
    const { small, large, next, walls } = m, records = mergedFile(m), of = (id: number, slot: number) => {
      const value = records.get(ids[Object.keys(ids).find(key => ids[key] === id)!])?.args[slot];
      return value === undefined ? undefined : value.startsWith('(') ? list(value).map(ref) : ref(value);
    };
    expect(records.has(small)).toBe(false);
    expect(of(ids.only, 4)).toEqual([large]);
    expect(of(ids.both, 4)).toEqual([next, large]);
    expect(of(ids.served, 5)).toEqual([next, large]);
    expect(of(ids.otherwise, 5)).toEqual([next]);
    expect(of(ids.region, 4)).toEqual([large]);
    expect([of(ids.reaching, 4), of(ids.reaching, 5)]).toEqual([[walls.west], large]);
    expect([of(ids.reached, 4), of(ids.reached, 5)]).toEqual([[walls.north], large]);
    expect([of(ids.finish, 4), of(ids.finish, 5)]).toEqual([large, [ids.covering]]);
    expect(of(ids.first, 4)).toBeUndefined();
    expect(of(ids.second, 4)).toEqual([large]);
  });

  it('moves the boundaries, and drops those between the two rooms', async () => {
    const elements: Record<string, number> = {};
    const m = await start(origin, ({ boundary, add, small, large, next, walls }) => {
      const element = (type: string, id: string, more: IfcAttributeValue[]) => elements[id] = add(type, [`0000000000000000E0${id.padEnd(4, '0')}`, null, null, null, null, null, null, null, ...more]);
      const slab = element('IfcSlab', 'slab', [null]), door = element('IfcDoor', 'door', [null, null, null, null, null]), window = element('IfcWindow', 'wind', [null, null, null, null, null]);
      for (const room of [small, large]) {
        for (const id of [walls.partition, slab, door]) boundary(room, id);
        for (const id of [walls.north, window]) boundary(room, id, 'EXTERNAL');
      }
      boundary(small, walls.west, 'EXTERNAL');
      boundary(small, walls.stub);
      for (const room of [large, next]) boundary(room, walls.next);
    });
    const { large, next, walls } = m;
    expect(boundaries(mergedFile(m))).toEqual(sorted([
      [large, walls.north], [large, walls.west], [large, walls.stub], [large, walls.next], [next, walls.next], [large, elements.slab], [large, elements.wind],
    ]));
  });

  it('drops the boundary to the wall between the rooms when only the merged room has one', async () => {
    const m = await start(origin, ({ boundary, small, walls }) => { boundary(small, walls.partition); boundary(small, walls.west, 'EXTERNAL'); });
    expect(boundaries(mergedFile(m))).toEqual([[m.large, m.walls.west]]);
  });

  it('follows the counterpart of a boundary, and leaves no reference to one that is gone', async () => {
    let inner = 0, facing = 0, wall = 0;
    const m = await start(origin, ({ root, add, small, large, next, walls }) => {
      wall = add('IfcWall', ['0000000000000000W00000', null, null, null, null, null, null, null, null]);
      const second = (space: number, element: number, parent: number | null, other: number | null) => root('IfcRelSpaceBoundary2ndLevel',
        [`#${space}`, `#${element}`, null, '.PHYSICAL.', '.INTERNAL.', parent && `#${parent}`, other && `#${other}`]);
      const one = second(small, wall, null, null);
      second(large, wall, null, one);
      inner = second(small, walls.stub, one, null);
      facing = second(next, walls.next, null, second(small, walls.next, null, null));
    });
    const records = mergedFile(m), { large, next, walls } = m;
    expect(boundaries(records)).toEqual(sorted([[large, walls.stub], [large, walls.next], [next, walls.next]]));
    expect(records.get(inner)!.args[9]).toBe('$');
    expect(records.get(ref(records.get(facing)!.args[10]))!.args[4]).toBe(`#${large}`);
  });

  it('points at the boundary that stays when two say the same', async () => {
    const ids: Record<string, number> = {};
    const m = await start(origin, ({ root, add, small, large, walls }) => {
      const window = add('IfcWindow', ['0000000000000000W00001', ...Array<null>(12).fill(null)]);
      const outer = (space: number, element: number, parent: number | null) => root('IfcRelSpaceBoundary1stLevel',
        [`#${space}`, `#${element}`, null, '.PHYSICAL.', '.EXTERNAL.', parent && `#${parent}`]);
      ids.gone = outer(small, walls.north, null);
      ids.stays = outer(large, walls.north, null);
      ids.window = outer(small, window, ids.gone);
      ids.windowToo = outer(large, window, ids.stays);
      ids.west = outer(small, walls.west, ids.gone);
    });
    const records = mergedFile(m), parent = (id: number) => records.get(id)!.args[9];
    expect([ids.gone, ids.window].filter(id => records.has(id))).toEqual([]);
    expect([parent(ids.stays), parent(ids.windowToo), parent(ids.west)]).toEqual(['$', `#${ids.stays}`, `#${ids.stays}`]);
    expect(records.get(ids.west)!.args[4]).toBe(`#${m.large}`);
  });

  it('keeps boundaries that differ in their counterpart, kind or description', async () => {
    const pairs: [number, number][] = [], others: number[] = [];
    const m = await start(origin, ({ s, root, add, small, large, next }) => {
      let count = 0;
      const wall = () => add('IfcWall', [`0000000000000000W0000${count++}`, null, null, null, null, null, null, null, null]);
      const second = (space: number, element: number, other: number | null) => root('IfcRelSpaceBoundary2ndLevel',
        [`#${space}`, `#${element}`, null, '.PHYSICAL.', '.INTERNAL.', null, other && `#${other}`]);
      const corridor = wall();
      for (const [room, names] of [[small, 'both'], [large, 'one']] as const) {
        const there = second(next, corridor, null), here = second(room, corridor, there);
        // The file can name the pair on one side only.
        if (names === 'both') s.editor.setPositionalAttribute(there, 10, `#${here}`);
        pairs.push([here, there]);
      }
      const classes = wall();
      others.push(second(small, classes, null), root('IfcRelSpaceBoundary', [`#${large}`, `#${classes}`, null, '.PHYSICAL.', '.INTERNAL.']));
      for (const [i, room] of [small, large].entries()) {
        const id = second(room, corridor, null);
        s.editor.setPositionalAttribute(id, 3, i ? '2b' : '2a');
        others.push(id);
      }
    });
    const records = mergedFile(m);
    for (const [here, there] of pairs) expect([records.get(here)?.args[4], records.get(here)?.args[10]]).toEqual([`#${m.large}`, `#${there}`]);
    expect(records.get(pairs[0][1])!.args[10]).toBe(`#${pairs[0][0]}`);
    for (const id of others) expect(records.get(id)?.args[4], `#${id}`).toBe(`#${m.large}`);
  });

  it.each([['NOTDEFINED', 1], ['EXTERNAL', 1], ['INTERNAL', 0]] as const)('takes a window of both rooms that the file calls %s as %i boundary of the remaining one', async (side, left) => {
    let window = 0;
    const m = await start(origin, ({ add, boundary, small, large }) => {
      window = add('IfcWindow', ['0000000000000000W00001', ...Array<null>(12).fill(null)]);
      for (const room of [small, large]) boundary(room, window, side);
    });
    expect(boundaries(mergedFile(m))).toEqual(Array.from({ length: left }, () => [m.large, window]));
  });

  it('does not refer to an element that the remaining room contains', async () => {
    let reference = 0, both = 0;
    const m = await start(origin, ({ root, add, small, large, walls }) => {
      const cabinet = add('IfcFurnishingElement', ['0000000000000000F00000', ...Array<null>(7).fill(null)]);
      root('IfcRelContainedInSpatialStructure', [[`#${cabinet}`], `#${large}`]);
      reference = root('IfcRelReferencedInSpatialStructure', [[`#${cabinet}`], `#${small}`]);
      both = root('IfcRelReferencedInSpatialStructure', [[`#${cabinet}`, `#${walls.west}`], `#${small}`]);
    });
    const records = mergedFile(m);
    expect(records.has(reference)).toBe(false);
    expect(records.get(both)!.args.slice(4)).toEqual([`(#${m.walls.west})`, `#${m.large}`]);
  });

  it('no longer refers to an element that the remaining room takes over', async () => {
    let only = 0, both = 0, twice = 0, own = 0;
    const m = await start(origin, ({ root, add, small, large, walls }) => {
      const [cabinet, table] = [0, 1].map(i => add('IfcFurnishingElement', [`0000000000000000F0000${i}`, ...Array<null>(7).fill(null)]));
      own = table;
      root('IfcRelContainedInSpatialStructure', [[`#${cabinet}`], `#${small}`]);
      root('IfcRelContainedInSpatialStructure', [[`#${table}`], `#${large}`]);
      only = root('IfcRelReferencedInSpatialStructure', [[`#${cabinet}`], `#${large}`]);
      both = root('IfcRelReferencedInSpatialStructure', [[`#${cabinet}`, `#${walls.west}`], `#${large}`]);
      // The file already gives this one twice, so that is not for the merge to change.
      twice = root('IfcRelReferencedInSpatialStructure', [[`#${table}`], `#${large}`]);
    });
    const records = mergedFile(m);
    expect(records.has(only)).toBe(false);
    expect(records.get(both)!.args.slice(4)).toEqual([`(#${m.walls.west})`, `#${m.large}`]);
    expect(records.get(twice)!.args.slice(4)).toEqual([`(#${own})`, `#${m.large}`]);
  });

  it.each(['IfcRelAggregates', 'IfcRelNests'])('no longer refers to a part that comes to the remaining room through %s', async type => {
    let came = 0, had = 0;
    const m = await start(origin, ({ s, root, add, small, large, walls }) => {
      const [cabinet, table] = [0, 1].map(i => add('IfcFurnishingElement', [`0000000000000000F0000${i}`, ...Array<null>(7).fill(null)]));
      // The small room is a part of the large one, so its own parts go there.
      const placed = s.view.getNewEntities().find(({ type, attributes }) => type === 'IfcRelAggregates' && JSON.stringify(attributes[5]) === `["#${small}"]`)!;
      s.editor.setPositionalAttribute(placed.expressId, 4, `#${large}`);
      root(type, [`#${small}`, [`#${cabinet}`]]);
      root(type, [`#${large}`, [`#${table}`]]);
      came = root('IfcRelReferencedInSpatialStructure', [[`#${cabinet}`, `#${walls.west}`], `#${large}`]);
      had = root('IfcRelReferencedInSpatialStructure', [[`#${table}`, `#${walls.north}`], `#${small}`]);
    });
    const records = mergedFile(m);
    expect(records.get(came)!.args.slice(4)).toEqual([`(#${m.walls.west})`, `#${m.large}`]);
    expect(records.get(had)!.args.slice(4)).toEqual([`(#${m.walls.north})`, `#${m.large}`]);
  });

  it('goes by what a relation says after an edit by attribute name', async () => {
    let served = 0, reaching = 0, bounded = 0;
    const m = await start(origin, ({ root, boundary, next, walls }) => {
      const system = root('IfcSystem', [null]);
      served = root('IfcRelServicesBuildings', [`#${system}`, [`#${next}`]]);
      reaching = root('IfcRelReferencedInSpatialStructure', [[`#${walls.north}`], `#${next}`]);
      bounded = boundary(next, walls.west, 'EXTERNAL');
    });
    m.s.editor.setAttribute(reaching, 'RelatingStructure', `#${m.small}`);
    m.s.editor.setAttribute(bounded, 'RelatingSpace', `#${m.small}`);
    const records = mergedFile(m);
    expect(records.get(reaching)!.args.slice(4)).toEqual([`(#${m.walls.north})`, `#${m.large}`]);
    expect(records.get(bounded)!.args[4]).toBe(`#${m.large}`);
    expect(records.get(served)!.args[5]).toBe(`(#${m.next})`);
  });

  it('one undo puts everything back', async () => {
    const m = await start(origin, ({ root, boundary, small, large, walls }) => {
      root('IfcRelAssignsToGroup', [[`#${small}`], null, `#${root('IfcZone', [null, null])}`]);
      for (const room of [small, large]) boundary(room, walls.partition);
      boundary(small, walls.west);
    });
    const relations = () => m.s.save().split('\n').filter(line => /=IFCREL(ASSIGNS|SPACE)/.test(line)).sort(), before = relations();
    recordCompoundMutation(m.s.view, draft => merge(m, draft));
    expect(relations()).not.toEqual(before);
    undoRecordedMutationOperations(m.s.view, 1, () => { throw new Error('The merge must record one compound'); });
    expect(relations()).toEqual(before);
  });
});

describe.each([['metres', 1], ['millimetres', 1000]] as const)('#14972 surfaces of boundaries in %s', (_, unit) => {
  /** A standing rectangle from `a` to `b`, 3 m high, in the frame of a room at `at`. */
  function surface({ add }: Model, kind: 'plane' | 'extrusion' | 'faces', a: [number, number], b: [number, number], at: [number, number]): string {
    const point = (...p: number[]) => `#${add('IfcCartesianPoint', [p.map(value => value * unit)])}`, direction = (...d: number[]) => `#${add('IfcDirection', [d])}`;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]), [x, y] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const from = point(a[0] - at[0], a[1] - at[1], 0);
    if (kind === 'extrusion') {
      const line = `#${add('IfcPolyline', [[point(0, 0), point(length, 0)]])}`;
      return `#${add('IfcSurfaceOfLinearExtrusion', [`#${add('IfcArbitraryOpenProfileDef', ['.CURVE.', null, line])}`,
        `#${add('IfcAxis2Placement3D', [from, direction(0, 0, 1), direction(x, y, 0)])}`, direction(0, 0, 1), 3 * unit])}`;
    }
    if (kind === 'faces') return `#${add('IfcFaceBasedSurfaceModel', [[`#${add('IfcConnectedFaceSet', [[`#${add('IfcFace', [[`#${add('IfcFaceOuterBound', [`#${add('IfcPolyLoop', [[from, point(0, 0, 3), point(1, 1, 1)]])}`, true])}`]])}`]])}`]])}`;
    const outline = `#${add('IfcPolyline', [[point(0, 0), point(length, 0), point(length, 3), point(0, 3), point(0, 0)]])}`;
    const plane = `#${add('IfcPlane', [`#${add('IfcAxis2Placement3D', [from, direction(y, -x, 0), direction(x, y, 0)])}`])}`;
    return `#${add('IfcCurveBoundedPlane', [plane, outline, []])}`;
  }
  const near = (p: number[]) => p.map(value => Number((value / unit).toFixed(6)) + 0) as Point;

  /** Lower corners of the surface on the plan of the storey, read from the file alone. */
  function standsOn(records: Records, boundary: number): Point[] | null {
    const args = (id: string) => records.get(ref(id))!.args, numbers = (id: string) => list(args(id)[0]).map(Number);
    const at = (position: string) => { const [o, z, x] = args(position); return { o: numbers(o), z: z === '$' ? [0, 0, 1] : numbers(z), x: x === '$' ? [1, 0, 0] : numbers(x) }; };
    const relation = records.get(boundary)!.args;
    if (relation[6] === '$') return null;
    const own = records.get(ref(args(relation[6])[0]))!, extruded = own.type === 'IFCSURFACEOFLINEAREXTRUSION';
    const { o, x } = at(extruded ? own.args[1] : args(own.args[0])[0]), line = extruded ? args(own.args[0])[2] : own.args[1];
    const room = at(args(args(relation[4])[5])[1]);
    expect(room.x).toEqual([1, 0, 0]);
    return list(args(line)[0]).slice(0, 2).map(point => near([0, 1, 2].map(i => room.o[i] + o[i] + x[i] * numbers(point)[0])));
  }

  it('stay where they are, and tell which boundary is between the rooms', async () => {
    const ids: Record<string, number> = {};
    const m = await start('file', model => {
      const { small, large, walls, boundary, add } = model, at: [number, number] = [20, 20];
      // One wall that is in the outer wall of the small room and between the two: only its surfaces tell the parts apart.
      const corner = add('IfcWall', ['0000000000000000W00000', null, null, null, null, null, null, null, null]);
      ids.west = boundary(small, walls.west, 'EXTERNAL', surface(model, 'plane', [20.1, 22.9], [20.1, 20.1], at));
      ids.north = boundary(small, walls.north, 'EXTERNAL', surface(model, 'extrusion', [20.1, 22.9], [23.9, 22.9], at));
      ids.largeNorth = boundary(large, walls.north, 'EXTERNAL', surface(model, 'plane', [24.1, 22.9], [33.9, 22.9], [0, 0]));
      ids.between = boundary(small, walls.partition, 'INTERNAL', surface(model, 'plane', [23.9, 20.1], [23.9, 22.9], at));
      ids.betweenToo = boundary(large, walls.partition, 'INTERNAL', surface(model, 'extrusion', [24.1, 22.9], [24.1, 20.1], [0, 0]));
      ids.cornerKept = boundary(small, corner, 'INTERNAL', surface(model, 'plane', [20.1, 20.1], [23.9, 20.1], at));
      ids.cornerGone = boundary(small, corner, 'INTERNAL', surface(model, 'plane', [23.9, 20.1], [23.9, 22.9], at));
      ids.cornerLarge = boundary(large, corner, 'INTERNAL', surface(model, 'plane', [24.1, 20.1], [33.9, 20.1], [0, 0]));
      ids.faces = boundary(small, walls.stub, 'INTERNAL', surface(model, 'faces', [22, 20], [22, 21], at));
    }, unit);
    const before = read(m.s.save()), kept = ['west', 'north', 'largeNorth', 'cornerKept', 'cornerLarge'];
    expect(standsOn(before, ids.west)).toEqual([[20.1, 22.9, 0], [20.1, 20.1, 0]]);
    const after = mergedFile(m);
    for (const name of ['between', 'betweenToo', 'cornerGone']) expect(after.has(ids[name]), name).toBe(false);
    for (const name of kept) {
      expect(after.get(ids[name])!.args[4], name).toBe(`#${m.large}`);
      expect(standsOn(after, ids[name]), name).toEqual(standsOn(before, ids[name]));
    }
    // This kind of surface is not moved. Where it was would now be another place.
    expect(after.get(ids.faces)!.args.slice(4, 7)).toEqual([`#${m.large}`, `#${m.walls.stub}`, '$']);
  });

  it('do not outweigh the axis of a thick wall between the rooms', async () => {
    let between = 0, west = 0;
    const m = await start('file', model => {
      // The face of a wall 0.8 m thick: at its ends it is nearer to the walls beside it than to its own axis.
      between = model.boundary(model.small, model.walls.partition, 'INTERNAL', surface(model, 'plane', [23.6, 20.1], [23.6, 22.9], [20, 20]));
      west = model.boundary(model.small, model.walls.west, 'EXTERNAL', surface(model, 'plane', [20.4, 22.9], [20.4, 20.1], [20, 20]));
    }, unit);
    const after = mergedFile(m);
    expect([between, west].map(id => after.has(id))).toEqual([false, true]);
  });

  describe('with rooms that are beside each other for a part of their edges', () => {
    type Plan = [number, number][];
    const wallAt = ({ s }: Model, from: number, to: number) => addWallToStore(s.editor, resolveSpatialAnchor(s.store, STOREY, s.view),
      { Start: [24, from, 0], End: [24, to, 0], Thickness: 0.2, Height: 3 }).wallId;
    /** Which of the boundaries are in the file after the small room became part of the large one. */
    const left = ({ s, small, large }: Model, before: Plan[], after: Plan, ids: number[]) => {
      moveSpaceBoundaries(s.store, s.editor, new Map([[small, { storeyId: STOREY, into: large, before, after }]]));
      const records = read(s.save());
      return ids.map(id => records.has(id));
    };
    const SMALL: Plan = [[20, 20], [24, 20], [24, 23], [20, 23]];

    it('keep what is on the part that stays, also of a wall that is hardly on it', async () => {
      let ids: number[] = [];
      const m = await start('file', model => {
        const wall = wallAt(model, 20, 23.15), at = (from: number, to: number) => model.boundary(model.large, wall, 'INTERNAL', surface(model, 'plane', [24.1, from], [24.1, to], [0, 0]));
        ids = [at(20.1, 22.9), at(23.05, 23.15)];
      }, unit);
      expect(left(m, [SMALL, [[24, 20], [34, 20], [34, 26], [24, 26]]], [[20, 20], [34, 20], [34, 26], [24, 26], [24, 23], [20, 23]], ids)).toEqual([false, true]);
    });

    it('go with the wall on the part that is gone', async () => {
      let ids: number[] = [];
      const m = await start('file', model => { ids = [wallAt(model, 22, 23), wallAt(model, 20, 22), wallAt(model, 23, 26)].map((wall, i) => model.boundary(i < 2 ? model.small : model.large, wall)); }, unit);
      expect(left(m, [SMALL, [[24, 22], [34, 22], [34, 26], [24, 26]]], [[20, 20], [24, 20], [24, 22], [34, 22], [34, 26], [24, 26], [24, 23], [20, 23]], ids)).toEqual([false, true, true]);
    });

    it('do not count a room that was deleted', async () => {
      let ids: number[] = [];
      const m = await start('file', model => {
        const door = model.add('IfcDoor', ['0000000000000000D00000', ...Array<null>(12).fill(null)]);
        ids = [model.small, model.large, model.next].map(room => model.boundary(room, door));
      }, unit);
      expect(removeProductRecorded(m.s.store, m.s.editor, m.next)).toBe(true);
      expect(left(m, [SMALL, [[24, 20], [34, 20], [34, 23], [24, 23]]], [[20, 20], [34, 20], [34, 23], [20, 23]], ids.slice(0, 2))).toEqual([false, false]);
    });
  });

  it('tell it by the segments of a curve, not by the other points in its list', async () => {
    let id = 0;
    const m = await start('file', model => {
      // No axis in the file, so only the surface tells where this wall is.
      const { s, add, boundary, small } = model, wall = add('IfcWall', ['0000000000000000W00000', ...Array<null>(8).fill(null)]);
      const own = surface(model, 'extrusion', [23.9, 20.1], [23.9, 22.9], [20, 20]);
      const profile = s.view.getNewEntities().find(({ expressId }) => expressId === ref(own))!.attributes[0];
      const points = add('IfcCartesianPointList2D', [[[0, 0], [unit, unit], [2.8 * unit, 0]]]);
      s.editor.setPositionalAttribute(ref(String(profile)), 2, `#${add('IfcIndexedPolyCurve', [`#${points}`, [{ typed: { type: 'IfcLineIndex', value: [1, 3] } }], null])}`);
      id = boundary(small, wall, 'INTERNAL', own);
    }, unit);
    expect(read(m.s.save()).has(id)).toBe(true);
    expect(mergedFile(m).has(id)).toBe(false);
  });

  it('tell it for an element that only the merged room names, if that divides rooms', async () => {
    const ids: Record<string, number> = {};
    const m = await start('file', model => {
      const at: [number, number] = [20, 20], element = (type: string, id: number) => model.add(type, [`0000000000000000W0000${id}`, ...Array<null>(12).fill(null)]);
      const face = () => surface(model, 'plane', [23.9, 20.1], [23.9, 22.9], at);
      // None of these walls has an axis in the file.
      const corner = element('IfcWall', 0);
      ids.kept = model.boundary(model.small, corner, 'INTERNAL', surface(model, 'plane', [20.1, 20.1], [23.9, 20.1], at));
      ids.wall = model.boundary(model.small, corner, 'INTERNAL', face());
      ids.door = model.boundary(model.small, element('IfcDoor', 1), 'INTERNAL', face());
      // It stands in the room, next to the wall that goes.
      ids.column = model.boundary(model.small, element('IfcColumn', 2), 'INTERNAL', face());
    }, unit);
    const after = mergedFile(m);
    expect(Object.keys(ids).filter(name => after.has(ids[name]))).toEqual(['kept', 'column']);
  });

  it.each(['curve', 'plane'] as const)('do not stop the merge when the %s refers to itself', async kind => {
    let id = 0;
    const m = await start('file', model => {
      const { s, add, boundary, small } = model, wall = add('IfcWall', ['0000000000000000W00000', ...Array<null>(8).fill(null)]);
      const own = surface(model, 'plane', [23.9, 20.1], [23.9, 22.9], [20, 20]);
      if (kind === 'plane') s.editor.setPositionalAttribute(ref(own), 0, own);
      else {
        const loop = add('IfcCompositeCurve', [[], false]);
        s.editor.setPositionalAttribute(loop, 0, [`#${add('IfcCompositeCurveSegment', ['.CONTINUOUS.', true, `#${loop}`])}`]);
        s.editor.setPositionalAttribute(ref(own), 1, `#${loop}`);
      }
      id = boundary(small, wall, 'INTERNAL', own);
    }, unit);
    const { args } = mergedFile(m).get(id)!;
    // The surface cannot be read, so the boundary stays. Only a surface on a plane can be moved, with its outline as it was.
    expect([args[4], args[6] === '$']).toEqual([`#${m.large}`, kind === 'plane']);
  });
});
