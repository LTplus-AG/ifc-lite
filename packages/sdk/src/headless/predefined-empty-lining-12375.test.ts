/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12375: a named door lining record whose every attribute is unset reads as
 * no property set (it has no values to show), yet an edit named after it
 * would export as an ordinary `IfcPropertySet` beside the untouched record.
 * Through the SDK, `bim.mutate.setProperty` must refuse it as it refuses a
 * valued lining.
 */

import { expect, it } from 'vitest';
import { openModel } from '../headless.js';

const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-02T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21,#24),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);
#24=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU4',$,'Empty Lining',$,$,$,$,$,$,$,$,$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

it('refuses a property write into a named predefined set that has no valued attribute', async () => {
  const model = await openModel(new TextEncoder().encode(IFC), { modelId: 'm', disableWorkerScan: true });
  try {
    const ref = { modelId: 'm', expressId: 20 };
    const { mutate } = model.bim;
    expect(() => mutate.setProperty(ref, 'Door Lining', 'LiningDepth', 0.2)).toThrow(/predefined property set/);
    expect(() => mutate.setProperty(ref, 'Empty Lining', 'LiningDepth', 0.2)).toThrow(/"Empty Lining".*predefined property set/);
    expect(() => mutate.deleteProperty(ref, 'Empty Lining', 'LiningDepth')).toThrow(/predefined property set/);
    // Control: a name no record carries is still created.
    expect(() => mutate.setProperty(ref, 'Brand New', 'X', 1)).not.toThrow();
  } finally { model.close(); }
});
