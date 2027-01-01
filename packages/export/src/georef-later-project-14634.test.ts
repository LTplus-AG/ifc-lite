/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: the exports read the georeference of a later project with that project's length unit. Project B states its
 * map conversion on its own context; project A, before it, has none. In either order of units B must land where it
 * does on its own.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractGeoreferenceCandidatesOnDemand, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import { resolveIfc5Georeference } from './ifc5-georeference.js';
import { resolvePrimaryContextState } from './merged-context.js';

type Unit = 'm' | 'mm';
const METRES: Record<Unit, number> = { m: 1, mm: 0.001 };
const prefix = (unit: Unit) => (unit === 'mm' ? '.MILLI.' : '$');
const inUnit = (metres: number, unit: Unit) => `${metres / METRES[unit]}.`;

/** Project B (ids from 100) in `b`, with the map conversion and an ePSet_MapConversion on its site; project A in `a` before it, unless alone. */
function file(a: Unit | null, b: Unit): string {
  const first = a === null ? '' : `#1=IFCPROJECT('0ProjectA0000000000001',$,'A',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,${prefix(a)},.METRE.);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
`;
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${first}#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#101=IFCPROJECT('0ProjectB0000000000001',$,'B',$,$,$,$,(#110),#102);
#102=IFCUNITASSIGNMENT((#103));
#103=IFCSIUNIT(*,.LENGTHUNIT.,${prefix(b)},.METRE.);
#110=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#130=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#131);
#131=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#132=IFCMAPCONVERSION(#110,#130,2600000.,1200000.,400.,$,$,${b === 'mm' ? '0.001' : '1.'});
#140=IFCSITE('0SiteB0000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#141=IFCRELAGGREGATES('0AggregatesB000000001',$,$,$,#101,(#140));
#150=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(${inUnit(2600000, b)}),$);
#151=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(${inUnit(1200000, b)}),$);
#152=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(${inUnit(400, b)}),$);
#154=IFCPROPERTYSET('0ConversionB000000001',$,'ePSet_MapConversion',$,(#150,#151,#152));
#155=IFCRELDEFINESBYPROPERTIES('0ConversionRelB000001',$,$,$,(#140),#154);
ENDSEC;
END-ISO-10303-21;
`;
}

const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
const ORDERS: ReadonlyArray<readonly [Unit, Unit]> = [['m', 'mm'], ['mm', 'm']];

describe('exports of a later project georeference (#14634)', () => {
  it('the IFC2X3 map properties a save writes are in the unit of their project, and read back at the same place', async () => {
    for (const [a, b] of ORDERS) {
      const store = await parse(file(a, b));
      const view = new MutablePropertyView(null, 'model');
      view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
      const { content } = new StepExporter(store, view).export({
        schema: 'IFC4', applyMutations: true, georefMutations: { mapConversion: { eastings: 2600010 } },
      });
      const text = new TextDecoder().decode(content);
      expect(text).toContain(`IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(${inUnit(2600010, b)}),$)`);
      // Read again: the property set states the place the written IfcMapConversion does, in the unit of project B.
      const written = extractGeoreferenceCandidatesOnDemand(await parse(text))!;
      expect(written.entities?.mapConversion?.eastings).toBe(2600010);
      expect(written.ePSetMapConversion!.mapConversion!.eastings * METRES[b]).toBeCloseTo(2600010, 6);
    }
  });

  it('IFCX: the same scale and place as project B alone', async () => {
    const alone = resolveIfc5Georeference({ dataStore: await parse(file(null, 'mm')) }).value;
    expect(alone?.IfcMapConversion).toMatchObject({ Eastings: 2600000, Scale: 1 });
    for (const [a, b] of ORDERS) {
      const own = resolveIfc5Georeference({ dataStore: await parse(file(null, b)) }).value;
      expect(resolveIfc5Georeference({ dataStore: await parse(file(a, b)) }).value).toEqual(own);
      expect(own).toEqual(alone);
    }
  });

  it('merge: the georeference of a first context that belongs to a later project is compared in that project unit', async () => {
    // Project B's context comes first in the file, project A has none of its own.
    const reorder = (text: string) => text.replace('(#10),#2)', '(),#2)').replace(/#10=IFCGEOMETRICREPRESENTATIONCONTEXT[^\n]*\n/, '');
    const alone = resolvePrimaryContextState(await parse(file(null, 'mm')), [], METRES.mm, 0).contextGeoref;
    expect(alone?.placement).toBeDefined();
    const joined = await parse(reorder(file('m', 'mm')));
    expect(resolvePrimaryContextState(joined, [], joined.lengthUnitScale ?? 1, 0).contextGeoref).toEqual(alone);
  });
});
