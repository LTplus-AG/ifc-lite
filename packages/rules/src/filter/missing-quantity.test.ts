/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { flattenQtys, matchQuantityRule } from './filter-match.js';
import type { QuantityRule } from './filter-rules.js';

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

describe('rules filter-match skips omitted ($) quantities while matching explicit 0. (#16209)', () => {
  it('flattenQtys drops omitted ($) quantities and keeps explicit 0.', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer);
    const missingRows = flattenQtys(extractQuantitiesOnDemand(store, 20));
    const zeroRows = flattenQtys(extractQuantitiesOnDemand(store, 21));

    expect(missingRows).toEqual([]);
    expect(zeroRows).toEqual([{ setName: 'Qto_WallBaseQuantities', quantityName: 'Length', value: 0 }]);

    const eqZeroRule: QuantityRule = {
      kind: 'quantity',
      setName: 'Qto_WallBaseQuantities',
      quantityName: 'Length',
      op: 'eq',
      value: 0,
    };
    expect(matchQuantityRule(eqZeroRule, missingRows)).toBe(false);
    expect(matchQuantityRule(eqZeroRule, zeroRows)).toBe(true);
  });
});
