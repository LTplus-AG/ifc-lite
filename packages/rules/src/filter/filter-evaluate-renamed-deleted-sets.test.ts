/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15076: a deleted set stays out of the filter when its record is renamed, also where the sets are read from the file. */

import { expect, it } from 'vitest';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnProperties } from '@ifc-lite/parser';
import { quantitySetsFor, typePropertySetsFor } from './filter-evaluate-mutations.js';

const FIXTURE = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,$);
#2=IFCWALLTYPE('0000000000000000000002',$,'Type',$,$,(#4,#6),$,$,$,.STANDARD.);
#4=IFCPROPERTYSET('0000000000000000000004',$,'A',$,(#5));
#5=IFCPROPERTYSINGLEVALUE('Rating',$,IFCLABEL('EI60'),$);
#6=IFCPROPERTYSET('0000000000000000000006',$,'B',$,(#5));
#8=IFCELEMENTQUANTITY('0000000000000000000008',$,'Q',$,$,(#9));
#9=IFCQUANTITYLENGTH('Length',$,$,2.,$);
#12=IFCRELDEFINESBYPROPERTIES('0000000000000000000012',$,$,$,(#1),#8);
ENDSEC;
END-ISO-10303-21;`;

it('leaves out deleted sets that were renamed', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(FIXTURE).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live) => extractPropertiesOnDemand(store, id, live));
  const saved = extractTypeEntityOwnProperties(store, 2);
  expect(saved.map(set => set.name)).toEqual(['A', 'B']);
  view.deletePropertySet(2, 'A');
  view.setAttribute(4, 'Name', 'R');
  expect(typePropertySetsFor(saved, 2, view).map(set => set.name)).toEqual(['B']);

  // A view of a store from the server has no quantities of its own.
  expect(quantitySetsFor(store, 1, view).map(set => set.name)).toEqual(['Q']);
  view.deleteQuantitySet(1, 'Q', { globalId: '0000000000000000000008' });
  view.setAttribute(8, 'Name', 'R');
  expect(quantitySetsFor(store, 1, view)).toEqual([]);
  expect(extractQuantitiesOnDemand(store, 1)).toHaveLength(1);
});
