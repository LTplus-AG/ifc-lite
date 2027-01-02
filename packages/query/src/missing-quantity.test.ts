/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #16209:
 * `@ifc-lite/query` helpers (`EntityNode.quantity`, `findQuantityInSets`,
 * `findAllQuantitiesInSets`, `matchesPropertyFilter`, and `EntityQuery.whereProperty`)
 * skip omitted (`$`) measurements while preserving explicit `0.`.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import {
  EntityNode,
  IfcQuery,
  type QueryResultEntity,
  findQuantityInSets,
  findAllQuantitiesInSets,
  matchesPropertyFilter,
} from './index.js';

const guid = (n: number): string => `QRYM${String(n).padStart(18, '0')}`;

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('query-missing-qty.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${guid(20)}',$,'Wall Missing',$,$,$,$,'W1',$);
#21=IFCWALL('${guid(21)}',$,'Wall Zero',$,$,$,$,'W2',$);
#22=IFCWALL('${guid(22)}',$,'Wall SecondSet',$,$,$,$,'W3',$);
#30=IFCQUANTITYLENGTH('Length',$,$,$,$);
#31=IFCELEMENTQUANTITY('${guid(31)}',$,'Qto_WallBaseQuantities',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#20),#31);
#40=IFCQUANTITYLENGTH('Length',$,$,0.,$);
#41=IFCELEMENTQUANTITY('${guid(41)}',$,'Qto_WallBaseQuantities',$,$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#21),#41);
#50=IFCQUANTITYLENGTH('Length',$,$,$,$);
#51=IFCELEMENTQUANTITY('${guid(51)}',$,'Qto_WallBaseQuantities',$,$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('${guid(52)}',$,$,$,(#22),#51);
#53=IFCQUANTITYLENGTH('Length',$,$,6.5,$);
#54=IFCELEMENTQUANTITY('${guid(54)}',$,'Qto_WallBaseQuantities',$,$,(#53));
#55=IFCRELDEFINESBYPROPERTIES('${guid(55)}',$,$,$,(#22),#54);
ENDSEC;
END-ISO-10303-21;
`;

describe('query package skips missing ($) quantities and keeps explicit 0. (#16209)', () => {
  it('EntityNode.quantity, lookup helpers, and whereProperty distinguish missing ($) from explicit 0.', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer);

    const wallMissing = new EntityNode(store, 20);
    const wallZero = new EntityNode(store, 21);
    const wallSecondSet = new EntityNode(store, 22);

    expect(wallMissing.quantity('Qto_WallBaseQuantities', 'Length')).toBeNull();
    expect(wallZero.quantity('Qto_WallBaseQuantities', 'Length')).toBe(0);
    expect(wallSecondSet.quantity('Qto_WallBaseQuantities', 'Length')).toBe(6.5);

    expect(findQuantityInSets(wallMissing.quantities(), 'Qto_WallBaseQuantities', 'Length')).toBeUndefined();
    expect(findQuantityInSets(wallZero.quantities(), 'Qto_WallBaseQuantities', 'Length')?.value).toBe(0);
    expect(findQuantityInSets(wallSecondSet.quantities(), 'Qto_WallBaseQuantities', 'Length')?.value).toBe(6.5);

    expect(findAllQuantitiesInSets(wallMissing.quantities(), 'Qto_WallBaseQuantities', 'Length')).toEqual([]);
    expect(findAllQuantitiesInSets(wallZero.quantities(), 'Qto_WallBaseQuantities', 'Length').map((q) => q.value)).toEqual([0]);

    expect(matchesPropertyFilter([], { psetName: 'Qto_WallBaseQuantities', propName: 'Length', operator: '=', value: 0 }, wallMissing.quantities())).toBe(false);
    expect(matchesPropertyFilter([], { psetName: 'Qto_WallBaseQuantities', propName: 'Length', operator: '=', value: 0 }, wallZero.quantities())).toBe(true);

    const eqZero = new IfcQuery(store).all().whereProperty('Qto_WallBaseQuantities', 'Length', '=', 0).execute();
    expect(eqZero.map((e: QueryResultEntity) => e.expressId)).toEqual([21]);
  });
});
