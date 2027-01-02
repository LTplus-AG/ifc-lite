/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractGeoreferenceCandidatesOnDemand, parseModel } from '@ifc-lite/parser';
import { expect, it } from 'vitest';
import { openModel } from '../headless.js';

const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('CoordinationView'),'2;1');
FILE_NAME('epset.ifc','2026-01-01T00:00:00',('A'),('O'),'Test','Test','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',#2,'Project',$,$,$,$,(#10),#12);
#2=IFCOWNERHISTORY(#5,#6,$,.ADDED.,$,$,$,0);
#3=IFCPERSON($,'Author',$,$,$,$,$,$);
#4=IFCORGANIZATION($,'Org',$,$,$);
#5=IFCPERSONANDORGANIZATION(#3,#4,$);
#6=IFCAPPLICATION(#4,'1','Test','Test');
#8=IFCCARTESIANPOINT((0.,0.,0.));
#9=IFCAXIS2PLACEMENT3D(#8,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCUNITASSIGNMENT((#11));
#13=IFCSITE('0000000000000000000013',#2,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#14=IFCRELAGGREGATES('0000000000000000000014',#2,$,$,#1,(#13));
#20=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600123.5),$);
#21=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200456.5),$);
#22=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(400.),$);
#23=IFCPROPERTYSINGLEVALUE('TargetCRS',$,IFCLABEL('EPSG:2056'),$);
#24=IFCPROPERTYSET('0000000000000000000024',#2,'ePSet_MapConversion',$,(#20,#21,#22,#23));
#25=IFCRELDEFINESBYPROPERTIES('0000000000000000000025',#2,$,$,(#13),#24);
#26=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#27=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('METRE'),$);
#28=IFCPROPERTYSET('0000000000000000000028',#2,'ePSet_ProjectedCRS',$,(#26,#27));
#29=IFCRELDEFINESBYPROPERTIES('0000000000000000000029',#2,$,$,(#13),#28);
ENDSEC;
END-ISO-10303-21;
`;

it('keeps georeferencing consistent when exporting edited IFC2X3 ePSets to IFC4 (#14603)', async () => {
  const options = { disableWorkerScan: true };
  const model = await openModel(new TextEncoder().encode(source), options);
  try {
    const { bim } = model;
    expect(bim.georef.get()).toMatchObject({
      source: 'ePSet_MapConversion',
      ProjectedCRS: { Name: 'EPSG:2056' },
      MapConversion: { Eastings: 2600123.5, Northings: 1200456.5 },
    });
    bim.georef.update({
      ProjectedCRS: { Name: 'EPSG:21781', MapUnit: 'METRE' },
      MapConversion: { Eastings: 600123.5, Northings: 200456.5 },
    });

    const out = bim.export.ifc(undefined, { schema: 'IFC4', includeMutations: true });
    const bytes = typeof out === 'string' ? new TextEncoder().encode(out) : out;
    const { store } = await parseModel(bytes, options);
    expect(store.schemaVersion).toBe('IFC4');
    const candidates = extractGeoreferenceCandidatesOnDemand(store);
    const conversion = { eastings: 600123.5, northings: 200456.5, orthogonalHeight: 400 };
    const targetCRS = { name: 'EPSG:21781' };

    // The SDK can retain the convention sets without creating native entities.
    // Require a complete reading and check both independently when they coexist.
    const legacy = candidates?.ePSetMapConversion;
    if (candidates?.counts.mapConversion) {
      expect(candidates.mapConversions).toMatchObject([{ conversion, targetCRS }]);
    }
    if (!candidates?.counts.mapConversion || legacy) {
      expect(legacy).toMatchObject({ mapConversion: conversion, projectedCRS: targetCRS });
    }

    // A detached value or a TargetCRS hidden by Name can escape both readings.
    // These literals occur only in the original georeferencing properties.
    const rows = new TextDecoder().decode(bytes).match(/IFCPROPERTYSINGLEVALUE\s*\([^;]*;/gi) ?? [];
    expect(rows.filter(row => /'EPSG:2056'|2600123\.5|1200456\.5/.test(row))).toEqual([]);
  } finally {
    model.close();
  }
});
