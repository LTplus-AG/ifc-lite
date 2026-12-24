/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14636: an object is a part in at most one `IfcRelAggregates`
 * (`IfcObjectDefinition.Decomposes SET [0:1]`). In the saved file a room made by
 * a split has exactly one, under the parent the original has on its storey, and
 * a split piece of an assembly part still joins the assembly.
 */

import { describe, expect, it } from 'vitest';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { splitElementInStore, type ElementSplitCut } from './element-split.js';
import { addOrdinaryElementInStore, type OrdinaryInStoreElement } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import type { RoomCandidate } from './room-candidates.js';
import type { LayoutFace, Pt } from './room-layout-core.js';
import { createRoomsInStore, syncRoomLayoutInStore } from './room-store.js';
import { reassignElementsToStoreyInStore } from './storey-reassignment.js';

const BUILDING = 13, STOREY = 42;
const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-23T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1CCCCCCCCCCCCCCCCCCCC1',$,'P',$,$,$,$,(#5),#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#7,$);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,$,$);
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);
#10=IFCLOCALPLACEMENT($,#7);
#11=IFCSITE('1CCCCCCCCCCCCCCCCCCC11',$,'Site',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);
#12=IFCLOCALPLACEMENT(#10,#7);
#13=IFCBUILDING('1CCCCCCCCCCCCCCCCCCC13',$,'Building',$,$,#12,$,$,.ELEMENT.,$,$,$);
#14=IFCLOCALPLACEMENT(#12,#7);
#42=IFCBUILDINGSTOREY('1CCCCCCCCCCCCCCCCCCC42',$,'Storey',$,$,#14,$,$,.ELEMENT.,0.);
#43=IFCRELAGGREGATES('1CCCCCCCCCCCCCCCCCCC43',$,$,$,#1,(#11));
#44=IFCRELAGGREGATES('1CCCCCCCCCCCCCCCCCCC44',$,$,$,#11,(#13));
#45=IFCRELAGGREGATES('1CCCCCCCCCCCCCCCCCCC45',$,$,$,#13,(#42));
#50=IFCPERSON($,'Tester',$,$,$,$,$,$);
#51=IFCORGANIZATION($,'Tests',$,$,$);
#52=IFCPERSONANDORGANIZATION(#50,#51,$);
#53=IFCAPPLICATION(#51,'1','Tests','tests');
#54=IFCOWNERHISTORY(#52,#53,$,.ADDED.,$,$,$,1700000000);
ENDSEC;
END-ISO-10303-21;
`;

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const modelIn = (schema: Schema) => MODEL.replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema === 'IFC4X3' ? 'IFC4X3_ADD2' : schema}'))`);

async function open(text: string) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  const save = (schema: Schema = 'IFC4') => new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);
  return { store, view, editor: new StoreEditor(store, view), save };
}
type Session = Awaited<ReturnType<typeof open>>;
type Arrange = (s: Session, room: number, relation: number) => void;

const ids = (list: string) => list.split(',').map(ref => Number(ref.trim().slice(1)));
/** The `RelatingObject` of every IfcRelAggregates in the file that lists `id` as a part, once per listing. */
const wholesOf = (text: string, id: number) => [...text.matchAll(/^#\d+=IFCRELAGGREGATES\('[^']*',[^,]*,[^,]*,[^,]*,#(\d+),\(([^)]*)\)\);/gm)]
  .flatMap(([, whole, parts]) => ids(parts).filter(part => part === id).map(() => Number(whole)));
/** The `RelatingStructure` of every IfcRelContainedInSpatialStructure in the file that lists `id`. */
const containersOf = (text: string, id: number) => [...text.matchAll(/^#\d+=IFCRELCONTAINEDINSPATIALSTRUCTURE\('[^']*',[^,]*,[^,]*,[^,]*,\(([^)]*)\),#(\d+)\);/gm)]
  .filter(([, elements]) => ids(elements).includes(id)).map(([, , container]) => Number(container));

const face = (id: number, x0: number, x1: number): LayoutFace => {
  const ring: Pt[] = [[x0, 20], [x1, 20], [x1, 23], [x0, 23]];
  return { face: id, centre: ring, inner: ring, outer: ring };
};
const candidate = (id: number, x0: number, x1: number, expressId: number): RoomCandidate => ({
  ...face(id, x0, x1), grossArea: 3 * (x1 - x0), netArea: 3 * (x1 - x0), interior: [(x0 + x1) / 2, 21.5], taken: true, room: { expressId, boundary: 'inner' },
});
/** Every reference in the file that points to a record it does not have. */
const missingRefs = (text: string) => {
  const records = new Set([...text.matchAll(/^#(\d+)=/gm)].map(([, id]) => id));
  return [...text.replace(/'(?:[^']|'')*'/g, '').matchAll(/#(\d+)/g)].map(([, id]) => id).filter(id => !records.has(id));
};
/** Cut the 4 m room into 2.5 m, which stays the original, and 1.5 m. */
const splitRoom = ({ store, view }: Session, room: number, draft = view) => {
  const { created } = syncRoomLayoutInStore(store, new StoreEditor(store, draft), [candidate(1, 20, 24, room)], [face(1, 20, 22.5), face(2, 22.5, 24)]);
  expect(created).toHaveLength(1);
  return created[0];
};

/** A room of 4 by 3 m on the storey, made in the session or read from an opened file; `arrange` edits its relations first. */
async function start(origin: 'session' | 'file', arrange?: Arrange, schema: Schema = 'IFC4') {
  const s = await open(modelIn(schema));
  const [room] = createRoomsInStore(s.store, s.editor, STOREY, [{ outline: face(1, 20, 24).inner, height: 3, z: 0, Name: 'Room', grossArea: 12, netArea: 12, derived: false }]);
  const relation = s.view.getNewEntities().find(entity => /^IfcRelAggregates$/i.test(entity.type))!.expressId;
  arrange?.(s, room, relation);
  if (origin === 'session') return { s, room };
  const opened = await open(s.save(schema));
  // An untouched file does not resolve the storey of a room below another space; any pending edit makes it do so.
  if (arrange) opened.editor.setAttribute(STOREY, 'Name', 'Renamed');
  return { s: opened, room };
}

describe.each(['session', 'file'] as const)('#14636 splitting a room from the %s', origin => {
  it.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('puts the new room in one IfcRelAggregates of the storey of an %s file', async schema => {
    const { s, room } = await start(origin, undefined, schema);
    expect(s.store.schemaVersion).toBe(schema);
    const added = splitRoom(s, room), text = s.save(schema);
    for (const id of [room, added]) {
      expect(wholesOf(text, id), `#${id}`).toEqual([STOREY]);
      expect(containersOf(text, id), `#${id}`).toEqual([]);
    }
  });

  it('does so for every room when the pieces are split again', async () => {
    const { s, room } = await start(origin);
    const second = splitRoom(s, room);
    const sync = syncRoomLayoutInStore(s.store, s.editor,
      [candidate(1, 20, 22.5, room), candidate(2, 22.5, 24, second)],
      [face(1, 20, 21.5), face(3, 21.5, 22.5), face(2, 22.5, 23.5), face(4, 23.5, 24)]);
    expect(sync.created).toHaveLength(2);
    const text = s.save();
    for (const id of [room, second, ...sync.created]) expect(wholesOf(text, id), `#${id}`).toEqual([STOREY]);
  });

  it('does so with the split tool', async () => {
    const { s, room } = await start(origin);
    const { addedId } = splitElementInStore(s.store, s.editor, room, { kind: 'slab', a: [22.5, 10], b: [22.5, 30] });
    const text = s.save();
    for (const id of [room, addedId]) expect(wholesOf(text, id), `#${id}`).toEqual([STOREY]);
  });

  it('leaves the remaining room in one relation after a merge', async () => {
    const { s, room } = await start(origin);
    const added = splitRoom(s, room);
    const merged = syncRoomLayoutInStore(s.store, s.editor, [candidate(1, 20, 22.5, room), candidate(2, 22.5, 24, added)], [face(1, 20, 24)]);
    expect(merged.deleted).toEqual([added]);
    const text = s.save();
    expect(wholesOf(text, room)).toEqual([STOREY]);
    expect(wholesOf(text, added)).toEqual([]);
    expect(text).not.toMatch(/=IFCRELAGGREGATES\(.*\(\)\);/);
  });

  it('is undone completely and can be repeated', async () => {
    const { s, room } = await start(origin);
    const undone = recordCompoundMutation(s.view, draft => splitRoom(s, room, draft));
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('Split must record one compound'); });
    const before = s.save();
    expect(wholesOf(before, room)).toEqual([STOREY]);
    expect(wholesOf(before, undone)).toEqual([]);
    const added = splitRoom(s, room), text = s.save();
    for (const id of [room, added]) expect(wholesOf(text, id), `#${id}`).toEqual([STOREY]);
  });

  it.each([
    ['IfcSpace', ['0000000000000000000C01', null, 'Group', null, null, null, null, null, '.COMPLEX.', null, null]],
    ['IfcSpatialZone', ['0000000000000000000C01', null, 'Group', null, null, null, null, null, null]],
  ] as const)('keeps the new room in the %s that groups the original on its storey', async (type, attributes) => {
    let group = 0;
    const { s, room } = await start(origin, ({ editor }, _room, relation) => {
      group = editor.addEntity(type, [...attributes]).expressId;
      editor.addEntity('IfcRelAggregates', ['0000000000000000000C02', null, null, null, `#${STOREY}`, [`#${group}`]]);
      editor.setPositionalAttribute(relation, 4, `#${group}`);
    });
    const added = splitRoom(s, room), text = s.save();
    for (const id of [room, added]) expect(wholesOf(text, id), `#${id}`).toEqual([group]);
    expect(wholesOf(text, group)).toEqual([STOREY]);
  });

  it('keeps the new room on the storey when the original is part of the building and only contained in the storey', async () => {
    const { s, room } = await start(origin, ({ editor }, original, relation) => {
      editor.setPositionalAttribute(relation, 4, `#${BUILDING}`);
      editor.addEntity('IfcRelContainedInSpatialStructure', ['0000000000000000000C03', null, null, null, [`#${original}`], `#${STOREY}`]);
    });
    const added = splitRoom(s, room), text = s.save();
    expect(wholesOf(text, room)).toEqual([BUILDING]);
    expect(wholesOf(text, added)).toEqual([STOREY]);
    expect(containersOf(text, added)).toEqual([]);
  });

  it.each([
    ['room layout', splitRoom],
    ['split tool', ({ store, editor }: Session, room: number) => splitElementInStore(store, editor, room, { kind: 'slab', a: [22.5, 10], b: [22.5, 30] }).addedId],
  ] as const)('puts the new room in the group the original was moved to by attribute name, with the %s', async (_tool, split) => {
    const groups: number[] = [];
    const { s, room } = await start(origin, ({ editor }, _room, relation) => {
      for (const n of [1, 2]) {
        groups.push(editor.addEntity('IfcSpace', [`0000000000000000000C0${n}`, null, `Group ${n}`, null, null, null, null, null, '.COMPLEX.', null, null]).expressId);
        editor.addEntity('IfcRelAggregates', [`0000000000000000000D0${n}`, null, null, null, `#${STOREY}`, [`#${groups[n - 1]}`]]);
      }
      editor.setAttribute(relation, 'RelatingObject', `#${groups[0]}`);
    });
    const relation = Number([...s.save().matchAll(/^#(\d+)=IFCRELAGGREGATES\([^(]*\(([^)]*)\)\);/gm)].find(([, , parts]) => parts === `#${room}`)![1]);
    s.editor.setAttribute(relation, 'RelatingObject', `#${groups[1]}`);
    const added = split(s, room), text = s.save();
    for (const id of [room, added]) expect(wholesOf(text, id), `#${id}`).toEqual([groups[1]]);
  });

  it('gives the new room one relation when an earlier split left the original in two', async () => {
    const { s, room } = await start(origin, ({ editor }, original) => {
      editor.addEntity('IfcRelAggregates', ['0000000000000000000C04', null, null, null, `#${STOREY}`, [`#${original}`]]);
    });
    const added = splitRoom(s, room);
    expect(wholesOf(s.save(), added)).toEqual([STOREY]);
  });

  it.each([
    { parent: 'the merged room', grouped: false },
    { parent: 'a space inside the merged room', grouped: true },
  ])('keeps the new room on the storey when the same edit merges away $parent, which groups the original', async ({ grouped }) => {
    let outer = 0, larger = 0;
    const { s, room } = await start(origin, ({ store, editor }, _room, relation) => {
      [outer, larger] = createRoomsInStore(store, editor, STOREY, [[19, 35], [35, 75]].map(([x0, x1], i) => (
        { outline: face(0, x0, x1).inner, height: 3, z: 0, Name: `Outer ${i}`, grossArea: 3 * (x1 - x0), netArea: 3 * (x1 - x0), derived: false })));
      let parent = outer;
      if (grouped) {
        parent = editor.addEntity('IfcSpace', ['0000000000000000000C01', null, 'Group', null, null, null, null, null, '.COMPLEX.', null, null]).expressId;
        editor.addEntity('IfcRelAggregates', ['0000000000000000000C02', null, null, null, `#${outer}`, [`#${parent}`]]);
      }
      editor.setPositionalAttribute(relation, 4, `#${parent}`);
    });
    // The room at 20 to 24 lies in the outer one at 19 to 35, which the larger one at 35 to 75 absorbs.
    const { created, deleted } = syncRoomLayoutInStore(s.store, s.editor,
      [candidate(1, 20, 24, room), candidate(2, 19, 35, outer), candidate(3, 35, 75, larger)],
      [face(1, 20, 22.5), face(4, 22.5, 24), face(3, 19, 75)]);
    expect(deleted).toEqual([outer]);
    expect(created).toHaveLength(1);
    const text = s.save();
    expect(wholesOf(text, created[0])).toEqual([STOREY]);
    expect(wholesOf(text, larger)).toEqual([STOREY]);
    expect(missingRefs(text)).toEqual([]);
  });

  describe.each([{ relation: 'its own relation', shared: false }, { relation: 'a relation shared with a neighbour', shared: true }])('moved to another storey in the session, out of $relation', ({ shared }) => {
    it.each([
      ['room layout', splitRoom],
      ['split tool', ({ store, editor }: Session, room: number) => splitElementInStore(store, editor, room, { kind: 'slab', a: [22.5, 10], b: [22.5, 30] }).addedId],
    ] as const)('puts the new room on the storey the original is on now, with the %s', async (_tool, split) => {
      let upper = 0, neighbour = 0;
      const { s, room } = await start(origin, ({ store, view, editor }, original, relation) => {
        const point = editor.addEntity('IfcCartesianPoint', [[0, 0, 3]]).expressId;
        const axis = editor.addEntity('IfcAxis2Placement3D', [`#${point}`, null, null]).expressId;
        const placement = editor.addEntity('IfcLocalPlacement', ['#12', `#${axis}`]).expressId;
        upper = editor.addEntity('IfcBuildingStorey', ['0000000000000000000E01', null, 'Upper', null, null, `#${placement}`, null, null, '.ELEMENT.', 3]).expressId;
        editor.addEntity('IfcRelAggregates', ['0000000000000000000E02', null, null, null, `#${BUILDING}`, [`#${upper}`]]);
        if (!shared) return;
        [neighbour] = createRoomsInStore(store, editor, STOREY, [{ outline: face(9, 30, 34).inner, height: 3, z: 0, Name: 'Neighbour', grossArea: 12, netArea: 12, derived: false }]);
        const own = view.getNewEntities().find(entity => /^IfcRelAggregates$/i.test(entity.type) && Array.isArray(entity.attributes[5]) && entity.attributes[5].includes(`#${neighbour}`))!;
        editor.removeEntity(own.expressId);
        editor.setPositionalAttribute(relation, 5, [`#${original}`, `#${neighbour}`]);
      });
      reassignElementsToStoreyInStore(s.store, s.editor, [room], STOREY, upper);
      expect(wholesOf(s.save(), room), 'the original has moved').toEqual([upper]);

      const added = split(s, room), text = s.save();
      for (const id of [room, added]) {
        expect(wholesOf(text, id), `#${id}`).toEqual([upper]);
        expect(containersOf(text, id), `#${id}`).toEqual([]);
      }
      if (shared) expect(wholesOf(text, neighbour), 'the neighbour stays').toEqual([STOREY]);
    });
  });

  describe.each([
    { name: 'three pieces', bounds: [20, 21, 22.5, 24] },
    { name: 'four pieces', bounds: [20, 20.5, 21.5, 23, 24] },
  ])('cut into $name in one call', ({ bounds }) => {
    const cut = (s: Session, room: number) => {
      const { created } = syncRoomLayoutInStore(s.store, s.editor, [candidate(1, 20, 24, room)], bounds.slice(1).map((end, i) => face(i + 1, bounds[i], end)));
      expect(created).toHaveLength(bounds.length - 2);
      return created;
    };

    it('lists every room once, under the storey', async () => {
      const { s, room } = await start(origin);
      const created = cut(s, room), text = s.save();
      for (const id of [room, ...created]) expect(wholesOf(text, id), `#${id}`).toEqual([STOREY]);
    });

    it('lists every room once, under the space that groups the original', async () => {
      let group = 0;
      const { s, room } = await start(origin, ({ editor }, _room, relation) => {
        group = editor.addEntity('IfcSpace', ['0000000000000000000C01', null, 'Group', null, null, null, null, null, '.COMPLEX.', null, null]).expressId;
        editor.addEntity('IfcRelAggregates', ['0000000000000000000C02', null, null, null, `#${STOREY}`, [`#${group}`]]);
        editor.setPositionalAttribute(relation, 4, `#${group}`);
      });
      const created = cut(s, room), text = s.save();
      for (const id of [room, ...created]) expect(wholesOf(text, id), `#${id}`).toEqual([group]);
      expect(wholesOf(text, group)).toEqual([STOREY]);
    });
  });
});

const ELEMENTS: Record<string, { element: OrdinaryInStoreElement; cut: ElementSplitCut }> = {
  wall: { element: { kind: 'wall', params: { Start: [0, 5, 0], End: [8, 5, 0], Thickness: .2, Height: 3 } }, cut: { kind: 'wall', distance: 2 } },
  beam: { element: { kind: 'beam', params: { Start: [0, 5, 3], End: [8, 5, 3], Width: .2, Height: .4 } }, cut: { kind: 'linear', distance: 2 } },
  slab: { element: { kind: 'slab', params: { Position: [0, 0, 0], Width: 8, Depth: 6, Thickness: .2 } }, cut: { kind: 'slab', a: [2, -10], b: [2, 10] } },
  roof: { element: { kind: 'roof', params: { Position: [0, 0, 3], Width: 8, Depth: 6, Thickness: .2 } }, cut: { kind: 'slab', a: [2, -10], b: [2, 10] } },
};

describe.each(Object.keys(ELEMENTS))('#14636 splitting a %s', kind => {
  const { element, cut } = ELEMENTS[kind];

  it('contains the new piece in the storey once', async () => {
    const s = await open(MODEL);
    const id = addOrdinaryElementInStore(s.editor, resolveSpatialAnchor(s.store, STOREY, s.view), element);
    const { addedId } = splitElementInStore(s.store, s.editor, id, cut), text = s.save();
    expect(containersOf(text, addedId)).toEqual([STOREY]);
    expect(wholesOf(text, addedId)).toEqual([]);
  });

  it('joins the new piece to the assembly of the source, once', async () => {
    const s = await open(MODEL);
    const id = addOrdinaryElementInStore(s.editor, resolveSpatialAnchor(s.store, STOREY, s.view), element);
    const assembly = s.editor.addEntity('IfcElementAssembly', ['0000000000000000000D01', null, 'Assembly', null, null, null, null, null, null, null]).expressId;
    s.editor.addEntity('IfcRelContainedInSpatialStructure', ['0000000000000000000D02', null, null, null, [`#${assembly}`], `#${STOREY}`]);
    s.editor.addEntity('IfcRelAggregates', ['0000000000000000000D03', null, null, null, `#${assembly}`, [`#${id}`]]);
    const { addedId } = splitElementInStore(s.store, s.editor, id, cut), text = s.save();
    expect(wholesOf(text, addedId)).toEqual([assembly]);
    expect(containersOf(text, addedId)).toEqual([STOREY]);
  });
});
