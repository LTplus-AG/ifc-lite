/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14585: the IFCX export rounded an INTEGER beyond 2^53 without a word, where STEP keeps it. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, type PropertyValue } from '@ifc-lite/data';
import { IfcxWriter, parseIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { Ifc5Exporter, exportIfcxToStep } from './ifc5-exporter.js';
import { tryRestoreIfcxFromStep } from './ifc5-ifcx-restore.js';
import { StepExporter } from './step-exporter.js';

const BIG = '1234567890123456789';
const LOW = '-9007199254740993';
const SET = 'Pset_Tracking';
const key = (name: string) => `bsi::ifc::v5a::${SET}::${name}`;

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
#10=IFCPROPERTYSINGLEVALUE('Tag',$,IFCINTEGER(${BIG}),$);
#11=IFCPROPERTYSINGLEVALUE('Low',$,IFCINTEGER(${LOW}),$);
#12=IFCPROPERTYSINGLEVALUE('NumberOfStoreys',$,IFCINTEGER(${BIG}),$);
#13=IFCPROPERTYSINGLEVALUE('Small',$,IFCINTEGER(7),$);
#14=IFCPROPERTYSINGLEVALUE('Wide',$,IFCINTEGER(4294967297),$);
#15=IFCPROPERTYLISTVALUE('Codes',$,(IFCINTEGER(${BIG}),IFCINTEGER(2)),$);
#16=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCINTEGER(${BIG}),IFCINTEGER(1),$,$);
#20=IFCPROPERTYSET('0PSET00000000000000000',$,'${SET}',$,(#10,#11,#12,#13,#14,#15,#16));
#21=IFCRELDEFINESBYPROPERTIES('0REL000000000000000003',$,$,$,(#4),#20);
ENDSEC;
END-ISO-10303-21;
`;

const bufferOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const parseStep = (text: string) => new IfcParser().parseColumnar(bufferOf(text), { disableWorkerScan: true });

async function open(text = STEP) {
  const store = await parseStep(text);
  const view = new MutablePropertyView(store.properties, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  return { store, view };
}

/** The properties of the wall a reader of `content` finds, over all its sets. */
async function readBack(content: string): Promise<Record<string, PropertyValue>> {
  const store = await parseIfcx(bufferOf(content));
  const wall = [...store.entities.expressId].find((id) => store.entities.getName(id) === 'Wall')!;
  return Object.fromEntries(store.properties.getForEntity(wall).flatMap((set) => set.properties.map((p) => [p.name, p.value])));
}

describe('IFCX export of an integer beyond 2^53 (#14585)', () => {
  it.each(['file', 'view'])('writes every digit under the pset-qualified key, read from the %s', async (source) => {
    const { store, view } = await open();
    const { content, stats } = new Ifc5Exporter(store, null, source === 'view' ? view : null).export({ onlyKnownProperties: false });
    expect(content).toContain(`"value": "${BIG}"`);
    expect(content).toContain(`"value": "${LOW}"`);
    expect(content).not.toContain(String(Number(BIG)));
    expect(await readBack(content)).toMatchObject({ Tag: BIG, Low: LOW, Small: 7, Wide: 4294967297 });
    // The flat key holds a bare number, so only that property is reported.
    expect(stats.roundedIntegers).toEqual([{ entityId: 4, psetName: SET, propertyName: 'NumberOfStoreys', valueLost: false }]);
  });

  it('writes and reports the exact number under an official flat key, and reads it back', async () => {
    const { store } = await open();
    const { content, stats } = new Ifc5Exporter(store).export();
    expect(content).toContain(`"bsi::ifc::prop::NumberOfStoreys": ${BIG}`);
    expect(stats.roundedIntegers).toEqual([{ entityId: 4, psetName: SET, propertyName: 'NumberOfStoreys', valueLost: false }]);
    expect(await readBack(content)).toMatchObject({ NumberOfStoreys: BIG });
  });

  it('keeps the digits of members beside an edit, of a renamed member and of a typed edit, and reports a rounded one', async () => {
    const { store, view } = await open();
    view.setProperty(4, SET, 'Small', 8, PropertyValueType.Integer);
    view.renameProperty([4], { psetName: SET, propName: 'Low' }, { psetName: SET, propName: 'Renamed' });
    view.setProperty(4, SET, 'Typed', '1111111111111111111', PropertyValueType.Integer);
    view.setProperty(4, SET, 'Rounded', Number(BIG), PropertyValueType.Integer);
    const { content, stats } = new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false, applyMutations: true });
    expect(await readBack(content)).toMatchObject({ Tag: BIG, Renamed: LOW, Small: 8, Typed: '1111111111111111111' });
    expect(stats.roundedIntegers.filter((r) => r.valueLost).map((r) => r.propertyName)).toEqual(['Rounded']);
  });

  it('writes the exact members of a list and a bounded value', async () => {
    const { store } = await open();
    const { content } = new Ifc5Exporter(store).export({ onlyKnownProperties: false });
    const values = await readBack(content);
    expect(String(values.Codes)).toContain(BIG);
    expect(values.Range).toBe(`${BIG} [1 – ${BIG}]`);
  });

  it('keeps the digits through IFCX → STEP → IFCX, with and without an edit', async () => {
    const document = {
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' }, imports: [], schemas: {},
      data: [
        { path: 'p', children: { w: 'w' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject' }, 'bsi::ifc::prop::Name': 'P' } },
        { path: 'w', attributes: {
          'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'Wall',
          [key('Tag')]: { type: 'IfcInteger', value: BIG }, [key('Wide')]: { type: 'IfcInteger', value: 4294967297 },
          [key('Low')]: { type: 'IfcInteger', value: LOW }, 'bsi::ifc::prop::NumberOfStoreys': 0,
        } },
      ],
    } as unknown as IfcxFile;
    const text = JSON.stringify(document).replace('"bsi::ifc::prop::NumberOfStoreys":0', `"bsi::ifc::prop::NumberOfStoreys":${BIG}`);
    const step = exportIfcxToStep(text).content;
    expect(step.match(new RegExp(`IFCINTEGER\\(${BIG}\\)`, 'g'))).toHaveLength(2);
    expect(step).toContain(`IFCINTEGER(${LOW})`);
    expect(step).toContain('IFCINTEGER(4294967297)');

    const { store, view } = await open(step);
    expect(JSON.parse(tryRestoreIfcxFromStep(store, null, { prettyPrint: false })!.content).data[1].attributes[key('Tag')]).toEqual({ type: 'IfcInteger', value: BIG });
    const wall = [...store.entities.expressId].find((id) => store.entities.getName(id) === 'Wall')!;
    view.renameProperty([wall], { psetName: SET, propName: 'Low' }, { psetName: SET, propName: 'Renamed' });
    view.setProperty(wall, SET, 'Rounded', Number(BIG), PropertyValueType.Integer);
    const restored = tryRestoreIfcxFromStep(store, view, { applyMutations: true })!;
    expect(restored.content).toContain(`"bsi::ifc::prop::NumberOfStoreys": ${BIG}`);
    expect(await readBack(restored.content)).toMatchObject({ Tag: BIG, Renamed: LOW, NumberOfStoreys: BIG, Wide: 4294967297 });
    expect(restored.stats.roundedIntegers).toEqual([{ entityId: wall, psetName: SET, propertyName: 'Rounded', valueLost: true }]);
  });

  it('keeps the digits an IFCX file holds when it is saved as IFCX by the table writer', async () => {
    const { store } = await open();
    const { content } = new Ifc5Exporter(store).export({ onlyKnownProperties: false });
    const imported = await parseIfcx(bufferOf(content));
    const saved = new IfcxWriter({ entities: imported.entities, properties: imported.properties, strings: imported.strings }).export();
    expect(saved.content).toContain(BIG);
    expect(saved.content).not.toContain(String(Number(BIG)));
    expect(saved.stats.roundedIntegers.every((r) => !r.valueLost)).toBe(true);
  });

  it('agrees with the STEP export', async () => {
    const { store, view } = await open();
    view.setProperty(4, SET, 'Small', 8, PropertyValueType.Integer);
    const step = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
    expect(step.match(new RegExp(`IFCINTEGER\\(${BIG}\\)`, 'g'))!.length).toBeGreaterThanOrEqual(2);
  });
});
