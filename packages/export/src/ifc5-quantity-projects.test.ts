/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15081: a quantity in an IFCX file is converted with the units of the project its element belongs to. */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { declareProjectUnits, extractPropertiesOnDemand, extractQuantitiesOnDemand, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MM, bytesOf, guid } from './__fixtures__/ifcx-property-model.js';
import { Ifc5Exporter } from './ifc5-exporter.js';

const QTO = 'Qto_WallBaseQuantities';
const METRES = '#90=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);';

/** Two projects, the first in metres and the second in `second`. Walls 14 and 24 are one in each, and wall 34 is in none. */
async function twoProjects(second = MM, more = ''): Promise<IfcDataStore> {
  const project = (n: number, assignment: number): string => `#${n}=IFCPROJECT('${guid(n)}',$,'P${n}',$,$,$,$,$,#${assignment});
#${n + 1}=IFCSITE('${guid(n + 1)}',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#${n + 2}=IFCRELAGGREGATES('${guid(n + 2)}',$,$,$,#${n},(#${n + 1}));
#${n + 3}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(n + 3)}',$,$,$,(#${n + 4}),#${n + 1});
#${n + 4}=IFCWALL('${guid(n + 4)}',$,'wall ${n + 4}',$,$,$,$,$,$);`;
  return new IfcParser().parseColumnar(bytesOf(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#3=IFCUNITASSIGNMENT((#80));
#4=IFCUNITASSIGNMENT((${[...second.matchAll(/^(#9\d)=/gm)].map(([, id]) => id)}));
#80=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
${second}
${project(10, 3)}
${project(20, 4)}
#34=IFCWALL('${guid(34)}',$,'wall 34',$,$,$,$,$,$);
#40=IFCQUANTITYLENGTH('Length',$,$,3000.,$);
#41=IFCQUANTITYAREA('NetSideArea',$,$,2000000.,$);
#42=IFCELEMENTQUANTITY('${guid(42)}',$,'${QTO}',$,$,(#40,#41));
#43=IFCRELDEFINESBYPROPERTIES('${guid(43)}',$,$,$,(#14,#24,#34),#42);
${more}
ENDSEC;
END-ISO-10303-21;`), { disableWorkerScan: true });
}

function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(store.properties, 'm');
  view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current));
  return view;
}

/** Wall 24 measured again: 4 m and 9 m². */
function measureAgain(store: IfcDataStore, view: MutablePropertyView): void {
  view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current).map((set) => (id === 24
    ? { ...set, quantities: [{ name: 'Length', type: QuantityType.Length, value: 4 }, { name: 'NetSideArea', type: QuantityType.Area, value: 9 }] } : set)));
  view.setQuantityBaseRevisions(() => [{ entityId: 24, setName: QTO, globalId: guid(42), measured: ['Length', 'NetSideArea'] }]);
}

/** Length and area of each wall as the file has them, and what the export says it left out. */
function exported(store: IfcDataStore, view?: MutablePropertyView): Record<string, unknown> {
  const { content, stats } = new Ifc5Exporter(store, undefined, view).export({ includeGeometry: false, onlyKnownProperties: false, onlyTreeEntities: false });
  const { data } = JSON.parse(content) as { data: Array<{ attributes?: Record<string, unknown> }> };
  const text = (attributes: Record<string, unknown>, name: string): string => {
    const written = attributes[`bsi::ifc::v5a::${QTO}::${name}`] as { value: number; unit?: string } | undefined;
    return written ? `${written.value} ${written.unit}` : '-';
  };
  return {
    ...Object.fromEntries(data.flatMap(({ attributes }) => {
      const name = String(attributes?.['bsi::ifc::prop::Name']);
      return name.startsWith('wall') ? [[name, [text(attributes!, 'Length'), text(attributes!, 'NetSideArea')]]] : [];
    })),
    leftOut: stats.quantitiesLeftOut.map(({ entityId, quantityName, reason }) => `${entityId} ${quantityName}: ${reason}`),
  };
}

const IN_METRES = ['3000 m', '2000000 m²'], IN_MILLIMETRES = ['3 m', '2 m²'];
const NOT_KNOWN = { 'wall 34': ['-', '-'], leftOut: ['34 Length: unknown-unit', '34 NetSideArea: unknown-unit'] };

describe('quantities in a file with several projects (#15081)', () => {
  it('each wall is in the units of its own project, and one without a project is named', async () => {
    const store = await twoProjects();
    const expected = { 'wall 14': IN_METRES, 'wall 24': IN_MILLIMETRES, ...NOT_KNOWN };
    expect(exported(store)).toEqual(expected);
    expect(exported(store, viewOf(store))).toEqual(expected);
  });

  it('a wall without a project is written where all projects have the same units', async () => {
    expect(exported(await twoProjects(METRES))).toEqual({ 'wall 14': IN_METRES, 'wall 24': IN_METRES, 'wall 34': IN_METRES, leftOut: [] });
  });

  it('for a wall without a project, m² declared in one project and following from metres in the other are the same', async () => {
    const store = await twoProjects(`${METRES}\n#91=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`), view = viewOf(store);
    expect(exported(store, view)).toMatchObject({ 'wall 34': IN_METRES, leftOut: [] });
    // The second project names its area unit, so only the first one's areas follow the edited length unit.
    view.setPositionalAttribute(80, 2, '.CENTI.');
    expect(exported(store, view)).toEqual({ 'wall 14': ['30 m', '200 m²'], 'wall 24': IN_METRES, ...NOT_KNOWN });
  });

  it('a wall the session moved into another project is in the units of that one', async () => {
    const store = await twoProjects(), view = viewOf(store);
    view.setPositionalAttribute(13, 5, '#21');
    expect(exported(store, view)).toEqual({ 'wall 14': IN_MILLIMETRES, 'wall 24': IN_MILLIMETRES, ...NOT_KNOWN });
  });

  it('an edited unit counts for the walls of its project only', async () => {
    const store = await twoProjects(), view = viewOf(store);
    view.setPositionalAttribute(90, 2, '.CENTI.');
    expect(exported(store, view)).toEqual({ 'wall 14': IN_METRES, 'wall 24': ['30 m', '200 m²'], ...NOT_KNOWN });
  });

  it('a value the user gives a wall is in the units of its project', async () => {
    const store = await twoProjects(), view = viewOf(store);
    view.setQuantity(24, QTO, 'Length', 5000, QuantityType.Length);
    expect(exported(store, view)).toMatchObject({ 'wall 14': IN_METRES, 'wall 24': ['5 m', '2 m²'] });
  });

  it('a value the session measured is in the units it measures with, those of the first project', async () => {
    const store = await twoProjects(), view = viewOf(store);
    measureAgain(store, view);
    expect(exported(store, view)).toEqual({ 'wall 14': IN_METRES, 'wall 24': ['4 m', '9 m²'], ...NOT_KNOWN });
  });

  it('without that project, a measured value and one typed over it are named, not taken for the units of another', async () => {
    const store = await twoProjects(), view = viewOf(store);
    measureAgain(store, view);
    view.setQuantity(24, QTO, 'NetSideArea', 9, QuantityType.Area);
    view.deleteEntity(10);
    expect(exported(store, view)).toMatchObject({ 'wall 24': ['-', '-'], leftOut: expect.arrayContaining(['24 Length: unknown-unit', '24 NetSideArea: unknown-unit']) });
  });

  /** A wall type with the quantities, and `walls` as its elements. */
  const typeOf = (walls: string): string => `#50=IFCWALLTYPE('${guid(50)}',$,'wall type',$,$,(#42),$,$,$,.NOTDEFINED.);
#51=IFCRELDEFINESBYTYPE('${guid(51)}',$,$,$,(${walls}),#50);`;

  it('a type is in the units of the project its elements are in now, whether or not a unit was edited', async () => {
    const store = await twoProjects(MM, typeOf('#14')), view = viewOf(store);
    expect(exported(store, view)).toMatchObject({ 'wall type': IN_METRES });
    view.setPositionalAttribute(51, 4, ['#24']);
    expect(exported(store, view)).toMatchObject({ 'wall type': IN_MILLIMETRES });
    view.setPositionalAttribute(90, 2, '.CENTI.');
    expect(exported(store, view)).toMatchObject({ 'wall type': ['30 m', '200 m²'] });
  });

  it('a record the session made a project counts as one', async () => {
    const store = await twoProjects(MM, `#60=IFCPROJECTLIBRARY('${guid(60)}',$,'L',$,$,$,$,$,#4);`), view = viewOf(store);
    view.setEntityType(60, 'IFCPROJECT');
    view.setPositionalAttribute(12, 4, '#60');
    expect(exported(store, view)).toMatchObject({ 'wall 14': IN_MILLIMETRES, 'wall 24': IN_MILLIMETRES });
  });
});

describe('a changes-only file over a source with several projects (#15081)', () => {
  const SPAN = `#60=IFCPROPERTYSINGLEVALUE('Span',$,IFCLENGTHMEASURE(3000.),$);
#61=IFCPROPERTYSET('${guid(61)}',$,'Pset_Own',$,(#60));
#62=IFCRELDEFINESBYPROPERTIES('${guid(62)}',$,$,$,(#14,#24,#34),#61);`;
  const SPAN_KEY = 'bsi::ifc::v5a::Pset_Own::Span', LENGTH_KEY = `bsi::ifc::v5a::${QTO}::Length`;

  it.each<[string, (view: MutablePropertyView) => void, unknown]>([
    ['left its project', (view) => { view.deleteEntity(23); }, undefined],
    ['is below a site that left its project', (view) => { view.deleteEntity(22); }, undefined],
    ['moved into the other project', (view) => { view.setPositionalAttribute(23, 5, '#11'); }, 3000],
    ['is as it was', () => {}, 3],
  ])('a wall that %s has the values of a full export', async (_, edit, value) => {
    const store = await twoProjects(MM, SPAN), view = viewOf(store);
    view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
    const wall = (changed: MutablePropertyView | undefined, changesOnly = false): Record<string, unknown> => {
      const { content } = new Ifc5Exporter(store, undefined, changed).export({ includeGeometry: false, onlyKnownProperties: false, onlyTreeEntities: false,
        ...(changesOnly ? { changesOnly, visibleOnly: true, isolatedEntityIds: new Set([24]) } : {}) });
      const { data } = JSON.parse(content) as { data: Array<{ attributes?: Record<string, unknown> }> };
      return data.find(({ attributes }) => attributes?.['bsi::ifc::prop::Name'] === 'wall 24')!.attributes!;
    };
    const source = wall(undefined);
    expect([source[LENGTH_KEY], source[SPAN_KEY]]).toMatchObject([{ value: 3 }, { value: 3 }]);
    edit(view);
    const full = wall(view);
    const over = Object.fromEntries(Object.entries({ ...source, ...wall(view, true) }).filter(([, now]) => now !== null));
    expect(over).toEqual(full);
    expect([LENGTH_KEY, SPAN_KEY].map((key) => (full[key] as { value: number } | undefined)?.value)).toEqual([value, value]);
  });
});

describe('quantities of a model without its source text (#15081)', () => {
  /** One project in millimetres with an area unit of its own: 7.25 is m² there, and not mm². */
  async function withoutSource(change: (store: IfcDataStore) => void = () => {}, more = ''): Promise<IfcDataStore> {
    const store = await new IfcParser().parseColumnar(bytesOf(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
${MM}
#91=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#3=IFCUNITASSIGNMENT((#90,#91));
${more}
#14=IFCWALL('${guid(14)}',$,'wall 14',$,$,$,$,$,$);
#40=IFCQUANTITYLENGTH('Length',$,$,3000.,$);
#41=IFCQUANTITYAREA('NetSideArea',$,$,7.25,$);
#42=IFCELEMENTQUANTITY('${guid(42)}',$,'${QTO}',$,$,(#40,#41));
#43=IFCRELDEFINESBYPROPERTIES('${guid(43)}',$,$,$,(#14),#42);
ENDSEC;
END-ISO-10303-21;`), { disableWorkerScan: true });
    const sets = extractQuantitiesOnDemand(store, 14);
    const gone: IfcDataStore = { ...store, source: new Uint8Array(0) as unknown as IfcDataStore['source'], onDemandQuantityMap: undefined,
      quantities: { ...store.quantities!, getForEntity: (id: number) => (id === 14 ? sets : []) } as IfcDataStore['quantities'] };
    change(gone);
    return gone;
  }

  it('its lengths are written, and an area is named, since the file may have declared another unit for it', async () => {
    expect(exported(await withoutSource())).toEqual({ 'wall 14': ['3 m', '-'], leftOut: ['14 NetSideArea: unknown-unit'] });
  });

  it('a length is named too where nobody read the length unit', async () => {
    expect(exported(await withoutSource((store) => { store.lengthUnitSource = 'default'; }))).toEqual(
      { 'wall 14': ['-', '-'], leftOut: ['14 Length: unknown-unit', '14 NetSideArea: unknown-unit'] });
  });

  const stated = ({ entityIndex }: IfcDataStore): void => declareProjectUnits(entityIndex, new Map([
    ['LENGTHUNIT', { symbol: 'mm', siScale: 0.001 }], ['AREAUNIT', { symbol: 'm²', siScale: 1 }]]));
  const NOTHING_KNOWN = { 'wall 14': ['-', '-'], leftOut: ['14 Length: unknown-unit', '14 NetSideArea: unknown-unit'] };

  it('units that were stated for the model count', async () => {
    expect(exported(await withoutSource(stated))).toEqual({ 'wall 14': ['3 m', '7.25 m²'], leftOut: [] });
  });

  it('stated units say nothing about several projects, nor about units the session edited', async () => {
    const second = `#2=IFCPROJECT('${guid(2)}',$,'Other',$,$,$,$,$,#3);`;
    expect(exported(await withoutSource(stated, second))).toEqual(NOTHING_KNOWN);
    const store = await withoutSource(stated), view = new MutablePropertyView(null, 'm');
    view.setPositionalAttribute(3, 0, ['#90']);
    expect(exported(store, view)).toEqual(NOTHING_KNOWN);
  });

  it.each<[string, (view: MutablePropertyView) => unknown]>([
    ['edited', (view) => view.setPositionalAttribute(90, 2, '.CENTI.')], ['deleted', (view) => view.deleteEntity(90)],
  ])('nor does the size of a unit count that the session has %s', async (_, edit) => {
    for (const state of [stated, undefined]) {
      const store = await withoutSource(state), view = new MutablePropertyView(null, 'm');
      edit(view);
      expect(exported(store, view)).toEqual(NOTHING_KNOWN);
    }
  });
});

describe('an area unit after an edit (#15081)', () => {
  const AREA = '#91=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);';
  const reads = async (second: string, edit: (view: MutablePropertyView) => void): Promise<unknown> => {
    const store = await twoProjects(second), view = viewOf(store);
    edit(view);
    return (exported(store, view) as Record<string, string[]>)['wall 24'];
  };

  it('one of its own counts although the length unit is gone', async () => {
    expect(await reads(`${MM}\n${AREA}`, (view) => { view.deleteEntity(90); view.setPositionalAttribute(91, 2, '.DECI.'); })).toEqual(['-', '20000 m²']);
  });

  it('the length unit does not stand in for one that is deleted or cannot be read', async () => {
    expect(await reads(`${MM}\n${AREA}`, (view) => { view.deleteEntity(91); })).toEqual(['3 m', '-']);
    const unreadable = `#91=IFCCONVERSIONBASEDUNIT(#99,.AREAUNIT.,'PLOT',#98);`;
    expect(await reads(`${MM}\n${unreadable}`, (view) => { view.setPositionalAttribute(90, 2, '.CENTI.'); })).toEqual(['30 m', '-']);
    expect(await reads(MM, (view) => { view.setPositionalAttribute(90, 2, '.CENTI.'); })).toEqual(['30 m', '200 m²']);
  });
});
