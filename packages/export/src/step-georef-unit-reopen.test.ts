/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractGeoreferenceCandidatesOnDemand, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

// #14602. One site described twice. The operation names #22, not the first
// CRS. The initial property sets describe the same position in millimetres.
const other = "#21=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,#6);";
const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('units.ifc','2024-05-01T10:00:00',('Author'),('Org'),'Tool','Tool','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#9=IFCUNITASSIGNMENT((#6));
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCAXIS2PLACEMENT3D(#10,$,$);
#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#13=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'Project',$,$,$,$,(#12),#9);
#15=IFCSITE('2VQ9wAx1j4Bh3OB5NYQuhQ',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#18=IFCRELAGGREGATES('0ZsGd6uYf2HPuYZp2ZqN2G',$,$,$,#13,(#15));
${other}
#22=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#6);
#23=IFCMAPCONVERSION(#12,#22,2600000000.,1200000000.,400000.,0.,1.,1.);
#50=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000000.),$);
#51=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000000.),$);
#52=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(400000.),$);
#53=IFCPROPERTYSINGLEVALUE('XAxisAbscissa',$,IFCREAL(0.),$);
#54=IFCPROPERTYSINGLEVALUE('XAxisOrdinate',$,IFCREAL(1.),$);
#55=IFCPROPERTYSINGLEVALUE('Scale',$,IFCREAL(1.),$);
#56=IFCPROPERTYSINGLEVALUE('Surveyor',$,IFCLABEL('Ada'),$);
#57=IFCPROPERTYSET('0Conversion00000000001',$,'ePSet_MapConversion',$,(#50,#51,#52,#53,#54,#55,#56));
#58=IFCRELDEFINESBYPROPERTIES('0ConversionRel00000001',$,$,$,(#15),#57);
#60=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#61=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('MILLIMETRE'),$);
#64=IFCPROPERTYSET('0Projected000000000001',$,'ePSet_ProjectedCRS',$,(#60,#61));
#65=IFCRELDEFINESBYPROPERTIES('0ProjectedRel000000001',$,$,$,(#15),#64);
ENDSEC;
END-ISO-10303-21;`;

const parse = (step: string) => new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer);
const metres = { eastings: 2600000, northings: 1200000, orthogonalHeight: 400, scale: 0.001 };
const turn = { xAxisAbscissa: 0, xAxisOrdinate: 1 };

async function reopen(northings = metres.northings) {
  const store = await parse(source);
  const before = extractGeoreferenceCandidatesOnDemand(store);
  for (const reading of [before?.entities, before?.ePSetMapConversion]) {
    expect(reading?.projectedCRS).toMatchObject({ name: 'EPSG:2056', mapUnitScale: 0.001 });
    expect(reading?.mapConversion).toMatchObject({
      eastings: 2600000000, northings: 1200000000, orthogonalHeight: 400000, scale: 1, ...turn,
    });
  }
  // The export boundary receives the converted coordinates from the viewer.
  const { content } = new StepExporter(store).export({
    schema: 'IFC4', applyMutations: true,
    georefMutations: { projectedCRS: { mapUnit: 'METRE' }, mapConversion: { ...metres, northings } },
  });
  const text = new TextDecoder().decode(content);
  const reopened = await parse(text);
  return { text, reopened, after: extractGeoreferenceCandidatesOnDemand(reopened) };
}

describe('#14602 millimetre project changing to a metre map', () => {
  it('writes the real scale on the targeted operation and preserves the other CRS', async () => {
    const { text, reopened, after } = await reopen();
    expect(text).toContain(other);
    expect(reopened.lengthUnitScale).toBe(0.001);
    expect(after?.mapConversions).toHaveLength(1);
    expect(after?.entities.projectedCRS).toMatchObject({ id: 22, name: 'EPSG:2056', mapUnit: 'METRE', mapUnitScale: 1 });
    expect(after?.entities.mapConversion).toMatchObject({ id: 23, targetCRS: 22, ...metres, ...turn });
    // Read Scale from the STEP itself. A viewer unit correction can hide 1 or $.
    const args = /^#23=IFCMAPCONVERSION\(([^)]+)\);/m.exec(text)?.[1].split(',').map(Number);
    expect(args?.[7]).toBe(0.001);
    // Local X = 22,750 mm, rotated 90 degrees into the northing axis.
    expect(args && args[3] + 22750 * args[6] * args[7]).toBe(1200022.75);
  });

  it('carries a five-metre move through both native and legacy readings across the unit change', async () => {
    // Simply changing the unit leaves the physical point invariant even if the
    // ePSets are stale. A real offset distinguishes stale from equivalent units.
    const { reopened, after } = await reopen(1200005);
    expect(reopened.lengthUnitScale).toBe(0.001);
    expect(after?.entities.mapConversion?.targetCRS).toBe(22);
    for (const [label, reading] of [['native', after?.entities], ['legacy', after?.ePSetMapConversion]] as const) {
      const crs = reading?.projectedCRS;
      const mc = reading?.mapConversion;
      if (!crs || !mc) throw new Error(`Missing ${label} georeference`);
      expect(crs.name, label).toBe('EPSG:2056');
      expect(mc, label).toMatchObject(turn);
      // With no MapUnit, IFC uses the project unit. An unrecognised
      // explicit unit must never fall through to that default.
      if (crs.mapUnit !== undefined) expect(crs.mapUnitResolved, label).toBe(true);
      const unit = crs.mapUnit === undefined ? reopened.lengthUnitScale : crs.mapUnitScale;
      if (unit === undefined) throw new Error(`Missing ${label} length unit`);
      expect(mc.northings * unit, label).toBeCloseTo(1200005, 7);
      // Local X = 22,750 mm. A 90-degree turn carries it into Northings.
      const north = (mc.northings + 22750 * (mc.scale ?? 1)) * unit;
      expect(north, label).toBeCloseTo(1200027.75, 7);
    }
  });

  it('reopens the attached site sets independently of the preferred native records', async () => {
    const { reopened, after } = await reopen();
    const site = extractPropertiesOnDemand(reopened, 15);
    const sets = site.filter(set => set.name === 'ePSet_MapConversion' || set.name === 'ePSet_ProjectedCRS');
    expect(sets.map(set => set.name).sort()).toEqual(['ePSet_MapConversion', 'ePSet_ProjectedCRS']);
    const conversion = sets.find(set => set.name === 'ePSet_MapConversion');
    expect(conversion?.properties.find(p => p.name === 'Surveyor')?.value).toBe('Ada');
    expect(after?.ePSetMapConversion?.projectedCRS).toMatchObject({ name: 'EPSG:2056', mapUnit: 'METRE', mapUnitScale: 1 });
    expect(after?.ePSetMapConversion?.mapConversion).toMatchObject({ ...metres, ...turn });
  });
});
