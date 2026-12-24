/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15039: an IFCX export writes the quantities as the session has them, or names them. */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, extractQuantitiesOnDemand, IfcParser, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';

const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;
const SQUARE_AND_CUBIC_METRES = `#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);`;

/** A wall of 2700.1 mm. Its width names centimetres itself, and `Layers` groups other quantities. */
async function model(units = SQUARE_AND_CUBIC_METRES, assigned = '#2,#4,#5'): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((${assigned}));
${units}
#6=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);
#20=IFCWALL('${guid(20)}',$,'wall',$,$,$,$,$,$);
#30=IFCQUANTITYLENGTH('Length',$,$,2700.1,$);
#31=IFCQUANTITYLENGTH('Width',$,#6,57.,$);
#32=IFCQUANTITYAREA('NetSideArea',$,$,7.25,$);
#35=IFCELEMENTQUANTITY('${guid(35)}',$,'Qto_WallBaseQuantities',$,$,(#30,#31,#32));
#36=IFCRELDEFINESBYPROPERTIES('${guid(36)}',$,$,$,(#20),#35);
#40=IFCQUANTITYLENGTH('Thickness',$,$,100.,$);
#41=IFCPHYSICALCOMPLEXQUANTITY('Layers',$,(#40),'layer',$,$);
#42=IFCELEMENTQUANTITY('${guid(42)}',$,'Assembly',$,$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('${guid(43)}',$,$,$,(#20),#42);
ENDSEC;
END-ISO-10303-21;`).buffer as ArrayBuffer, { disableWorkerScan: true });
}

type Reader = 'session' | 'none';
function viewOf(store: IfcDataStore, reader: Reader = 'session'): MutablePropertyView {
  const view = new MutablePropertyView(store.properties, 'm');
  if (reader === 'session') view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current));
  return view;
}

const PREFIX = 'bsi::ifc::v5a::';
/** What the file has and what the export says it lacks, for the wall. */
function exported(store: IfcDataStore, view: MutablePropertyView | null, options = {}): { file: Record<string, string>; leftOut: string[] } {
  const { content, stats } = new Ifc5Exporter(store, null, view ?? undefined).export({ onlyKnownProperties: false, onlyTreeEntities: false, ...options });
  const nodes = (JSON.parse(content) as { data: { attributes?: Record<string, { value: number; unit?: string }> }[] }).data;
  const attributes = nodes.flatMap((node) => Object.entries(node.attributes ?? {})).filter(([key]) => key.startsWith(PREFIX));
  return {
    file: Object.fromEntries(attributes.map(([key, { value, unit }]) => [key.slice(PREFIX.length), `${value} ${unit}`])),
    leftOut: stats.quantitiesLeftOut.map(({ setName, quantityName, reason }) => `${setName}.${quantityName}: ${reason}`),
  };
}
const FILE = { 'Qto_WallBaseQuantities::Length': '2.7001 m', 'Qto_WallBaseQuantities::Width': '0.57 m', 'Qto_WallBaseQuantities::NetSideArea': '7.25 m²' };
const LAYERS = 'Assembly.Layers: grouped';

describe('quantities of the session in an IFCX export (#15039)', () => {
  it.each<Reader>(['session', 'none'])('an edited record of a quantity: the new value, and the old one without the edits (reader: %s)', async (reader) => {
    const store = await model();
    const view = viewOf(store, reader);
    view.setPositionalAttribute(30, 3, 5000);
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '5 m' }, leftOut: [LAYERS] });
    expect(exported(store, view, { applyMutations: false })).toEqual({ file: FILE, leftOut: [LAYERS] });
  });

  it('an edit in the quantity panel comes on top of an edited record', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setPositionalAttribute(30, 3, 5000);
    view.setQuantity(20, 'Qto_WallBaseQuantities', 'Length', 6000, QuantityType.Length);
    expect(exported(store, view).file['Qto_WallBaseQuantities::Length']).toBe('6 m');
  });

  it('an edited project unit counts for the quantities without a unit of their own', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setPositionalAttribute(2, 2, '.CENTI.');
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '27.001 m' }, leftOut: [LAYERS] });
    expect(exported(store, view, { applyMutations: false })).toEqual({ file: FILE, leftOut: [LAYERS] });
  });

  it('an edited length unit counts for areas too, where the project has no unit for them', async () => {
    const store = await model('', '#2');
    expect(exported(store, viewOf(store)).file['Qto_WallBaseQuantities::NetSideArea']).toBe('0.00000725 m²');
    const view = viewOf(store);
    view.setPositionalAttribute(2, 2, '.CENTI.');
    expect(exported(store, view).file['Qto_WallBaseQuantities::NetSideArea']).toBe('0.000725 m²');
  });

  it('the edited unit of one quantity', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setPositionalAttribute(6, 2, '.DECI.');
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Width': '5.7 m' }, leftOut: [LAYERS] });
  });

  it('a project unit that is gone after an edit: only the quantity with a unit of its own is written', async () => {
    const store = await model();
    const view = viewOf(store);
    expect(view.deleteEntity(2)).toBe(true);
    expect(exported(store, view)).toEqual({
      file: { 'Qto_WallBaseQuantities::Width': '0.57 m' },
      leftOut: ['Qto_WallBaseQuantities.Length: unknown-unit', 'Qto_WallBaseQuantities.NetSideArea: unknown-unit', LAYERS],
    });
  });

  it('a new name of the project is no edit of its units', async () => {
    // The assignment names two length units. The first one counts, as before the edit.
    const store = await model(SQUARE_AND_CUBIC_METRES, '#2,#6,#4,#5');
    const view = viewOf(store);
    view.setAttribute(1, 'Name', 'Renamed');
    expect(exported(store, view)).toEqual({ file: FILE, leftOut: [LAYERS] });
  });

  it('a set whose record was edited to something unreadable: its quantities are named', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setPositionalAttribute(35, 5, 'nothing');
    expect(exported(store, view)).toEqual({ file: {}, leftOut: [...['Length', 'Width', 'NetSideArea'].map((name) => `Qto_WallBaseQuantities.${name}: unreadable`), LAYERS] });
  });

  it('a group of quantities is named as long as the session has it', async () => {
    const store = await model();
    expect(exported(store, null)).toEqual({ file: FILE, leftOut: [LAYERS] });
    const view = viewOf(store);
    view.setPositionalAttribute(41, 0, 'Shells');
    expect(exported(store, view).leftOut).toEqual(['Assembly.Shells: grouped']);
    view.deleteEntity(42);
    expect(exported(store, view)).toEqual({ file: FILE, leftOut: [] });
  });

  it('a new element has the quantities its session gives it', async () => {
    const store = await model();
    const view = new MutablePropertyView(store.properties, 'm');
    const { expressId } = view.createEntity('IFCWALL', [guid(90), null, 'new', null, null, null, null, null, null]);
    view.setQuantityExtractor((id, current) => id === expressId
      ? [{ name: 'Measured', quantities: [{ name: 'Length', type: QuantityType.Length, value: 5000 }] }] : extractQuantitiesOnDemand(store, id, current));
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Measured::Length': '5 m' }, leftOut: [LAYERS] });
  });

  it('a model opened from IFCX: an edit counts, and nothing is measured again', async () => {
    const buffer = new TextEncoder().encode(new Ifc5Exporter(await model()).export({ onlyKnownProperties: false, onlyTreeEntities: false }).content).buffer as ArrayBuffer;
    const store = buildIfcxDataStore(await parseIfcx(buffer), buffer);
    const wall = Array.from(store.entities.expressId).find((id) => store.entities.getName(id) === 'wall')!;
    for (const reader of ['session', 'none'] as const) {
      const view = viewOf(store, reader);
      expect(exported(store, view)).toEqual({ file: FILE, leftOut: [] });
      view.setQuantity(wall, 'Qto_WallBaseQuantities', 'Length', 5, QuantityType.Length, 'm');
      expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '5 m' }, leftOut: [] });
    }
  });
});
