/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A number set by name in a SELECT of measures is either qualified with its
 * unambiguous member type or refused with a warning, keeping the old value
 * (#14985). The Rust twin is `rust/export/tests/issue_14985_select_measures.rs`.
 */

import { MutablePropertyView } from '@ifc-lite/mutations';
import { EntityExtractor, IfcParser } from '@ifc-lite/parser';
import { describe, expect, it } from 'vitest';
import { effectiveCreatedRecord, effectiveSourceRecord } from './effective-source-record.js';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';

const stepDoc = (schema: Schema, lines: readonly string[]): string => [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('t.ifc','',(''),(''),'','','');",
  `FILE_SCHEMA(('${schema}'));`,
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);",
  ...lines,
  'ENDSEC;',
  'END-ISO-10303-21;',
  '',
].join('\n');

async function exportDoc(
  schema: Schema,
  lines: readonly string[],
  edit: (view: MutablePropertyView) => void,
  how: 'alone' | 'in a merge' = 'alone',
) {
  const source = stepDoc(schema, lines);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'model');
  view.setExpressIdWatermark(20);
  edit(view);
  const { content, stats } = how === 'alone'
    ? new StepExporter(store, view).export({ schema })
    : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema });
  return { text: new TextDecoder().decode(content), warnings: stats.warnings ?? [], view };
}

function parseLineAttrs(exported: string, expressId: number, type: string): unknown[] {
  const prefix = `#${expressId}=${type.toUpperCase()}(`;
  const line = exported.split(/\r?\n/).find((l) => l.startsWith(prefix));
  expect(line, `missing ${prefix} in:\n${exported}`).toBeDefined();
  const bytes = new TextEncoder().encode(line!);
  const entity = new EntityExtractor(bytes).extractEntity({
    expressId, type: type.toUpperCase(), byteOffset: 0, byteLength: bytes.length, lineNumber: 0,
  });
  expect(entity).not.toBeNull();
  return entity!.attributes;
}

describe.each(['alone', 'in a merge'] as const)('named numeric edit in SELECT of measures, exported %s (#14985)', (how) => {
  it('refuses a bare number in IFC4X3 IfcFixedReferenceSweptAreaSolid.StartParam (source and created)', async () => {
    const line = '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);';
    let createdId = 0;
    const { text, warnings, view } = await exportDoc('IFC4X3', [
      "#2=IFCRECTANGLEPROFILEDEF(.AREA.,'P',$,1.,2.);",
      '#3=IFCPOLYLINE((#6,#7));',
      '#4=IFCDIRECTION((1.,0.,0.));',
      line,
      '#6=IFCCARTESIANPOINT((0.,0.,0.));',
      '#7=IFCCARTESIANPOINT((0.,0.,5.));',
    ], (v) => {
      createdId = v.createEntity('IfcFixedReferenceSweptAreaSolid', [
        '#2', null, '#3', { typed: { type: 'IfcLengthMeasure', value: 0.5 } }, null, '#4',
      ]).expressId;
      v.setAttribute(5, 'StartParam', '1.5');
      v.setAttribute(createdId, 'StartParam', '1.5');
    }, how);

    expect(text).toContain('#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);');
    expect(text).toContain(`#${createdId}=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCLENGTHMEASURE(0.5),$,#4);`);
    const refused = warnings.filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(2);
    for (const id of [5, createdId]) {
      const expected = `entity #${id}: attribute StartParam not written - "1.5" needs a member type for IfcCurveMeasureSelect`;
      expect(refused.some((w) => w.endsWith(expected)), expected).toBe(true);
    }

    if (how === 'alone') {
      const notWritten = ['StartParam = "1.5" needs a member type for IfcCurveMeasureSelect'];
      expect(effectiveSourceRecord(view, 5, line, 'IFCFIXEDREFERENCESWEPTAREASOLID', 'IFC4X3')).toEqual({
        text: line, notWritten, unreadable: false,
      });
      expect(effectiveCreatedRecord(view, createdId, 'IFC4X3')).toEqual({
        type: 'IFCFIXEDREFERENCESWEPTAREASOLID',
        text: `#${createdId}=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCLENGTHMEASURE(0.5),$,#4);`,
        notWritten,
      });
    }
  });

  it('keeps writing bare REAL in IFC4 IfcFixedReferenceSweptAreaSolid.StartParam (not a SELECT in IFC4)', async () => {
    const { text, warnings } = await exportDoc('IFC4', [
      "#2=IFCRECTANGLEPROFILEDEF(.AREA.,'P',$,1.,2.);",
      '#3=IFCPOLYLINE((#6,#7));',
      '#4=IFCDIRECTION((1.,0.,0.));',
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);',
      '#6=IFCCARTESIANPOINT((0.,0.,0.));',
      '#7=IFCCARTESIANPOINT((0.,0.,5.));',
    ], (v) => {
      v.setAttribute(5, 'StartParam', '1.5');
      v.setAttribute(5, 'EndParam', '2');
    }, how);

    expect(text).toContain('#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,1.5,2.,#4);');
    expect(warnings.filter((w) => w.includes('not written'))).toEqual([]);
    const attrs = parseLineAttrs(text, 5, 'IFCFIXEDREFERENCESWEPTAREASOLID');
    expect(attrs[3]).toBe(1.5);
    expect(attrs[4]).toBe(2);
  });

  it('accepts explicit member-qualified tokens and clears/refuses invalid values in IFC4X3 IfcCurveMeasureSelect', async () => {
    const { text, warnings } = await exportDoc('IFC4X3', [
      "#2=IFCRECTANGLEPROFILEDEF(.AREA.,'P',$,1.,2.);",
      '#3=IFCPOLYLINE((#6,#7));',
      '#4=IFCDIRECTION((1.,0.,0.));',
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.5),IFCLENGTHMEASURE(1.),#4);',
      '#6=IFCCARTESIANPOINT((0.,0.,0.));',
      '#7=IFCCARTESIANPOINT((0.,0.,5.));',
      '#8=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.5),$,#4);',
      '#9=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);',
      '#10=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);',
      '#11=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);',
    ], (v) => {
      v.setAttribute(5, 'StartParam', 'IFCPARAMETERVALUE(1.5)');
      v.setAttribute(5, 'EndParam', 'IFCLENGTHMEASURE(3)');
      v.setAttribute(8, 'StartParam', '$');
      v.setAttribute(9, 'StartParam', 'IFCAREAMEASURE(1.5)');
      v.setAttribute(10, 'StartParam', 'not-a-number');
      v.setAttribute(11, 'StartParam', '#4');
    }, how);

    expect(text).toContain('#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(1.5),IFCLENGTHMEASURE(3.),#4);');
    expect(text).toContain('#8=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);');
    for (const id of [9, 10, 11]) {
      expect(text).toContain(`#${id}=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);`);
    }
    expect(parseLineAttrs(text, 5, 'IFCFIXEDREFERENCESWEPTAREASOLID')[3]).toEqual(['IFCPARAMETERVALUE', 1.5]);
    expect(parseLineAttrs(text, 5, 'IFCFIXEDREFERENCESWEPTAREASOLID')[4]).toEqual(['IFCLENGTHMEASURE', 3]);

    const refused = warnings.filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(3);
    for (const [id, raw] of [[9, '"IFCAREAMEASURE(1.5)"'], [10, '"not-a-number"'], [11, '"#4"']] as const) {
      const expected = `entity #${id}: attribute StartParam not written - ${raw} is not a valid member of IfcCurveMeasureSelect`;
      expect(refused.some((w) => w.endsWith(expected)), expected).toBe(true);
    }
  });

  it('refuses bare numbers in other ambiguous SELECTs of measures (SpecularHighlight, CurveWidth, NominalValue, AppliedValue)', async () => {
    const { text, warnings } = await exportDoc('IFC4', [
      '#2=IFCCOLOURRGB($,1.,0.,0.);',
      '#3=IFCSURFACESTYLERENDERING(#2,$,$,$,$,$,$,$,.NOTDEFINED.);',
      "#4=IFCCURVESTYLE('s',$,$,$,$);",
      "#5=IFCPROPERTYSINGLEVALUE('p',$,$,$);",
      "#6=IFCAPPLIEDVALUE('v',$,$,$,$,$,$,$,$,$);",
    ], (v) => {
      v.setAttribute(3, 'SpecularHighlight', '2.5');
      v.setAttribute(4, 'CurveWidth', '1.5');
      v.setAttribute(5, 'NominalValue', '1.5');
      v.setAttribute(6, 'AppliedValue', '1.5');
    }, how);

    expect(text).toContain('#3=IFCSURFACESTYLERENDERING(#2,$,$,$,$,$,$,$,.NOTDEFINED.);');
    expect(text).toContain("#4=IFCCURVESTYLE('s',$,$,$,$);");
    expect(text).toContain("#5=IFCPROPERTYSINGLEVALUE('p',$,$,$);");
    expect(text).toContain("#6=IFCAPPLIEDVALUE('v',$,$,$,$,$,$,$,$,$);");
    const refused = warnings.filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(4);
    for (const [id, attr, val, sel] of [
      [3, 'SpecularHighlight', '"2.5"', 'IfcSpecularHighlightSelect'],
      [4, 'CurveWidth', '"1.5"', 'IfcSizeSelect'],
      [5, 'NominalValue', '"1.5"', 'IfcValue'],
      [6, 'AppliedValue', '"1.5"', 'IfcAppliedValueSelect'],
    ] as const) {
      const expected = `entity #${id}: attribute ${attr} not written - ${val} needs a member type for ${sel}`;
      expect(refused.some((w) => w.endsWith(expected)), expected).toBe(true);
    }
  });

  it('auto-qualifies unambiguous single-measure SELECTs and preserves entity/boolean/string members (round-trip)', async () => {
    const { text, warnings } = await exportDoc('IFC4', [
      '#2=IFCCOLOURRGB($,1.,0.,0.);',
      '#3=IFCSURFACESTYLERENDERING(#2,$,$,$,$,$,$,$,.NOTDEFINED.);',
      "#4=IFCCURVESTYLE('s',$,$,$,$);",
      "#5=IFCBOUNDARYNODECONDITION('bc',$,$,$,$,$,$);",
      "#6=IFCLAGTIME('lag',$,$,$,.WORKTIME.);",
      '#7=IFCCURVESTYLE($,$,$,$,$);',
      '#8=IFCFILLAREASTYLEHATCHING(#7,$,$,$,0.);',
    ], (v) => {
      v.setAttribute(3, 'DiffuseColour', '0.5');
      v.setAttribute(3, 'SpecularColour', '#0002');
      v.setAttribute(4, 'CurveWidth', 'thick');
      v.setAttribute(5, 'TranslationalStiffnessX', '2000');
      v.setAttribute(5, 'TranslationalStiffnessY', 'true');
      v.setAttribute(6, 'LagValue', '0.25');
      v.setAttribute(8, 'StartOfNextHatchLine', '0.5');
    }, how);

    expect(warnings.filter((w) => w.includes('not written'))).toEqual([]);
    expect(text).toContain('#3=IFCSURFACESTYLERENDERING(#2,$,IFCNORMALISEDRATIOMEASURE(0.5),$,$,$,#2,$,.NOTDEFINED.);');
    expect(text).toContain("#4=IFCCURVESTYLE('s',$,IFCDESCRIPTIVEMEASURE('thick'),$,$);");
    expect(text).toContain("#5=IFCBOUNDARYNODECONDITION('bc',IFCLINEARSTIFFNESSMEASURE(2000.),IFCBOOLEAN(.T.),$,$,$,$);");
    expect(text).toContain("#6=IFCLAGTIME('lag',$,$,IFCRATIOMEASURE(0.25),.WORKTIME.);");
    expect(text).toContain('#8=IFCFILLAREASTYLEHATCHING(#7,IFCPOSITIVELENGTHMEASURE(0.5),$,$,0.);');

    // Round-trip via EntityExtractor confirms valid typed STEP tokens.
    expect(parseLineAttrs(text, 3, 'IFCSURFACESTYLERENDERING')[2]).toEqual(['IFCNORMALISEDRATIOMEASURE', 0.5]);
    expect(parseLineAttrs(text, 4, 'IFCCURVESTYLE')[2]).toEqual(['IFCDESCRIPTIVEMEASURE', 'thick']);
    expect(parseLineAttrs(text, 5, 'IFCBOUNDARYNODECONDITION')[1]).toEqual(['IFCLINEARSTIFFNESSMEASURE', 2000]);
    expect(parseLineAttrs(text, 5, 'IFCBOUNDARYNODECONDITION')[2]).toEqual(['IFCBOOLEAN', '.T.']);
    expect(parseLineAttrs(text, 6, 'IFCLAGTIME')[3]).toEqual(['IFCRATIOMEASURE', 0.25]);
    expect(parseLineAttrs(text, 8, 'IFCFILLAREASTYLEHATCHING')[1]).toEqual(['IFCPOSITIVELENGTHMEASURE', 0.5]);
  });

  it('respects IFC2X3 schema differences: boundary stiffness is plain REAL while AppliedValue is ambiguous SELECT', async () => {
    const { text, warnings } = await exportDoc('IFC2X3', [
      "#2=IFCBOUNDARYNODECONDITION('bc',$,$,$,$,$,$);",
      "#3=IFCAPPLIEDVALUE('v',$,$,$,$,$);",
    ], (v) => {
      v.setAttribute(2, 'LinearStiffnessX', '2000');
      v.setAttribute(3, 'AppliedValue', '1.5');
    }, how);

    expect(text).toContain("#2=IFCBOUNDARYNODECONDITION('bc',2000.,$,$,$,$,$);");
    expect(text).toContain("#3=IFCAPPLIEDVALUE('v',$,$,$,$,$);");
    expect(parseLineAttrs(text, 2, 'IFCBOUNDARYNODECONDITION')[1]).toBe(2000);
    const refused = warnings.filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain('entity #3: attribute AppliedValue not written - "1.5" needs a member type for IfcAppliedValueSelect');
  });

  it('handles STEP \\S\\ escapes in explicit STRING tokens and optional space before ( in typed SELECT tokens', async () => {
    const badLabel = String.raw`IFCLABEL('x\S\')`;
    const badDesc = String.raw`IFCDESCRIPTIVEMEASURE('\S\')`;
    const { text, warnings } = await exportDoc('IFC4', [
      "#2=IFCPROPERTYSINGLEVALUE('p1',$,IFCLABEL('keep'),$);",
      "#3=IFCPROPERTYSINGLEVALUE('p2',$,$,$);",
      "#4=IFCCURVESTYLE('s1',$,IFCLENGTHMEASURE(2.),$,$);",
      "#5=IFCCURVESTYLE('s2',$,$,$,$);",
      "#6=IFCCURVESTYLE('s3',$,$,$,$);",
      "#7=IFCCURVESTYLE('s4',$,$,$,$);",
    ], (v) => {
      v.setAttribute(2, 'NominalValue', badLabel);
      v.setAttribute(3, 'NominalValue', String.raw`IFCLABEL('Para \S\' 5')`);
      v.setAttribute(4, 'CurveWidth', badDesc);
      v.setAttribute(5, 'CurveWidth', String.raw`IFCDESCRIPTIVEMEASURE('5\S\'')`);
      v.setAttribute(6, 'CurveWidth', 'IFCLENGTHMEASURE (1.5)');
      v.setAttribute(7, 'CurveWidth', 'thick (2mm)');
    }, how);

    expect(text).toContain("#2=IFCPROPERTYSINGLEVALUE('p1',$,IFCLABEL('keep'),$);");
    expect(text).toContain(String.raw`#3=IFCPROPERTYSINGLEVALUE('p2',$,IFCLABEL('Para \S\' 5'),$);`);
    expect(text).toContain("#4=IFCCURVESTYLE('s1',$,IFCLENGTHMEASURE(2.),$,$);");
    expect(text).toContain(String.raw`#5=IFCCURVESTYLE('s2',$,IFCDESCRIPTIVEMEASURE('5\S\''),$,$);`);
    expect(text).toContain("#6=IFCCURVESTYLE('s3',$,IFCLENGTHMEASURE(1.5),$,$);");
    expect(text).toContain("#7=IFCCURVESTYLE('s4',$,IFCDESCRIPTIVEMEASURE('thick (2mm)'),$,$);");

    expect(parseLineAttrs(text, 3, 'IFCPROPERTYSINGLEVALUE')[2]).toEqual(['IFCLABEL', 'Para § 5']);
    expect(parseLineAttrs(text, 5, 'IFCCURVESTYLE')[2]).toEqual(['IFCDESCRIPTIVEMEASURE', '5§']);
    expect(parseLineAttrs(text, 6, 'IFCCURVESTYLE')[2]).toEqual(['IFCLENGTHMEASURE', 1.5]);
    expect(parseLineAttrs(text, 7, 'IFCCURVESTYLE')[2]).toEqual(['IFCDESCRIPTIVEMEASURE', 'thick (2mm)']);

    const refused = warnings.filter((w) => w.includes('not written'));
    expect(refused).toHaveLength(2);
    expect(refused.some((w) => w.endsWith(
      `entity #2: attribute NominalValue not written - ${JSON.stringify(badLabel)} is not a valid member of IfcValue`,
    ))).toBe(true);
    expect(refused.some((w) => w.endsWith(
      `entity #4: attribute CurveWidth not written - ${JSON.stringify(badDesc)} is not a valid member of IfcSizeSelect`,
    ))).toBe(true);
  });
});
