/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from './index.js';
import { extractProjectUnits } from './project-units.js';
import { extractQuantitiesOnDemand } from './columnar-parser.js';
import { scaledQuantityValue } from './measure-unit-scale.js';

function makeIfc(quantityValue: string): string {
  return `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#30);
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#101=IFCWALL('0WallA0000000000000001A',$,'Wall A',$,$,$,$,$,$);
#120=IFCQUANTITYLENGTH('Length',$,$,${quantityValue},$);
#122=IFCELEMENTQUANTITY('0Qset00000000000000122A',$,'Qto_WallBaseQuantities',$,$,(#120));
#123=IFCRELDEFINESBYPROPERTIES('0Rel00000000000000123A',$,$,$,(#101),#122);
ENDSEC;
END-ISO-10303-21;
`;
}

describe('scaledQuantityValue distinguishes missing ($) from explicit 0. (#16209)', () => {
  it('returns "$" for an omitted measurement and 0 for an explicit 0.', async () => {
    const missingStore = await new IfcParser().parseColumnar(new TextEncoder().encode(makeIfc('$')).buffer as ArrayBuffer);
    const zeroStore = await new IfcParser().parseColumnar(new TextEncoder().encode(makeIfc('0.')).buffer as ArrayBuffer);

    const missingQty = extractQuantitiesOnDemand(missingStore, 101)[0].quantities[0];
    const zeroQty = extractQuantitiesOnDemand(zeroStore, 101)[0].quantities[0];

    expect(scaledQuantityValue(missingQty, extractProjectUnits(missingStore.source, missingStore.entityIndex))).toBe('$');
    expect(scaledQuantityValue(zeroQty, extractProjectUnits(zeroStore.source, zeroStore.entityIndex))).toBe(0);
    expect(Object.keys(missingQty)).not.toContain('missingMeasurement');
  });
});
