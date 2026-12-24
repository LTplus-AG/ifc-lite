/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15076: charts do not show a deleted set of a type or an element again after a rename. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { ElementFieldBinding } from '@ifc-lite/charts';
import { createElementFieldReader } from './element-field-reader.js';

const FIXTURE = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,$);
#2=IFCWALLTYPE('0000000000000000000002',$,'Type',$,$,(#4,#13),$,$,$,.STANDARD.);
#3=IFCRELDEFINESBYTYPE('0000000000000000000003',$,$,$,(#1),#2);
#4=IFCPROPERTYSET('0000000000000000000004',$,'Pset_A',$,(#5));
#5=IFCPROPERTYSINGLEVALUE('Rating',$,IFCLABEL('EI60'),$);
#8=IFCELEMENTQUANTITY('0000000000000000000008',$,'Qto_A',$,$,(#9));
#9=IFCQUANTITYLENGTH('Length',$,$,2.,$);
#12=IFCRELDEFINESBYPROPERTIES('0000000000000000000012',$,$,$,(#1),#8);
#13=IFCELEMENTQUANTITY('0000000000000000000013',$,'Qto_T',$,$,(#9));
ENDSEC;
END-ISO-10303-21;`;

const property: ElementFieldBinding = { kind: 'property', psetName: 'Pset_A', propertyName: 'Rating', valueKind: 'category' };
const quantity = (qsetName: string): ElementFieldBinding => ({ kind: 'quantity', qsetName, quantityName: 'Length', valueKind: 'number' });

test('#15076 a deleted set stays out of charts when its record is renamed', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(FIXTURE).buffer);
  // As for a model from the server: the session has edits only, the sets come from the store.
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live) => extractPropertiesOnDemand(store, id, live));
  const values = () => [property, quantity('Qto_A'), quantity('Qto_T')].map((binding) => createElementFieldReader(store, view).readResolved(1, binding).value);
  assert.deepEqual(values(), ['EI60', 2, 2]);
  view.deletePropertySet(2, 'Pset_A');
  view.deleteQuantitySet(1, 'Qto_A', { globalId: '0000000000000000000008' });
  view.deleteQuantitySet(2, 'Qto_T', { globalId: '0000000000000000000013' });
  for (const id of [4, 8, 13]) view.setAttribute(id, 'Name', 'Renamed');
  assert.deepEqual(values().map((value) => value ?? null), [null, null, null]);
});
