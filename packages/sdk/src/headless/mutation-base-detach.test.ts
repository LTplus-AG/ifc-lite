/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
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

it('connects the property reader from the start in the SDK/CLI default so normal edits, detaches, and renames never trigger blind-edit refusal (#14977)', async () => {
  const gx = '1Ce0tO3vL7gR2pN6mS4aX2';
  const go = '1Ce0tO3vL7gR2pN6mS4aO2';
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','2026-12-26T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);
#10=IFCWALL('2Z2BGIG3j5fRzbeoRb82W2',$,'W1',$,$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('A',$,IFCIDENTIFIER('a'),$);
#21=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);
#22=IFCPROPERTYSET('${gx}',$,'X',$,(#20,#21));
#23=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bX2',$,$,$,(#10),#22);
#24=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('k'),$);
#25=IFCPROPERTYSET('${go}',$,'O',$,(#24));
#26=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bO2',$,$,$,(#10),#25);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer);
  const makeView = () => {
    const view = new MutablePropertyView(null, 'default');
    configureSourceMutationView(store, view);
    return view;
  };

  const v1 = makeView();
  expect(v1.hasPropertyBase()).toBe(true);
  v1.setProperty(10, 'X', 'A', 'n', PropertyValueType.Label);
  v1.deletePropertySet(10, 'X', { globalId: gx });
  v1.setProperty(10, 'X', 'A', 'n', PropertyValueType.Label);
  expect(() => v1.refuseBlindEdits(10)).not.toThrow();

  const v2 = makeView();
  v2.setProperty(10, 'X', 'A', 'n', PropertyValueType.Label);
  v2.createPropertySet(10, 'X', [{ name: 'C', value: 'c', type: PropertyValueType.Label }]);
  v2.renameProperty([10], { psetName: 'X' }, { psetName: 'Y' });
  expect(() => v2.refuseBlindEdits(10)).not.toThrow();

  const v3 = makeView();
  v3.renameProperty([10], { psetName: 'O', propName: 'K' }, { psetName: 'X', propName: 'K' });
  v3.renameProperty([10], { psetName: 'X' }, { psetName: 'O' });
  expect(() => v3.refuseBlindEdits(10)).not.toThrow();
});
