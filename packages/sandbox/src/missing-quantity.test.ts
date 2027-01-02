/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { openModel } from '@ifc-lite/sdk/headless';
import { NAMESPACE_SCHEMAS } from './index.js';

const MODEL = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,$);
#20=IFCWALL('0Wall000000000000000020',$,'Wall Missing',$,$,$,$,$,$);
#21=IFCWALL('0Wall000000000000000021',$,'Wall Zero',$,$,$,$,$,$);
#30=IFCQUANTITYLENGTH('Length',$,$,$,$);
#31=IFCELEMENTQUANTITY('0Qset000000000000000031',$,'Qto_WallBaseQuantities',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000032',$,$,$,(#20),#31);
#40=IFCQUANTITYLENGTH('Length',$,$,0.,$);
#41=IFCELEMENTQUANTITY('0Qset000000000000000041',$,'Qto_WallBaseQuantities',$,$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000042',$,$,$,(#21),#41);
ENDSEC;
END-ISO-10303-21;
`;

describe('sandbox query bridge maps missing ($) quantities to null and keeps explicit 0. (#16209)', () => {
  it('projects omitted ($) quantities as null and explicit 0. as 0', async () => {
    const session = await openModel(new TextEncoder().encode(MODEL), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    try {
      const queryNs = NAMESPACE_SCHEMAS.find((ns) => ns.name === 'query')!;
      const quantitiesMethod = queryNs.methods.find((m) => m.name === 'quantities')!;
      const quantityMethod = queryNs.methods.find((m) => m.name === 'quantity')!;

      const missingRef = { ref: { modelId: 'm', expressId: 20 } };
      const zeroRef = { ref: { modelId: 'm', expressId: 21 } };

      const callContext = { sandboxSessionId: 'test' };
      const missingQsets = quantitiesMethod.call(session.bim, [missingRef], callContext) as Array<{
        quantities: Array<{ name: string; value: unknown; Value: unknown; NominalValue: unknown }>;
      }>;
      expect(missingQsets[0].quantities[0]).toMatchObject({
        name: 'Length',
        value: null,
        Value: null,
        NominalValue: null,
      });
      expect(quantityMethod.call(session.bim, [missingRef, 'Qto_WallBaseQuantities', 'Length'], callContext)).toBeNull();

      const zeroQsets = quantitiesMethod.call(session.bim, [zeroRef], callContext) as Array<{
        quantities: Array<{ name: string; value: unknown; Value: unknown; NominalValue: unknown }>;
      }>;
      expect(zeroQsets[0].quantities[0]).toMatchObject({
        name: 'Length',
        value: 0,
        Value: 0,
        NominalValue: 0,
      });
      expect(quantityMethod.call(session.bim, [zeroRef, 'Qto_WallBaseQuantities', 'Length'], callContext)).toBe(0);
    } finally {
      session.close();
    }
  });
});
