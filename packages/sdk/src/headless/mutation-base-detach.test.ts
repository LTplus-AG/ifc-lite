/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { configureSourceMutationView } from './mutation-base.js';

const LINING = '1Ce0tO3vL7gR2pN6mS4aU1';
const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','2026-12-23T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);
#20=IFCDOOR('2Z2BGIG3j5fRzbeoRb82L1',$,'D1',$,$,$,$,$,2.1,0.9,$,$,$);
#21=IFCDOORLININGPROPERTIES('${LINING}',$,'Lining',$,0.1,$,$,$,$,$,$,$,$,$,$,$,$);
#31=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bV1',$,$,$,(#20),#21);
ENDSEC;
END-ISO-10303-21;`;

it('gives the view enough to tell that a replayed detach names a predefined set (#14736)', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer);
  const journal = new MutablePropertyView(null, 'm'), view = new MutablePropertyView(null, 'm');
  journal.deletePropertySet(20, 'Lining', { globalId: LINING });
  configureSourceMutationView(store, view);
  view.importMutations(journal.exportMutations());
  expect(view.getEffectiveChanges()).toEqual([]);
  expect(view.hasPendingChanges()).toBe(false);
  expect(() => view.deletePropertySet(20, 'Lining')).toThrow(/predefined property set/);
});
