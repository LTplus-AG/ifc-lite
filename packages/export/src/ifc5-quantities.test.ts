/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14955: an IFCX export left out every quantity and did not say so. */

import { describe, expect, it } from 'vitest';
import {
  EntityTableBuilder, PropertyTableBuilder, QuantityTableBuilder, QuantityType,
  RelationshipGraphBuilder, StringTable, type Quantity,
} from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import {
  EMPTY_SOURCE_BYTES, buildIfcxDataStore, buildTabularDataStore,
  extractQuantitiesOnDemand, IfcParser, parseIfcx, type IfcDataStore,
} from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';

const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;
const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const readIfcx = async (text: string): Promise<IfcDataStore> => buildIfcxDataStore(await parseIfcx(bytesOf(text)), bytesOf(text));

const MM = '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);';
const SQUARE_AND_CUBIC_METRES = `#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);`;
/** One wall with a standard and a custom quantity set, in a model whose length unit is #2. */
async function model(length = MM, more = '', others = SQUARE_AND_CUBIC_METRES, assigned = '#2,#4,#5'): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(bytesOf(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
${length}
#3=IFCUNITASSIGNMENT((${assigned}));
${others}
#6=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);
#20=IFCWALL('${guid(20)}',$,'wall',$,$,$,$,$,$);
#30=IFCQUANTITYLENGTH('Length',$,$,2700.1,$);
#31=IFCQUANTITYLENGTH('Width',$,#6,57.,$);
#32=IFCQUANTITYAREA('NetSideArea',$,$,7.25,$);
#33=IFCQUANTITYVOLUME('GrossVolume',$,$,1.5,$);
#34=IFCQUANTITYWEIGHT('GrossWeight',$,$,2400.,$);
#35=IFCELEMENTQUANTITY('${guid(35)}',$,'Qto_WallBaseQuantities',$,$,(#30,#31,#32,#33,#34));
#36=IFCRELDEFINESBYPROPERTIES('${guid(36)}',$,$,$,(#20),#35);
#40=IFCQUANTITYTIME('Curing',$,$,3600.,$);
#41=IFCQUANTITYCOUNT('Bricks',$,$,812.,$);
#42=IFCELEMENTQUANTITY('${guid(42)}',$,'Site data',$,$,(#40,#41));
#43=IFCRELDEFINESBYPROPERTIES('${guid(43)}',$,$,$,(#20),#42);
${more}
ENDSEC;
END-ISO-10303-21;`), { disableWorkerScan: true });
}

const viewOf = (store: IfcDataStore): MutablePropertyView => {
  const view = new MutablePropertyView(store.properties, 'm');
  view.setQuantityExtractor((id) => extractQuantitiesOnDemand(store, id));
  return view;
};
/** The quantities of the wall, as `set.name = value unit (type)`. */
const quantities = ({ entities, quantities: table }: IfcDataStore): string[] => {
  const wall = Array.from(entities.expressId).find((id) => entities.getName(id) === 'wall')!;
  return table!.getForEntity(wall).flatMap(({ name, quantities: rows }) => rows.map((q) => `${name}.${q.name} = ${q.value}${q.unit ? ` ${q.unit}` : ''} (${QuantityType[q.type]})`)).sort();
};
const wallAttributes = (content: string): Record<string, unknown> =>
  (JSON.parse(content) as { data: { attributes?: Record<string, unknown> }[] }).data.find(({ attributes }) => attributes?.['bsi::ifc::prop::Name'] === 'wall')!.attributes!;
const all = { onlyKnownProperties: false, onlyTreeEntities: false } as const;
const known = { onlyTreeEntities: false } as const;
const ALL = [
  'Qto_WallBaseQuantities.GrossVolume = 1.5 m³ (Volume)', 'Qto_WallBaseQuantities.GrossWeight = 2400 kg (Weight)', 'Qto_WallBaseQuantities.Length = 2.7001 m (Length)',
  'Qto_WallBaseQuantities.NetSideArea = 7.25 m² (Area)', 'Qto_WallBaseQuantities.Width = 0.57 m (Length)', 'Site data.Bricks = 812 (Count)', 'Site data.Curing = 3600 s (Time)',
];

describe('quantities in an IFCX export (#14955)', () => {
  it('all of them are there again with their set, type and unit, also after a second export', async () => {
    const { content, stats } = new Ifc5Exporter(await model()).export(all);
    expect(stats.quantitiesLeftOut).toEqual([]);
    const opened = await readIfcx(content);
    expect(quantities(opened)).toEqual(ALL);
    const again = new Ifc5Exporter(opened).export(all);
    expect(again.stats.quantitiesLeftOut).toEqual([]);
    expect(quantities(await readIfcx(again.content))).toEqual(ALL);
  });

  it('only official names: those are written in SI units, and the others are named', async () => {
    const { content, stats } = new Ifc5Exporter(await model()).export(known);
    expect(wallAttributes(content)).toMatchObject({ 'bsi::ifc::prop::Length': 2.7001, 'bsi::ifc::prop::Width': 0.57, 'bsi::ifc::prop::NetSideArea': 7.25 });
    expect(Object.keys(wallAttributes(content)).filter((key) => key.startsWith('bsi::ifc::v5a::'))).toEqual([]);
    expect(quantities(await readIfcx(content)).map((line) => line.split(' (')[0])).toEqual(
      ['Qto_WallBaseQuantities.Length = 2.7001', 'Qto_WallBaseQuantities.NetSideArea = 7.25', 'Qto_WallBaseQuantities.Width = 0.57']);
    expect(stats.quantitiesLeftOut).toEqual(['GrossVolume', 'GrossWeight', 'Curing', 'Bricks'].map((quantityName, i) => (
      { entityId: 20, setName: i < 2 ? 'Qto_WallBaseQuantities' : 'Site data', quantityName, reason: 'no-official-name' })));
  });

  it('edits count, and only when they are asked for', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setQuantity(20, 'Qto_WallBaseQuantities', 'Length', 5000, QuantityType.Length);
    view.setQuantity(20, 'Mine', 'Span', 1500, QuantityType.Length, 'mm');
    view.deleteQuantity(20, 'Site data', 'Bricks');
    const edited = new Ifc5Exporter(store, null, view).export(all);
    expect(edited.stats.quantitiesLeftOut).toEqual([]);
    expect(quantities(await readIfcx(edited.content))).toEqual(
      ['Mine.Span = 1500 mm (Length)', ...ALL.filter((line) => !line.includes('Bricks'))].map((line) => line.replace('2.7001 m', '5 m')));
    expect(quantities(await readIfcx(new Ifc5Exporter(store, null, view).export({ ...all, applyMutations: false }).content))).toEqual(ALL);
  });

  it('a quantity whose unit cannot be read is left out and named, not written with a wrong size', async () => {
    const store = await model("#2=IFCCONVERSIONBASEDUNIT(#90,.LENGTHUNIT.,'ELL',#91);", '#90=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);');
    const { content, stats } = new Ifc5Exporter(store).export(all);
    expect(stats.quantitiesLeftOut).toEqual([{ entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'Length', reason: 'unknown-unit' }]);
    expect(quantities(await readIfcx(content))).toEqual(ALL.filter((line) => !line.includes('.Length')));
  });

  it('the same for areas and volumes that the file gives no unit, since they follow the length unit', async () => {
    const store = await model("#2=IFCCONVERSIONBASEDUNIT(#90,.LENGTHUNIT.,'ELL',#91);", '#90=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);', '', '#2');
    const { content, stats } = new Ifc5Exporter(store).export(all);
    expect(stats.quantitiesLeftOut.map(({ quantityName, reason }) => [quantityName, reason])).toEqual(
      ['Length', 'NetSideArea', 'GrossVolume'].map((name) => [name, 'unknown-unit']));
    expect(quantities(await readIfcx(content))).toEqual(ALL.filter((line) => !/\.(Length|NetSideArea|GrossVolume) /.test(line)));
  });

  it('an official name is used only for what it stands for: an area called Length is no length', async () => {
    const more = `#80=IFCQUANTITYAREA('Length',$,$,12.5,$);
#81=IFCQUANTITYCOUNT('Height',$,$,3.,$);
#82=IFCELEMENTQUANTITY('${guid(82)}',$,'Mine',$,$,(#80,#81));
#83=IFCRELDEFINESBYPROPERTIES('${guid(83)}',$,$,$,(#21),#82);
#21=IFCWALL('${guid(21)}',$,'other',$,$,$,$,$,$);`;
    const attributes = (content: string): Record<string, unknown> =>
      (JSON.parse(content) as { data: { attributes?: Record<string, unknown> }[] }).data.find((node) => node.attributes?.['bsi::ifc::prop::Name'] === 'other')!.attributes!;
    const store = await model(MM, more);
    const short = new Ifc5Exporter(store).export(known);
    expect(attributes(short.content)).not.toHaveProperty(['bsi::ifc::prop::Length']);
    expect(attributes(short.content)).not.toHaveProperty(['bsi::ifc::prop::Height']);
    expect(short.stats.quantitiesLeftOut.filter(({ entityId }) => entityId === 21).map(({ quantityName, reason }) => [quantityName, reason])).toEqual(
      [['Length', 'no-official-name'], ['Height', 'no-official-name']]);
    const full = attributes(new Ifc5Exporter(store).export(all).content);
    expect(full).not.toHaveProperty(['bsi::ifc::prop::Length']);
    expect(full['bsi::ifc::v5a::Mine::Length']).toEqual({ type: 'IfcQuantityArea', value: 12.5, unit: 'm²' });
  });

  it('a value that is too large in SI units is named, not written as null', async () => {
    const more = `#80=IFCQUANTITYLENGTH('Far',$,#81,1.E308,$);
#81=IFCSIUNIT(*,.LENGTHUNIT.,.KILO.,.METRE.);
#82=IFCELEMENTQUANTITY('${guid(82)}',$,'Mine',$,$,(#80));
#83=IFCRELDEFINESBYPROPERTIES('${guid(83)}',$,$,$,(#20),#82);`;
    const { content, stats } = new Ifc5Exporter(await model(MM, more)).export(all);
    expect(stats.quantitiesLeftOut).toEqual([{ entityId: 20, setName: 'Mine', quantityName: 'Far', reason: 'not-writable' }]);
    expect(wallAttributes(content)).not.toHaveProperty(['bsi::ifc::v5a::Mine::Far']);
  });

  it('3000 mm in the STEP file are 3 m after export and import', async () => {
    const more = `#80=IFCQUANTITYLENGTH('Height',$,$,3000.,$);
#82=IFCELEMENTQUANTITY('${guid(82)}',$,'Mine',$,$,(#80));
#83=IFCRELDEFINESBYPROPERTIES('${guid(83)}',$,$,$,(#20),#82);`;
    const opened = await readIfcx(new Ifc5Exporter(await model(MM, more)).export(all).content);
    expect(opened.lengthUnitScale).toBe(1);
    expect(quantities(opened)).toContain('Mine.Height = 3 m (Length)');
  });

  it('areas and volumes in millimetres become square and cubic metres, whether the file names those units or only the length', async () => {
    const big = `#80=IFCQUANTITYAREA('Area',$,$,7250000.,$);
#81=IFCQUANTITYVOLUME('Volume',$,$,1500000000.,$);
#82=IFCELEMENTQUANTITY('${guid(82)}',$,'Big',$,$,(#80,#81));
#83=IFCRELDEFINESBYPROPERTIES('${guid(83)}',$,$,$,(#20),#82);`;
    const declared = `#4=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.);`;
    for (const store of [await model(MM, big, declared), await model(MM, big, '', '#2')]) {
      const { content, stats } = new Ifc5Exporter(store).export(all);
      expect(stats.quantitiesLeftOut).toEqual([]);
      expect(quantities(await readIfcx(content)).filter((line) => line.startsWith('Big.'))).toEqual(['Big.Area = 7.25 m² (Area)', 'Big.Volume = 1.5 m³ (Volume)']);
    }
  });

  it('a file in feet and pounds is written in SI units', async () => {
    const imperial = (id: number, type: string, name: string, measure: string, factor: number, si: string): string =>
      `#${id}=IFCCONVERSIONBASEDUNIT(#90,.${type}.,'${name}',#${id + 100});
#${id + 100}=IFCMEASUREWITHUNIT(${measure}(${factor}),#${id + 200});
#${id + 200}=IFCSIUNIT(*,.${type}.,${si});`;
    const store = await model(imperial(2, 'LENGTHUNIT', 'FOOT', 'IFCLENGTHMEASURE', 0.3048, '$,.METRE.'), '#90=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);', [
      imperial(4, 'AREAUNIT', 'SQUARE FOOT', 'IFCAREAMEASURE', 0.09290304, '$,.SQUARE_METRE.'),
      imperial(5, 'VOLUMEUNIT', 'CUBIC FOOT', 'IFCVOLUMEMEASURE', 0.028316846592, '$,.CUBIC_METRE.'),
      imperial(7, 'MASSUNIT', 'POUND', 'IFCMASSMEASURE', 0.45359237, '.KILO.,.GRAM.'),
    ].join('\n'), '#2,#4,#5,#7');
    const { content, stats } = new Ifc5Exporter(store).export(all);
    expect(stats.quantitiesLeftOut).toEqual([]);
    // The width names centimetres itself, so the units of the file do not count for it.
    expect(quantities(await readIfcx(content))).toEqual([
      'Qto_WallBaseQuantities.GrossVolume = 0.042475269888 m³ (Volume)', 'Qto_WallBaseQuantities.GrossWeight = 1088.621688 kg (Weight)', 'Qto_WallBaseQuantities.Length = 822.99048 m (Length)',
      'Qto_WallBaseQuantities.NetSideArea = 0.67354704 m² (Area)', 'Qto_WallBaseQuantities.Width = 0.57 m (Length)', 'Site data.Bricks = 812 (Count)', 'Site data.Curing = 3600 s (Time)',
    ]);
  });

  it('two values under one key: the first is written, the other one named', async () => {
    const second = `#50=IFCQUANTITYLENGTH('Length',$,$,9000.,$);
#51=IFCELEMENTQUANTITY('${guid(51)}',$,'Qto_WallBaseQuantities',$,$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('${guid(52)}',$,$,$,(#20),#51);`;
    for (const options of [all, known]) {
      const { content, stats } = new Ifc5Exporter(await model(MM, second)).export(options);
      expect(quantities(await readIfcx(content)).filter((line) => line.includes('.Length'))[0]).toContain('= 2.7001');
      expect(stats.quantitiesLeftOut.filter(({ reason }) => reason === 'name-taken')).toEqual([{ entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'Length', reason: 'name-taken' }]);
    }
  });

  it('a property keeps its key, and a name that would break the key is named', async () => {
    const more = `#60=IFCPROPERTYSINGLEVALUE('Length',$,IFCLABEL('long'),$);
#61=IFCPROPERTYSET('${guid(61)}',$,'Qto_WallBaseQuantities',$,(#60));
#62=IFCRELDEFINESBYPROPERTIES('${guid(62)}',$,$,$,(#20),#61);
#70=IFCQUANTITYLENGTH('Depth',$,$,1.,$);
#71=IFCELEMENTQUANTITY('${guid(71)}',$,'a::b',$,$,(#70));
#72=IFCRELDEFINESBYPROPERTIES('${guid(72)}',$,$,$,(#20),#71);`;
    const { content, stats } = new Ifc5Exporter(await model(MM, more)).export(all);
    expect(wallAttributes(content)['bsi::ifc::v5a::Qto_WallBaseQuantities::Length']).toEqual({ type: 'IfcText', value: 'long' });
    expect(stats.quantitiesLeftOut.map(({ setName, quantityName, reason }) => [setName, quantityName, reason])).toEqual(
      [['Qto_WallBaseQuantities', 'Length', 'name-taken'], ['a::b', 'Depth', 'not-writable']]);
  });

  it('without properties there are no quantities either, and nothing is reported', async () => {
    const { content, stats } = new Ifc5Exporter(await model()).export({ ...all, includeProperties: false });
    expect(quantities(await readIfcx(content))).toEqual([]);
    expect(stats.quantitiesLeftOut).toEqual([]);
  });

  it('IFCX: a value without a unit gets none', async () => {
    const node = { path: 'w', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::Name': 'wall', 'bsi::ifc::prop::Volume': 2.5 } };
    const store = await readIfcx(JSON.stringify({ header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {}, data: [node] }));
    for (const options of [all, known]) expect(quantities(await readIfcx(new Ifc5Exporter(store).export(options).content))).toEqual(['Qto_WallBaseQuantities.Volume = 2.5 (Volume)']);
  });
});

function buildTabularServerStore(opts: {
  lengthUnitScale?: number;
  lengthUnitUnknown?: true;
  projectIds?: number[];
  wallQuantities: Quantity[];
}): IfcDataStore {
  const strings = new StringTable();
  const projectIds = opts.projectIds ?? [1];
  const entities = new EntityTableBuilder(projectIds.length + 1, strings);
  const byId = new Map<number, { expressId: number; type: string; byteOffset: number; byteLength: number; lineNumber: number }>();
  for (const pid of projectIds) {
    entities.add(pid, 'IFCPROJECT', guid(pid), `Project ${pid}`, '', '');
    byId.set(pid, { expressId: pid, type: 'IFCPROJECT', byteOffset: 0, byteLength: 0, lineNumber: 0 });
  }
  entities.add(20, 'IFCWALL', guid(20), 'wall', '', '');
  byId.set(20, { expressId: 20, type: 'IFCWALL', byteOffset: 0, byteLength: 0, lineNumber: 0 });
  const baseQuantities = new QuantityTableBuilder(strings).build();
  const qsets = [{ name: 'Qto_WallBaseQuantities', globalId: '', quantities: opts.wallQuantities }];
  const quantitiesTable = {
    ...baseQuantities,
    getForEntity: (id: number) => (id === 20 ? qsets : []),
    getQuantityValue: (id: number, qsetName: string, qName: string) =>
      id === 20 && qsetName === 'Qto_WallBaseQuantities'
        ? (opts.wallQuantities.find((q) => q.name === qName)?.value ?? null)
        : null,
  };
  return {
    fileSize: 0,
    schemaVersion: 'IFC4',
    sourceKind: 'tabular',
    ...(opts.lengthUnitScale !== undefined ? { lengthUnitScale: opts.lengthUnitScale } : {}),
    ...(opts.lengthUnitUnknown ? { lengthUnitUnknown: true as const } : {}),
    entityCount: projectIds.length + 1,
    parseTime: 0,
    source: EMPTY_SOURCE_BYTES,
    entityIndex: {
      byId,
      byType: new Map([
        ['IFCPROJECT', projectIds],
        ['IFCWALL', [20]],
      ]),
    },
    strings,
    entities: entities.build(),
    properties: new PropertyTableBuilder(strings).build(),
    quantities: quantitiesTable,
    relationships: new RelationshipGraphBuilder().build(),
    getEntity: () => null,
    getEntitiesByType: () => [],
    getProperties: () => [],
    getQuantities: (id: number) => quantitiesTable.getForEntity(id),
  };
}

describe('tabular server-opened quantity units (#15311)', () => {
  it('mm server store scales lengths, leaves out file areas/volumes without own units, and keeps own/entered/derived values', async () => {
    const store = buildTabularServerStore({
      lengthUnitScale: 0.001,
      wallQuantities: [
        { name: 'Height', type: QuantityType.Length, value: 3000 },
        { name: 'NetSideArea', type: QuantityType.Area, value: 25 },
        { name: 'GrossVolume', type: QuantityType.Volume, value: 10 },
        { name: 'OwnArea', type: QuantityType.Area, value: 12, explicitUnit: 'm²', explicitUnitSiScale: 1 },
        { name: 'SessionArea', type: QuantityType.Area, value: 9 },
      ],
    });
    const view = new MutablePropertyView(store.properties, 'm');
    view.setExpressIdWatermark(100);
    view.setQuantity(20, 'Qto_WallBaseQuantities', 'EnteredArea', 8, QuantityType.Area, 'm²');
    view.setQuantityBaseRevisions(() => [{ entityId: 20, setName: 'Qto_WallBaseQuantities', measured: ['SessionArea'] }]);
    view.setQuantity(20, 'Qto_WallBaseQuantities', 'SessionArea', 18, QuantityType.Area);
    const created = view.createEntity('IFCWALL', [guid(101), null, 'created-wall', null, null, null, null, null, null]);
    view.setQuantityExtractor((id) => (
      id === created.expressId
        ? [{ name: 'Measured', quantities: [{ name: 'MeasuredArea', type: QuantityType.Area, value: 15 }] }]
        : store.quantities.getForEntity(id)
    ));

    const { content, stats } = new Ifc5Exporter(store, null, view).export(all);
    const opened = await readIfcx(content);
    expect(quantities(opened)).toEqual([
      'Qto_WallBaseQuantities.EnteredArea = 8 m² (Area)',
      'Qto_WallBaseQuantities.Height = 3 m (Length)',
      'Qto_WallBaseQuantities.OwnArea = 12 m² (Area)',
      'Qto_WallBaseQuantities.SessionArea = 18 m² (Area)',
    ]);
    expect(stats.quantitiesLeftOut).toEqual([
      { entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'NetSideArea', reason: 'unknown-unit' },
      { entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'GrossVolume', reason: 'unknown-unit' },
    ]);
    expect(stats.serverLengthUnitNote).toMatch(/single values.*unit of its own.*directly/i);

    // No note when no lengths were converted (e.g. only areas on a mm server store).
    const areaOnly = buildTabularServerStore({
      lengthUnitScale: 0.001,
      wallQuantities: [{ name: 'NetSideArea', type: QuantityType.Area, value: 25 }],
    });
    expect(new Ifc5Exporter(areaOnly).export(all).stats.serverLengthUnitNote).toBeUndefined();

    const createdId = Array.from(opened.entities.expressId).find((id) => opened.entities.getName(id) === 'created-wall')!;
    expect(opened.quantities.getForEntity(createdId).flatMap(({ quantities: rows }) => rows.map((q) => `${q.name}=${q.value}${q.unit}`)).sort()).toEqual([
      'MeasuredArea=15m²',
    ]);
  });

  it('metre server store still writes file areas and volumes as SI and emits no server length-unit note', async () => {
    const store = buildTabularServerStore({
      lengthUnitScale: 1,
      wallQuantities: [
        { name: 'Height', type: QuantityType.Length, value: 3 },
        { name: 'NetSideArea', type: QuantityType.Area, value: 25 },
        { name: 'GrossVolume', type: QuantityType.Volume, value: 10 },
      ],
    });
    const { content, stats } = new Ifc5Exporter(store).export(all);
    expect(stats.quantitiesLeftOut).toEqual([]);
    expect(stats.serverLengthUnitNote).toBeUndefined();
    expect(quantities(await readIfcx(content))).toEqual([
      'Qto_WallBaseQuantities.GrossVolume = 10 m³ (Volume)',
      'Qto_WallBaseQuantities.Height = 3 m (Length)',
      'Qto_WallBaseQuantities.NetSideArea = 25 m² (Area)',
    ]);
  });

  it('multi-project tabular server store treats length unit as unknown instead of converting another project with the first scale', async () => {
    const store = buildTabularServerStore({
      lengthUnitScale: 0.001,
      projectIds: [1, 2],
      wallQuantities: [
        { name: 'Height', type: QuantityType.Length, value: 3 },
        { name: 'NetSideArea', type: QuantityType.Area, value: 25 },
        { name: 'GrossVolume', type: QuantityType.Volume, value: 10 },
      ],
    });
    const { content, stats } = new Ifc5Exporter(store).export(all);
    expect(quantities(await readIfcx(content))).toEqual([]);
    expect(stats.serverLengthUnitNote).toBeUndefined();
    expect(stats.quantitiesLeftOut).toEqual([
      { entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'Height', reason: 'unknown-unit' },
      { entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'NetSideArea', reason: 'unknown-unit' },
      { entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'GrossVolume', reason: 'unknown-unit' },
    ]);
  });

  it('leaves out what either rule does not know: an unknown length unit, or whose unit it is of several projects (#15081)', () => {
    const wallQuantities: Quantity[] = [
      { name: 'Height', type: QuantityType.Length, value: 3 },
      { name: 'NetSideArea', type: QuantityType.Area, value: 25 },
      { name: 'OwnLength', type: QuantityType.Length, value: 300, explicitUnit: 'cm', explicitUnitSiScale: 0.01 },
    ];
    const leftOut = (store: Parameters<typeof buildTabularServerStore>[0]): string[] => {
      const { stats } = new Ifc5Exporter(buildTabularServerStore(store)).export(all);
      expect(stats.serverLengthUnitNote).toBeUndefined();
      return stats.quantitiesLeftOut.map(({ quantityName, reason }) => `${quantityName}: ${reason}`);
    };
    const neither = ['Height: unknown-unit', 'NetSideArea: unknown-unit'];
    expect(leftOut({ lengthUnitScale: 1, wallQuantities })).toEqual([]);
    expect(leftOut({ lengthUnitUnknown: true, wallQuantities })).toEqual(neither);
    expect(leftOut({ lengthUnitScale: 1, projectIds: [1, 2], wallQuantities })).toEqual(neither);
    expect(leftOut({ lengthUnitUnknown: true, projectIds: [1, 2], wallQuantities })).toEqual(neither);
  });

  it('counts the projects of a model that has them only as rows of its table (#15081)', () => {
    const tableOnly = (projectIds: number[]): IfcDataStore => {
      const strings = new StringTable();
      const entities = new EntityTableBuilder(projectIds.length + 1, strings), rows = new QuantityTableBuilder(strings);
      for (const id of projectIds) entities.add(id, 'IFCPROJECT', guid(id), `Project ${id}`, '', '');
      entities.add(20, 'IFCWALL', guid(20), 'wall', '', '');
      rows.add({ entityId: 20, qsetName: 'Qto_WallBaseQuantities', quantityName: 'Height', quantityType: QuantityType.Length, value: 3000 });
      const store = buildTabularDataStore({
        strings, entities: entities.build(), properties: new PropertyTableBuilder(strings).build(), quantities: rows.build(),
        relationships: new RelationshipGraphBuilder().build(),
      }, { schemaVersion: 'IFC4', source: new ArrayBuffer(0), fileSize: 0, parseTime: 0, lengthUnitScale: 0.001, lengthUnitSource: 'declared' });
      expect(store.entityIndex.byType.size).toBe(0);
      return store;
    };
    const height = (projectIds: number[], withView: boolean, changesOnly = false): unknown => {
      const store = tableOnly(projectIds);
      const view = withView ? new MutablePropertyView(store.properties, 'm') : undefined;
      view?.setQuantityExtractor((id) => store.quantities.getForEntity(id));
      const { content, stats } = new Ifc5Exporter(store, null, view)
        .export({ ...all, ...(changesOnly ? { changesOnly, visibleOnly: true, isolatedEntityIds: new Set([20]) } : {}) });
      const written = Object.entries(wallAttributes(content)).filter(([key]) => key.endsWith('Height')).map(([, value]) => value);
      return { written, leftOut: stats.quantitiesLeftOut.map(({ quantityName, reason }) => `${quantityName}: ${reason}`) };
    };
    // An official name is written with its set and once more by itself.
    const inMetres = { written: [3, { type: 'IfcQuantityLength', value: 3, unit: 'm' }], leftOut: [] };
    const unknown = { written: [], leftOut: ['Height: unknown-unit'] };
    for (const [projectIds, expected] of [[[1], inMetres], [[1, 2], unknown]] as const) {
      expect(height([...projectIds], false)).toEqual(expected);
      expect(height([...projectIds], true)).toEqual(expected);
      // Nothing was edited, so nothing is removed from the source either.
      expect(height([...projectIds], true, true)).toEqual(expected);
    }
  });

  it('names a weight of a server model, whose unit the server does not say (#15081)', () => {
    const { stats } = new Ifc5Exporter(buildTabularServerStore({
      lengthUnitScale: 1, wallQuantities: [{ name: 'NetWeight', type: QuantityType.Weight, value: 5 }],
    })).export(all);
    expect(stats.quantitiesLeftOut.map(({ quantityName, reason }) => `${quantityName}: ${reason}`)).toEqual(['NetWeight: unknown-unit']);
  });

  it('refused/unknown length unit leaves out file lengths, areas and volumes while keeping quantities with an own unit', async () => {
    const store = buildTabularServerStore({
      lengthUnitUnknown: true,
      wallQuantities: [
        { name: 'Height', type: QuantityType.Length, value: 3000 },
        { name: 'NetSideArea', type: QuantityType.Area, value: 25 },
        { name: 'GrossVolume', type: QuantityType.Volume, value: 10 },
        { name: 'OwnLength', type: QuantityType.Length, value: 300, explicitUnit: 'cm', explicitUnitSiScale: 0.01 },
      ],
    });
    const { content, stats } = new Ifc5Exporter(store).export(all);
    expect(stats.serverLengthUnitNote).toBeUndefined();
    expect(quantities(await readIfcx(content))).toEqual([
      'Qto_WallBaseQuantities.OwnLength = 3 m (Length)',
    ]);
    expect(stats.quantitiesLeftOut).toEqual([
      { entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'Height', reason: 'unknown-unit' },
      { entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'NetSideArea', reason: 'unknown-unit' },
      { entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'GrossVolume', reason: 'unknown-unit' },
    ]);
  });

  it('keeps IFCX and .3dm tabular SI stores unchanged', async () => {
    // .3dm-shaped tabular store (IFC4, sourceKind: 'tabular', lengthUnitScale: 1, declared)
    const strings = new StringTable();
    const entities = new EntityTableBuilder(1, strings);
    entities.add(20, 'IFCWALL', guid(20), 'wall', '', '');
    const qBuilder = new QuantityTableBuilder(strings);
    qBuilder.add({ entityId: 20, qsetName: 'Qto_WallBaseQuantities', quantityName: 'Height', quantityType: QuantityType.Length, value: 3 });
    qBuilder.add({ entityId: 20, qsetName: 'Qto_WallBaseQuantities', quantityName: 'NetSideArea', quantityType: QuantityType.Area, value: 25 });
    qBuilder.add({ entityId: 20, qsetName: 'Qto_WallBaseQuantities', quantityName: 'GrossVolume', quantityType: QuantityType.Volume, value: 10 });
    for (const source of [new TextEncoder().encode('3D Geometry File Format').buffer as ArrayBuffer, new ArrayBuffer(0)]) {
      const rhinoStore = buildTabularDataStore({
        strings,
        entities: entities.build(),
        properties: new PropertyTableBuilder(strings).build(),
        quantities: qBuilder.build(),
        relationships: new RelationshipGraphBuilder().build(),
      }, {
        schemaVersion: 'IFC4',
        source,
        fileSize: source.byteLength,
        parseTime: 0,
        lengthUnitScale: 1,
        lengthUnitSource: 'declared',
      });
      const { content, stats } = new Ifc5Exporter(rhinoStore).export(all);
      expect(stats.quantitiesLeftOut).toEqual([]);
      expect(quantities(await readIfcx(content))).toEqual([
        'Qto_WallBaseQuantities.GrossVolume = 10 m³ (Volume)',
        'Qto_WallBaseQuantities.Height = 3 m (Length)',
        'Qto_WallBaseQuantities.NetSideArea = 25 m² (Area)',
      ]);
    }

    // IFCX store (IFC5, sourceKind: 'tabular', lengthUnitScale: 1, default)
    const ifcxNode = {
      path: 'w',
      attributes: {
        'bsi::ifc::class': { code: 'IfcWall', uri: '' },
        'bsi::ifc::prop::Name': 'wall',
        'bsi::ifc::v5a::Qto_WallBaseQuantities::Height': { type: 'IfcQuantityLength', value: 3, unit: 'm' },
        'bsi::ifc::v5a::Qto_WallBaseQuantities::NetSideArea': { type: 'IfcQuantityArea', value: 25, unit: 'm²' },
        'bsi::ifc::v5a::Qto_WallBaseQuantities::GrossVolume': { type: 'IfcQuantityVolume', value: 10, unit: 'm³' },
      },
    };
    const ifcxStore = await readIfcx(JSON.stringify({
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
      imports: [],
      schemas: {},
      data: [ifcxNode],
    }));
    const ifcxOut = new Ifc5Exporter(ifcxStore).export(all);
    expect(ifcxOut.stats.quantitiesLeftOut).toEqual([]);
    expect(quantities(await readIfcx(ifcxOut.content))).toEqual([
      'Qto_WallBaseQuantities.GrossVolume = 10 m³ (Volume)',
      'Qto_WallBaseQuantities.Height = 3 m (Length)',
      'Qto_WallBaseQuantities.NetSideArea = 25 m² (Area)',
    ]);
  });
});

it('#14820 keeps the source value and unit after a rejected edit and names rejected additions', async () => {
  const store = await model(MM, `#50=IFCQUANTITYAREA('Legacy',$,$,-9.,$);
#51=IFCELEMENTQUANTITY('${guid(51)}',$,'Old',$,$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('${guid(52)}',$,$,$,(#20),#51);`);
  const view = viewOf(store);
  view.setQuantity(20, 'Qto_WallBaseQuantities', 'Width', -2, QuantityType.Length);
  view.setQuantity(20, 'Qto_WallBaseQuantities', 'Length', 5000, QuantityType.Length);
  const kinds = ['Length', 'Area', 'Volume', 'Count', 'Weight', 'Time'] as const;
  view.createQuantitySet(20, 'Mine', kinds.map(name => ({ name, value: -2, quantityType: QuantityType[name] })));
  view.setQuantity(20, 'Mine', 'Balance', -2, QuantityType.Number);
  view.setQuantity(20, 'Mine', 'Zero', 0, QuantityType.Count);
  const exporter = new Ifc5Exporter(store, null, view);
  for (const changesOnly of [false, true]) {
    const { content, stats } = exporter.export({ ...all, changesOnly });
    const attrs = wallAttributes(content);
    expect(attrs['bsi::ifc::prop::Width']).toBe(0.57);
    expect(attrs['bsi::ifc::prop::Length']).toBe(5);
    expect(attrs['bsi::ifc::v5a::Old::Legacy']).toMatchObject({ value: -9 });
    expect(attrs['bsi::ifc::v5a::Mine::Balance']).toMatchObject({ value: -2 });
    expect(attrs['bsi::ifc::v5a::Mine::Zero']).toMatchObject({ value: 0 });
    for (const kind of kinds) expect(attrs[`bsi::ifc::v5a::Mine::${kind}`]).toBeUndefined();
    expect(stats.quantitiesLeftOut).toHaveLength(7);
    expect(stats.quantitiesLeftOut).toContainEqual({
      entityId: 20, setName: 'Qto_WallBaseQuantities', quantityName: 'Width', reason: 'not-writable',
      warning: "Element #20, set 'Qto_WallBaseQuantities': Quantity 'Width': -2 is negative, and IfcQuantityLength must be at least 0",
    });
  }
  expect(exporter.export({ ...all, applyMutations: false }).stats.quantitiesLeftOut).toEqual([]);
});

it('#14820 replaces refused additions with typed zeros in full IFCX and changes only', async () => {
  const store = await model();
  const view = viewOf(store);
  view.setQuantity(20, 'Qto_WallBaseQuantities', 'Length', 5000, QuantityType.Length);
  const kinds = ['Length', 'Area', 'Volume', 'Count', 'Weight', 'Time'] as const;
  for (const value of [-0.25, 0]) {
    for (const kind of kinds) view.setQuantity(20, 'Retry', kind, value, QuantityType[kind]);
    for (const changesOnly of [false, true]) {
      const { content, stats } = new Ifc5Exporter(store, null, view).export({ ...all, changesOnly });
      const attrs = wallAttributes(content);
      expect(attrs['bsi::ifc::prop::Length']).toBe(5);
      expect(stats.quantitiesLeftOut).toHaveLength(value < 0 ? kinds.length : 0);
      for (const kind of kinds) {
        const entry = attrs[`bsi::ifc::v5a::Retry::${kind}`];
        if (value < 0) {
          expect(entry).toBeUndefined();
          expect(stats.quantitiesLeftOut).toContainEqual(expect.objectContaining({
            entityId: 20, setName: 'Retry', quantityName: kind,
            warning: expect.stringContaining(`-0.25 is negative, and IfcQuantity${kind} must be at least 0`),
          }));
        } else {
          expect(entry).toMatchObject({ type: `IfcQuantity${kind}`, value: 0 });
        }
      }
    }
  }
});

it('#14820 keeps a renamed native negative quantity while still refusing a negative value change', async () => {
  const store = await model(MM, `#50=IFCQUANTITYAREA('Legacy',$,$,-9.,$);
#51=IFCELEMENTQUANTITY('${guid(51)}',$,'Old',$,$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('${guid(52)}',$,$,$,(#20),#51);`);
  const renamed = viewOf(store);
  renamed.setAttribute(50, 'Name', 'Old area');
  for (const changesOnly of [false, true]) {
    const { content, stats } = new Ifc5Exporter(store, null, renamed).export({ ...all, changesOnly });
    const attrs = wallAttributes(content);
    expect(attrs['bsi::ifc::v5a::Old::Old area']).toMatchObject({ type: 'IfcQuantityArea', value: -9, unit: 'm²' });
    expect(stats.quantitiesLeftOut).toEqual([]);
  }

  const colliding = viewOf(store);
  colliding.setAttribute(50, 'Name', 'Old area');
  colliding.setQuantity(20, 'Old', 'Legacy', -9, QuantityType.Area);
  for (const changesOnly of [false, true]) {
    const { content, stats } = new Ifc5Exporter(store, null, colliding).export({ ...all, changesOnly });
    const attrs = wallAttributes(content);
    expect(attrs['bsi::ifc::v5a::Old::Old area']).toMatchObject({ type: 'IfcQuantityArea', value: -9, unit: 'm²' });
    expect(attrs['bsi::ifc::v5a::Old::Legacy']).toBe(changesOnly ? null : undefined);
    expect(stats.quantitiesLeftOut).toEqual([{
      entityId: 20, setName: 'Old', quantityName: 'Legacy', reason: 'not-writable',
      warning: "Element #20, set 'Old': Quantity 'Legacy': -9 is negative, and IfcQuantityArea must be at least 0",
    }]);
  }

  for (const edit of ['attribute', 'overlay'] as const) {
    const view = viewOf(store);
    view.setAttribute(50, 'Name', 'Old area');
    if (edit === 'attribute') view.setAttribute(50, 'AreaValue', '-2');
    else view.setQuantity(20, 'Old', 'Old area', -2, QuantityType.Area);
    for (const changesOnly of [false, true]) {
      const { content, stats } = new Ifc5Exporter(store, null, view).export({ ...all, changesOnly });
      const attrs = wallAttributes(content);
      expect(attrs['bsi::ifc::v5a::Old::Old area'], edit).toMatchObject({ type: 'IfcQuantityArea', value: -9, unit: 'm²' });
      expect(stats.quantitiesLeftOut, edit).toEqual([{
        entityId: 20, setName: 'Old', quantityName: 'Old area', reason: 'not-writable',
        warning: "Element #20, set 'Old': Quantity 'Old area': -2 is negative, and IfcQuantityArea must be at least 0",
      }]);
    }
  }
});

it('#14820 preserves a sibling set renamed onto a deleted set name in IFCX when a negative edit is refused', async () => {
  const store = await model(MM, `#111=IFCQUANTITYLENGTH('L',$,$,5000.,$);
#112=IFCQUANTITYLENGTH('KeepQ',$,$,3000.,$);
#15=IFCELEMENTQUANTITY('${guid(15)}',$,'Q',$,$,(#111,#112));
#113=IFCQUANTITYLENGTH('L',$,$,1000.,$);
#114=IFCQUANTITYLENGTH('W',$,$,7000.,$);
#17=IFCELEMENTQUANTITY('${guid(17)}',$,'Q2',$,$,(#113,#114));
#23=IFCRELDEFINESBYPROPERTIES('${guid(23)}',$,$,$,(#20),#15);
#24=IFCRELDEFINESBYPROPERTIES('${guid(24)}',$,$,$,(#20),#17);`);
  const view = viewOf(store);
  view.deleteQuantitySet(20, 'Q');
  view.setAttribute(17, 'Name', 'Q');
  view.setQuantity(20, 'Q', 'L', -2, QuantityType.Length);
  view.setQuantity(20, 'Q', 'Added', 4000, QuantityType.Length);
  const exporter = new Ifc5Exporter(store, null, view);
  for (const changesOnly of [false, true]) {
    const { content, stats } = exporter.export({ ...all, changesOnly });
    const attrs = wallAttributes(content);
    expect(attrs['bsi::ifc::v5a::Q::L']).toMatchObject({ type: 'IfcQuantityLength', value: 1, unit: 'm' });
    expect(attrs['bsi::ifc::v5a::Q::W']).toMatchObject({ type: 'IfcQuantityLength', value: 7, unit: 'm' });
    expect(attrs['bsi::ifc::v5a::Q::Added']).toMatchObject({ type: 'IfcQuantityLength', value: 4, unit: 'm' });
    expect(attrs['bsi::ifc::v5a::Q::KeepQ']).toBe(changesOnly ? null : undefined);
    expect(stats.quantitiesLeftOut).toEqual([{
      entityId: 20, setName: 'Q', quantityName: 'L', reason: 'not-writable',
      warning: "Element #20, set 'Q': Quantity 'L': -2 is negative, and IfcQuantityLength must be at least 0",
    }]);
  }
});
