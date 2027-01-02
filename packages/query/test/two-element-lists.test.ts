/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16136: `EntityNode.allAttributes()` must not treat two-element STEP lists
 * such as `(#100,#101)` or `(0.0005,0.0005)` as typed values while keeping
 * real STEP typed values (`IFCREAL`, `IFCBOOLEAN`, `IFCLABEL`) unchanged.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { EntityNode } from '../src/entity-node.js';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('query-two-element-lists.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0PROJ00000000000000001',$,'Proj',$,$,$,$,$,$);
#10=IFCBUILDINGSTOREY('0STOR00000000000000010',$,'L1',$,$,$,$,$,.ELEMENT.,0.0);
#15=IFCSURFACEREINFORCEMENTAREA('Mesh-1',(0.0005,0.0005),(0.0004,0.0004,0.0004),0.0001);
#17=IFCCOSTVALUE('Cost-1',$,IFCREAL(42.5),$,$,$,$,$,$,$);
#18=IFCPROPERTYSINGLEVALUE('Flag',$,IFCBOOLEAN(.T.),$);
#19=IFCPROPERTYSINGLEVALUE('Count',$,INTEGER(42),$);
#20=IFCPERSON('P-1','Doe','Jane',('Ann','Bea'),$,$,$,$);
#100=IFCWALL('0WALL00000000000000100',$,'W-1',$,$,$,$,$,.STANDARD.);
#101=IFCWALL('0WALL00000000000000101',$,'W-2',$,$,$,$,$,.STANDARD.);
#300=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RELC00000000000000300',$,'Rel-1',$,(#100,#101),#10);
ENDSEC;
END-ISO-10303-21;
`;

describe('EntityNode.allAttributes two-element STEP lists (#16136)', () => {
  it('omits two-element lists and preserves real typed values', async () => {
    const store = await new IfcParser().parseColumnar(
      new TextEncoder().encode(MODEL).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );

    const relAttrs = new EntityNode(store, 300).allAttributes();
    expect(relAttrs.find((a) => a.name === 'RelatedElements')).toBeUndefined();

    const reinfAttrs = new EntityNode(store, 15).allAttributes();
    expect(reinfAttrs.find((a) => a.name === 'SurfaceReinforcement1')).toBeUndefined();
    expect(reinfAttrs.find((a) => a.name === 'ShearReinforcement')?.value).toBe(0.0001);

    const costAttrs = new EntityNode(store, 17).allAttributes();
    expect(costAttrs.find((a) => a.name === 'AppliedValue')?.value).toBe(42.5);

    const propAttrs = new EntityNode(store, 18).allAttributes();
    expect(propAttrs.find((a) => a.name === 'NominalValue')?.value).toBe(true);

    // A typed value outside the IFC naming convention still reads as its value.
    const countAttrs = new EntityNode(store, 19).allAttributes();
    expect(countAttrs.find((a) => a.name === 'NominalValue')?.value).toBe(42);

    const personAttrs = new EntityNode(store, 20).allAttributes();
    expect(personAttrs.find((a) => a.name === 'MiddleNames')).toBeUndefined();
  });
});
