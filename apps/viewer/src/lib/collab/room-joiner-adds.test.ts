/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14903: someone who joined a shared room could not add an element. Their model is rebuilt from the room, which had
 * the elements of the file, but not the records without a GlobalId that a new element refers to.
 *
 * Every file here has a storey that is moved and turned, under a building that is too, so an element that lost a part
 * of that would be elsewhere.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { AuthoredElement } from '@/store/slices/authoredElement.js';
import { joinRoom, leaveRoom, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { pathForEntity } from './entity-paths.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from './schema-attribute-names.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const PLACED = '0storey000000000000000', UNPLACED = '1storey000000000000000';
const UNITS = {
  metre: { scale: 1, records: ['#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'] },
  millimetre: { scale: 1000, records: ['#8=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'] },
  foot: { scale: 1 / 0.3048, records: [
    '#8=IFCCONVERSIONBASEDUNIT(#80,.LENGTHUNIT.,\'FOOT\',#81);', '#80=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);',
    '#81=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#82);', '#82=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  ] },
};

/** The building stands at (10, 20); the storey is 3 m above, turned by a quarter. */
function fileOf(schema: Schema = 'IFC4', unit: keyof typeof UNITS = 'metre'): string {
  const { scale, records } = UNITS[unit], owner = schema === 'IFC2X3' ? '#2' : '$';
  const length = (metres: number) => (metres * scale).toFixed(6);
  return stepFile([
    `#1=IFCPROJECT('0proj00000000000000000',${owner},'P',$,$,$,$,(#7),#9);`,
    '#2=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,1700000000);', "#3=IFCPERSONANDORGANIZATION(#30,#31,$);", "#30=IFCPERSON($,'Doe','Jo',$,$,$,$,$);",
    "#31=IFCORGANIZATION($,'Office',$,$,$);", "#4=IFCAPPLICATION(#31,'1','Tool','tool');",
    '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
    "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);", '#9=IFCUNITASSIGNMENT((#8));', ...records,
    "#70=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#7,$,.MODEL_VIEW.,$);",
    "#71=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,#7,$,.GRAPH_VIEW.,$);",
    `#10=IFCCARTESIANPOINT((${length(10)},${length(20)},0.));`, '#11=IFCAXIS2PLACEMENT3D(#10,$,$);', '#12=IFCLOCALPLACEMENT($,#11);',
    `#13=IFCCARTESIANPOINT((0.,0.,${length(3)}));`, '#14=IFCDIRECTION((0.,0.,1.));', '#15=IFCDIRECTION((0.,1.,0.));',
    '#16=IFCAXIS2PLACEMENT3D(#13,#14,#15);', '#17=IFCLOCALPLACEMENT(#12,#16);',
    `#40=IFCBUILDING('0bldg00000000000000000',${owner},'House',$,$,#12,$,$,.ELEMENT.,$,$,$);`,
    `#41=IFCBUILDINGSTOREY('${PLACED}',${owner},'Placed',$,$,#17,$,$,.ELEMENT.,${length(3)});`,
    `#42=IFCBUILDINGSTOREY('${UNPLACED}',${owner},'Unplaced',$,$,$,$,$,.ELEMENT.,${length(6)});`,
    `#50=IFCRELAGGREGATES('0relagg000000000000000',${owner},$,$,#1,(#40));`,
    `#51=IFCRELAGGREGATES('1relagg000000000000000',${owner},$,$,#40,(#41,#42));`,
  ], schema);
}

const named = { Name: 'New', Description: 'Added', ObjectType: 'Type A' }, tagged = { ...named, Tag: 'T1' };
const line = { Start: [1, 0, 0] as [number, number, number], End: [5, 0, 0] as [number, number, number] };
const WALL: AuthoredElement = { kind: 'wall', params: { ...tagged, ...line, Thickness: 0.2, Height: 2.5 } };
const ELEMENTS: AuthoredElement[] = [
  WALL,
  { kind: 'column', params: { ...tagged, Position: [1, 2, 0], Width: 0.3, Depth: 0.3, Height: 3 } },
  { kind: 'slab', params: { ...tagged, Position: [1, 2, 0], Width: 4, Depth: 3, Thickness: 0.2 } },
  { kind: 'beam', params: { ...tagged, ...line, Width: 0.2, Height: 0.4 } },
  { kind: 'member', params: { ...tagged, ...line, Width: 0.1, Height: 0.1 } },
  { kind: 'plate', params: { ...tagged, Position: [1, 2, 0], Width: 1, Depth: 1, Thickness: 0.02 } },
  { kind: 'door', params: { ...tagged, Position: [1, 2, 0], Width: 0.9, Height: 2.1 } },
  { kind: 'window', params: { ...tagged, Position: [1, 2, 1], Width: 1.2, Height: 1.2 } },
  { kind: 'space', params: { ...named, Position: [1, 2, 0], Width: 4, Depth: 3, Height: 3 } },
  { kind: 'roof', params: { ...tagged, Position: [1, 2, 0], Width: 4, Depth: 3, Thickness: 0.2 } },
];

type Room = Awaited<ReturnType<typeof joinRoom>>;
const state = () => useViewerStore.getState();

/** Adds with the tool. Returns the GlobalId of the element. */
async function add(room: Room, element: AuthoredElement, storey = PLACED): Promise<string> {
  const result = tryAdd(room, element, storey);
  assert.ok('expressId' in result, 'error' in result ? result.error : '');
  await settleRemesh();
  return pathForEntity(room.store(), result.expressId)!.split('/').pop()!;
}
function tryAdd(room: Room, element: AuthoredElement, storey = PLACED): { expressId: number } | { error: string } {
  const action = Reflect.get(state(), `add${element.kind[0].toUpperCase()}${element.kind.slice(1)}`) as (m: string, s: number, p: unknown) => { expressId: number };
  return action(room.modelId, room.id(storey), element.params);
}

const byGuid = (file: IfcDataStore, guid: string): number => {
  const id = file.entities.getExpressIdByGlobalId(guid);
  assert.ok(id > 0, `${guid} is in the file`);
  return id;
};

/** A record with everything it refers to in place of the references, and without identities of its own. */
function written(file: IfcDataStore, id: number): unknown {
  const record = file.getEntity(id);
  assert.ok(record, `#${id} is in the file`);
  const names = attributeNamesForStore(file, record.type), refers = referenceAttributeSlotsForStore(file, record.type);
  const expand = (value: unknown): unknown => typeof value === 'number' ? written(file, value) : Array.isArray(value) ? value.map(expand) : value;
  return [record.type.toUpperCase(), ...record.attributes.map((value, i) => names[i] === 'GlobalId' ? 'guid' : refers[i] ? expand(value) : value)];
}

/** The element as it is in the owner's file, and the storey that has it. */
async function inOwnersFile(room: Room, guid: string) {
  const file = await room.file(), id = byGuid(file, guid);
  const holders = ['IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELAGGREGATES'].flatMap((type) => file.getEntitiesByType(type))
    .filter(({ attributes }) => attributes.slice(4).some((value) => Array.isArray(value) && value.includes(id)));
  return { element: written(file, id), holders: holders.map((holder) => written(file, holder.expressId)) };
}

let mesher: ReturnType<typeof installScriptedMesher>;
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); leaveRoom(); mesher.restore(); });

describe('someone who joined a shared room adds an element (#14903)', () => {
  for (const [schema, unit] of [['IFC4', 'metre'], ['IFC2X3', 'millimetre'], ['IFC4X3', 'foot']] as const) {
    for (const element of ELEMENTS) {
      it(`${element.kind}, ${schema} in ${unit}: the owner's file gets what it gets when the owner adds it`, async () => {
        const file = fileOf(schema, unit), joined = await joinRoom(file, { schema });
        const byJoiner = await inOwnersFile(joined, await add(joined, element));
        leaveRoom();
        const owner = await joinRoom(file, { schema, owner: true });
        assert.deepEqual(byJoiner, await inOwnersFile(owner, await add(owner, element)));
        assert.equal(byJoiner.holders.length, 1, 'it is on the storey');
      });
    }
  }
});
