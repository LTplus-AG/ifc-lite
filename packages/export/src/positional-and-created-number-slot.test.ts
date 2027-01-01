/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Positional edits and created-entity payloads refuse non-numeric values in
 * INTEGER, REAL and count attributes, alone and in a merge (#15069).
 * The Rust half is `rust/export/tests/issue_15069_positional_created_number.rs`.
 */

import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, type IfcAttributeValue } from '@ifc-lite/parser';
import { describe, expect, it } from 'vitest';
import { effectiveCreatedRecord } from './effective-source-record.js';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';

const file = (schema: Schema, count = '4.'): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);
#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'S',$,$,$,$,$,.ELEMENT.,3.);
#4=IFCQUANTITYCOUNT('N',$,$,${count},$);
#5=IFCCARTESIANPOINT((1.,2.,3.));
#6=IFCSITE('0OSuGGYUFyIf0LtE29OSuI',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,8),$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

describe.each(['alone', 'in a merge'] as const)('positional and creation numeric-slot warnings, exported %s (#15069)', (how) => {
  it('#14820 checks created quantity values before formatting or rounding', async () => {
    const schema = 'IFC4X3';
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file(schema, '4')).buffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(6);
    const whole = view.createEntity('IfcQuantityCount', ['Whole', null, null, -1, null]).expressId;
    const fraction = view.createEntity('IfcQuantityCount', ['Fraction', null, null, -0.25, null]).expressId;
    const length = view.createEntity('IfcQuantityLength', ['Length', null, null, { real: -2 }, null]).expressId;
    view.createEntity('IfcQuantityCount', ['Zero', null, null, 0, null]);
    view.createEntity('IfcQuantityNumber', ['Signed', null, null, -0.5, null]);

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema });
    const text = new TextDecoder().decode(content);
    expect(text).toContain("IFCQUANTITYCOUNT('Whole',$,$,$,$);");
    expect(text).toContain("IFCQUANTITYCOUNT('Fraction',$,$,$,$);");
    expect(text).toContain("IFCQUANTITYLENGTH('Length',$,$,$,$);");
    expect(text).toContain("IFCQUANTITYCOUNT('Zero',$,$,0,$);");
    expect(text).toContain("IFCQUANTITYNUMBER('Signed',$,$,-0.5,$);");
    const warnings = stats.warnings ?? [];
    expect(warnings.filter(w => w.includes('not written'))).toHaveLength(3);
    expect(warnings.some(w => w.includes('was written as'))).toBe(false);
    for (const [id, kind, value] of [[whole, 'Count', -1], [fraction, 'Count', -0.25], [length, 'Length', -2]] as const) {
      expect(warnings.some(w => w.endsWith(`entity #${id}: attribute ${kind}Value not written - ${value} is negative, and IfcQuantity${kind} must be at least 0`))).toBe(true);
    }
  });

  it('reproduces and fixes the issue example: refuses positional text and writes $ for creation text with warnings', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file('IFC4')).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(6);
    view.setPositionalAttribute(2, 4, 'many');
    view.setPositionalAttribute(3, 9, 'high');
    const createdHist = view.createEntity('IfcOwnerHistory', [null, null, null, null, 'many', null, null, 1]).expressId;
    const createdStorey = view.createEntity('IfcBuildingStorey', ['1OSuGGYUFyIf0LtE29OSuH', null, 'C', null, null, null, null, null, '.ELEMENT.', 'high']).expressId;

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema: 'IFC4' })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);

    expect(text).toContain('#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);');
    expect(text).toContain("#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'S',$,$,$,$,$,.ELEMENT.,3.);");
    expect(text).toContain(`#${createdHist}=IFCOWNERHISTORY($,$,$,$,$,$,$,1);`);
    expect(text).toContain(`#${createdStorey}=IFCBUILDINGSTOREY('1OSuGGYUFyIf0LtE29OSuH',$,'C',$,$,$,$,$,.ELEMENT.,$);`);
    expect(text).not.toContain("'many'");
    expect(text).not.toContain("'high'");

    const refused = (stats.warnings ?? []).filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(4);
    for (const expected of [
      'entity #2: attribute LastModifiedDate not written - "many" is not a number and the slot holds numbers only',
      'entity #3: attribute Elevation not written - "high" is not a number and the slot is REAL-typed',
      `entity #${createdHist}: attribute LastModifiedDate not written - "many" is not a number and the slot holds numbers only`,
      `entity #${createdStorey}: attribute Elevation not written - "high" is not a number and the slot is REAL-typed`,
    ]) {
      expect(refused.some((w) => w.endsWith(expected)), expected).toBe(true);
    }
  });

  it.each<[Schema, string, IfcAttributeValue]>([
    ['IFC4', '4.', 'many'],
    ['IFC4', '$', 'many'],
    ['IFC4X3', '4', 'many'],
    ['IFC4X3', '4', '#1'],
    ['IFC4X3', '4', '.T.'],
    ['IFC4X3', '4', 'NaN'],
    ['IFC4', '4.', 'Infinity'],
    ['IFC4', '4.', ''],
    ['IFC4', '4.', true],
    ['IFC2X3', '4.', 'many'],
  ])('refuses %s count %s positional and creation value %j', async (schema, count, bad) => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file(schema, count)).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(6);
    view.setPositionalAttribute(2, 4, bad);
    view.setPositionalAttribute(3, 9, bad);
    view.setPositionalAttribute(4, 3, bad);
    const createdCount = view.createEntity('IfcQuantityCount', schema === 'IFC2X3' ? ['C', null, null, bad] : ['C', null, null, bad, null]).expressId;

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema });
    const text = new TextDecoder().decode(content);

    expect(text).toContain('#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);');
    expect(text).toContain("#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'S',$,$,$,$,$,.ELEMENT.,3.);");
    expect(text).toContain(`#4=IFCQUANTITYCOUNT('N',$,$,${count},$);`);
    expect(text).toContain(schema === 'IFC2X3'
      ? `#${createdCount}=IFCQUANTITYCOUNT('C',$,$,$);`
      : `#${createdCount}=IFCQUANTITYCOUNT('C',$,$,$,$);`);

    const refused = (stats.warnings ?? []).filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(4);
    for (const expected of [
      `entity #2: attribute LastModifiedDate not written - ${JSON.stringify(bad)} is not a number and the slot holds numbers only`,
      `entity #3: attribute Elevation not written - ${JSON.stringify(bad)} is not a number and the slot is REAL-typed`,
      `entity #4: attribute CountValue not written - ${JSON.stringify(bad)} is not a number and the slot holds numbers only`,
      `entity #${createdCount}: attribute CountValue not written - ${JSON.stringify(bad)} is not a number and the slot holds numbers only`,
    ]) {
      expect(refused.some((w) => w.endsWith(expected)), expected).toBe(true);
    }
  });

  it('keeps numeric text, $ and * working without refusal warnings', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file('IFC4', '$')).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(6);
    view.setPositionalAttribute(2, 4, ' 3 ');
    view.setPositionalAttribute(3, 9, '3');
    view.setPositionalAttribute(4, 3, '2.5');
    const c1 = view.createEntity('IfcOwnerHistory', [null, null, null, null, '$', null, null, '*']).expressId;
    const c2 = view.createEntity('IfcBuildingStorey', ['2OSuGGYUFyIf0LtE29OSuH', null, 'OK', null, null, null, null, null, '.ELEMENT.', '4.5']).expressId;
    view.setPositionalAttribute(c2, 9, '$');

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema: 'IFC4' })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);

    expect(text).toContain('#2=IFCOWNERHISTORY($,$,$,$,3,$,$,1);');
    expect(text).toContain("#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'S',$,$,$,$,$,.ELEMENT.,3.);");
    expect(text).toContain("#4=IFCQUANTITYCOUNT('N',$,$,2.5,$);");
    expect(text).toContain(`#${c1}=IFCOWNERHISTORY($,$,$,$,$,$,$,*);`);
    expect(text).toContain(`#${c2}=IFCBUILDINGSTOREY('2OSuGGYUFyIf0LtE29OSuH',$,'OK',$,$,$,$,$,.ELEMENT.,$);`);
    expect((stats.warnings ?? []).filter((w) => w.includes('not written'))).toEqual([]);
  });

  it('refuses lists containing non-numeric text without leaking partial rounding notes', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file('IFC4')).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(6);
    view.setPositionalAttribute(5, 0, [1, 'high', 3]);
    view.setPositionalAttribute(6, 9, [47, 2.5, 'many']);
    const pt = view.createEntity('IfcCartesianPoint', [['high', 0, 0]]).expressId;
    const site = view.createEntity('IfcSite', ['3OSuGGYUFyIf0LtE29OSuI', null, 'New', null, null, null, null, null, '.ELEMENT.', [47, 2.5, 'many']]).expressId;

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema: 'IFC4' })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);

    expect(text).toContain('#5=IFCCARTESIANPOINT((1.,2.,3.));');
    expect(text).toContain("#6=IFCSITE('0OSuGGYUFyIf0LtE29OSuI',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,8),$,$,$,$);");
    expect(text).toContain(`#${pt}=IFCCARTESIANPOINT($);`);
    expect(text).toContain(`#${site}=IFCSITE('3OSuGGYUFyIf0LtE29OSuI',$,'New',$,$,$,$,$,.ELEMENT.,$);`);
    expect((stats.warnings ?? []).filter((w) => w.includes('was written as'))).toEqual([]);
    expect((stats.warnings ?? []).filter((w) => w.includes('not written'))).toHaveLength(4);
  });

  it('refuses null, $, and * inside numeric lists while keeping whole-slot omissions working', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file('IFC4')).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(6);
    view.setPositionalAttribute(5, 0, [1, null, 3]);
    view.setPositionalAttribute(6, 9, [47, 2.5, '*']);
    const ptNull = view.createEntity('IfcCartesianPoint', [[1, null, 3]]).expressId;
    const ptDollar = view.createEntity('IfcCartesianPoint', [[1, '$', 3]]).expressId;
    const ptStar = view.createEntity('IfcCartesianPoint', [[1, '*', 3]]).expressId;
    const ptList3d = view.createEntity('IfcCartesianPointList3D', [[[1, 2, 3], [4, null, 6]]]).expressId;
    const ptWholeNull = view.createEntity('IfcCartesianPoint', [null]).expressId;
    const siteWholeDollar = view.createEntity('IfcSite', ['5OSuGGYUFyIf0LtE29OSuI', null, 'Whole', null, null, null, null, null, '.ELEMENT.', '$']).expressId;

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema: 'IFC4' })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);

    expect(text).toContain('#5=IFCCARTESIANPOINT((1.,2.,3.));');
    expect(text).toContain("#6=IFCSITE('0OSuGGYUFyIf0LtE29OSuI',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,8),$,$,$,$);");
    expect(text).toContain(`#${ptNull}=IFCCARTESIANPOINT($);`);
    expect(text).toContain(`#${ptDollar}=IFCCARTESIANPOINT($);`);
    expect(text).toContain(`#${ptStar}=IFCCARTESIANPOINT($);`);
    expect(text).toContain(`#${ptList3d}=IFCCARTESIANPOINTLIST3D($);`);
    expect(text).toContain(`#${ptWholeNull}=IFCCARTESIANPOINT($);`);
    expect(text).toContain(`#${siteWholeDollar}=IFCSITE('5OSuGGYUFyIf0LtE29OSuI',$,'Whole',$,$,$,$,$,.ELEMENT.,$);`);
    expect(text).not.toContain('(1.,$,3.)');
    expect(text).not.toContain('(1.,*,3.)');
    expect((stats.warnings ?? []).filter((w) => w.includes('was written as'))).toEqual([]);
    const prefix = how === 'alone' ? '' : 'First: ';
    const refused = (stats.warnings ?? []).filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(6);
    expect(refused).toContain(`${prefix}entity #${ptNull}: attribute Coordinates not written - null is not a number and the slot is REAL-typed`);
    expect(refused).toContain(`${prefix}entity #${ptDollar}: attribute Coordinates not written - "$" is not a number and the slot is REAL-typed`);
    expect(refused).toContain(`${prefix}entity #${ptStar}: attribute Coordinates not written - "*" is not a number and the slot is REAL-typed`);
    expect(refused).toContain(`${prefix}entity #${ptList3d}: attribute CoordList not written - null is not a number and the slot is REAL-typed`);
  });

  it('refuses { literal } markers in numeric positional, creation and list slots while preserving valid literal strings (#15069)', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file('IFC4')).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(6);
    // Valid literal outside numeric slots: Name (slot 2) must stay quoted '#12' with no warning.
    view.setPositionalAttribute(3, 2, { literal: '#12' });
    // Invalid literals in scalar, creation and list numeric slots.
    view.setPositionalAttribute(3, 9, { literal: 'high' });
    view.setPositionalAttribute(2, 4, { literal: '3' });
    view.setPositionalAttribute(4, 3, { literal: '$' });
    view.setPositionalAttribute(5, 0, [{ literal: 'high' }, 0, 0]);
    view.setPositionalAttribute(6, 9, [47, 2.5, { literal: 'many' }]);
    const createdStorey = view.createEntity('IfcBuildingStorey', [
      '4OSuGGYUFyIf0LtE29OSuH', null, { literal: '$name' }, null, null, null, null, null, '.ELEMENT.', { literal: 'high' },
    ]).expressId;
    const createdPt = view.createEntity('IfcCartesianPoint', [[{ literal: 'high' }, 0, 0]]).expressId;

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema: 'IFC4' })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);

    expect(text).toContain('#2=IFCOWNERHISTORY($,$,$,$,7,$,$,1);');
    expect(text).toContain("#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'#12',$,$,$,$,$,.ELEMENT.,3.);");
    expect(text).toContain("#4=IFCQUANTITYCOUNT('N',$,$,4.,$);");
    expect(text).toContain('#5=IFCCARTESIANPOINT((1.,2.,3.));');
    expect(text).toContain("#6=IFCSITE('0OSuGGYUFyIf0LtE29OSuI',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,8),$,$,$,$);");
    expect(text).toContain(`#${createdStorey}=IFCBUILDINGSTOREY('4OSuGGYUFyIf0LtE29OSuH',$,'$name',$,$,$,$,$,.ELEMENT.,$);`);
    expect(text).toContain(`#${createdPt}=IFCCARTESIANPOINT($);`);
    expect(text).not.toContain("'high'");
    expect(text).not.toContain("'many'");
    expect((stats.warnings ?? []).filter((w) => w.includes('was written as'))).toEqual([]);

    const refused = (stats.warnings ?? []).filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(7);
    for (const expected of [
      'entity #3: attribute Elevation not written - "high" is not a number and the slot is REAL-typed',
      'entity #2: attribute LastModifiedDate not written - "3" is not a number and the slot holds numbers only',
      'entity #4: attribute CountValue not written - "$" is not a number and the slot holds numbers only',
      'entity #5: attribute Coordinates not written - "high" is not a number and the slot is REAL-typed',
      'entity #6: attribute RefLatitude not written - "many" is not a number and the slot holds numbers only',
      `entity #${createdStorey}: attribute Elevation not written - "high" is not a number and the slot is REAL-typed`,
      `entity #${createdPt}: attribute Coordinates not written - "high" is not a number and the slot is REAL-typed`,
    ]) {
      expect(refused.some((w) => w.endsWith(expected)), expected).toBe(true);
    }
  });
});

it('refuses 1e400 in REAL/count positional slots and reports creation refusals in effectiveCreatedRecord (#15069)', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file('IFC4')).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'model');
  view.setExpressIdWatermark(6);
  view.setPositionalAttribute(3, 9, '1e400');
  view.setPositionalAttribute(4, 3, '1e400');
  const created = view.createEntity('IfcOwnerHistory', [null, null, null, null, 'many', null, null, 1]).expressId;

  const eff = effectiveCreatedRecord(view, created, 'IFC4');
  expect(eff?.text).toBe(`#${created}=IFCOWNERHISTORY($,$,$,$,$,$,$,1);`);
  expect(eff?.notWritten).toEqual(['LastModifiedDate = "many" is not a number and the slot holds numbers only']);

  const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });
  const text = new TextDecoder().decode(content);
  expect(text).toContain("#3=IFCBUILDINGSTOREY('0OSuGGYUFyIf0LtE29OSuH',$,'S',$,$,$,$,$,.ELEMENT.,3.);");
  expect(text).toContain("#4=IFCQUANTITYCOUNT('N',$,$,4.,$);");
  expect(stats.warnings).toContain('entity #3: attribute Elevation not written - "1e400" is not a number and the slot is REAL-typed');
  expect(stats.warnings).toContain('entity #4: attribute CountValue not written - "1e400" is not a number and the slot holds numbers only');
});

it('refuses positional REAL text on a type-owned HasPropertySets rewrite too (#15069)', async () => {
  const src = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#5=IFCMECHANICALFASTENERTYPE('0OSuGGYUFyIf0LtE29OSuT',$,'MFT1',$,$,(#30),$,$,$,.BOLT.,$,$);
#30=IFCPROPERTYSET('0OSuGGYUFyIf0LtE29OSuP',$,'Pset_TypeOwned',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Foo',$,IFCTEXT('old'),$);
ENDSEC;
END-ISO-10303-21;
`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(src).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'model');
  const editor = new StoreEditor(store, view);
  editor.setPositionalAttribute(5, 10, 'wide');
  editor.addPropertySet(5, 'Pset_TypeOwned', [{ name: 'Foo', value: 'new', type: 'TEXT' }]);

  const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });
  const text = new TextDecoder().decode(content);
  expect(text).not.toContain("'wide'");
  expect(stats.warnings).toContain('entity #5: attribute NominalDiameter not written - "wide" is not a number and the slot is REAL-typed');
});

describe.each(['alone', 'in a merge'] as const)('non-numeric slots whose XSD lists xs:double keep valid refs and identifiers, exported %s (#15069)', (how) => {
  it('writes IfcOffsetCurveByDistances.OffsetValues and Ifc*Texture.Parameter by position and creation while keeping named OffsetValues refusal', async () => {
    const src = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCOFFSETCURVEBYDISTANCES(#2,(#2),$);
#4=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('u'),'a.png');
#5=IFCBLOBTEXTURE(.T.,.T.,'DIFFUSE',$,('u'),'PNG',"00");
#6=IFCPIXELTEXTURE(.T.,.T.,'DIFFUSE',$,('u'),1,1,1,("00"));
#7=IFCSURFACETEXTURE(.T.,.T.,'DIFFUSE',$,('u'));
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(src).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(10);
    view.setPositionalAttribute(3, 1, ['#12', '#13']);
    for (const id of [4, 5, 6, 7]) view.setPositionalAttribute(id, 4, ['a', 'b']);
    const createdCurve = view.createEntity('IfcOffsetCurveByDistances', ['#2', ['#12', '#13'], null]).expressId;
    view.setAttribute(createdCurve, 'OffsetValues', '#7');
    const createdTex = view.createEntity('IfcImageTexture', [true, true, 'DIFFUSE', null, ['a', 'b'], 'b.png']).expressId;

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema: 'IFC4X3' })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4X3' });
    const text = new TextDecoder().decode(content);

    expect(text).toContain('#3=IFCOFFSETCURVEBYDISTANCES(#2,(#12,#13),$);');
    expect(text).toContain("#4=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),'a.png');");
    expect(text).toContain("#5=IFCBLOBTEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),'PNG',\"00\");");
    expect(text).toContain("#6=IFCPIXELTEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),1,1,1,(\"00\"));");
    expect(text).toContain("#7=IFCSURFACETEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'));");
    expect(text).toContain(`#${createdCurve}=IFCOFFSETCURVEBYDISTANCES(#2,(#12,#13),$);`);
    expect(text).toContain(`#${createdTex}=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),'b.png');`);

    const refused = (stats.warnings ?? []).filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain(`entity #${createdCurve}: attribute OffsetValues not written - "#7" is not a number`);
  });

  it('writes IfcImageTexture.Parameter and IfcTriangulatedIrregularNetwork.Coordinates under IFC4 without refusal', async () => {
    const src = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#2=IFCCARTESIANPOINTLIST3D(((0.,0.,0.)));
#3=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('u'),'a.png');
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(src).buffer as ArrayBuffer);
    const view = new MutablePropertyView(null, 'model');
    view.setExpressIdWatermark(10);
    view.setPositionalAttribute(3, 4, ['a', 'b']);
    const createdTex = view.createEntity('IfcImageTexture', [true, true, 'DIFFUSE', null, ['c', 'd'], 'b.png']).expressId;
    const createdTin = view.createEntity('IfcTriangulatedIrregularNetwork', ['#2', null, null, [[1, 2, 3]], [1]]).expressId;

    const { content, stats } = how === 'alone'
      ? new StepExporter(store, view).export({ schema: 'IFC4' })
      : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
    const text = new TextDecoder().decode(content);

    expect(text).toContain("#3=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('a','b'),'a.png');");
    expect(text).toContain(`#${createdTex}=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,('c','d'),'b.png');`);
    expect(text).toContain(`#${createdTin}=IFCTRIANGULATEDIRREGULARNETWORK(#2,$,$,((1,2,3)),(1));`);
    expect((stats.warnings ?? []).filter((w) => w.includes('not written'))).toEqual([]);
  });
});
