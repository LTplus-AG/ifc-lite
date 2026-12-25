/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14649: the IFCX export wrote `null` for a numeric property whose value is text, such as a range. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, type PropertyValue } from '@ifc-lite/data';
import { parseIfcx } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';

const BIG = '1234567890123456789';
const SET = 'Pset_Limits';
const WALL = 4;
const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0PROJECT00000000000000',$,'P',$,$,$,$,$,$);
#2=IFCSITE('0SITE00000000000000000',$,'S',$,$,$,$,$,$,$,$,$,$,$);
#3=IFCRELAGGREGATES('0REL000000000000000001',$,$,$,#1,(#2));
#4=IFCWALL('0WALL00000000000000000',$,'Wall',$,$,$,$,$,$);
#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('0REL000000000000000002',$,$,$,(#4),#2);
#10=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(9.),IFCREAL(1.),$,$);
#11=IFCPROPERTYBOUNDEDVALUE('SetPoint',$,IFCFORCEMEASURE(8.),IFCFORCEMEASURE(2.),$,IFCFORCEMEASURE(5.));
#12=IFCPROPERTYBOUNDEDVALUE('BigRange',$,IFCINTEGER(${BIG}),IFCINTEGER(1),$,$);
#13=IFCPROPERTYBOUNDEDVALUE('UpperOnly',$,IFCREAL(9.5),$,$,$);
#14=IFCPROPERTYBOUNDEDVALUE('NoBounds',$,$,$,$,$);
#15=IFCPROPERTYBOUNDEDVALUE('RefElevation',$,IFCLENGTHMEASURE(4.5),IFCLENGTHMEASURE(3.),$,$);
#16=IFCPROPERTYSINGLEVALUE('Plain',$,IFCREAL(2.5),$);
#20=IFCPROPERTYSET('0PSET00000000000000000',$,'${SET}',$,(#10,#11,#12,#13,#14,#15,#16));
#21=IFCRELDEFINESBYPROPERTIES('0REL000000000000000003',$,$,$,(#4),#20);
ENDSEC;
END-ISO-10303-21;
`;

const bufferOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

async function open() {
  const store = await new IfcParser().parseColumnar(bufferOf(STEP), { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  return { store, view };
}

/** All attributes of the file's nodes whose key ends in one of the fixture's property names. */
function written(content: string): Record<string, unknown> {
  const { data } = JSON.parse(content) as { data: Array<{ attributes?: Record<string, unknown> }> };
  return Object.assign({}, ...data.map((node) => node.attributes ?? {})) as Record<string, unknown>;
}

async function readBack(content: string): Promise<Record<string, PropertyValue>> {
  const store = await parseIfcx(bufferOf(content));
  const wall = [...store.entities.expressId].find((id) => store.entities.getName(id) === 'Wall')!;
  return Object.fromEntries(store.properties.getForEntity(wall).flatMap((set) => set.properties.map((p) => [p.name, p.value])));
}

const RANGES = {
  Range: '9 [1 – 9]', SetPoint: '5 [2 – 8]', BigRange: `${BIG} [1 – ${BIG}]`, RefElevation: '4.5 [3 – 4.5]',
};

describe('IFCX export of a bounded value (#14649)', () => {
  it.each(['file', 'edited session'])('writes a range as text and gives it back, from the %s', async (source) => {
    const { store, view } = await open();
    if (source !== 'file') view.setProperty(WALL, SET, 'Plain', 3.5, PropertyValueType.Real);
    const { content } = new Ifc5Exporter(store, null, source === 'file' ? undefined : view).export({ onlyKnownProperties: false });
    const attributes = written(content);
    expect(attributes[`bsi::ifc::v5a::${SET}::Range`]).toEqual({ type: 'IfcText', value: RANGES.Range });
    expect(await readBack(content)).toMatchObject({ ...RANGES, UpperOnly: 9.5, Plain: source === 'file' ? 2.5 : 3.5 });
  });

  it('writes a range under an official flat key in the default export', async () => {
    const { store } = await open();
    const { content } = new Ifc5Exporter(store).export();
    expect(written(content)['bsi::ifc::prop::RefElevation']).toBe(RANGES.RefElevation);
    expect(await readBack(content)).toMatchObject({ RefElevation: RANGES.RefElevation });
  });

  it('keeps numbers numbers, and writes null only for a value that is not stated', async () => {
    const { store } = await open();
    const attributes = written(new Ifc5Exporter(store).export({ onlyKnownProperties: false }).content);
    expect(attributes[`bsi::ifc::v5a::${SET}::Plain`]).toEqual({ type: 'IfcReal', value: 2.5 });
    expect(attributes[`bsi::ifc::v5a::${SET}::UpperOnly`]).toEqual({ type: 'IfcReal', value: 9.5 });
    expect(attributes[`bsi::ifc::v5a::${SET}::NoBounds`]).toMatchObject({ value: null });
  });

  it.each([PropertyValueType.Real, PropertyValueType.Integer])('writes text a session gave a numeric property (type %i), and a number given as text as that number', async (type) => {
    const { store, view } = await open();
    view.setProperty(WALL, SET, 'Words', 'n/a', type);
    view.setProperty(WALL, SET, 'Digits', '12', type);
    const attributes = written(new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false }).content);
    expect(attributes[`bsi::ifc::v5a::${SET}::Words`]).toEqual({ type: 'IfcText', value: 'n/a' });
    expect(attributes[`bsi::ifc::v5a::${SET}::Digits`]).toMatchObject({ value: 12 });
  });

  it.each([PropertyValueType.Real, PropertyValueType.Integer])('writes blank text in a numeric property (type %i) as null, not as 0', async (type) => {
    const { store, view } = await open();
    view.setProperty(WALL, SET, 'Empty', '', type);
    view.setProperty(WALL, SET, 'Blank', '  ', type);
    view.setProperty(WALL, SET, 'Width', '', type);
    view.setProperty(WALL, SET, 'Zero', '0', type);
    const attributes = written(new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false }).content);
    expect(attributes[`bsi::ifc::v5a::${SET}::Empty`]).toMatchObject({ value: null });
    expect(attributes[`bsi::ifc::v5a::${SET}::Blank`]).toMatchObject({ value: null });
    expect(attributes['bsi::ifc::prop::Width']).toBeNull();
    expect(attributes[`bsi::ifc::v5a::${SET}::Zero`]).toMatchObject({ value: 0 });
  });

  it.each([PropertyValueType.Integer, PropertyValueType.Real])('keeps an integer string beyond Number.MAX_VALUE (type %i) on the exact IfcInteger path', async (type) => {
    const huge = `1${'0'.repeat(309)}`;
    const { store, view } = await open();
    view.setProperty(WALL, SET, 'Huge', huge, type);
    view.setProperty(WALL, SET, 'NumberOfStoreys', huge, type);
    const { content, stats } = new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false });
    const attributes = written(content);
    expect(attributes[`bsi::ifc::v5a::${SET}::Huge`]).toEqual({ type: 'IfcInteger', value: huge });
    expect(content).toContain(`"bsi::ifc::prop::NumberOfStoreys": ${huge}`);
    expect(content).not.toContain(`"bsi::ifc::prop::NumberOfStoreys": "${huge}"`);
    expect(stats.roundedIntegers).toContainEqual({ entityId: WALL, psetName: SET, propertyName: 'NumberOfStoreys', valueLost: false });
  });
});
