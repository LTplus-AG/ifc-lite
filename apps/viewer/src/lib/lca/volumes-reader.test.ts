/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractMaterialVolumes, IfcParser } from '@ifc-lite/parser';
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

  it('decodes a shared material association once for an unedited model (Neon r4 on #13582)', async () => {
    const n = 40;
    const walls = Array.from({ length: n }, (_, i) => `#${100 + i}=IFCWALL('w${i}',$,'Wall',$,$,$,$,$,$);`).join('\n');
    const shared = IFC.replace(/#10=IFCWALL[^\n]*\n/, `${walls}\n`)
      .replace(/#12=IFCRELASSOCIATESMATERIAL\('a',\$,\$,\$,\(#10\),#11\);\n/, `#12=IFCRELASSOCIATESMATERIAL('a',$,$,$,(${Array.from({ length: n }, (_, i) => `#${100 + i}`).join(',')}),#11);\n`);
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(shared).buffer, { disableWorkerScan: true });
    // Count reads of the association's record: the parser decodes it on every uncached lookup.
    const byId = store.entityIndex.byId;
    const get = byId.get.bind(byId);
    let decodes = 0;
    byId.get = (id) => { if (id === 12) decodes++; return get(id); };
    const unedited = (read?: Parameters<typeof collectShares>[2]) => collectShares([{ modelId: 'a', store, idOffset: 0, view: null }], 0, read);

    const linear = unedited();
    assert.equal(linear.length, n);
    assert.ok(linear.every((s) => s.materialName === 'Beton'));
    assert.ok(decodes <= 2, `the association was decoded ${decodes} times for ${n} walls`);
    // Same shares as reading without a view, which decodes it per wall.
    decodes = 0;
    assert.deepEqual(unedited((s, id, view) => extractMaterialVolumes(s, id, view)), linear);
    assert.ok(decodes >= n);
  });
});
