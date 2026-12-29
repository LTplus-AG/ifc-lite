/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14588: how copy, mirror, split and rooms write a relation naming several
 * sets. IFC4 and IFC4X3 spell it `IFCPROPERTYSETDEFINITIONSET((#a,#b))`,
 * whichever form the opened file used; IFC2X3 has no such type, so every
 * relation names one set, and one relation names each set (#14635). Each element reads back with the sets it had.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { copyBatchInStore } from './copy-batch.js';
import { duplicateInStore } from './duplicate.js';
import { mirrorElementsInStore } from './element-mirror.js';
import { splitElementInStore } from './element-split.js';
import { addOrdinaryElementInStore } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import type { RoomCandidate } from './room-candidates.js';
import type { Pt } from './room-layout-core.js';
import { resolveDuplicateSource } from './resolve-source.js';
import { createRoomsInStore, syncRoomLayoutInStore } from './room-store.js';

/** One storey without geometry of its own, so that the file also converts to IFC2X3. */
const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-22T00:00:00',(''),(''),'t','t','');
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

async function open(text: string) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  const save = (schema: Schema) => new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);
  return { store, view, editor: new StoreEditor(store, view), save };
}
type Session = Awaited<ReturnType<typeof open>>;

const SETS = ['Pset_A', 'Pset_B', 'Pset_C'];
const setsOf = ({ view }: Session, id: number) => view.getForEntity(id).map(set => set.name).filter(name => SETS.includes(name)).sort();
/** `RelatedObjects` and `RelatingPropertyDefinition` of every property relation in the file. */
const relations = (text: string) => [...text.matchAll(/^#\d+=IFCRELDEFINESBYPROPERTIES\('[^']*',.*?,\(([#\d,]+)\),(.*)\);$/gm)]
  .map(([line, related, definition]) => ({ line, related: related.split(',').map(ref => Number(ref.slice(1))), definition }));

let wall: number, neighbour: number, room: number;
const files = {} as Record<'typed' | 'bare', string>;
beforeAll(async () => {
  const s = await open(MODEL);
  const add = (type: string, attributes: Parameters<StoreEditor['addEntity']>[1]) => `#${s.editor.addEntity(type, attributes).expressId}`;
  [wall, neighbour] = [5, 9].map(y => addOrdinaryElementInStore(s.editor, resolveSpatialAnchor(s.store, 42, s.view),
    { kind: 'wall', params: { Start: [0, y, 0], End: [8, y, 0], Thickness: .2, Height: 3 } }));
  [room] = createRoomsInStore(s.store, s.editor, 42, [{ outline: rectangle(20, 24), height: 3, z: 0, Name: 'Room', grossArea: 12, netArea: 12, derived: false }]);
  const sets = SETS.map((name, i) => add('IfcPropertySet', [`0000000000000000000A0${i}`, null, name, null,
    [add('IfcPropertySingleValue', ['Note', null, { typed: { type: 'IfcLabel', value: name } }, null])]]));
  add('IfcRelDefinesByProperties', ['0000000000000000000B00', null, null, null, [wall, neighbour, room].map(id => `#${id}`), sets]);
  const text = s.save('IFC4');
  const spell = (definition: string) => text.replace(/^(#\d+=IFCRELDEFINESBYPROPERTIES\('0000000000000000000B00',.*?,\([#\d,]+\)),.*\);$/m, `$1,${definition});`);
  files.bare = spell(`(${sets.join(',')})`);
  files.typed = spell(`IFCPROPERTYSETDEFINITIONSET((${sets.join(',')}))`);
  expect(files.bare).not.toBe(files.typed);
}, 120_000);

const rectangle = (x0: number, x1: number): Pt[] => [[x0, 20], [x1, 20], [x1, 23], [x0, 23]];
const face = (id: number, x0: number, x1: number) => {
  const ring = rectangle(x0, x1);
  return { face: id, centre: ring, inner: ring, outer: ring };
};

/** Each operation acts on its element and returns the new one. `ownRelations`: the new element gets a relation per set, never one for several. */
const OPERATIONS: Record<string, { element: () => number; run: (s: Session) => number; ownRelations?: true }> = {
  duplicate: { element: () => wall, run: s => duplicateInStore(s.editor, resolveDuplicateSource(s.store, wall, s.editor)).newId },
  copy: { ownRelations: true, element: () => wall, run: s => copyBatchInStore(s.store, s.editor, [wall], [{ offset: [0, 3, 0] }])[0].copyId },
  mirror: {
    ownRelations: true,
    element: () => wall,
    run: s => {
      const before = new Set(s.view.getNewEntities().map(entity => entity.expressId));
      mirrorElementsInStore(s.store, s.editor, [wall], { axis: [[0, 0], [1, 0]], copy: true });
      return s.view.getNewEntities().find(entity => /^IfcWall/i.test(entity.type) && !before.has(entity.expressId))!.expressId;
    },
  },
  split: { element: () => wall, run: s => splitElementInStore(s.store, s.editor, wall, { kind: 'wall', distance: 2 }).addedId },
  rooms: {
    element: () => room,
    run: s => {
      const before: RoomCandidate = { ...face(1, 20, 24), grossArea: 12, netArea: 12, interior: [22, 21.5], taken: true, room: { expressId: room, boundary: 'inner' } };
      return syncRoomLayoutInStore(s.store, s.editor, [before], [face(1, 20, 23), face(2, 23, 24)]).created[0];
    },
  },
};

describe.each(['typed', 'bare'] as const)('#14588 a relation of several sets, opened %s', spelling => {
  describe.each(Object.keys(OPERATIONS))('%s', operation => {
    const { element, run, ownRelations } = OPERATIONS[operation];
    // Taking a set off first gives a split piece or room a relation of its own for the two that are left.
    describe.each([{ named: 'all sets', off: [] as string[] }, { named: 'some of the sets', off: ['Pset_C'] }])('$named', ({ off }) => {
      const kept = SETS.filter(name => !off.includes(name));
      const edited = async () => {
        const s = await open(files[spelling]);
        for (const name of off) s.view.deletePropertySet(element(), name);
        return { s, added: run(s) };
      };
      const expectSets = async (s: Session, text: string, added: number) => {
        const file = await open(text);
        for (const id of [element(), added]) {
          expect(setsOf(file, id), `#${id} in the file`).toEqual(kept);
          expect(setsOf(s, id), `#${id} in the session`).toEqual(kept);
        }
        expect(setsOf(file, neighbour), 'the neighbour').toEqual(SETS);
      };

      it.each(['IFC4', 'IFC4X3'] as const)('writes the typed set in %s', async schema => {
        const { s, added } = await edited();
        const text = s.save(schema);
        const several = relations(text).filter(({ definition }) => !/^#\d+$/.test(definition));
        expect(several.some(({ related }) => related.includes(added)), 'the new element has a relation of several sets').toBe(!ownRelations);
        // A relation the operation left alone stays as the opened file has it.
        const opened = new Set(files[spelling].split('\n'));
        for (const { definition } of several.filter(({ line }) => !opened.has(line))) expect(definition).toMatch(/^IFCPROPERTYSETDEFINITIONSET\(\(#\d+(,#\d+)+\)\)$/);
        await expectSets(s, text, added);
      });

      it('writes one relation per set in IFC2X3', async () => {
        const { s, added } = await edited();
        const text = s.save('IFC2X3');
        expect(text).toContain("FILE_SCHEMA(('IFC2X3'))");
        const definitions = relations(text).map(({ definition }) => definition);
        for (const definition of definitions) expect(definition).toMatch(/^#\d+$/);
        expect(new Set(definitions).size, '#14635 one relation names each set').toBe(definitions.length);
        for (const { related } of relations(text)) expect(new Set(related).size, 'an element is listed once').toBe(related.length);
        const ids = [...text.matchAll(/^#\d+=IFCRELDEFINESBYPROPERTIES\('([^']*)'/gm)].map(match => match[1]);
        expect(new Set(ids).size, 'GlobalIds are unique').toBe(ids.length);
        await expectSets(s, text, added);
      });
    });
  });
});

it.each(Object.keys(OPERATIONS))('#14588 %s in a file opened as IFC2X3', async operation => {
  const { element, run } = OPERATIONS[operation];
  // No valid IFC2X3, but files carry it; an edit of the relation puts it right.
  const converted = (await open(files.bare)).save('IFC2X3');
  const sets = SETS.map(name => new RegExp(`^(#\\d+)=IFCPROPERTYSET\\('[^']*',[^']*'${name}'`, 'm').exec(converted)![1]);
  const other = converted.split('\n').filter(line => !(line.includes('=IFCRELDEFINESBYPROPERTIES(') && sets.some(id => new RegExp(`${id}\\b`).test(line.slice(line.indexOf('=')))))).join('\n');
  const owner = /=IFCPROPERTYSET\('0000000000000000000A00',([^,]*),/.exec(converted)![1];
  const relation = `#99999=IFCRELDEFINESBYPROPERTIES('0000000000000000000B00',${owner},$,$,(${[wall, neighbour, room].map(id => `#${id}`).join()}),(${sets.join()}));`;
  const s = await open(other.replace(/ENDSEC;(\s*END-ISO)/, `${relation}\nENDSEC;$1`));
  expect(s.store.schemaVersion).toBe('IFC2X3');
  const added = run(s), text = s.save('IFC2X3');
  for (const { definition } of relations(text)) expect(definition).toMatch(/^#\d+$/);
  const file = await open(text);
  for (const id of [element(), added, neighbour]) expect(setsOf(file, id), `#${id}`).toEqual(SETS);
});
