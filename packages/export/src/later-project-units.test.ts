/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: a later project that names no length unit is in the units of the first one, as the 3D view draws it (#15690).
 * `Quantities.parquet` and the IFCX file have to say the same size.
 */

import { describe, expect, it } from 'vitest';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { tableFromIPC } from 'apache-arrow';
import { readParquet } from 'parquet-wasm';
import { MM, SET, bytesOf, guid } from './__fixtures__/ifcx-property-model.js';
import { Ifc5Exporter } from './ifc5-exporter.js';
import { ParquetExporter } from './parquet-exporter.js';

const QTO = 'Qto_WallBaseQuantities';
/** Millimetres, degrees and grams. */
const FIRST = '(#90,#91,#92)';

/** Two projects with these `UnitsInContext`. Walls 14 and 24 are one in each, wall 34 is in none, and all have the same numbers. */
async function twoProjects(first: string, later: string): Promise<IfcDataStore> {
  const project = (n: number, units: string): string => `#${n}=IFCPROJECT('${guid(n)}',$,'P${n}',$,$,$,$,$,${units === '$' ? '$' : `#${n + 5}`});
${units === '$' ? '' : `#${n + 5}=IFCUNITASSIGNMENT(${units});`}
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
${project(10, first)}
${project(20, later)}
#34=IFCWALL('${guid(34)}',$,'wall 34',$,$,$,$,$,$);
#40=IFCQUANTITYLENGTH('Length',$,$,3000.,$);
#41=IFCQUANTITYAREA('NetSideArea',$,$,2000000.,$);
#42=IFCQUANTITYWEIGHT('NetWeight',$,$,500.,$);
#43=IFCELEMENTQUANTITY('${guid(43)}',$,'${QTO}',$,$,(#40,#41,#42));
#44=IFCRELDEFINESBYPROPERTIES('${guid(44)}',$,$,$,(#14,#24,#34),#43);
#50=IFCPROPERTYSINGLEVALUE('Reach',$,IFCLENGTHMEASURE(3000.),$);
#51=IFCPROPERTYSINGLEVALUE('Turn',$,IFCPLANEANGLEMEASURE(90.),$);
#52=IFCPROPERTYSET('${guid(52)}',$,'${SET}',$,(#50,#51));
#53=IFCRELDEFINESBYPROPERTIES('${guid(53)}',$,$,$,(#14,#24,#34),#52);
#80=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#81=IFCUNITASSIGNMENT((#80));
${MM}
#91=IFCCONVERSIONBASEDUNIT(#95,.PLANEANGLEUNIT.,'DEGREE',#96);
#92=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);
#93=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#94=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#95=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#96=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#97);
#97=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
ENDSEC;
END-ISO-10303-21;`), { disableWorkerScan: true });
}

function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(store.properties, 'm');
  view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
  view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current));
  return view;
}

/** Metres, square metres, kilograms, and for the property metres and radians; `null` where the file says no size. */
interface Sizes { length: number | null; area: number | null; weight: number | null; reach: number | null; turn: number | null }

/** What the IFCX file says about a wall. */
function ifcxSizes(store: IfcDataStore, wall: number, view?: MutablePropertyView): Sizes {
  const { content } = new Ifc5Exporter(store, undefined, view).export({ includeGeometry: false, onlyKnownProperties: false, onlyTreeEntities: false });
  const { data } = JSON.parse(content) as { data: Array<{ attributes?: Record<string, unknown> }> };
  const found = data.find(({ attributes }) => attributes?.['bsi::ifc::prop::Name'] === `wall ${wall}`)!.attributes!;
  const read = (set: string, name: string, unit: string): number | null => {
    const written = found[`bsi::ifc::v5a::${set}::${name}`] as { value: number; unit?: string } | undefined;
    if (written) expect(written.unit).toBe(unit);
    return written?.value ?? null;
  };
  return {
    length: read(QTO, 'Length', 'm'), area: read(QTO, 'NetSideArea', 'm²'), weight: read(QTO, 'NetWeight', 'kg'),
    reach: read(SET, 'Reach', 'm'), turn: read(SET, 'Turn', 'rad'),
  };
}

type Row = Record<string, unknown>;

/** The rows of a wall in `Quantities.parquet`, by the name of the quantity. */
async function parquetRows(store: IfcDataStore, wall: number, view?: MutablePropertyView): Promise<Record<string, Row>> {
  const bytes = await new ParquetExporter(store, undefined, view).exportTable('quantities');
  const rows = tableFromIPC(readParquet(bytes).intoIPCStream()).toArray().map((row): Row => row.toJSON());
  return Object.fromEntries(rows.filter(({ EntityId }) => EntityId === wall).map((row) => [String(row.QuantityName), row]));
}

async function parquetSizes(store: IfcDataStore, wall: number, view?: MutablePropertyView): Promise<Pick<Sizes, 'length' | 'area' | 'weight'>> {
  const rows = await parquetRows(store, wall, view);
  const size = ({ Value, UnitSiScale }: Row): number | null => UnitSiScale === null ? null : Number(Value) * Number(UnitSiScale);
  return { length: size(rows.Length), area: size(rows.NetSideArea), weight: size(rows.NetWeight) };
}

const near = (value: number | null): unknown => value === null ? null : expect.closeTo(value, 6);
const NOTHING: Sizes = { length: null, area: null, weight: null, reach: null, turn: null };
/** 3000, 2000000, 500 and 90 in the units of the first project. */
const AS_FIRST: Sizes = { length: 3, area: 2, weight: 0.5, reach: 3, turn: Math.PI / 2 };
/** The same numbers in SI. */
const AS_SI: Sizes = { length: 3000, area: 2_000_000, weight: 500, reach: 3000, turn: 90 };

/** Both files say these sizes for a wall. */
async function expectSizes(store: IfcDataStore, wall: number, sizes: Sizes, view?: MutablePropertyView): Promise<void> {
  const { length, area, weight, reach, turn } = sizes;
  const quantities = { length: near(length), area: near(area), weight: near(weight) };
  expect(ifcxSizes(store, wall, view), `wall ${wall} in IFCX`).toEqual({ ...quantities, reach: near(reach), turn: near(turn) });
  expect(await parquetSizes(store, wall, view), `wall ${wall} in Parquet`).toEqual(quantities);
}

describe('a later project behind one in millimetres, degrees and grams (#14634)', () => {
  it.each<[string, string, Sizes]>([
    ['no units has those of the first', '$', AS_FIRST],
    ['only a mass unit keeps that one, and has the length and angle of the first', '(#94)', { ...AS_FIRST, weight: 500 }],
    ['only an area unit keeps that one, and has the length of the first', '(#93)', { ...AS_FIRST, area: 2_000_000 }],
    ['only a length unit has nothing of the first', '(#80)', AS_SI],
    ['units that cannot be read has no sizes', '(#999)', NOTHING],
  ])('with %s', async (_, later, sizes) => {
    const store = await twoProjects(FIRST, later);
    for (const view of [undefined, viewOf(store)]) {
      await expectSizes(store, 14, AS_FIRST, view);
      await expectSizes(store, 24, sizes, view);
    }
  });

  it('names the unit of the first project in the table', async () => {
    const store = await twoProjects(FIRST, '$');
    const { Length, NetWeight } = await parquetRows(store, 24);
    expect([Length.Value, Length.Unit, Length.UnitSiScale]).toEqual([3000, 'mm', expect.closeTo(0.001, 9)]);
    expect([NetWeight.Value, NetWeight.Unit, NetWeight.UnitSiScale]).toEqual([500, 'g', expect.closeTo(0.001, 9)]);
  });

  it('knows the units of a wall in no project, as both projects have the same', async () => {
    await expectSizes(await twoProjects(FIRST, '$'), 34, AS_FIRST);
  });
});

describe('a first project without units (#14634)', () => {
  it('is in metres, whatever the later one says', async () => {
    const same = await twoProjects('$', '$');
    await expectSizes(same, 14, AS_SI);
    await expectSizes(same, 24, AS_SI);
    const own = await twoProjects('$', '(#90)');
    await expectSizes(own, 14, AS_SI);
    await expectSizes(own, 24, { ...AS_SI, length: 3, area: 2, reach: 3 });
  });
});

describe('a later project without units after an edit (#14634)', () => {
  it('follows the edited length unit of the first', async () => {
    const store = await twoProjects(FIRST, '$'), view = viewOf(store);
    view.setPositionalAttribute(90, 2, '.CENTI.');
    for (const wall of [14, 24]) await expectSizes(store, wall, { ...AS_FIRST, length: 30, area: 200, reach: 30 }, view);
  });

  it('has the units that the session gives it', async () => {
    const store = await twoProjects(FIRST, '$'), view = viewOf(store);
    view.setPositionalAttribute(20, 8, '#81');
    await expectSizes(store, 14, AS_FIRST, view);
    await expectSizes(store, 24, AS_SI, view);
  });

  it('has no sizes once the first project is deleted, rather than metres', async () => {
    const store = await twoProjects(FIRST, '$'), view = viewOf(store);
    view.deleteEntity(10);
    await expectSizes(store, 24, NOTHING, view);
  });
});
