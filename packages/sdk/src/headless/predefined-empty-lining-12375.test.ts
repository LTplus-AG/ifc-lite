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

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { openModel } from '../headless.js';
import { createHeadlessMutateAdapter } from '../headless-mutate.js';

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

describe('a predefined property set through the headless adapter (#12375)', () => {
  it('refuses setProperty and deleteProperty on a door lining set with a clear error, and still edits an ordinary set', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Door Lining', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 0.1 }] },
      { name: 'Pset_DoorCommon', properties: [{ name: 'Reference', type: PropertyValueType.String, value: 'D-01' }] },
    ]);
    const mutate = createHeadlessMutateAdapter(() => view, () => null);
    const ref = { modelId: 'default', expressId: 60 };
    expect(() => mutate.setProperty(ref, 'Door Lining', 'LiningDepth', 0.2)).toThrow(/"Door Lining".*predefined property set.*read-only/);
    expect(() => mutate.deleteProperty(ref, 'Door Lining', 'LiningDepth')).toThrow(/predefined property set/);
    expect(view.getPropertyValue(60, 'Door Lining', 'LiningDepth')).toBe(0.1);
    mutate.setProperty(ref, 'Pset_DoorCommon', 'Reference', 'D-02');
    expect(view.getPropertyValue(60, 'Pset_DoorCommon', 'Reference')).toBe('D-02');
  });
});
