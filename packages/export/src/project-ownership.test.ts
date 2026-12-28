/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A re-mesh subgraph of a file with several projects says which project owns
 * each product (#14634). The mesher follows the relations down from every
 * project, so each test reads the owner back from the re-parsed buffer.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { RelationshipType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { serializeEntitySubgraph } from './entity-subgraph.js';

/** Millimetres. First in the file, with the higher id. */
const FIRST = 50;
/** Metres. */
const SECOND = 1;
const WALL_OF_FIRST = 100;
const WALL = 200;
const OPENING = 210;
const DOOR = 220;
const PART = 240;
const WALL_TYPE = 250;
const UNPLACED = 260;

const guid = (n: number): string => `'${String(n).padStart(22, '0')}'`;

const FIRST_PROJECT = `#${FIRST}=IFCPROJECT(${guid(50)},$,'mm',$,$,$,$,(#20),#10);
#51=IFCSITE(${guid(51)},$,'S1',$,$,#23,$,$,.ELEMENT.,$,$,$,$,$);
#52=IFCRELAGGREGATES(${guid(52)},$,$,$,#50,(#51));
#53=IFCBUILDINGSTOREY(${guid(53)},$,'L1',$,$,#23,$,$,.ELEMENT.,0.);
#54=IFCRELAGGREGATES(${guid(54)},$,$,$,#51,(#53));
#55=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(55)},$,$,$,(#100),#53);
#100=IFCWALL(${guid(100)},$,'W1',$,$,#23,$,$,$);
`;

const REST = `#${SECOND}=IFCPROJECT(${guid(1)},$,'m',$,$,$,$,(#20),#12);
#2=IFCSITE(${guid(2)},$,'S2',$,$,#23,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCRELAGGREGATES(${guid(3)},$,$,$,#1,(#2));
#4=IFCBUILDINGSTOREY(${guid(4)},$,'L2',$,$,#23,$,$,.ELEMENT.,0.);
#5=IFCRELAGGREGATES(${guid(5)},$,$,$,#2,(#4));
#6=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(6)},$,$,$,(#200),#4);
#7=IFCRELDECLARES(${guid(7)},$,$,$,#1,(#250));
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#12=IFCUNITASSIGNMENT((#13));
#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#23=IFCLOCALPLACEMENT($,#21);
#200=IFCWALL(${guid(200)},$,'W2',$,$,#23,$,$,$);
#210=IFCOPENINGELEMENT(${guid(210)},$,'O',$,$,#23,$,$,.OPENING.);
#211=IFCRELVOIDSELEMENT(${guid(211)},$,$,$,#200,#210);
#220=IFCDOOR(${guid(220)},$,'D',$,$,#23,$,$,2.,1.,$,$,$);
#221=IFCRELFILLSELEMENT(${guid(221)},$,$,$,#210,#220);
#240=IFCBUILDINGELEMENTPART(${guid(240)},$,'Part',$,$,#23,$,$,$);
#241=IFCRELAGGREGATES(${guid(241)},$,$,$,#200,(#240));
#250=IFCWALLTYPE(${guid(250)},$,'T',$,$,$,$,$,$,.STANDARD.);
#260=IFCWALL(${guid(260)},$,'Unplaced',$,$,#23,$,$,$);
`;

function file(data: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('m.ifc','2026-12-28T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${data}ENDSEC;
END-ISO-10303-21;`;
}

async function parse(text: string | Uint8Array): Promise<IfcDataStore> {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new IfcParser().parseColumnar(buffer);
}

function withEditor(store: IfcDataStore): { view: MutablePropertyView; editor: StoreEditor } {
  const view = new MutablePropertyView(null, 'm');
  return { view, editor: new StoreEditor(store, view) };
}

/** The project a load would read `id` in: the earliest one in the file that a
 *  climb reaches, else the first project of the file. */
function projectOf(store: IfcDataStore, id: number): number {
  const at = (project: number) => store.entityIndex.byId.get(project)?.byteOffset ?? Infinity;
  const inFileOrder = [...(store.entityIndex.byType.get('IFCPROJECT') ?? [])].sort((a, b) => at(a) - at(b));
  const climbed = new Set([id]);
  for (const child of climbed) {
    if (inFileOrder.includes(child)) continue;
    for (const type of [RelationshipType.ContainsElements, RelationshipType.Aggregates, RelationshipType.VoidsElement,
      RelationshipType.FillsElement, RelationshipType.Declares]) {
      for (const parent of store.relationships.getRelated(child, type, 'inverse')) climbed.add(parent);
    }
  }
  return inFileOrder.find((project) => climbed.has(project)) ?? inFileOrder[0];
}

async function remeshed(store: IfcDataStore, view: MutablePropertyView | null, ...targets: number[]) {
  const sub = serializeEntitySubgraph(store, view, { targets: new Set(targets) });
  expect(sub.unreadable).toEqual([]);
  return { ids: sub.ids, text: new TextDecoder().decode(sub.bytes), back: await parse(sub.bytes) };
}

describe('the project of a re-meshed product (#14634)', () => {
  it('is its own, for each way a project hands a product down', async () => {
    const store = await parse(file(FIRST_PROJECT + REST));
    for (const id of [WALL, OPENING, DOOR, PART, WALL_TYPE]) {
      expect(projectOf(store, id), `#${id} in the file`).toBe(SECOND);
      const { back, ids } = await remeshed(store, null, id);
      expect(projectOf(back, id), `#${id} on its own`).toBe(SECOND);
      expect(ids.has(4), 'no storey is pulled in').toBe(false);
      expect(ids.has(6), 'nor its containment').toBe(false);
    }
    const { back } = await remeshed(store, null, WALL_OF_FIRST);
    expect(projectOf(back, WALL_OF_FIRST)).toBe(FIRST);
  });

  it('is told apart when products of both projects are meshed together', async () => {
    const store = await parse(file(FIRST_PROJECT + REST));
    const { back } = await remeshed(store, null, WALL, WALL_OF_FIRST, DOOR);
    expect(projectOf(back, WALL)).toBe(SECOND);
    expect(projectOf(back, DOOR)).toBe(SECOND);
    expect(projectOf(back, WALL_OF_FIRST)).toBe(FIRST);
  });

  it('keeps the projects in file order, so an unplaced product still reads in the first', async () => {
    const store = await parse(file(FIRST_PROJECT + REST));
    const { back, text } = await remeshed(store, null, UNPLACED);
    expect(text.indexOf(`#${FIRST}=IFCPROJECT`)).toBeGreaterThan(0);
    expect(text.indexOf(`#${FIRST}=IFCPROJECT`)).toBeLessThan(text.indexOf(`#${SECOND}=IFCPROJECT`));
    expect(projectOf(store, UNPLACED)).toBe(FIRST);
    expect(projectOf(back, UNPLACED)).toBe(FIRST);
  });

  it('is the earlier one in the file when two projects reach the product', async () => {
    const both = REST.replace('(#200),#4);', `(#200),#4);\n#8=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(8)},$,$,$,(#200),#53);`);
    const store = await parse(file(FIRST_PROJECT + both));
    expect(projectOf(store, WALL)).toBe(FIRST);
    const { back } = await remeshed(store, null, WALL);
    expect(projectOf(back, WALL)).toBe(FIRST);
  });

  it('follows the edits of the session', async () => {
    const store = await parse(file(FIRST_PROJECT + REST));
    const { view, editor } = withEditor(store);
    // The containment of the first project's wall now names a storey of the second.
    editor.setPositionalAttribute(55, 5, '#4');
    const wall = editor.addEntity('IfcWall', ['1wall000000000000000000', null, 'New', null, null, '#23', null, null, null]).expressId;
    editor.addEntity('IfcRelContainedInSpatialStructure', ['1cont000000000000000000', null, null, null, [`#${wall}`], '#4']);

    expect(projectOf((await remeshed(store, view, WALL_OF_FIRST)).back, WALL_OF_FIRST)).toBe(SECOND);
    expect(projectOf((await remeshed(store, view, wall)).back, wall)).toBe(SECOND);
    editor.removeEntity(6);
    expect(projectOf((await remeshed(store, view, WALL)).back, WALL)).toBe(FIRST);
  });

  it('is not written for a file with one project', async () => {
    const store = await parse(file(REST));
    const { text, ids } = await remeshed(store, null, WALL);
    expect(ids.has(WALL)).toBe(true);
    expect(text).not.toContain('IFCRELAGGREGATES');
  });
});
