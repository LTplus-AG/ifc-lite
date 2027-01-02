/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14805: a direct edit of an IFC record counts when the georeferencing was read from that record, and only then. */

import { describe, expect, it } from 'vitest';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { Ifc5Exporter } from './ifc5-exporter.js';
import { resolveIfc5Georeference } from './ifc5-georeference.js';
import type { Ifc5ExportOptions } from './ifc5-types.js';

const step = (records: string): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,(#20),#29);
#2=IFCSITE('0Site00000000000000002',$,'Site',$,$,$,$,$,$,$,$,$,$,$);
#3=IFCRELAGGREGATES('0Rel000000000000000003',$,$,$,#1,(#2));
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#22,$);
#21=IFCCARTESIANPOINT((0.,0.,0.));
#22=IFCAXIS2PLACEMENT3D(#21,$,$);
#29=IFCUNITASSIGNMENT((#33,#32,#31));
#30=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#32=IFCCONVERSIONBASEDUNIT(#34,.LENGTHUNIT.,'FOOT',#35);
#33=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#34=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#35=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#36);
#36=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#37=IFCUNITASSIGNMENT((#30));
${records}
ENDSEC;
END-ISO-10303-21;`;
const ENTITIES = `#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#50);
#41=IFCMAPCONVERSION(#20,#40,2600000.,1200000.,450.,1.,0.,1.);
#42=IFCMAPCONVERSION(#20,#40,5.,6.,7.,1.,0.,1.);
#50=IFCCONVERSIONBASEDUNIT(#34,.LENGTHUNIT.,'FOOT',#51);
#51=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#52);
#52=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`;
const property = (id: number, name: string, value: string): string => `#${id}=IFCPROPERTYSINGLEVALUE('${name}',$,${value},$);\n`;
const MAP_SET = `${property(60, 'Eastings', 'IFCLENGTHMEASURE(1.)')}${property(61, 'Northings', 'IFCLENGTHMEASURE(2.)')}${property(62, 'OrthogonalHeight', 'IFCLENGTHMEASURE(3.)')}
#63=IFCPROPERTYSET('0Pset00000000000000063',$,'ePset_MapConversion',$,(#60,#61,#62));
#64=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000064',$,$,$,(#2),#63);`;
const FACTOR_SET = `${property(75, 'FactorX', 'IFCREAL(1.)')}#76=IFCPROPERTYSET('0Pset00000000000000076',$,'ePset_MapConversionScaled',$,(#75));
#77=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000077',$,$,$,(#2),#76);`;
const CRS_SET = `${property(65, 'Name', "IFCLABEL('EPSG:2056')")}#66=IFCPROPERTYSET('0Pset00000000000000066',$,'ePset_ProjectedCRS',$,(#65));
#67=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000067',$,$,$,(#2),#66);`;
const OTHER_SET = `${property(70, 'Reference', "IFCLABEL('x')")}#71=IFCPROPERTYSET('0Pset00000000000000071',$,'Pset_SiteCommon',$,(#70));
#72=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000072',$,$,$,(#2),#71);`;
const SETS = [MAP_SET, FACTOR_SET, CRS_SET, OTHER_SET].join('\n');

type Edit = (view: MutablePropertyView) => void;
async function reasons(records: string, edit: Edit, options: Ifc5ExportOptions = {}, change = (text: string): string => text): Promise<string[]> {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(change(step(records))).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'm');
  view.setExpressIdWatermark(100);
  edit(view);
  const { content, stats } = new Ifc5Exporter(store, null, view).export(options);
  const found = stats.georeferencingLeftOut.map(({ reason }) => reason);
  expect(content.includes('"EPSG:')).toBe(found.length === 0 && records !== '' && records !== OTHER_SET);
  return found;
}
const NAMED = ['recordEdits'];

describe('records the georeferencing depends on (#14805)', () => {
  it.each<[string, string, Edit, number[]]>([
    ['unit dependencies', ENTITIES, view => {
      view.setPositionalAttribute(1, 8, '#37');
      view.setPositionalAttribute(29, 0, ['#30']);
      view.setPositionalAttribute(32, 2, 'INCH');
      view.setPositionalAttribute(35, 0, 0.5);
      view.setPositionalAttribute(36, 2, '.MILLI.');
    }, []],
    ['georeferencing properties', SETS, view => {
      view.setPositionalAttribute(60, 2, 5);
      view.setPositionalAttribute(63, 4, ['#60']);
    }, []],
    ['a new georeferencing set', property(60, 'Eastings', 'IFCLENGTHMEASURE(1.)'), view => {
      view.createEntity('IFCPROPERTYSET', ['0Pset00000000000000090', null, 'ePset_MapConversion', null, ['#60']]);
    }, []],
    ['direct records alongside a unit edit', ENTITIES, view => {
      view.setPositionalAttribute(35, 0, 0.5);
      view.setAttribute(40, 'Name', 'EPSG:25832');
      view.deleteEntity(41);
      view.setPositionalAttribute(42, 2, 9);
      view.setPositionalAttribute(42, 3, 8);
    }, [40, 41, 42]],
  ])('#14804 onOmittedRecord reports only missing direct records for %s', async (_name, records, edit, expected) => {
    const source = records === SETS ? step(records).replace('IFC4', 'IFC2X3') : step(records);
    const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
    const mutationView = new MutablePropertyView(dataStore.properties, 'm');
    mutationView.setExpressIdWatermark(100);
    edit(mutationView);
    const omitted: number[] = [];
    const input = { dataStore, mutationView, changesOnly: true, onOmittedRecord: (id: number) => { omitted.push(id); } };
    const result = resolveIfc5Georeference(input);
    expect(result.leftOut.map(({ reason }) => reason)).toEqual(NAMED);
    expect(omitted.sort((a, b) => a - b)).toEqual(expected);
  });

  it.each<[string, string, Edit]>([
    ['the units of the project', ENTITIES, (view) => { view.setPositionalAttribute(1, 8, '#37'); }],
    ['the units of the project, by name', ENTITIES, (view) => { view.setAttribute(1, 'UnitsInContext', '#37'); }],
    ['the list of units', ENTITIES, (view) => { view.setPositionalAttribute(29, 0, ['#30']); }],
    ['the length unit', ENTITIES, (view) => { view.setPositionalAttribute(32, 2, 'INCH'); }],
    ['the factor of the length unit', ENTITIES, (view) => { view.setPositionalAttribute(35, 0, 0.5); }],
    ['the unit of that factor', ENTITIES, (view) => { view.setPositionalAttribute(36, 2, '.MILLI.'); }],
    ['a unit before the length unit that becomes one', ENTITIES, (view) => { view.setPositionalAttribute(33, 1, '.LENGTHUNIT.'); }],
    ['the map unit', ENTITIES, (view) => { view.setPositionalAttribute(50, 2, 'INCH'); }],
    ['the factor of the map unit', ENTITIES, (view) => { view.setPositionalAttribute(51, 0, 0.5); }],
    ['the unit of the factor of the map unit', ENTITIES, (view) => { view.setPositionalAttribute(52, 2, '.MILLI.'); }],
    ['the reference system', ENTITIES, (view) => { view.setAttribute(40, 'Name', 'EPSG:25832'); }],
    ['the conversion', ENTITIES, (view) => { view.deleteEntity(41); }],
    ['the units of the project under property sets', SETS, (view) => { view.setPositionalAttribute(29, 0, ['#30']); }],
    ['a property of the second set', SETS, (view) => { view.setPositionalAttribute(75, 2, 2); }],
    ['the properties of a set', SETS, (view) => { view.setPositionalAttribute(63, 4, ['#60']); }],
    ['a new conversion set beside a reference system', CRS_SET, (view) => { view.createPropertySet(2, 'ePset_MapConversion', [{ name: 'Eastings', value: 5, type: PropertyValueType.Real }]); }],
    ['a new conversion set where nothing was', '', (view) => { view.createPropertySet(2, 'ePset_MapConversion', [{ name: 'Eastings', value: 5, type: PropertyValueType.Real }]); }],
    ['a new property of a set', CRS_SET, (view) => { view.setProperty(2, 'ePset_ProjectedCRS', 'MapUnit', 'FOOT'); }],
    ['another set that is renamed to one', OTHER_SET, (view) => { view.setAttribute(71, 'Name', 'ePset_MapConversion'); }],
    ['a new record of a set', '', (view) => { view.createEntity('IFCPROPERTYSET', ['0Pset00000000000000090', null, 'ePset_MapConversion', null, ['#60']]); }],
  ])('names %s', async (_name, records, edit) => {
    expect(await reasons(records, edit)).toEqual(NAMED);
  });

  it.each<[string, string, Edit]>([
    ['the unit of mass', ENTITIES, (view) => { view.setPositionalAttribute(33, 2, '.MEGA.'); }],
    ['a length unit the project does not use', ENTITIES, (view) => { view.setPositionalAttribute(30, 2, '.CENTI.'); }],
    ['a second length unit of the project', ENTITIES, (view) => { view.setPositionalAttribute(31, 2, '.CENTI.'); }],
    ['the name of the project', ENTITIES, (view) => { view.setAttribute(1, 'Name', 'New'); }],
    ['a conversion that was not read', ENTITIES, (view) => { view.setAttribute(42, 'Eastings', '9'); }],
    ['a property set beside the records', ENTITIES, (view) => { view.createPropertySet(2, 'ePset_MapConversion', [{ name: 'Eastings', value: 5, type: PropertyValueType.Real }]); }],
    ['another property', OTHER_SET, (view) => { view.setPositionalAttribute(70, 2, 'y'); }],
    ['the units of a project without georeferencing', '', (view) => { view.setPositionalAttribute(29, 0, ['#30']); }],
  ])('does not count %s', async (_name, records, edit) => {
    expect(await reasons(records, edit)).toEqual([]);
  });

  // The parser takes the first IfcSIUnit or IfcConversionBasedUnit of length it can read, and passes over these.
  it.each([
    ['a derived unit per length', 'IFCDERIVEDUNIT((#39),.MASSPERLENGTHUNIT.,$)'],
    ['a length unit nobody can convert', "IFCCONTEXTDEPENDENTUNIT(#34,.LENGTHUNIT.,'CUBIT')"],
    ['a conversion based length unit without a factor', "IFCCONVERSIONBASEDUNIT(#34,.LENGTHUNIT.,'CUBIT',$)"],
  ])('finds the length unit behind %s', async (_name, unit) => {
    const records = `#38=${unit};\n#39=IFCDERIVEDUNITELEMENT(#33,1);\n${SETS}`;
    const units = (text: string): string => text.replace('(#33,#32,#31)', '(#38,#31)');
    expect(await reasons(records, (view) => { view.setPositionalAttribute(31, 2, null); }, {}, units)).toEqual(NAMED);
    expect(await reasons(records, (view) => { view.setPositionalAttribute(33, 2, '.MEGA.'); }, {}, units)).toEqual([]);
  });

  it('counts the units for a georeferencing that only the edits state', async () => {
    const georefMutations = { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3, scale: 1.5 } };
    expect(await reasons('', (view) => { view.setPositionalAttribute(29, 0, ['#30']); }, { georefMutations })).toEqual(NAMED);
  });
});
