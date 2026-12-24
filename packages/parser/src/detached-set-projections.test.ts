/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expect, it } from 'vitest';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, extractTypePropertiesOnDemand } from './index.js';
import { readCurrentEntityQuantities } from './current-occurrence-quantities.js';
import { readCurrentTypeQuantitiesVisiting } from './current-type-quantities.js';

const source = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,.STANDARD.);
#2=IFCWALLTYPE('0000000000000000000002',$,'Type',$,$,(#4,#6),$,$,$,.STANDARD.);
#3=IFCRELDEFINESBYTYPE('0000000000000000000003',$,$,$,(#1),#2);
#4=IFCPROPERTYSET('0000000000000000000004',$,'Pset_A',$,(#5));
#5=IFCPROPERTYSINGLEVALUE('Rating',$,IFCLABEL('EI60'),$);
#6=IFCPROPERTYSET('0000000000000000000006',$,'Pset_A',$,(#7));
#7=IFCPROPERTYSINGLEVALUE('Rating',$,IFCLABEL('EI30'),$);
#8=IFCELEMENTQUANTITY('0000000000000000000008',$,'Qto_A',$,$,(#9));
#9=IFCQUANTITYLENGTH('Length',$,$,2.,$);
#10=IFCELEMENTQUANTITY('0000000000000000000010',$,'Qto_A',$,$,(#11));
#11=IFCQUANTITYLENGTH('Length',$,$,0.,$);
#12=IFCRELDEFINESBYPROPERTIES('0000000000000000000012',$,$,$,(#1),#8);
#13=IFCRELDEFINESBYPROPERTIES('0000000000000000000013',$,$,$,(#1),#10);
ENDSEC;END-ISO-10303-21;`;

it.each(['Name', 'GlobalId', 'Name without source ids'])('preserves detach across %s in parser projections (#13912)', async edit => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  // Spreading models a table-backed reader that preserves GlobalId but has no native id.
  const original = <T extends object>(set: T) => edit === 'Name without source ids' ? { ...set } : set;
  view.setOnDemandExtractor((id, current) => extractPropertiesOnDemand(store, id, current).map(original));
  view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current).map(original));
  const properties = () => extractTypePropertiesOnDemand(store, 1, view)?.properties;
  const quantities = () => readCurrentEntityQuantities(store, 1, 1, view).sets;
  expect(properties()).toHaveLength(2);
  expect(quantities()).toHaveLength(2);
  view.deletePropertySet(2, 'Pset_A', { globalId: '0000000000000000000006' });
  view.deleteQuantitySet(1, 'Qto_A', { globalId: '0000000000000000000010' });
  for (const id of [6, 10]) {
    if (edit === 'GlobalId') view.setPositionalAttribute(id, 0, String(id + 100).padStart(22, '0'));
    else view.setAttribute(id, 'Name', 'Renamed');
  }
  const edited = (id: number) => edit === 'GlobalId' ? { globalId: String(id + 100).padStart(22, '0') } : { name: 'Renamed' };
  expect(extractPropertiesOnDemand(store, 2, view)).toContainEqual(expect.objectContaining(edited(6)));
  expect(extractQuantitiesOnDemand(store, 1, view)).toContainEqual(expect.objectContaining(edited(10)));
  expect(properties()).toMatchObject([{ globalId: '0000000000000000000004', properties: [{ name: 'Rating', value: 'EI60' }] }]);
  expect(quantities()).toMatchObject([{ globalId: '0000000000000000000008', quantities: [{ name: 'Length', value: 2 }] }]);
});

// A complex quantity is read past the view, which knows flat numbers only (#15076).
it('gives no complex quantity of a deleted set after a rename', async () => {
  const group = `#14=IFCPHYSICALCOMPLEXQUANTITY('Layer',$,(#9),'layer',$,$);
#8=IFCELEMENTQUANTITY('0000000000000000000008',$,'Qto_A',$,$,(#9,#14));`;
  const text = source.replace(/#8=IFCELEMENTQUANTITY.*\n/, `${group}\n`).replace('(#4,#6)', '(#4,#6,#8)').replace(/#1[03]=.*\n/g, '');
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor((id, current) => id === 2 ? extractTypeEntityOwnQuantities(store, id, current) : extractQuantitiesOnDemand(store, id, current));
  const groups = () => {
    const found: string[] = [];
    readCurrentEntityQuantities(store, 1, 1, view, name => { found.push(`wall ${name}`); });
    readCurrentTypeQuantitiesVisiting(store, 1, view, name => { found.push(`type ${name}`); });
    return found;
  };
  expect(groups()).toEqual(['wall Layer', 'type Layer']);
  for (const id of [1, 2]) view.deleteQuantitySet(id, 'Qto_A');
  expect(groups()).toEqual([]);
  view.setAttribute(8, 'Name', 'Renamed');
  expect(groups()).toEqual([]);
});
