/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { IfcParser } from './ifc-parser.js';
import { attachDataStoreAccessors, type IfcStoreData } from './data-store-accessors.js';

const SAMPLE_IFC = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('sample.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
  "#10=IFCWALL('0000000000000000000010',$,'Wall-1',$,$,$,$,$,$);",
  "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);",
  "#21=IFCPROPERTYSET('0000000000000000000021',$,'Pset_WallCommon',$,(#20));",
  "#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#10),#21);",
  "#30=IFCQUANTITYLENGTH('Length',$,$,4.5,$);",
  "#31=IFCELEMENTQUANTITY('0000000000000000000031',$,'Qto_WallBaseQuantities',$,$,(#30));",
  "#32=IFCRELDEFINESBYPROPERTIES('0000000000000000000032',$,$,$,(#10),#31);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

describe('attachDataStoreAccessors O(degree) lazy on-demand lookup', () => {
  it('matches materialized onDemandPropertyMap and onDemandQuantityMap without materializing them', async () => {
    const parser = new IfcParser();
    const fresh = await parser.parseColumnar(new TextEncoder().encode(SAMPLE_IFC).buffer);
    const expectedProps = fresh.getProperties(10);
    const expectedQtos = fresh.getQuantities(10);
    expect(expectedProps.length).toBe(1);
    expect(expectedProps[0].name).toBe('Pset_WallCommon');
    expect(expectedQtos.length).toBe(1);
    expect(expectedQtos[0].name).toBe('Qto_WallBaseQuantities');

    // Construct a clone whose onDemandPropertyMap / onDemandQuantityMap are lazy getters
    // (mirroring OPFS/cache hydration) and confirm single-entity queries never trigger them.
    let propGetterCalls = 0;
    let qtoGetterCalls = 0;
    const { getEntity: _ge, getEntitiesByType: _get, getProperties: _gp, getQuantities: _gq, onDemandPropertyMap: _op, onDemandQuantityMap: _oq, ...rest } = fresh;
    const lazyStoreData: IfcStoreData = { ...rest };
    Object.defineProperty(lazyStoreData, 'onDemandPropertyMap', {
      configurable: true,
      enumerable: true,
      get() { propGetterCalls++; return fresh.onDemandPropertyMap; },
    });
    Object.defineProperty(lazyStoreData, 'onDemandQuantityMap', {
      configurable: true,
      enumerable: true,
      get() { qtoGetterCalls++; return fresh.onDemandQuantityMap; },
    });
    const lazyStore = attachDataStoreAccessors(lazyStoreData);

    expect(lazyStore.getProperties(10)).toEqual(expectedProps);
    expect(lazyStore.getQuantities(10)).toEqual(expectedQtos);
    expect(lazyStore.getProperties(999)).toEqual([]);
    expect(lazyStore.getQuantities(999)).toEqual([]);
    expect(propGetterCalls).toBe(0);
    expect(qtoGetterCalls).toBe(0);
  });
});
