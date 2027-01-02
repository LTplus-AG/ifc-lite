/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14672: a value written again on export keeps the unit it is stated in. The
 * cases read the saved file back, or its records where the unit reference
 * itself is the point.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, extractTypeEntityOwnQuantities, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

const BEAM = 20;
/** A metre file whose members are each stated in a unit of their own. */
const file = (extra: string[] = [], project = '#8') => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('units.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${[
    `#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,${project});`,
    '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
    '#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
    '#5=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);',
    '#6=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);',
    '#8=IFCUNITASSIGNMENT((#2,#3,#4,#5,#6));',
    `#${BEAM}=IFCBEAM('0BeamGlobalId000000020',$,'Beam',$,$,$,$,$,$);`,
    '#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    '#31=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);',
    '#32=IFCSIUNIT(*,.VOLUMEUNIT.,.DECI.,.CUBIC_METRE.);',
    '#33=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);',
    '#34=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#5);',
    "#35=IFCCONVERSIONBASEDUNIT(#33,.PLANEANGLEUNIT.,'DEGREE',#34);",
    '#36=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);',
    "#37=IFCCONTEXTDEPENDENTUNIT(#33,.LENGTHUNIT.,'course');",
    "#40=IFCPROPERTYSET('0PropertySetGlobalId40',$,'Pset_Own',$,(#41,#42,#43,#44,#45,#46));",
    "#41=IFCPROPERTYSINGLEVALUE('Length',$,IFCLENGTHMEASURE(30.),#30);",
    "#42=IFCPROPERTYSINGLEVALUE('Area',$,IFCAREAMEASURE(5.),#31);",
    "#43=IFCPROPERTYSINGLEVALUE('Volume',$,IFCVOLUMEMEASURE(7.),#32);",
    "#44=IFCPROPERTYSINGLEVALUE('Angle',$,IFCPLANEANGLEMEASURE(45.),#35);",
    "#45=IFCPROPERTYSINGLEVALUE('Mass',$,IFCMASSMEASURE(250.),#36);",
    "#46=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('n'),$);",
    `#47=IFCRELDEFINESBYPROPERTIES('0RelPsetGlobalId000047',$,$,$,(#${BEAM}),#40);`,
    "#50=IFCELEMENTQUANTITY('0QuantitySetGlobalId50',$,'Qto_Own',$,$,(#51,#52,#53,#55,#56));",
    "#51=IFCQUANTITYLENGTH('Length',$,#30,30.,$);",
    "#52=IFCQUANTITYAREA('Area',$,#31,5.,$);",
    "#53=IFCQUANTITYVOLUME('Volume',$,#32,7.,$);",
    "#55=IFCQUANTITYWEIGHT('Mass',$,#36,250.,$);",
    "#56=IFCQUANTITYLENGTH('Courses',$,#37,4.,$);",
    `#57=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000057',$,$,$,(#${BEAM}),#50);`,
    ...extra,
  ].join('\n')}
ENDSEC;
END-ISO-10303-21;
`;

const parse = (text: string | Uint8Array): Promise<IfcDataStore> => {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  return new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
};

async function open(text = file()) {
  const store = await parse(text);
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  return { store, view };
}

async function save({ store, view }: Awaited<ReturnType<typeof open>>, options: { schema?: 'IFC4' | 'IFC2X3' | 'IFC4X3' } = {}) {
  const result = new StepExporter(store, view).export({ schema: options.schema ?? 'IFC4', applyMutations: true });
  const saved = await parse(result.content);
  const text = new TextDecoder().decode(result.content);
  return {
    saved, text, warnings: result.stats.warnings, warningDetails: result.stats.warningDetails,
    property: (set: string, name: string) => extractPropertiesOnDemand(saved, BEAM).find(s => s.name === set)?.properties.find(p => p.name === name),
    quantity: (set: string, name: string) => extractQuantitiesOnDemand(saved, BEAM).find(s => s.name === set)?.quantities.find(q => q.name === name),
    count: (type: string) => (saved.entityIndex.byType.get(type) ?? []).length,
  };
}

/** Name in the set, measure, quantity type, value, the unit's scale, and names for that unit. */
const DIMENSIONS = [
  ['Length', 'IFCLENGTHMEASURE', QuantityType.Length, 30, 1e-3, ['mm', 'MILLIMETRE', 'millimeters']],
  ['Area', 'IFCAREAMEASURE', QuantityType.Area, 5, 1e-4, ['cm²', 'cm2', 'SQUARE CENTIMETRE']],
  ['Volume', 'IFCVOLUMEMEASURE', QuantityType.Volume, 7, 1e-3, ['dm³', 'L', 'litre']],
  ['Angle', 'IFCPLANEANGLEMEASURE', undefined, 45, Math.PI / 180, ['°', 'DEGREE', 'deg']],
  ['Mass', 'IFCMASSMEASURE', QuantityType.Weight, 250, 1e-3, ['g', 'GRAM']],
] as const;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });

describe('units of a set that is written again', () => {
  it('keeps the unit of every property when another one is edited', async () => {
    const model = await open();
    model.view.setProperty(BEAM, 'Pset_Own', 'Note', 'changed', PropertyValueType.Label);
    const saved = await save(model);
    for (const [name, , , value, scale] of DIMENSIONS) {
      expect(saved.property('Pset_Own', name)).toMatchObject({ value });
      expect(saved.property('Pset_Own', name)!.unitSiScale).toBeCloseTo(scale, 12);
    }
    expect(saved.warnings).toEqual([]);
  });

  it('keeps the unit of every quantity when one is edited, also one without a symbol', async () => {
    const model = await open();
    model.view.setQuantity(BEAM, 'Qto_Own', 'Length', 31, QuantityType.Length);
    const saved = await save(model);
    for (const [name, , type, value, scale] of DIMENSIONS) {
      if (type === undefined) continue;
      expect(saved.quantity('Qto_Own', name)).toMatchObject({ value: name === 'Length' ? 31 : value, type });
      expect(saved.quantity('Qto_Own', name)!.explicitUnitSiScale).toBeCloseTo(scale, 12);
    }
    expect(saved.text).toContain("('Courses',$,#37,4.,$)");
    expect(saved.warnings).toEqual([]);
  });

  it('leaves a value nobody edited exactly as it was, also with a unit that cannot be read or is of another kind', async () => {
    const untouched = [
      "#71=IFCPROPERTYSINGLEVALUE('Courses',$,IFCLENGTHMEASURE(4.),#37);",
      "#72=IFCPROPERTYSINGLEVALUE('WrongKind',$,IFCLENGTHMEASURE(5.),#36);",
      "#73=IFCPROPERTYSINGLEVALUE('Dangling',$,IFCLENGTHMEASURE(6.),#999);",
    ];
    const model = await open(file([
      "#70=IFCPROPERTYSET('0PropertySetGlobalId70',$,'Pset_Odd',$,(#71,#72,#73,#74));", ...untouched,
      "#74=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('n'),$);",
      `#77=IFCRELDEFINESBYPROPERTIES('0RelOddGlobalId0000077',$,$,$,(#${BEAM}),#70);`,
      "#80=IFCELEMENTQUANTITY('0QuantitySetGlobalId80',$,'Qto_Odd',$,$,(#81,#82));",
      "#81=IFCQUANTITYLENGTH('WrongKind',$,#36,8.,$);",
      "#82=IFCQUANTITYLENGTH('Length',$,$,9.,$);",
      `#87=IFCRELDEFINESBYPROPERTIES('0RelOddGlobalId0000087',$,$,$,(#${BEAM}),#80);`,
    ]));
    model.view.setProperty(BEAM, 'Pset_Odd', 'Note', 'changed', PropertyValueType.Label);
    model.view.setQuantity(BEAM, 'Qto_Odd', 'Length', 10, QuantityType.Length);
    const saved = await save(model);
    const lines = saved.text.split('\n');
    for (const line of untouched) expect(lines).toContain(line);
    expect(saved.text).toMatch(/=IFCPROPERTYSET\([^;]*'Pset_Odd',\$,\(#71,#72,#73,#\d+\)\);/);
    expect(saved.text).toMatch(/=IFCQUANTITYLENGTH\('WrongKind',\$,#36,8\.,\$\);/);
    expect(saved.warnings).toEqual([]);
  });

  it('says that an unedited range, a renamed and a moved member lose a unit whose record was deleted', async () => {
    const model = await open(file(["#71=IFCPROPERTYBOUNDEDVALUE('Range','kept',IFCLENGTHMEASURE(9.),IFCLENGTHMEASURE(4.),#30,$);"]).replace('(#41,', '(#71,#41,'));
    model.view.renameProperty([BEAM], { psetName: 'Pset_Own', propName: 'Length' }, { psetName: 'Pset_Own', propName: 'Long' });
    model.view.renameProperty([BEAM], { psetName: 'Pset_Own', propName: 'Mass' }, { psetName: 'Pset_New', propName: 'Mass' });
    for (const unit of [30, 36]) model.view.deleteEntity(unit);
    const { text, warnings } = await save(model);
    expect(text).not.toMatch(/IFCPROPERTY.*#3[06]\b/);
    expect(text).toContain("('Range','kept',IFCLENGTHMEASURE(9.),IFCLENGTHMEASURE(4.),$,$)");
    expect(text).toContain("('Long',$,IFCLENGTHMEASURE(30.),$)");
    expect(text).toContain("('Mass',$,IFCMASSMEASURE(250.),$)");
    for (const [unit, name] of [[30, 'Pset_Own.Range'], [30, 'Pset_Own.Long'], [36, 'Pset_New.Mass']]) {
      expect(warnings.filter(w => w.includes(`The unit "#${unit}" `) && w.includes(`${name} of`)), `${name}`).toHaveLength(1);
    }
  });

  it('writes a quantity without its unit once the edit removes it', async () => {
    const model = await open();
    model.view.setQuantity(BEAM, 'Qto_Own', 'Length', 0.03, QuantityType.Length, null);
    const saved = await save(model);
    expect(saved.quantity('Qto_Own', 'Length')).toEqual({ name: 'Length', type: QuantityType.Length, value: 0.03 });
    expect(saved.quantity('Qto_Own', 'Area')!.explicitUnitSiScale).toBeCloseTo(1e-4, 12);
    expect(saved.warnings).toEqual([]);
  });

  const dropped = (unit: string, quantity: string) => [`${unit} could not be written for ${quantity} of IfcBeam "Beam" (#${BEAM}). `
    + "The value was saved without a unit and will be read in the project's unit."];
  it.each([
    ['a unit with a name', 'Qto_Own', 'Length', undefined, dropped('The unit "mm"', 'Qto_Own.Length')],
    ['a unit the edit names again', 'Qto_Own', 'Length', 'mm', dropped('The unit "mm"', 'Qto_Own.Length')],
    ['a unit without a name', 'Qto_Own', 'Courses', undefined, dropped('A unit without a readable name', 'Qto_Own.Courses')],
    ['a unit that is no reference', 'Qto_Odd', 'Malformed', undefined, dropped('A unit without a readable name', 'Qto_Odd.Malformed')],
    ['no unit', 'Qto_Plain', 'Plain', undefined, []],
    ['a unit the edit removes', 'Qto_Own', 'Length', null, []],
  ] as const)('reports %s when the quantity changes its kind', async (_, set, name, unit, warnings) => {
    const model = await open(file([
      "#80=IFCELEMENTQUANTITY('0QuantitySetGlobalId80',$,'Qto_Odd',$,$,(#81));", "#81=IFCQUANTITYLENGTH('Malformed',$,'bad',8.,$);",
      `#87=IFCRELDEFINESBYPROPERTIES('0RelOddGlobalId0000087',$,$,$,(#${BEAM}),#80);`,
      "#83=IFCELEMENTQUANTITY('0QuantitySetGlobalId83',$,'Qto_Plain',$,$,(#84));", "#84=IFCQUANTITYLENGTH('Plain',$,$,9.,$);",
      `#88=IFCRELDEFINESBYPROPERTIES('0RelOddGlobalId0000088',$,$,$,(#${BEAM}),#83);`,
    ]));
    model.view.setQuantity(BEAM, set, name, 2, QuantityType.Area, unit);
    const saved = await save(model);
    expect(saved.quantity(set, name)).toEqual({ name, type: QuantityType.Area, value: 2 });
    expect(saved.warnings).toEqual(warnings);
  });

  it.each([['the same', QuantityType.Length], ['another', QuantityType.Area]])('neither gives back nor misses the unit of a set that was deleted and made anew, for a quantity of %s kind', async (_, type) => {
    const model = await open();
    model.view.deleteQuantitySet(BEAM, 'Qto_Own');
    model.view.createQuantitySet(BEAM, 'Qto_Own', [{ name: 'Length', value: 2, quantityType: type }]);
    const saved = await save(model);
    expect(saved.quantity('Qto_Own', 'Length')).toEqual({ name: 'Length', type, value: 2 });
    expect(saved.warnings).toEqual([]);
  });
});

describe('a unit named by an edit', () => {
  for (const [name, measure, type, value, scale, names] of DIMENSIONS) for (const unit of names) {
    it(`reuses the unit of the file for ${name} in ${unit}`, async () => {
      const model = await open();
      model.view.setProperty(BEAM, 'Pset_New', name, value, PropertyValueType.Real, unit, false, measure);
      if (type !== undefined) model.view.setQuantity(BEAM, 'Qto_New', name, value, type, unit);
      const before = model.store.entityIndex.byType.get('IFCSIUNIT')!.length;
      const saved = await save(model);
      expect(saved.property('Pset_New', name)).toMatchObject({ value });
      expect(saved.property('Pset_New', name)!.unitSiScale).toBeCloseTo(scale, 12);
      if (type !== undefined) expect(saved.quantity('Qto_New', name)!.explicitUnitSiScale).toBeCloseTo(scale, 12);
      expect(saved.count('IFCSIUNIT')).toBe(before);
      expect(saved.warnings).toEqual([]);
    });
  }

  it.each([
    ['m', 'IFCLENGTHMEASURE', QuantityType.Length, 1], ['km', 'IFCLENGTHMEASURE', QuantityType.Length, 1000],
    ['ft', 'IFCLENGTHMEASURE', QuantityType.Length, 0.3048], ['in', 'IFCLENGTHMEASURE', QuantityType.Length, 0.0254],
    ['US survey foot', 'IFCLENGTHMEASURE', QuantityType.Length, 1200 / 3937],
    ['mm²', 'IFCAREAMEASURE', QuantityType.Area, 1e-6], ['ft²', 'IFCAREAMEASURE', QuantityType.Area, 0.09290304],
    ['cm³', 'IFCVOLUMEMEASURE', QuantityType.Volume, 1e-6], ['CUBIC FEET', 'IFCVOLUMEMEASURE', QuantityType.Volume, 0.028316846592],
    ['gon', 'IFCPLANEANGLEMEASURE', undefined, Math.PI / 200],
    ['t', 'IFCMASSMEASURE', QuantityType.Weight, 1000], ['lb', 'IFCMASSMEASURE', QuantityType.Weight, 0.45359237],
    ['h', 'IFCTIMEMEASURE', QuantityType.Time, 3600], ['min', 'IFCTIMEMEASURE', QuantityType.Time, 60],
    ['kN', 'IFCFORCEMEASURE', undefined, 1000], ['bar', 'IFCPRESSUREMEASURE', undefined, 1e5],
  ] as const)('writes %s when the file does not have it, once for all values', async (unit, measure, type, scale) => {
    const model = await open();
    model.view.setProperty(BEAM, 'Pset_New', 'A', 12.5, PropertyValueType.Real, unit, false, measure);
    model.view.setProperty(BEAM, 'Pset_New', 'B', 2, PropertyValueType.Real, unit, false, measure);
    if (type !== undefined) model.view.setQuantity(BEAM, 'Qto_New', 'Q', 3, type, unit);
    const saved = await save(model);
    for (const [name, value] of [['A', 12.5], ['B', 2]] as const) {
      expect(saved.property('Pset_New', name)).toMatchObject({ value });
      expect(saved.property('Pset_New', name)!.unitSiScale! / scale).toBeCloseTo(1, 12);
    }
    if (type !== undefined) {
      expect(saved.quantity('Qto_New', 'Q')).toMatchObject({ value: 3, type });
      expect(saved.quantity('Qto_New', 'Q')!.explicitUnitSiScale! / scale).toBeCloseTo(1, 12);
    }
    const added = saved.count('IFCSIUNIT') - model.store.entityIndex.byType.get('IFCSIUNIT')!.length;
    expect(added).toBeLessThanOrEqual(1);
    expect(saved.warnings).toEqual([]);
  });

  it('writes the unit into an IFC2X3 file as well', async () => {
    const model = await open();
    model.view.setQuantity(BEAM, 'Qto_New', 'Q', 3, QuantityType.Length, 'ft');
    const saved = await save(model, { schema: 'IFC2X3' });
    expect(saved.quantity('Qto_New', 'Q')!.explicitUnitSiScale).toBeCloseTo(0.3048, 12);
  });

  it('takes a unit only the file defines', async () => {
    const model = await open(file(['#60=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#2);', "#61=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#60);"]));
    model.view.setProperty(BEAM, 'Pset_New', 'A', 2, PropertyValueType.Real, 'SPAN', false, 'IFCLENGTHMEASURE');
    const saved = await save(model);
    expect(saved.property('Pset_New', 'A')).toMatchObject({ value: 2, unit: 'SPAN', unitSiScale: 0.2286 });
  });

  it('says for each unit it could not write which values it belongs to', async () => {
    const model = await open();
    const editor = new StoreEditor(model.store, model.view);
    const copy = editor.addEntity('IFCWALL', ['0WallGlobalId000000099', null, "Müller's wall", null, null, null, null, null, null]).expressId;
    const unnamed = editor.addEntity('IFCWALL', ['0WallGlobalId000000098', null, null, null, null, null, null, null, null]).expressId;
    model.view.setProperty(BEAM, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    model.view.setProperty(BEAM, 'Pset_New', 'B', 3, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    model.view.setProperty(copy, 'Pset_New', 'A', 4, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    model.view.setProperty(copy, 'Pset_New', 'B', 5, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    model.view.setProperty(unnamed, 'Pset_New', 'A', 6, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    model.view.setProperty(unnamed, 'Pset_New', 'C', 6, PropertyValueType.Real, 'cubit', false, 'IFCLENGTHMEASURE');
    model.view.setQuantity(BEAM, 'Qto_New', 'Q', 3, QuantityType.Area, 'METRE');
    const saved = await save(model);
    expect(saved.property('Pset_New', 'A')!.unit).toBeUndefined();
    // #14777 Keep the full count, examples and the unmodified machine-readable line together.
    const detail = saved.warningDetails?.find(entry => entry.message === saved.warnings[0]);
    expect(detail).toMatchObject({ code: 'unwrittenUnit', params: { total: 5, remaining: 2, unit: '"furlong"' } });
    expect(detail?.params?.examples).toContain(`Pset_New.A (IfcBeam "Beam" (#${BEAM}))`);
    expect(saved.warnings).toEqual([
      `The unit "furlong" could not be written for 5 values: Pset_New.A of IfcBeam "Beam" (#${BEAM}), Pset_New.B of IfcBeam "Beam" (#${BEAM}), `
        + `Pset_New.A of IfcWall "Müller's wall" (#${copy}) and 2 more. The values were saved without a unit and will be read in the project's unit.`,
      `The unit "cubit" could not be written for Pset_New.C of IfcWall (#${unnamed}). The value was saved without a unit and will be read in the project's unit.`,
      `The unit "METRE" could not be written for Qto_New.Q of IfcBeam "Beam" (#${BEAM}). The value was saved without a unit and will be read in the project's unit.`,
    ]);
    const printed = warn.mock.calls.filter((call: unknown[]) => String(call[0]).includes('could not be written'));
    expect(printed).toHaveLength(1);
    expect(String(printed[0][0])).toContain('"furlong"');
    expect(String(printed[0][0])).toContain('"cubit"');
    expect(String(printed[0][0])).toContain('"METRE"');
  });

  it.each(['l/s', 'metre/s', 'foot/s', 'm in', 'bar/s'])('never writes one part of the unit %s', async unit => {
    const model = await open(file([
      '#60=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(0.001),#4);', "#61=IFCCONVERSIONBASEDUNIT(#33,.VOLUMEUNIT.,'LITRE',#60);",
    ]));
    model.view.setProperty(BEAM, 'Pset_New', 'Flow', 12, PropertyValueType.Real, unit);
    model.view.setProperty(BEAM, 'Pset_New', 'Length', 12, PropertyValueType.Real, unit, false, 'IFCLENGTHMEASURE');
    model.view.setQuantity(BEAM, 'Qto_New', 'Volume', 12, QuantityType.Volume, unit);
    model.view.setQuantity(BEAM, 'Qto_New', 'Length', 12, QuantityType.Length, unit);
    const saved = await save(model);
    for (const name of ['Flow', 'Length']) {
      expect(saved.property('Pset_New', name)).toMatchObject({ value: 12 });
      expect(saved.property('Pset_New', name)!.unit).toBeUndefined();
    }
    for (const name of ['Volume', 'Length']) expect(saved.quantity('Qto_New', name)!.explicitUnit).toBeUndefined();
    expect(saved.warnings).toEqual([expect.stringContaining(`The unit "${unit}" could not be written for 4 values: `)]);
  });

  it.each([['neither', '#8'], ['the first', '#9']])('does not choose between two units of one name (%s is the project unit)', async (_, project) => {
    const model = await open(file([
      '#60=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#2);', "#61=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#60);",
      '#62=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.23),#2);', "#63=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#62);",
      '#9=IFCUNITASSIGNMENT((#61,#3,#4,#5,#6));',
    ], project));
    model.view.setProperty(BEAM, 'Pset_New', 'A', 2, PropertyValueType.Real, 'SPAN', false, 'IFCLENGTHMEASURE');
    model.view.setQuantity(BEAM, 'Qto_New', 'Q', 3, QuantityType.Length, 'SPAN');
    const saved = await save(model);
    expect(saved.text).toMatch(/=IFCPROPERTYSINGLEVALUE\('A',\$,IFCLENGTHMEASURE\(2\.\),\$\);/);
    expect(saved.text).toMatch(/=IFCQUANTITYLENGTH\('Q',\$,\$,3\.,\$\);/);
    expect(saved.warnings).toEqual([expect.stringContaining('The unit "SPAN" could not be written for 2 values: ')]);
  });

  /** The file has a `FOOT` of another size: `#61`, 0.3048006 m. */
  const oddFoot = (project = '#8', extra: string[] = []) => file([
    '#60=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048006),#2);', "#61=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'FOOT',#60);",
    '#9=IFCUNITASSIGNMENT((#61,#3,#4,#5,#6));', ...extra,
  ], project);

  it.each([['a unit of the file', '#8'], ['the project unit', '#9']])('writes a foot for ft when %s called FOOT has another size', async (_, project) => {
    const model = await open(oddFoot(project));
    model.view.setProperty(BEAM, 'Pset_New', 'A', 2, PropertyValueType.Real, 'ft', false, 'IFCLENGTHMEASURE');
    model.view.setProperty(BEAM, 'Pset_New', 'B', 2, PropertyValueType.Real, 'FOOT');
    model.view.setQuantity(BEAM, 'Qto_New', 'Q', 3, QuantityType.Length, 'feet');
    const saved = await save(model);
    expect(saved.property('Pset_New', 'A')).toMatchObject({ value: 2, unitSiScale: 0.3048 });
    expect(saved.property('Pset_New', 'B')).toMatchObject({ value: 2, unitSiScale: 0.3048 });
    expect(saved.quantity('Qto_New', 'Q')).toMatchObject({ value: 3, explicitUnitSiScale: 0.3048 });
    expect(saved.count('IFCCONVERSIONBASEDUNIT')).toBe(3);
    expect(saved.warnings).toEqual([]);
  });

  it.each([undefined, 'ft'])('keeps the size of a value of the file that is stated in such a unit (the edit names %s)', async unit => {
    const model = await open(oddFoot('#8', [
      "#70=IFCPROPERTYSET('0PropertySetGlobalId70',$,'Pset_Foot',$,(#71));", "#71=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(2.),#61);",
      `#77=IFCRELDEFINESBYPROPERTIES('0RelOddGlobalId0000077',$,$,$,(#${BEAM}),#70);`,
      "#80=IFCELEMENTQUANTITY('0QuantitySetGlobalId80',$,'Qto_Foot',$,$,(#81));", "#81=IFCQUANTITYLENGTH('Q',$,#61,3.,$);",
      `#87=IFCRELDEFINESBYPROPERTIES('0RelOddGlobalId0000087',$,$,$,(#${BEAM}),#80);`,
    ]));
    model.view.setProperty(BEAM, 'Pset_Foot', 'A', 4, PropertyValueType.Real, unit, false, 'IFCLENGTHMEASURE');
    model.view.setQuantity(BEAM, 'Qto_Foot', 'Q', 5, QuantityType.Length, unit);
    const saved = await save(model);
    expect(saved.property('Pset_Foot', 'A')).toMatchObject({ value: 4, unitSiScale: 0.3048006 });
    expect(saved.quantity('Qto_Foot', 'Q')).toMatchObject({ value: 5, explicitUnitSiScale: 0.3048006 });
    expect(saved.warnings).toEqual([]);
  });

  it.each([['a unit of the file', '#8'], ['the project unit', '#9']])('writes a unit for the quantities of a type, and exports also what cannot be written (the odd foot is %s)', async (_, project) => {
    const TYPE = 90;
    const model = await open(oddFoot(project, [
      `#${TYPE}=IFCBEAMTYPE('0BeamTypeGlobalId00090',$,'Type',$,$,(#91),$,$,$,.BEAM.);`,
      "#91=IFCELEMENTQUANTITY('0QuantitySetGlobalId91',$,'Qto_Type',$,$,(#92,#93,#94));",
      "#92=IFCQUANTITYLENGTH('Plain',$,$,3.,$);", "#93=IFCQUANTITYLENGTH('Foot',$,#61,4.,$);", "#94=IFCQUANTITYLENGTH('Turned',$,#30,5.,$);",
    ]));
    const set = (name: string, value: number, type: QuantityType, unit?: string, setName = 'Qto_Type') => model.view.setQuantity(TYPE, setName, name, value, type, unit);
    set('Plain', 13, QuantityType.Length, 'FOOT'); set('Foot', 14, QuantityType.Length, 'ft'); set('Turned', 15, QuantityType.Area);
    set('New', 16, QuantityType.Length, 'mm'); set('Wrong', 17, QuantityType.Area, 'mm'); set('Unknown', 18, QuantityType.Length, 'furlong');
    set('Fresh', 19, QuantityType.Volume, 'cm³', 'Qto_Fresh');
    const { saved, warnings } = await save(model);
    const quantities = extractTypeEntityOwnQuantities(saved, TYPE).flatMap(own => own.quantities);
    expect(Object.fromEntries(quantities.map(q => [q.name, [q.value, q.explicitUnitSiScale]]))).toEqual({
      Plain: [13, 0.3048], Foot: [14, 0.3048006], Turned: [15, undefined], New: [16, 1e-3], Wrong: [17, undefined], Unknown: [18, undefined],
      Fresh: [19, expect.closeTo(1e-6, 12)],
    });
    expect(warnings).toEqual([
      expect.stringMatching(/^The unit "mm" could not be written for 2 values: Qto_Type\.Turned of IfcBeamType "Type" \(#90\), Qto_Type\.Wrong of /),
      expect.stringContaining('The unit "furlong" could not be written for Qto_Type.Unknown of IfcBeamType "Type" (#90).'),
    ]);
  });

  const reported = (unit: string, quantity: string) => [`${unit} could not be written for Qto_Type.${quantity} of IfcBeamType "Type" (#90). `
    + "The value was saved without a unit and will be read in the project's unit."];
  it.each([
    ['is in the file', 'Plain', QuantityType.Length, 'mm', '#30', []],
    ['is unknown', 'Plain', QuantityType.Length, 'furlong', '$', reported('The unit "furlong"', 'Plain')],
    ['no longer fits, as the quantity changes its kind', 'Length', QuantityType.Area, undefined, '$', reported('The unit "mm"', 'Length')],
    ['no longer fits and has no name', 'Courses', QuantityType.Area, undefined, '$', reported('A unit without a readable name', 'Courses')],
    ['has no name, while the quantity keeps its kind', 'Courses', QuantityType.Length, undefined, '#37', []],
    ['was already of another kind in the file', 'Odd', QuantityType.Length, undefined, '#31', []],
    ['is no reference, while the quantity keeps its kind', 'Malformed', QuantityType.Length, undefined, "'bad'", []],
    ['is no reference, as the quantity changes its kind', 'Malformed', QuantityType.Area, undefined, '$', reported('A unit without a readable name', 'Malformed')],
    ['is named again, as the quantity changes its kind', 'Length', QuantityType.Area, 'mm', '$', reported('The unit "mm"', 'Length')],
  ] as const)('of a type quantity %s', async (_, name, type, unit, reference, warnings) => {
    const model = await open(file([
      "#90=IFCBEAMTYPE('0BeamTypeGlobalId00090',$,'Type',$,$,(#91),$,$,$,.BEAM.);",
      "#91=IFCELEMENTQUANTITY('0QuantitySetGlobalId91',$,'Qto_Type',$,$,(#92,#93,#94,#95,#96));",
      "#92=IFCQUANTITYLENGTH('Plain',$,$,3.,$);", "#93=IFCQUANTITYLENGTH('Length',$,#30,4.,$);",
      "#94=IFCQUANTITYLENGTH('Courses',$,#37,5.,$);", "#95=IFCQUANTITYLENGTH('Odd',$,#31,6.,$);",
      "#96=IFCQUANTITYLENGTH('Malformed',$,'bad',7.,$);",
    ]));
    model.view.setQuantity(90, 'Qto_Type', name, 35, type, unit);
    const saved = await save(model);
    expect(saved.text).toContain(`=${type === QuantityType.Area ? 'IFCQUANTITYAREA' : 'IFCQUANTITYLENGTH'}('${name}',$,${reference},35.,$);`);
    expect(saved.warnings).toEqual(warnings);
  });

  it.each([['has no name', 'Courses', 5, '#37'], ['is no reference', 'Malformed', 7, "'bad'"]])('writes a type quantity without its unit once the edit removes one that %s, also when nothing else changed', async (_, name, value, unit) => {
    const model = await open(file([
      "#90=IFCBEAMTYPE('0BeamTypeGlobalId00090',$,'Type',$,$,(#91),$,$,$,.BEAM.);",
      "#91=IFCELEMENTQUANTITY('0QuantitySetGlobalId91',$,'Qto_Type',$,$,(#92,#93));",
      `#92=IFCQUANTITYLENGTH('${name}',$,${unit},${value}.,$);`, "#93=IFCQUANTITYLENGTH('Other',$,#37,6.,$);",
    ]));
    model.view.setQuantity(90, 'Qto_Type', name, value, QuantityType.Length, null);
    const { saved, text, warnings } = await save(model);
    const members = extractTypeEntityOwnQuantities(saved, 90).flatMap(set => set.quantities);
    expect(members.map(q => [q.name, q.value, q.explicitUnitUnresolved])).toEqual([[name, value, undefined], ['Other', 6, true]]);
    expect(text).toContain(`=IFCQUANTITYLENGTH('${name}',$,$,${value}.,$);`);
    expect(warnings).toEqual([]);
  });

  it('keeps the unit of a type quantity however many units its set states', async () => {
    const members = Array.from({ length: 600 }, (_, index) => 1000 + 2 * index);
    const model = await open(oddFoot('#8', [
      "#90=IFCBEAMTYPE('0BeamTypeGlobalId00090',$,'Type',$,$,(#91),$,$,$,.BEAM.);",
      `#91=IFCELEMENTQUANTITY('0QuantitySetGlobalId91',$,'Qto_Type',$,$,(${members.map(id => `#${id}`).join(',')},#92));`,
      ...members.flatMap(id => [`#${id}=IFCQUANTITYLENGTH('Q${id}',$,#${id + 1},1.,$);`, `#${id + 1}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`]),
      "#92=IFCQUANTITYLENGTH('Foot',$,#61,34.,$);",
    ]));
    model.view.setQuantity(90, 'Qto_Type', 'Foot', 35, QuantityType.Length, 'ft');
    const saved = await save(model);
    expect(saved.text).toContain("=IFCQUANTITYLENGTH('Foot',$,#61,35.,$);");
    expect(saved.warnings).toEqual([]);
  });

  it('is not stopped by a unit of the file that nothing can resolve', async () => {
    // A chain of 5,000 derived units, each stated in the next one: following it to its end overflows the stack.
    const chain = Array.from({ length: 5_000 }, (_, index) => 1000 + 2 * index)
      .flatMap(id => [`#${id}=IFCDERIVEDUNIT((#${id + 1}),.USERDEFINED.,'link');`, `#${id + 1}=IFCDERIVEDUNITELEMENT(#${id + 2},1);`]);
    const model = await open(file([
      "#90=IFCBEAMTYPE('0BeamTypeGlobalId00090',$,'Type',$,$,(#91),$,$,$,.BEAM.);",
      "#91=IFCELEMENTQUANTITY('0QuantitySetGlobalId91',$,'Qto_Type',$,$,(#92,#93));",
      "#92=IFCQUANTITYLENGTH('Plain',$,$,3.,$);", "#93=IFCQUANTITYLENGTH('Chain',$,#1000,4.,$);",
      ...chain, '#11000=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    ]));
    model.view.setQuantity(BEAM, 'Qto_Own', 'Length', 35, QuantityType.Length, 'cm');
    model.view.setQuantity(90, 'Qto_Type', 'Plain', 35, QuantityType.Length, 'mm');
    model.view.setQuantity(90, 'Qto_Type', 'Chain', 36, QuantityType.Length);
    const saved = await save(model);
    expect(saved.quantity('Qto_Own', 'Length')).toMatchObject({ value: 35, explicitUnitSiScale: 0.01 });
    expect(saved.text).toContain("=IFCQUANTITYLENGTH('Plain',$,#30,35.,$);");
    expect(saved.text).toContain("=IFCQUANTITYLENGTH('Chain',$,#1000,36.,$);");
    expect(saved.warnings).toEqual([]);
  });

  it('reuses a degree whose factor the file rounded', async () => {
    const model = await open(file().replace('0.0174532925199433', '0.0174532925'));
    model.view.setProperty(BEAM, 'Pset_New', 'A', 45, PropertyValueType.Real, 'deg', false, 'IFCPLANEANGLEMEASURE');
    expect((await save(model)).text).toMatch(/=IFCPROPERTYSINGLEVALUE\('A',\$,IFCPLANEANGLEMEASURE\(45\.\),#35\);/);
  });

  it('takes a unit named by its record only for a value of that kind', async () => {
    const model = await open();
    const property = (name: string, measure: string | undefined, unit: string) =>
      model.view.setProperty(BEAM, 'Pset_New', name, 2, PropertyValueType.Real, unit, false, measure);
    property('Fits', 'IFCLENGTHMEASURE', '#30'); property('Courses', 'IFCLENGTHMEASURE', '#37');
    property('Angle', 'IFCPLANEANGLEMEASURE', '#35'); property('Real', undefined, '#30');
    property('Area', 'IFCAREAMEASURE', '#2'); property('Length', 'IFCLENGTHMEASURE', '#31'); property('Ratio', 'IFCRATIOMEASURE', '#2');
    model.view.setQuantity(BEAM, 'Qto_New', 'Fits', 3, QuantityType.Area, '#31');
    model.view.setQuantity(BEAM, 'Qto_New', 'Area', 3, QuantityType.Area, '#2');
    model.view.setQuantity(BEAM, 'Qto_New', 'Count', 3, QuantityType.Count, '#2');
    const saved = await save(model);
    const unit = (name: string) => [...saved.text.matchAll(/=IFCPROPERTYSINGLEVALUE\('(\w+)',\$,IFC\w+\(2\.\),([^)]+)\);/g)].find(match => match[1] === name)?.[2];
    expect(['Fits', 'Courses', 'Angle', 'Real', 'Area', 'Length', 'Ratio'].map(unit)).toEqual(['#30', '#37', '#35', '#30', '$', '$', '$']);
    expect(saved.text).toMatch(/=IFCQUANTITYAREA\('Fits',\$,#31,3\.,\$\);/);
    expect(saved.text).toMatch(/=IFCQUANTITYAREA\('Area',\$,\$,3\.,\$\);/);
    expect(saved.text).toMatch(/=IFCQUANTITYCOUNT\('Count',\$,\$,3\.,\$\);/);
    expect(saved.warnings).toEqual([
      expect.stringContaining('The unit "#2" could not be written for 4 values: '),
      expect.stringContaining('The unit "#31" could not be written for Pset_New.Length of '),
    ]);
  });

  // An IFC4 file does not know IfcQuantityNumber, so nothing there says which dimension its value has.
  it.each(['IFC4X3_ADD2', 'IFC4'])('gives a number quantity only a named unit, while a property takes a derived one and money as well (from %s)', async schema => {
    const model = await open(file([
      "#60=IFCDERIVEDUNIT((#61,#62),.USERDEFINED.,'speed');", '#61=IFCDERIVEDUNITELEMENT(#2,1);', '#62=IFCDERIVEDUNITELEMENT(#63,-1);',
      '#63=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);', "#64=IFCMONETARYUNIT('CHF');",
      "#65=IFCCONTEXTDEPENDENTUNIT(#33,.USERDEFINED.,'ONE');", '#66=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(0.01),#65);',
      "#67=IFCCONVERSIONBASEDUNIT(#33,.USERDEFINED.,'PERCENT',#66);",
    ]).replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema}'))`));
    const refused = { Speed: '#60', SpeedName: 'm/s', Money: '#64', MoneyName: 'CHF' };
    const units = { ...refused, Percent: '#67', One: '#65' };
    for (const [name, unit] of Object.entries(units)) model.view.setQuantity(BEAM, 'Qto_New', name, 3, QuantityType.Number, unit);
    for (const [name, unit] of Object.entries(refused)) {
      model.view.setProperty(BEAM, 'Pset_New', name, 2, PropertyValueType.Real, unit, false, name.startsWith('Money') ? 'IFCMONETARYMEASURE' : undefined);
    }
    const saved = await save(model, { schema: 'IFC4X3' });
    const written = (pattern: RegExp) => Object.fromEntries([...saved.text.matchAll(pattern)].map(match => [match[1], match[2]]));
    expect(written(/=IFCQUANTITYNUMBER\('(\w+)',\$,([^,]+),3\.,\$\);/g))
      .toEqual({ Speed: '$', SpeedName: '$', Money: '$', MoneyName: '$', Percent: '#67', One: '#65' });
    expect(written(/=IFCPROPERTYSINGLEVALUE\('(\w+)',\$,IFC\w+\(2\.\),([^)]+)\);/g))
      .toEqual({ Speed: '#60', SpeedName: '#60', Money: '#64', MoneyName: '#64' });
    expect(saved.warnings).toEqual(Object.entries(refused)
      .map(([name, unit]) => expect.stringContaining(`The unit "${unit}" could not be written for Qto_New.${name} of IfcBeam "Beam" (#${BEAM}).`)));
  });

  it.each([['IFC4X3_ADD2', 'IFC4X3'], ['IFC4', 'IFC4X3']] as const)('gives a number quantity no unit with a dimension (from %s to %s)', async (from, schema) => {
    const model = await open(file().replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${from}'))`));
    for (const [name, unit] of Object.entries({ Record: '#2', Symbol: 'mm' })) model.view.setQuantity(BEAM, 'Qto_New', name, 3, QuantityType.Number, unit);
    const saved = await save(model, { schema });
    expect([...saved.text.matchAll(/=IFCQUANTITYNUMBER\('(\w+)',\$,([^,]+),3\./g)].map(match => match.slice(1))).toEqual([['Record', '$'], ['Symbol', '$']]);
    expect(saved.warnings).toEqual(['#2', 'mm'].map(unit => expect.stringContaining(`The unit "${unit}" could not be written for Qto_New.`)));
  });

  // The view applies an edit to the first of two sets of one name; the other one stays as the file has it.
  it.each([['an element', true], ['a type object', false]])('an edit in one of two sets of the same name leaves the units of the other as they are, on %s', async (_, element) => {
    const id = element ? BEAM : 90;
    const sets = [
      "#91=IFCELEMENTQUANTITY('0QuantitySetGlobalId91',$,'Qto_Twice',$,$,(#92,#95));", "#92=IFCQUANTITYLENGTH('Courses',$,#37,4.,$);", "#95=IFCQUANTITYLENGTH('Length',$,#30,6.,$);",
      "#93=IFCELEMENTQUANTITY('0QuantitySetGlobalId93',$,'Qto_Twice',$,$,(#94,#96));", "#94=IFCQUANTITYLENGTH('Courses',$,#37,5.,$);", "#96=IFCQUANTITYLENGTH('Length',$,#30,7.,$);",
      ...(element ? [`#97=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000097',$,$,$,(#${BEAM}),#91);`, `#98=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000098',$,$,$,(#${BEAM}),#93);`]
        : ["#90=IFCBEAMTYPE('0BeamTypeGlobalId00090',$,'Type',$,$,(#91,#93),$,$,$,.BEAM.);"]),
    ];
    // `unit,value` of every member of the saved sets named Qto_Twice.
    const written = (text: string) => [...text.matchAll(/=IFCELEMENTQUANTITY\([^;]*'Qto_Twice',\$,\$,\(([^)]*)\)\);/g)].flatMap(set => set[1].split(','))
      .map(member => record(text, member).split(',').slice(2, 4).join());
    const record = (text: string, id: string) => text.split('\n').find(line => line.startsWith(`${id}=`))!;
    for (const [name, unit, expected] of [
      ['Courses', null, ['#37,5.', '$,4.', '#30,6.', '#30,7.']],
      ['Courses', 'cm', ['cm,4.', '#37,5.', '#30,6.', '#30,7.']],
      ['Length', undefined, ['#37,4.', '#37,5.', '#30,6.', '#30,7.']],
    ] as const) {
      const model = await open(file(sets));
      if (!element) model.view.setQuantityExtractor(() => extractTypeEntityOwnQuantities(model.store, id));
      model.view.setQuantity(id, 'Qto_Twice', name, name === 'Length' ? 6 : 4, QuantityType.Length, unit);
      const saved = await save(model);
      // The centimetre is no unit of the file, so its record is found by what it states.
      const centimetre = /(#\d+)=IFCSIUNIT\(\*,\.LENGTHUNIT\.,\.CENTI\.,\.METRE\.\);/.exec(saved.text)?.[1];
      expect(centimetre !== undefined).toBe(unit === 'cm');
      expect(written(saved.text).map(text => text.replace(`${centimetre},`, 'cm,')).sort()).toEqual([...expected].sort());
      expect(saved.warnings).toEqual([]);
    }
  });

  it.each([['a unit of the file', '#8'], ['the project unit', '#9']])('gives a value without a dimension no length unit, also when it is %s', async (_, project) => {
    const model = await open(file(['#9=IFCUNITASSIGNMENT((#30,#3,#4,#5,#6));'], project));
    for (const measure of ['IFCRATIOMEASURE', 'IFCPOSITIVERATIOMEASURE', 'IFCCOUNTMEASURE', 'IFCAREAMEASURE']) {
      model.view.setProperty(BEAM, 'Pset_New', measure, 2, PropertyValueType.Real, 'mm', false, measure);
    }
    model.view.setQuantity(BEAM, 'Qto_New', 'Count', 3, QuantityType.Count, 'mm');
    model.view.setQuantity(BEAM, 'Qto_New', 'Area', 3, QuantityType.Area, 'mm');
    const saved = await save(model);
    expect(saved.text.match(/\(2\.\),\$\);/g)).toHaveLength(4);
    expect(saved.text).toMatch(/=IFCQUANTITYCOUNT\('Count',\$,\$,3\.,\$\);/);
    expect(saved.text).toMatch(/=IFCQUANTITYAREA\('Area',\$,\$,3\.,\$\);/);
    expect(saved.warnings).toEqual([expect.stringContaining('The unit "mm" could not be written for 6 values: ')]);
  });

  it('gives a ratio the unit the file defines for it', async () => {
    const model = await open(file(['#60=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(0.01),#61);', "#62=IFCCONVERSIONBASEDUNIT(#33,.USERDEFINED.,'PERCENT',#60);", "#61=IFCCONTEXTDEPENDENTUNIT(#33,.USERDEFINED.,'ONE');"]));
    model.view.setProperty(BEAM, 'Pset_New', 'A', 2, PropertyValueType.Real, '#62', false, 'IFCRATIOMEASURE');
    const saved = await save(model);
    expect(saved.text).toMatch(/=IFCPROPERTYSINGLEVALUE\('A',\$,IFCRATIOMEASURE\(2\.\),#62\);/);
    expect(saved.warnings).toEqual([]);
  });

  it('does not take a kelvin for a degree Celsius', async () => {
    const model = await open(file(['#60=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);']));
    model.view.setProperty(BEAM, 'Pset_New', 'A', 20, PropertyValueType.Real, '°C', false, 'IFCTHERMODYNAMICTEMPERATUREMEASURE');
    const saved = await save(model);
    expect(saved.property('Pset_New', 'A')).toMatchObject({ value: 20, unit: '°C' });
  });

  it('is silent when the project reads the value in that unit anyway', async () => {
    const model = await open();
    model.view.setProperty(BEAM, 'Pset_New', 'U', 0.3, PropertyValueType.Real, 'W/(m²·K)', false, 'IFCTHERMALTRANSMITTANCEMEASURE');
    expect((await save(model)).warnings).toEqual([]);
  });

  it('names the model when a merge writes the edits', async () => {
    const [first, second] = [await open(), await open()];
    second.view.setProperty(BEAM, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    const merge = [first, second].map(({ store, view }, index) => ({ id: `m${index}`, name: `Model ${index}`, dataStore: store, mutationView: view }));
    const { stats } = await new MergedExporter(merge).exportAsync({ schema: 'IFC4' });
    expect(stats.warnings.filter(warning => warning.includes('furlong'))).toEqual([
      `Model 1: The unit "furlong" could not be written for Pset_New.A of IfcBeam "Beam" (#${BEAM}). The value was saved without a unit and will be read in the project's unit.`,
    ]);
  });
});
