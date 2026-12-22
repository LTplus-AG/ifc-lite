/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
// #14468: `{ literal: '#8' }` is saved as the text '#8' and `{ typed }` as IFCINTEGER(8).
// Neither is a reference, so the open model must not give the wall what the file does not.
import { expect, it } from 'vitest';
import type { IfcAttributeValue } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, extractTypePropertiesOnDemand, extractTypeQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const WALL = 8, WALLS = 60;
const guid = (id: number) => String(id).padStart(22, '0');
const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });

/** With `unreadable`, one type row names no type, so types come from the recovery reads. */
const file = (unreadable: boolean) => new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,$);
#2=IFCWALLTYPE('${guid(2)}',$,'T',$,$,(#3,#4),$,$,$,.NOTDEFINED.);
#3=IFCPROPERTYSET('${guid(3)}',$,'P',$,(#5));
#4=IFCELEMENTQUANTITY('${guid(4)}',$,'Q',$,$,(#7));
#5=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#7=IFCQUANTITYLENGTH('Length',$,$,5.,$);
${unreadable ? `#6=IFCRELDEFINESBYTYPE('${guid(6)}',$,$,$,(#100),$);` : ''}
#${WALL}=IFCWALL('${guid(WALL)}',$,'W',$,$,$,$,$,.NOTDEFINED.);
${Array.from({ length: WALLS }, (_, i) => `#${100 + i}=IFCWALL('${guid(100 + i)}',$,'W',$,$,$,$,$,.NOTDEFINED.);
#${200 + i}=IFCRELDEFINESBYTYPE('${guid(200 + i)}',$,$,$,(#${100 + i}),#2);`).join('\n')}
ENDSEC;END-ISO-10303-21;`);

const read = (store: IfcDataStore, view: MutablePropertyView) => ({
  type: extractTypePropertiesOnDemand(store, WALL, view)?.typeId ?? null,
  typeQuantities: extractTypeQuantitiesOnDemand(store, WALL, view)?.typeId ?? null,
  sets: extractPropertiesOnDemand(store, WALL, view).map(set => set.name),
});

const NONE = { type: null, typeQuantities: null, sets: [] };
const members: Array<[string, IfcAttributeValue, ReturnType<typeof read>]> = [
  ['a reference', [`#${WALL}`], { type: 2, typeQuantities: 2, sets: ['P'] }],
  ['quoted text', [{ literal: `#${WALL}` }], NONE],
  ['a typed number', { typed: { type: 'IfcInteger', value: WALL } }, NONE],
  ['a typed number without the IFC prefix', { typed: { type: 'Integer', value: WALL } }, NONE],
  ['a typed text', { typed: { type: 'IfcLabel', value: `#${WALL}` } }, NONE],
];

for (const unreadable of [true, false]) {
  it.each(members)(`reads the same before and after saving, ${unreadable ? 'with' : 'without'} an unreadable type row: %s`, async (_name, value, readable) => {
    // Type quantities are refused while any type row is unreadable.
    const expected = unreadable ? { ...readable, typeQuantities: null } : readable;
    for (const order of ['first', 'last']) {
      const store = await parse(file(unreadable));
      const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
      editor.addEntity('IfcRelDefinesByType', [guid(300), null, null, null, value, '#2']);
      editor.addEntity('IfcRelDefinesByProperties', [guid(301), null, null, null, value, '#3']);
      if (order === 'last') for (let i = 0; i < WALLS; i++) extractTypePropertiesOnDemand(store, 100 + i, view);
      expect(read(store, view), `wall read ${order}`).toEqual(expected);
      editor.setAttribute(100, 'Name', 'Renamed');
      expect(read(store, view), `after another edit, wall read ${order}`).toEqual(expected);
      const saved = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
      expect(read(await parse(saved), new MutablePropertyView(null, 'saved')), `saved file, wall read ${order}`).toEqual(expected);
    }
  });
}
