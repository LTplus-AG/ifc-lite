/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A property inside a material property set that declares its own `Unit`
 * reports it, exactly as an ordinary property set does (#12550).
 */

import { describe, it, expect } from 'vitest';
import { IfcParser } from '../src/index.js';
import { extractMaterialPropertiesForMaterialId, extractPropertiesOnDemand } from '../src/columnar-parser.js';
import { MutablePropertyView } from '@ifc-lite/mutations';

function ifc(schema: 'IFC4' | 'IFC2X3'): string {
  const mat = schema === 'IFC2X3' ? `#20=IFCMATERIAL('Concrete');` : `#20=IFCMATERIAL('Concrete',$,$);`;
  const props = schema === 'IFC2X3'
    ? `#30=IFCEXTENDEDMATERIALPROPERTIES(#20,(#31,#32),$,'Probe_Material');`
    : `#30=IFCMATERIALPROPERTIES('Probe_Material',$,(#31,#32),#20);`;
  const wall = schema === 'IFC2X3'
    ? `#40=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,'W',$,$,$,$,$);`
    : `#40=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,'W',$,$,$,$,$,$);`;
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('m.ifc','2026-11-16T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'P',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCUNITASSIGNMENT((#2));
#9=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
${mat}
${props}
#31=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCPOSITIVELENGTHMEASURE(200.),#9);
#32=IFCPROPERTYSINGLEVALUE('Width',$,IFCPOSITIVELENGTHMEASURE(300.),$);
${wall}
#41=IFCPROPERTYSET('0aF8zX9mT1Hx2V3cP4kL5n',$,'Probe_Material',$,(#42,#43));
#42=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCPOSITIVELENGTHMEASURE(200.),#9);
#43=IFCPROPERTYSINGLEVALUE('Width',$,IFCPOSITIVELENGTHMEASURE(300.),$);
#44=IFCRELDEFINESBYPROPERTIES('1xdwj8qGXK4hzoNbvMdXJW',$,$,$,(#40),#41);
ENDSEC;
END-ISO-10303-21;
`;
}

async function parse(schema: 'IFC4' | 'IFC2X3') {
  const b = new TextEncoder().encode(ifc(schema));
  return new IfcParser().parseColumnar(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
}

describe.each(['IFC4', 'IFC2X3'] as const)('material property own Unit (%s, #12550)', (schema) => {
  it('reports the own unit and its SI scale, like an ordinary property', async () => {
    const store = await parse(schema);
    const props = extractMaterialPropertiesForMaterialId(store, 20).flatMap(g => g.psets).flatMap(p => p.properties);
    const thickness = props.find(p => p.name === 'Thickness')!;
    expect(thickness.value).toBe(200);
    expect(thickness.unit).toBeDefined();
    expect(thickness.unitSiScale).toBeCloseTo(0.001, 12);

    const ordinary = extractPropertiesOnDemand(store, 40).flatMap(p => p.properties).find(p => p.name === 'Thickness')!;
    expect({ u: thickness.unit, s: thickness.unitSiScale }).toEqual({ u: ordinary.unit, s: ordinary.unitSiScale });
  });

  it('leaves a property without an own unit untouched', async () => {
    const store = await parse(schema);
    const width = extractMaterialPropertiesForMaterialId(store, 20).flatMap(g => g.psets).flatMap(p => p.properties).find(p => p.name === 'Width')!;
    expect(width.value).toBe(300);
    expect('unit' in width).toBe(false);
    expect('unitSiScale' in width).toBe(false);
  });
});

describe('a live unit edit reaches a material property too (#12550)', () => {
  it('reports the edited unit scale, like the ordinary property reader', async () => {
    const store = await parse('IFC4');
    const view = new MutablePropertyView(null, 'm');
    // The shared length unit #9 turns from MILLI to CENTI.
    view.setPositionalAttribute(9, 2, '.CENTI.');
    const material = extractMaterialPropertiesForMaterialId(store, 20, view).flatMap(g => g.psets).flatMap(p => p.properties).find(p => p.name === 'Thickness')!;
    const ordinary = extractPropertiesOnDemand(store, 40, view).flatMap(p => p.properties).find(p => p.name === 'Thickness')!;
    expect(ordinary.unitSiScale).toBeCloseTo(0.01, 12);
    expect(material.unitSiScale).toBeCloseTo(0.01, 12);
    expect(material.unit).toBe(ordinary.unit);
    // Control: without the overlay the scale is the source's.
    expect(extractMaterialPropertiesForMaterialId(store, 20).flatMap(g => g.psets).flatMap(p => p.properties).find(p => p.name === 'Thickness')!.unitSiScale).toBeCloseTo(0.001, 12);
  });
});
