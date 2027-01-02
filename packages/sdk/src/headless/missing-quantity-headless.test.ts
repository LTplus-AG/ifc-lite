/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for #16209:
 * Headless SDK surfaces (`bim.quantity`, `bim.query().where`, `bim.export.csv`
 * with and without `targetUnits`/`quantityColumns`, `bim.export.json`, and
 * `computeModelStats`) must exclude omitted STEP (`$`) quantity measurements
 * while preserving explicit `0.` as a real measured value.
 */

import { describe, expect, it } from 'vitest';
import { EntityNode } from '@ifc-lite/query';
import { openModel } from './session.js';
import { computeModelStats } from './model-stats.js';
import { createStoreQuantityMapper } from './quantity-unit-mapper.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

const guid = (n: number): string => `SDKQ${String(n).padStart(18, '0')}`;

function buildModel(secondLiteral: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('sdk-missing-qty.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4,#5));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#10=IFCBUILDING('${guid(10)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#11=IFCBUILDINGSTOREY('${guid(11)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#10));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#10,(#11));
#20=IFCWALL('${guid(20)}',$,'Wall Measured',$,$,$,$,'W1',$);
#21=IFCWALL('${guid(21)}',$,'Wall Second',$,$,$,$,'W2',$);
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(22)}',$,$,$,(#20,#21),#11);
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#31=IFCQUANTITYAREA('GrossSideArea',$,$,12.,$);
#32=IFCQUANTITYAREA('NetSideArea',$,$,$,$);
#33=IFCQUANTITYVOLUME('GrossVolume',$,$,$,$);
#34=IFCQUANTITYVOLUME('NetVolume',$,$,3.,$);
#35=IFCELEMENTQUANTITY('${guid(35)}',$,'Qto_WallBaseQuantities',$,$,(#30,#31,#32,#33,#34));
#36=IFCRELDEFINESBYPROPERTIES('${guid(36)}',$,$,$,(#20),#35);
#40=IFCQUANTITYLENGTH('Length',$,$,${secondLiteral},$);
#41=IFCQUANTITYAREA('GrossSideArea',$,$,${secondLiteral},$);
#42=IFCELEMENTQUANTITY('${guid(42)}',$,'Qto_WallBaseQuantities',$,$,(#40,#41));
#43=IFCRELDEFINESBYPROPERTIES('${guid(43)}',$,$,$,(#21),#42);
ENDSEC;
END-ISO-10303-21;
`;
}

describe('SDK headless missing ($) quantity handling (#16209)', () => {
  it('excludes missing ($) from bim.quantity, bim.query().where, export.csv/json, and computeModelStats', async () => {
    const missing = await openModel(new TextEncoder().encode(buildModel('$')), {
      modelId: 'm',
      disableWorkerScan: true,
    });
    const zero = await openModel(new TextEncoder().encode(buildModel('0.')), {
      modelId: 'z',
      disableWorkerScan: true,
    });
    try {
      const mWall2 = { modelId: 'm', expressId: 21 };
      const zWall2 = { modelId: 'z', expressId: 21 };

      // Public shape keeps no enumerable missing-measurement property, while preserving the symbol marker.
      const qset = missing.bim.quantities(mWall2)[0];
      expect(Object.keys(qset.quantities[0])).not.toContain('missingMeasurement');
      expect(Reflect.get(qset.quantities[0], MISSING_MEASUREMENT_SYMBOL)).toBe(true);
      const zeroQset = zero.bim.quantities(zWall2)[0];
      expect(Reflect.get(zeroQset.quantities[0], MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();

      // Direct createStoreQuantityMapper (shared with viewer query-adapter) preserves the symbol for $ and omits it for 0.
      const directMissingMapper = createStoreQuantityMapper(missing.store, null);
      const rawMissingQty = new EntityNode(missing.store, 21).quantities()[0].quantities[0];
      const mappedMissing = directMissingMapper(rawMissingQty, 21, 'Qto_WallBaseQuantities');
      expect(Reflect.get(mappedMissing, MISSING_MEASUREMENT_SYMBOL)).toBe(true);
      expect(Object.keys(mappedMissing)).not.toContain('missingMeasurement');

      const directZeroMapper = createStoreQuantityMapper(zero.store, null);
      const rawZeroQty = new EntityNode(zero.store, 21).quantities()[0].quantities[0];
      const mappedZero = directZeroMapper(rawZeroQty, 21, 'Qto_WallBaseQuantities');
      expect(Reflect.get(mappedZero, MISSING_MEASUREMENT_SYMBOL)).toBeUndefined();

      expect(missing.bim.quantity(mWall2, 'Qto_WallBaseQuantities', 'Length')).toBeNull();
      expect(missing.bim.quantity(mWall2, 'Length')).toBeNull();
      expect(zero.bim.quantity(zWall2, 'Qto_WallBaseQuantities', 'Length')).toBe(0);
      expect(zero.bim.quantity(zWall2, 'Length')).toBe(0);

      expect(missing.bim.query().byType('IfcWall').where('Qto_WallBaseQuantities', 'Length', '=', 0).toArray()).toEqual([]);
      expect(zero.bim.query().byType('IfcWall').where('Qto_WallBaseQuantities', 'Length', '=', 0).toArray().map((e) => e.ref.expressId)).toEqual([21]);

      const rawCsvMissing = missing.bim.export.csv([mWall2], { columns: ['Name', 'Qto_WallBaseQuantities.Length'] });
      expect(rawCsvMissing).toBe('Name,Qto_WallBaseQuantities.Length\nWall Second,');
      const rawCsvZero = zero.bim.export.csv([zWall2], { columns: ['Name', 'Qto_WallBaseQuantities.Length'] });
      expect(rawCsvZero).toBe('Name,Qto_WallBaseQuantities.Length\nWall Second,0');

      const warnings: string[] = [];
      const unitCsvMissing = missing.bim.export.csv([mWall2], {
        columns: ['Name'],
        targetUnits: {
          length: { symbol: 'm', siScale: 1 },
          area: { symbol: 'm²', siScale: 1 },
          volume: { symbol: 'm³', siScale: 1 },
        },
        quantityColumns: {},
        onWarnings: (w) => warnings.push(...w),
      });
      expect(unitCsvMissing).toBe('Name\nWall Second');
      expect(warnings).toEqual([]);

      const unitCsvZero = zero.bim.export.csv([zWall2], {
        columns: ['Name'],
        targetUnits: {
          length: { symbol: 'm', siScale: 1 },
          area: { symbol: 'm²', siScale: 1 },
          volume: { symbol: 'm³', siScale: 1 },
        },
        quantityColumns: {},
      });
      expect(unitCsvZero).toContain('Qto_WallBaseQuantities.Length (m)');
      expect(unitCsvZero).toContain('Wall Second,0,0');

      const jsonMissing = missing.bim.export.json([mWall2], ['Name', 'Qto_WallBaseQuantities.Length']);
      expect(jsonMissing).toEqual([{ Name: 'Wall Second', 'Qto_WallBaseQuantities.Length': null }]);
      const jsonZero = zero.bim.export.json([zWall2], ['Name', 'Qto_WallBaseQuantities.Length']);
      expect(jsonZero).toEqual([{ Name: 'Wall Second', 'Qto_WallBaseQuantities.Length': 0 }]);

      // Wall 1 has GrossSideArea=12, NetSideArea=$, GrossVolume=$, NetVolume=3.
      // Missing NetSideArea must not overwrite GrossSideArea=12, and missing GrossVolume must not block NetVolume=3.
      const stats = computeModelStats(missing.bim, missing.store);
      expect(stats.quantities.totalWallArea).toBe(12);
      expect(stats.quantities.totalWallVolume).toBe(3);
    } finally {
      missing.close();
      zero.close();
    }
  });
});
