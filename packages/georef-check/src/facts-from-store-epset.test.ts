/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, LazyByTypeMap } from '@ifc-lite/parser';
import { collectGeorefFacts, storeEntityReader } from './facts-from-store.js';
import { placementLocationUses, samplePointFamilies } from './coordinates.js';

async function factsOf(data: string) {
  const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('1mj5Hja8yfJfRTJSXP39EZ',$,'P',$,$,$,$,$,$);
${data}
ENDSEC;
END-ISO-10303-21;
`;
  const bytes = new TextEncoder().encode(ifc);
  return collectGeorefFacts(await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true }));
}

describe('collectGeorefFacts: IFC4X3 operation ePsets (#12262)', () => {
  it('labels an ePset_RigidOperation against an ePset_GeographicCRS as the rigid, geographic reading it is', async () => {
    const facts = await factsOf(`#10=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCPLANEANGLEMEASURE(8.5),$);
#11=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCPLANEANGLEMEASURE(47.25),$);
#16=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#10,#11));
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);
#21=IFCPROPERTYSINGLEVALUE('AngleUnit',$,IFCLABEL('DEGREE'),$);
#22=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_GeographicCRS',$,(#20,#21));`);
    expect(facts?.ePSet?.operation?.source).toBe('IfcRigidOperation');
    expect(facts?.ePSet?.crs?.source).toBe('IfcGeographicCRS');
  });

  it('keeps the ePSet_MapConversion / ePSet_ProjectedCRS labels for the IFC2x3 guide pair', async () => {
    const facts = await factsOf(`#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#16=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10));
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#22=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePSet_ProjectedCRS',$,(#20));`);
    expect(facts?.ePSet?.operation?.source).toBe('ePSet_MapConversion');
    expect(facts?.ePSet?.crs?.source).toBe('ePSet_ProjectedCRS');
  });

  it('samples geometry and placement points over LazyByTypeMap without materializing buckets', async () => {
    const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1mj5Hja8yfJfRTJSXP39EZ',$,'P',$,$,$,$,$,$);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCAXIS2PLACEMENT3D(#2,$,$);
#4=IFCCARTESIANPOINT((10.,20.,30.));
#5=IFCCARTESIANPOINT((40.,50.,60.));
ENDSEC;
END-ISO-10303-21;
`;
    const bytes = new TextEncoder().encode(ifc);
    const baseStore = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
    const types: string[] = [];
    const ids: number[] = [];
    const typeIdx: number[] = [];
    for (const [t, list] of baseStore.entityIndex.byType) {
      const idx = types.length;
      types.push(t);
      for (const id of list) { ids.push(id); typeIdx.push(idx); }
    }
    const lazy = new LazyByTypeMap({
      expressIds: Uint32Array.from(ids),
      typeIndices: Uint16Array.from(typeIdx),
      typeStrings: types,
    });
    let bucketGets = 0;
    const origGet = lazy.get.bind(lazy);
    lazy.get = (k: string) => {
      if (k === 'IFCCARTESIANPOINT' || k === 'IFCAXIS2PLACEMENT3D') bucketGets++;
      return origGet(k);
    };
    const reader = storeEntityReader({
      ...baseStore,
      entityIndex: { ...baseStore.entityIndex, byType: lazy },
    });
    expect(reader).not.toBeNull();
    expect(typeof reader!.forEachIdOfType).toBe('function');
    expect(typeof reader!.sampleIdsOfType).toBe('function');
    const placementPoints = placementLocationUses(reader!);
    const families = samplePointFamilies(reader!, 10, placementPoints);
    expect(bucketGets).toBe(0);
    expect(placementPoints.size).toBe(1);
    expect(placementPoints.get(2)).toBe(1);
    expect(families.cartesianPoints.length).toBe(2);
  });
});
