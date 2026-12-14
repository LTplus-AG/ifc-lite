/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { configureMutationView } from '@/utils/configureMutationView';
import { collectShares } from './collect-shares';

const IFC = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#10=IFCWALL('w',$,'Wall',$,$,$,$,$,$);
#11=IFCMATERIAL('Beton',$,$);
#12=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#20=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#21=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#21);
ENDSEC;
END-ISO-10303-21;`;

describe('readElementVolumes (#13356)', () => {
  it('reads a parsed model\'s material volumes through its live edits', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(store.properties ?? null, 'a');
    configureMutationView(view, store);
    const volumes = (version: number) => collectShares([{ modelId: 'a', store, idOffset: 0, view }], version)
      .map((s) => [s.elementId, s.ifcType, s.materialName, s.quantities.m3]);

    assert.deepEqual(volumes(0), [[10, 'IfcWall', 'Beton', 8]]);
    view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 12, QuantityType.Volume);
    assert.deepEqual(volumes(1), [[10, 'IfcWall', 'Beton', 12]]);
  });
});
