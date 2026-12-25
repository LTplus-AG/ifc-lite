/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { parseModel } from '@ifc-lite/parser';
import { createBimContext } from '../context.js';
import { HeadlessBackend } from '../headless.js';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);
#20=IFCWALLTYPE('0000000000000000000020',$,'WT',$,$,(#21),$,$,$,.STANDARD.);
#21=IFCELEMENTQUANTITY('0000000000000000000021',$,'Qto_Type',$,$,(#22,#23));
#22=IFCQUANTITYLENGTH('Stated',$,#4,30.,$);
#23=IFCQUANTITYLENGTH('Plain',$,$,2.,$);
#30=IFCRELDEFINESBYTYPE('0000000000000000000030',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;

it('typeProperties() says in which unit a quantity of the type is, and when that is unknown (#14775)', async () => {
  const { store } = await parseModel(new TextEncoder().encode(MODEL), { disableWorkerScan: true });
  const backend = new HeadlessBackend(store, 't.ifc', 'm');
  try {
    const bim = createBimContext({ backend });
    const quantities = () => bim.typeProperties({ modelId: 'm', expressId: 10 })?.quantities?.flatMap(set => set.quantities);
    const stated = { name: 'Stated', type: QuantityType.Length, value: 30, explicitUnit: 'mm', explicitUnitSiScale: 0.001 };
    const plain = { name: 'Plain', type: QuantityType.Length, value: 2 };
    expect(quantities()).toEqual([stated, plain]);

    backend.getOrCreateMutationView().setQuantity(20, 'Qto_Type', 'Plain', 35, QuantityType.Length, 'furlong');
    expect(quantities()).toEqual([stated, { ...plain, value: 35, explicitUnitUnresolved: true }]);
  } finally { backend.dispose(); }
});
