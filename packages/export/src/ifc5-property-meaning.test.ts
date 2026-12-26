/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14990: what the number of a property means, where the file or the session says it in an unusual place. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { declareProjectUnits, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MM, SET, bytesOf, exported, guid, model, readIfcx, reread, single, viewOf } from './__fixtures__/ifcx-property-model.js';
import { Ifc5Exporter, type Ifc5ExportOptions } from './ifc5-exporter.js';

const LENGTH = single('IFCLENGTHMEASURE(3000.)');
const three = { type: 'IfcLengthMeasure', value: 3, unit: 'm' };

/** Two projects, the first in metres and the second in `second`, each with a wall of its own. The third wall hangs nowhere. */
async function twoProjects(second = MM, change = (text: string): string => text): Promise<IfcDataStore> {
  const project = (n: number, assignment: number): string => `#${n}=IFCPROJECT('${guid(n)}',$,'P${n}',$,$,$,$,$,#${assignment});
#${n + 1}=IFCSITE('${guid(n + 1)}',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#${n + 2}=IFCRELAGGREGATES('${guid(n + 2)}',$,$,$,#${n},(#${n + 1}));
#${n + 3}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(n + 3)}',$,$,$,(#${n + 4}),#${n + 1});
#${n + 4}=IFCWALL('${guid(n + 4)}',$,'wall ${n}',$,$,$,$,$,$);`;
  return new IfcParser().parseColumnar(bytesOf(change(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#3=IFCUNITASSIGNMENT((#80));
#4=IFCUNITASSIGNMENT((#90));
#80=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
${second}
${project(10, 3)}
${project(20, 4)}
#34=IFCWALL('${guid(34)}',$,'wall 30',$,$,$,$,$,$);
#40=IFCPROPERTYSINGLEVALUE('Reach',$,IFCLENGTHMEASURE(3000.),$);
#41=IFCPROPERTYSET('${guid(41)}',$,'${SET}',$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#14,#24,#34),#41);
ENDSEC;
END-ISO-10303-21;`)));
}
function reachOf(store: IfcDataStore, view?: ReturnType<typeof viewOf>, options: Partial<Ifc5ExportOptions> = {}): Record<string, unknown> {
  const { content, stats } = new Ifc5Exporter(store, undefined, view).export({ includeGeometry: false, onlyKnownProperties: false, ...options });
  const { data } = JSON.parse(content) as { data: Array<{ attributes?: Record<string, unknown> }> };
  return {
    ...Object.fromEntries(data.flatMap(({ attributes }) => String(attributes?.['bsi::ifc::prop::Name']).startsWith('wall')
      ? [[attributes!['bsi::ifc::prop::Name'], attributes![`bsi::ifc::v5a::${SET}::Reach`]]] : [])),
    leftOut: stats.propertiesLeftOut.map(({ entityId, reason }) => [entityId, reason]),
  };
}

describe('the unit of the project a property belongs to (#14990)', () => {
  it('each wall is in the units of its own project, and one without a project is named if they differ', async () => {
    expect(reachOf(await twoProjects())).toEqual({ 'wall 10': { ...three, value: 3000 }, 'wall 20': three, 'wall 30': undefined, leftOut: [[34, 'unknown-unit']] });
    const same = '#90=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);';
    expect(reachOf(await twoProjects(same))).toMatchObject({ 'wall 30': { ...three, value: 3000 }, leftOut: [] });
  });

  it('a wall the session moved into another project is in the units of that one', async () => {
    const store = await twoProjects(), view = viewOf(store);
    view.setPositionalAttribute(13, 5, '#21');
    expect(reachOf(store, view)).toMatchObject({ 'wall 10': three, 'wall 20': three });
  });

  describe('a type is in the units of the project its elements are in', () => {
    /** The type of wall 10 is in metres until the session gives it to wall 20. */
    const typed = (): Promise<IfcDataStore> => twoProjects(MM, (text) => text.replace('#24,#34)', '#24,#34,#50)').replace('ENDSEC;\nEND-ISO', `#50=IFCWALLTYPE('${guid(50)}',$,'wall type',$,$,$,$,$,$,.STANDARD.);
#51=IFCRELDEFINESBYTYPE('${guid(51)}',$,$,$,(#14),#50);
ENDSEC;
END-ISO`));
    const typeOf = (store: IfcDataStore, view?: ReturnType<typeof viewOf>, applyMutations = true): unknown => {
      const { 'wall type': value, leftOut } = reachOf(store, view, { onlyTreeEntities: false, applyMutations });
      return (leftOut as unknown[][]).some(([id]) => id === 50) ? 'left out' : value;
    };
    const metres = { ...three, value: 3000 };

    it('as the file assigns it', async () => {
      expect(typeOf(await typed())).toEqual(metres);
    });

    it('as an edited, deleted or new assignment of the session says', async () => {
      const store = await typed();
      const moved = viewOf(store);
      moved.setPositionalAttribute(51, 4, ['#24']);
      expect([typeOf(store, moved), typeOf(store, moved, false)]).toEqual([three, metres]);
      const both = viewOf(store);
      both.setPositionalAttribute(51, 4, ['#14', '#24']);
      expect(typeOf(store, both)).toBe('left out');
      const none = viewOf(store);
      none.deleteEntity(51);
      expect(typeOf(store, none)).toBe('left out');
      none.createEntity('IfcRelDefinesByType', [guid(52), null, null, null, ['#24'], '#50']);
      expect(typeOf(store, none)).toEqual(three);
      const gone = viewOf(store);
      gone.deleteEntity(14);
      expect(typeOf(store, gone)).toBe('left out');
    });
  });

  it('projects agree on a unit that one declares and the other derives from its length', async () => {
    const area = (first: string, second: string, length: string) => twoProjects(`#90=IFCSIUNIT(*,.LENGTHUNIT.,${length},.METRE.);`, (text) => text
      .replace('((#80))', '((#80,#81))').replace('#80=', `#81=IFCSIUNIT(*,.AREAUNIT.,${first},.SQUARE_METRE.);\n#80=`)
      .replace('((#90))', `((#90${second}))`).replace('IFCLENGTHMEASURE(3000.)', 'IFCAREAMEASURE(5.)'));
    const five = { type: 'IfcAreaMeasure', value: 5, unit: 'm²' };
    expect(reachOf(await area('$', '', '$'))).toMatchObject({ 'wall 30': five, leftOut: [] });
    expect(reachOf(await area('.MILLI.', '', '.MILLI.'))).toMatchObject({ 'wall 30': { ...five, value: 5e-6 }, leftOut: [] });
    expect(reachOf(await area('$', '', '.MILLI.'))).toMatchObject({ 'wall 30': undefined, leftOut: [[34, 'unknown-unit']] });
  });

  it('projects with another zero point of the temperature do not agree', async () => {
    const degrees = (first: string, second: string) => twoProjects(MM, (text) => text
      .replace('((#80))', '((#80,#81))').replace('((#90))', '((#90,#91))').replace('IFCLENGTHMEASURE(3000.)', 'IFCTHERMODYNAMICTEMPERATUREMEASURE(20.)')
      .replace('#80=', `#81=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.${first}.);\n#91=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.${second}.);\n#80=`));
    expect(reachOf(await degrees('DEGREE_CELSIUS', 'KELVIN'))).toMatchObject({ 'wall 30': undefined, leftOut: [[34, 'unknown-unit']] });
    expect(reachOf(await degrees('DEGREE_CELSIUS', 'DEGREE_CELSIUS'))).toMatchObject({ 'wall 30': { value: 293.15, unit: 'K' }, leftOut: [] });
  });

  it('an edited unit of the project counts', async () => {
    const store = await model([['Reach', LENGTH], ['A', single('IFCAREAMEASURE(20000.)')]]);
    const view = viewOf(store);
    view.setPositionalAttribute(90, 2, '.CENTI.');
    expect(exported(store, {}, view).typed('Reach')).toEqual({ ...three, value: 30 });
    expect(exported(store, {}, view).typed('A')).toMatchObject({ value: 2, unit: 'm²' });
    expect(exported(store, { applyMutations: false }, view).typed('Reach')).toEqual(three);
    view.deleteEntity(90);
    expect(exported(store, {}, view).leftOut).toEqual([['Reach', 'unknown-unit'], ['A', 'unknown-unit']]);
  });

  it('a deleted unit of another kind does not cost a length property', async () => {
    const store = await model([['Reach', LENGTH], ['Turn', single('IFCPLANEANGLEMEASURE(90.)')]], `${MM}\n#91=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);`);
    const view = viewOf(store);
    view.deleteEntity(91);
    const { typed, leftOut } = exported(store, {}, view);
    expect([typed('Reach'), leftOut]).toEqual([three, [['Turn', 'unknown-unit']]]);
  });

  it('an edited unit of the property itself counts', async () => {
    const store = await model([['Gap', single('IFCLENGTHMEASURE(57.)', '#6')]], MM, '#6=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);');
    const view = viewOf(store);
    view.setPositionalAttribute(6, 2, '.DECI.');
    expect(exported(store, {}, view).typed('Gap')).toEqual({ ...three, value: 5.7 });
  });

  it('a property the session points at another unit is in that one, also with a new value', async () => {
    const own = '#6=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);';
    const store = await model([['Gap', single('IFCLENGTHMEASURE(57.)', '#6')], ['Free', single('IFCLENGTHMEASURE(57.)')], ['Both', single('IFCLENGTHMEASURE(57.)')]], MM, own);
    const view = viewOf(store);
    view.setPositionalAttribute(100, 3, '#90');
    view.setPositionalAttribute(101, 3, '#6');
    view.setPositionalAttribute(102, 3, '#6');
    view.setPositionalAttribute(102, 2, { typed: { type: 'IFCLENGTHMEASURE', value: 80 } });
    const { typed, leftOut } = exported(store, {}, view);
    expect([typed('Gap'), typed('Free'), typed('Both'), leftOut]).toEqual([{ ...three, value: 0.057 }, { ...three, value: 0.57 }, { ...three, value: 0.8 }, []]);
    view.setProperty(20, SET, 'Free', 9, PropertyValueType.Real);
    expect(exported(store, {}, view).typed('Free')).toEqual({ ...three, value: 0.09 });
    view.setProperty(20, SET, 'Free', 9, PropertyValueType.Real, 'ft');
    expect(exported(store, {}, view).typed('Free')).toEqual({ ...three, value: 9, unit: 'ft' });
  });

  it('units that cannot be read are not taken for SI: only a file that declares none is in SI', async () => {
    const properties = [['Reach', LENGTH], ['Steps', single('IFCINTEGER(4)')]] as const;
    const withContext = async (units: string, from = '', to = ''): Promise<ReturnType<typeof exported>> => {
      const store = await model(properties, units, '', (text) => text.replace(from, to));
      return exported(store);
    };
    expect((await withContext('', ',#3);', ',$);')).typed('Reach')).toEqual({ ...three, value: 3000 });
    // A missing assignment, one with a missing member, a member with an unknown name, and one that is no unit.
    for (const [units, from, to] of [[MM, ',#3);', ',#999);'], ['#91=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);', '((#91))', '((#91,#998))'], [MM.replace('METRE', 'ELL'), '', ''], [MM, ',#3);', ',#90);']]) {
      const result = await withContext(units, from, to);
      expect([to, result.leftOut, result.typed('Steps')]).toEqual([to, [['Reach', 'unknown-unit']], { type: 'IfcInteger', value: 4 }]);
    }
  });

  it('a model without its source knows only the length unit, and that only if the file declared it', async () => {
    const celsius = '#91=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);';
    const withoutSource = async (length: string, stated = false): Promise<ReturnType<typeof exported>> => {
      const store = await model([['Reach', LENGTH], ['T', single('IFCTHERMODYNAMICTEMPERATUREMEASURE(20.)')], ['A', single('IFCAREAMEASURE(5.)')], ['N', single('IFCINTEGER(4)')], ['Price', single('IFCMONETARYMEASURE(100.)')]], `${length}\n${celsius}`);
      const properties = viewOf(store).getForEntity(20);
      if (stated) declareProjectUnits(store.entityIndex, new Map([['LENGTHUNIT', { symbol: 'mm', siScale: 0.001 }]]));
      return exported({ ...store, source: new Uint8Array(0), onDemandPropertyMap: undefined, properties: { ...store.properties, getForEntity: (id: number) => id === 20 ? properties : [] } } as unknown as IfcDataStore, { onlyTreeEntities: false });
    };
    const { typed, leftOut } = await withoutSource(MM);
    expect([typed('Reach'), typed('N')]).toEqual([three, { type: 'IfcInteger', value: 4 }]);
    expect(leftOut).toEqual([['T', 'unknown-unit'], ['A', 'unknown-unit'], ['Price', 'unknown-unit']]);
    expect((await withoutSource("#90=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ell');")).leftOut[0]).toEqual(['Reach', 'unknown-unit']);
    // Units that were stated for the model cannot say its currency.
    const shared = await withoutSource(MM, true);
    expect([shared.typed('Reach'), shared.leftOut]).toEqual([three, expect.arrayContaining([['Price', 'unknown-unit']])]);
  });

  it('an amount without a known currency is named, and one in a file that declares none is written', async () => {
    const amounts = async (first: string, second: string): Promise<Record<string, unknown>> => {
      const store = await twoProjects(MM, (text) => text.replace('((#80))', `((#80${first && ',#81'}))`).replace('((#90))', `((#90${second && ',#91'}))`)
        .replace('#80=', `${first && `#81=IFCMONETARYUNIT('${first}');\n`}${second && `#91=IFCMONETARYUNIT('${second}');\n`}#80=`).replace('IFCLENGTHMEASURE(3000.)', 'IFCMONETARYMEASURE(100.)'));
      return reachOf(store);
    };
    const amount = { type: 'IfcMonetaryMeasure', value: 100 };
    expect(await amounts('SEK', 'CHF')).toEqual({ 'wall 10': { ...amount, unit: 'SEK' }, 'wall 20': { ...amount, unit: 'CHF' }, 'wall 30': undefined, leftOut: [[34, 'unknown-unit']] });
    expect(await amounts('CHF', '')).toMatchObject({ 'wall 20': amount, leftOut: [[34, 'unknown-unit']] });
    expect(await amounts('CHF', 'CHF')).toMatchObject({ 'wall 30': { ...amount, unit: 'CHF' }, leftOut: [] });
    expect(await amounts('', '')).toMatchObject({ 'wall 30': amount, leftOut: [] });
  });

  it('the unit of an enumeration belongs to the values picked from it (#11333)', async () => {
    const metres = "#19=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#18=IFCPROPERTYENUMERATION('Widths',(IFCLENGTHMEASURE(1.),IFCLENGTHMEASURE(2.)),#19);\n#17=IFCPROPERTYENUMERATION('Plain',(IFCLENGTHMEASURE(2000.)),$);";
    const store = await model([
      ['Own', 'IFCPROPERTYENUMERATEDVALUE((IFCLENGTHMEASURE(2.)),#18)'], ['Project', 'IFCPROPERTYENUMERATEDVALUE((IFCLENGTHMEASURE(2000.)),#17)'],
      ['Lost', 'IFCPROPERTYENUMERATEDVALUE((IFCLENGTHMEASURE(2.)),#997)'], ['Status', "IFCPROPERTYENUMERATEDVALUE((IFCLABEL('NEW')),#997)"],
    ], MM, metres);
    for (const view of [undefined, viewOf(store)]) {
      const { typed, leftOut } = exported(store, {}, view);
      expect([typed('Own'), typed('Project')]).toEqual([{ type: 'IfcText', value: '2', unit: 'm' }, { type: 'IfcText', value: '2', unit: 'm' }]);
      expect(typed('Status')).toMatchObject({ value: 'NEW' });
      expect(leftOut).toEqual([['Lost', 'unknown-unit']]);
    }
  });
});

describe('what a value says of itself (#14990)', () => {
  it('an official name holds only what it stands for', async () => {
    const store = await model([
      ['Height', single('IFCCOUNTMEASURE(4)')], ['Width', single('IFCREAL(3000.)')], ['Length', single("IFCLABEL('long')")], ['Depth', single('IFCREAL(2.)', '#6')],
      ['NumberOfStoreys', LENGTH], ['IsExternal', single("IFCLABEL('no')")], ['TypeName', single('IFCINTEGER(7)')],
    ], MM, '#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);');
    const known = exported(store, { onlyKnownProperties: true });
    expect(known.leftOut).toEqual(['Height', 'Width', 'Length', 'NumberOfStoreys', 'IsExternal', 'TypeName'].map((name) => [name, 'other-meaning']));
    expect(known.flat('Depth')).toBe(2);
    const all = exported(store);
    expect(all.leftOut).toEqual([]);
    expect([all.flat('Height'), all.flat('NumberOfStoreys'), all.typed('Height'), all.typed('NumberOfStoreys')])
      .toEqual([undefined, undefined, { type: 'IfcCountMeasure', value: 4 }, three]);
    const right = await model([['NumberOfStoreys', single('IFCINTEGER(3)')], ['IsExternal', single('IFCBOOLEAN(.F.)')], ['TypeName', single("IFCLABEL('W')")]]);
    expect(['NumberOfStoreys', 'IsExternal', 'TypeName'].map(exported(right, { onlyKnownProperties: true }).flat)).toEqual([3, false, 'W']);
  });

  it('a section modulus is no volume, although both are in m³', async () => {
    const store = await model([['Volume', single('IFCSECTIONMODULUSMEASURE(2.)')], ['NetVolume', single('IFCVOLUMEMEASURE(2.)')]], '#90=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);');
    const { flat, leftOut } = exported(store, { onlyKnownProperties: true });
    expect([flat('NetVolume'), leftOut]).toEqual([2, [['Volume', 'other-meaning']]]);
  });

  it('an official name added to an IFCX model needs a meaning, and an original one keeps its own', async () => {
    const node = { header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' }, imports: [], schemas: {},
      data: [{ path: 'wall', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::Name': 'wall', 'bsi::ifc::prop::Station': 7.5 } }] };
    const store = await readIfcx(JSON.stringify(node));
    const wall = Array.from(store.entities.expressId).find((id) => store.entities.getName(id) === 'wall')!;
    const official = { onlyKnownProperties: true, onlyTreeEntities: false };
    expect(exported(store, official).flat('Station')).toBe(7.5);
    const view = new MutablePropertyView(store.properties!, 'm');
    const set = store.properties!.getForEntity(wall).find(({ properties }) => properties.some(({ name }) => name === 'Station'))!.name;
    view.setProperty(wall, set, 'Station', 8.5, PropertyValueType.Real);
    view.setProperty(wall, 'Pset_Custom', 'Height', 12, PropertyValueType.Real, 'ft');
    view.setProperty(wall, 'Pset_Custom', 'Width', 12, PropertyValueType.Real);
    const { flat, leftOut } = exported(store, official, view);
    expect([flat('Station'), flat('Height'), flat('Width'), leftOut]).toEqual([8.5, undefined, undefined, [['Height', 'other-meaning'], ['Width', 'other-meaning']]]);
    view.setProperty(wall, set, 'Station', 9, PropertyValueType.Real, 'ft');
    expect(exported(store, official, view).flat('Station')).toBeUndefined();
  });

  it('a count keeps its fraction, also after import', async () => {
    const { typed, content } = exported(await model([['Pieces', single('IFCCOUNTMEASURE(2.5)')]]));
    expect(typed('Pieces')).toEqual({ type: 'IfcCountMeasure', value: 2.5 });
    expect((await reread(content)).get('Pieces')).toMatchObject({ value: 2.5, dataType: 'IFCCOUNTMEASURE' });
  });

  it('a length given in seconds by an edit has no size after import', async () => {
    const store = await model([['Reach', LENGTH]]), view = viewOf(store);
    view.setProperty(20, SET, 'Reach', 5, PropertyValueType.Real, 's');
    const reach = (await reread(exported(store, {}, view).content)).get('Reach')!;
    expect([reach.value, reach.unit, reach.unitSiScale]).toEqual([5, 's', undefined]);
  });

  it('a range or group that would lose a bound or a unit is named instead', async () => {
    const mm = (n: number): string => `IFCLENGTHMEASURE(${n}.)`;
    const store = await model([
      ['UpperAndSet', `IFCPROPERTYBOUNDEDVALUE(${mm(2000)},$,$,${mm(1500)})`], ['LowerAndSet', `IFCPROPERTYBOUNDEDVALUE($,${mm(500)},$,${mm(1500)})`],
      ['Full', `IFCPROPERTYBOUNDEDVALUE(${mm(2000)},${mm(500)},$,${mm(1500)})`],
      ['Cm', "IFCCOMPLEXPROPERTY('u',(#60))"], ['Inner', "IFCCOMPLEXPROPERTY('u',(#61))"], ['Cost', "IFCCOMPLEXPROPERTY('u',(#62))"], ['Fine', "IFCCOMPLEXPROPERTY('u',(#63))"],
    ], `${MM}\n#92=IFCMONETARYUNIT('CHF');`, `#6=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);
#60=IFCPROPERTYSINGLEVALUE('Depth',$,IFCREAL(57.),#6);
#61=IFCPROPERTYBOUNDEDVALUE('Rate',$,IFCREAL(5.),$,$,IFCREAL(4.));
#62=IFCPROPERTYSINGLEVALUE('Price',$,IFCMONETARYMEASURE(5.),$);
#63=IFCPROPERTYSINGLEVALUE('Colour',$,IFCLABEL('red'),$);`);
    for (const view of [undefined, viewOf(store)]) {
      const { typed, leftOut } = exported(store, {}, view);
      expect(leftOut).toEqual(['UpperAndSet', 'LowerAndSet', 'Cm', 'Inner', 'Cost'].map((name) => [name, 'not-writable']));
      expect(typed('Full')).toMatchObject({ value: '1.5 [0.5 – 2]', unit: 'm' });
      expect((typed('Fine') as { value: string }).value).toContain('red');
    }
    const view = viewOf(store);
    view.setProperty(20, SET, 'UpperAndSet', 1000, PropertyValueType.Real);
    expect(exported(store, {}, view).typed('UpperAndSet')).toEqual({ ...three, value: 1 });
  });
});
