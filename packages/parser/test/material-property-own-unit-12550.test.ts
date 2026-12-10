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

// Metre project. The material set and the wall's ordinary set each hold their
// own records of the same properties: every kind whose own Unit the reader
// resolves (single, list, bounded), an unresolvable unit (#99), a unit of the
// wrong kind (#10) and, in IFC4, a unit with an offset (#43). The extra kinds
// come from madsik's fix for #12550.
function kinds(schema: 'IFC4' | 'IFC2X3'): string[] {
  return [
    `IFCPROPERTYSINGLEVALUE('Thickness',$,IFCPOSITIVELENGTHMEASURE(200.),#9)`,
    `IFCPROPERTYSINGLEVALUE('Width',$,IFCPOSITIVELENGTHMEASURE(300.),$)`,
    `IFCPROPERTYLISTVALUE('Offsets',$,(IFCLENGTHMEASURE(250.),IFCLENGTHMEASURE(500.)),#9)`,
    `IFCPROPERTYBOUNDEDVALUE('Range',$,IFCLENGTHMEASURE(900.),IFCLENGTHMEASURE(100.),#9${schema === 'IFC4' ? ',$' : ''})`,
    `IFCPROPERTYSINGLEVALUE('Odd',$,IFCLENGTHMEASURE(7.),#99)`,
    `IFCPROPERTYSINGLEVALUE('Wrong Kind',$,IFCLENGTHMEASURE(7.),#10)`,
    ...(schema === 'IFC4' ? [`IFCPROPERTYSINGLEVALUE('Melting',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(68.),#43)`] : []),
  ];
}

/** The records numbered from `base`, and the list that names them. */
function records(schema: 'IFC4' | 'IFC2X3', base: number): { step: string; list: string } {
  const rows = kinds(schema);
  return {
    step: rows.map((row, i) => `#${base + i}=${row};`).join('\n'),
    list: rows.map((_, i) => `#${base + i}`).join(','),
  };
}

function ifc(schema: 'IFC4' | 'IFC2X3'): string {
  const material = records(schema, 31);
  const ordinary = records(schema, 61);
  const mat = schema === 'IFC2X3' ? `#20=IFCMATERIAL('Concrete');` : `#20=IFCMATERIAL('Concrete',$,$);`;
  const props = schema === 'IFC2X3'
    ? `#30=IFCEXTENDEDMATERIALPROPERTIES(#20,(${material.list}),$,'Probe_Material');`
    : `#30=IFCMATERIALPROPERTIES('Probe_Material',$,(${material.list}),#20);`;
  const wall = schema === 'IFC2X3'
    ? `#50=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,'W',$,$,$,$,$);`
    : `#50=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,'W',$,$,$,$,$,$);`;
  const fahrenheit = schema === 'IFC4' ? `
#40=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);
#41=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#42=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.5555555555555556),#41);
#43=IFCCONVERSIONBASEDUNITWITHOFFSET(#40,.THERMODYNAMICTEMPERATUREUNIT.,'Fahrenheit',#42,-459.67);` : '';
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
#10=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);${fahrenheit}
${mat}
${props}
${material.step}
${wall}
#51=IFCPROPERTYSET('0aF8zX9mT1Hx2V3cP4kL5n',$,'Probe_Material',$,(${ordinary.list}));
#52=IFCRELDEFINESBYPROPERTIES('1xdwj8qGXK4hzoNbvMdXJW',$,$,$,(#50),#51);
${ordinary.step}
ENDSEC;
END-ISO-10303-21;
`;
}

async function parse(schema: 'IFC4' | 'IFC2X3') {
  const b = new TextEncoder().encode(ifc(schema));
  return new IfcParser().parseColumnar(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
}

type Store = Awaited<ReturnType<typeof parse>>;
const materialProps = (store: Store, view?: MutablePropertyView) =>
  extractMaterialPropertiesForMaterialId(store, 20, view).flatMap(g => g.psets).flatMap(p => p.properties);
const ordinaryProps = (store: Store, view?: MutablePropertyView) =>
  extractPropertiesOnDemand(store, 50, view).flatMap(p => p.properties);
const unitFields = (p: { name: string; value?: unknown; unit?: string; unitSiScale?: number; unitSiOffset?: number }) =>
  ({ name: p.name, value: p.value, unit: p.unit, unitSiScale: p.unitSiScale, unitSiOffset: p.unitSiOffset });

describe.each(['IFC4', 'IFC2X3'] as const)('material property own Unit (%s, #12550)', (schema) => {
  it('reports the own unit and its SI scale, like an ordinary property', async () => {
    const store = await parse(schema);
    const thickness = materialProps(store).find(p => p.name === 'Thickness')!;
    expect(thickness.value).toBe(200);
    expect(thickness.unit).toBeDefined();
    expect(thickness.unitSiScale).toBeCloseTo(0.001, 12);

    const ordinary = ordinaryProps(store).find(p => p.name === 'Thickness')!;
    expect({ u: thickness.unit, s: thickness.unitSiScale }).toEqual({ u: ordinary.unit, s: ordinary.unitSiScale });
  });

  it('gives every material property the unit fields its ordinary set twin gets', async () => {
    const store = await parse(schema);
    const ordinary = ordinaryProps(store);
    const material = materialProps(store);
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    expect(ordinary).toHaveLength(kinds(schema).length);
    expect(material.map(unitFields).sort(byName)).toEqual(ordinary.map(unitFields).sort(byName));
    // The values both readers agree on: a bounded value takes its own unit, and
    // a unit that cannot be resolved, or is of another kind, gives no scale.
    const scale = (name: string) => material.find(p => p.name === name)?.unitSiScale;
    expect(scale('Range')).toBeCloseTo(0.001, 12);
    expect(scale('Odd')).toBeUndefined();
    expect(scale('Wrong Kind')).toBeUndefined();
  });

  it('leaves a property without an own unit untouched', async () => {
    const width = materialProps(await parse(schema)).find(p => p.name === 'Width')!;
    expect(width.value).toBe(300);
    expect('unit' in width).toBe(false);
    expect('unitSiScale' in width).toBe(false);
  });
});

describe('material property own Unit through the live overlay (#12550)', () => {
  it('reports the edited unit scale, like the ordinary property reader', async () => {
    const store = await parse('IFC4');
    const view = new MutablePropertyView(null, 'm');
    // The shared length unit #9 turns from MILLI to CENTI.
    view.setPositionalAttribute(9, 2, '.CENTI.');
    const material = materialProps(store, view).find(p => p.name === 'Thickness')!;
    const ordinary = ordinaryProps(store, view).find(p => p.name === 'Thickness')!;
    expect(ordinary.unitSiScale).toBeCloseTo(0.01, 12);
    expect(material.unitSiScale).toBeCloseTo(0.01, 12);
    expect(material.unit).toBe(ordinary.unit);
    // Control: without the overlay the scale is the source's.
    expect(materialProps(store).find(p => p.name === 'Thickness')!.unitSiScale).toBeCloseTo(0.001, 12);
  });

  it('drops the own unit a live edit clears from a material property', async () => {
    const store = await parse('IFC4');
    const view = new MutablePropertyView(null, 'm');
    expect(materialProps(store, view).find(p => p.name === 'Thickness')!.unit).toBe('mm');
    // Thickness is #31 in the material set and #61 in the ordinary set.
    view.setPositionalAttribute(31, 3, null);
    view.setPositionalAttribute(61, 3, null);
    const material = materialProps(store, view).find(p => p.name === 'Thickness')!;
    const ordinary = ordinaryProps(store, view).find(p => p.name === 'Thickness')!;
    expect(unitFields(material)).toEqual(unitFields(ordinary));
    expect(material.unit).toBeUndefined();
  });

  /** A session-created Depth = 50 with the given Unit, in a session-created material set. */
  async function liveDepth(unitId: (view: MutablePropertyView) => number) {
    const store = await parse('IFC4');
    const view = new MutablePropertyView(null, 'm');
    view.setExpressIdWatermark(1000);
    const depth = view.createEntity('IFCPROPERTYSINGLEVALUE', ['Depth', null, { typed: { type: 'IfcLengthMeasure', value: 50 } }, unitId(view)]);
    view.createEntity('IFCMATERIALPROPERTIES', ['Live_Pset', null, [depth.expressId], 20]);
    const live = extractMaterialPropertiesForMaterialId(store, 20, view).flatMap(g => g.psets).find(s => s.name === 'Live_Pset');
    expect(live?.properties).toHaveLength(1);
    return live!.properties[0];
  }

  it('reports the own unit of a session-created property that names a source unit', async () => {
    const depth = await liveDepth(() => 9);
    expect({ value: depth.value, unit: depth.unit }).toEqual({ value: 50, unit: 'mm' });
    expect(depth.unitSiScale).toBeCloseTo(0.001, 12);
  });

  it('reports a session-created unit on a session-created property', async () => {
    const depth = await liveDepth(view => view.createEntity('IFCSIUNIT', ['*', '.LENGTHUNIT.', '.CENTI.', '.METRE.']).expressId);
    expect({ value: depth.value, unit: depth.unit }).toEqual({ value: 50, unit: 'cm' });
    expect(depth.unitSiScale).toBeCloseTo(0.01, 12);
  });
});

describe('material property own Unit with an offset (#12550)', () => {
  it('reports the offset of an own Fahrenheit unit', async () => {
    const melting = materialProps(await parse('IFC4')).find(p => p.name === 'Melting')!;
    // 68 °F is 293.15 K.
    expect(68 * melting.unitSiScale! + melting.unitSiOffset!).toBeCloseTo(293.15, 9);
  });
});
