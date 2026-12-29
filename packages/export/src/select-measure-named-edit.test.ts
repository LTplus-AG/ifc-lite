/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A number set by name in a SELECT of measures is either qualified with its
 * unambiguous member type or refused with a warning, keeping the old value
 * (#14985). The Rust twin is `rust/export/tests/issue_14985_select_measures.rs`.
 */

import { stepString } from '@ifc-lite/data';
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

describe.each(['alone', 'in a merge'] as const)('positional and initial measures, exported %s (#14996)', (how) => {
  const geometry = [
    "#2=IFCRECTANGLEPROFILEDEF(.AREA.,'P',$,1.,2.);",
    '#3=IFCPOLYLINE((#6,#7));',
    '#4=IFCDIRECTION((1.,0.,0.));',
    '#6=IFCCARTESIANPOINT((0.,0.,0.));',
    '#7=IFCCARTESIANPOINT((0.,0.,5.));',
    '#8=IFCAXIS2PLACEMENT3D(#6,$,$);',
  ];
  const solid = 'IFCFIXEDREFERENCESWEPTAREASOLID';

  it.each([true, false])('refuses boolean %s as a descriptive curve width (#14996)', async (value) => {
    let added = 0;
    const { text, warnings } = await exportDoc('IFC4', [
      "#2=IFCCURVESTYLE('s',$,IFCPOSITIVELENGTHMEASURE(0.5),$,$);",
    ], v => {
      added = v.createEntity('IfcCurveStyle', ['new', null, null, null, null]).expressId;
      for (const id of [2, added]) v.setPositionalAttribute(id, 2, value);
    }, how);
    expect(parseLineAttrs(text, 2, 'IFCCURVESTYLE')[2]).toEqual(['IFCPOSITIVELENGTHMEASURE', 0.5]);
    expect(parseLineAttrs(text, added, 'IFCCURVESTYLE')[2]).toBeNull();
    for (const id of [2, added]) {
      expect(warnings.filter(w => w.includes(`entity #${id}: attribute CurveWidth not written`))).toHaveLength(1);
    }
  });

  it.each([false, true])('recovers a measure after undo, with undone retype %s (#14996)', async (retype) => {
    let added = 0;
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);',
    ], v => {
      const original = 'IfcFixedReferenceSweptAreaSolid';
      added = v.createEntity(original, [
        '#2', null, '#3', { typed: { type: 'IfcParameterValue', value: 0.25 } }, null, '#4',
      ]).expressId;
      for (const id of [5, added]) {
        const wrong = { typed: { type: 'IfcLabel', value: 'wrong' } };
        v.setPositionalAttribute(id, 3, { typed: { type: 'IfcLengthMeasure', value: 4 } });
        v.setPositionalAttribute(id, 3, wrong);
        const edit = v.setPositionalAttribute(id, 3, { typed: { type: 'IfcLengthMeasure', value: 5 } });
        v.replayRecord(edit, 'undo', () => v.setPositionalAttribute(id, 3, wrong, true));
        if (retype) {
          const change = v.setEntityType(id, 'IfcSurfaceCurveSweptAreaSolid', null, original);
          v.replayRecord(change, 'undo', () => v.removeTypeMutation(id));
        }
      }
    }, how);
    for (const id of [5, added]) {
      expect(parseLineAttrs(text, id, solid)[3]).toEqual(['IFCLENGTHMEASURE', 4]);
      expect(warnings.filter(w => w.includes(`entity #${id}: attribute StartParam not written`))).toHaveLength(1);
    }
  });

  it('restores the prior measure when a refused list contains a cloned marker (#14996)', async () => {
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);',
    ], v => {
      v.setPositionalAttribute(5, 3, { typed: { type: 'IfcLengthMeasure', value: 4 } });
      v.setPositionalAttribute(5, 3, [{ typed: { type: 'IfcLengthMeasure', value: 2 } }]);
    }, how);
    expect(parseLineAttrs(text, 5, solid)[3]).toEqual(['IFCLENGTHMEASURE', 4]);
    expect(warnings.filter(w => w.includes('entity #5: attribute StartParam not written'))).toHaveLength(1);
  });

  it('stops at a journal gap between distinct non-plain list members (#14996)', async () => {
    class RealMarker extends Date {
      get real() { return this.getTime(); }
    }
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);',
    ], v => {
      v.setPositionalAttribute(5, 3, { typed: { type: 'IfcLengthMeasure', value: 4 } });
      v.setPositionalAttribute(5, 3, [new RealMarker(2)]);
      v.setPositionalAttribute(5, 3, [new RealMarker(9)], true);
    }, how);
    expect(parseLineAttrs(text, 5, solid)[3]).toEqual(['IFCPARAMETERVALUE', 0.25]);
    expect(warnings.filter(w => w.includes('entity #5: attribute StartParam not written'))).toHaveLength(1);
  });

  it('keeps the last writable scalar and an explicit clear across refused edits (#14996)', async () => {
    let added = 0;
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#4);',
    ], v => {
      added = v.createEntity('IfcFixedReferenceSweptAreaSolid', [
        '#2', null, '#3', null, { typed: { type: 'IfcLengthMeasure', value: 3 } }, '#4',
      ]).expressId;
      for (const id of [5, added]) {
        v.setPositionalAttribute(id, 3, { typed: { type: 'IfcLengthMeasure', value: 4 } });
        v.setPositionalAttribute(id, 3, { typed: { type: 'IfcLabel', value: 'wrong' } });
        v.setPositionalAttribute(id, 3, 2);
        v.setPositionalAttribute(id, 4, null);
        v.setPositionalAttribute(id, 4, [1, 2]);
      }
    }, how);
    for (const id of [5, added]) {
      expect(parseLineAttrs(text, id, solid).slice(3, 5)).toEqual([['IFCLENGTHMEASURE', 4], null]);
      for (const name of ['StartParam', 'EndParam']) {
        expect(warnings.filter(w => w.includes(`entity #${id}: attribute ${name} not written`))).toHaveLength(1);
      }
    }
  });

  it('refuses non-members on source, initial and edited scalar slots (#14996)', async () => {
    const invalid = ['.T.', '.F.', '.U.', true, [1, 2], { typed: { type: 'IfcLabel', value: 'wrong' } }];
    const added: number[] = [];
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      ...invalid.map((_, i) =>
        `#${10 + i}=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);`),
    ], v => {
      for (const [i, bad] of invalid.entries()) {
        v.setPositionalAttribute(10 + i, 2, bad);
        const id = v.createEntity('IfcCurveSegment', [
          '.CONTINUOUS.', '#8', bad, { typed: { type: 'IfcParameterValue', value: 2 } }, '#3',
        ]).expressId;
        v.setPositionalAttribute(id, 3, bad);
        added.push(id);
      }
    }, how);
    for (const [i, id] of added.entries()) {
      expect(parseLineAttrs(text, 10 + i, 'IFCCURVESEGMENT')[2]).toEqual(['IFCLENGTHMEASURE', 1]);
      expect(parseLineAttrs(text, id, 'IFCCURVESEGMENT').slice(2, 4)).toEqual([null, ['IFCPARAMETERVALUE', 2]]);
    }
    expect(warnings.filter(w => w.includes('not written') && w.includes('IfcCurveMeasureSelect')))
      .toHaveLength(3 * invalid.length);
  });

  it('qualifies dotted booleans and preserves LOGICAL unknown only where permitted (#14996)', async () => {
    const { text, warnings } = await exportDoc('IFC4', [
      "#5=IFCBOUNDARYNODECONDITION('bc',$,$,IFCBOOLEAN(.T.),$,$,$);",
      "#6=IFCPROPERTYSINGLEVALUE('test',$,$,$);",
    ], v => {
      v.setPositionalAttribute(5, 1, '.T.');
      v.setPositionalAttribute(5, 2, '.F.');
      v.setPositionalAttribute(5, 3, '.U.');
      v.setPositionalAttribute(6, 2, '.U.');
    }, how);
    expect(text).toContain("IFCBOUNDARYNODECONDITION('bc',IFCBOOLEAN(.T.),IFCBOOLEAN(.F.),IFCBOOLEAN(.T.),");
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('test',$,IFCLOGICAL(.U.),$)");
    expect(warnings.filter(w => w.includes('not written'))).toEqual([
      expect.stringContaining('TranslationalStiffnessZ'),
    ]);
  });

  it('retains previous members and omits only refused initial slots', async () => {
    let segment = 0;
    let created = 0;
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#4);',
      '#9=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);',
    ], (v) => {
      v.setPositionalAttribute(5, 3, 2);
      v.setPositionalAttribute(5, 4, '1.5');
      v.setPositionalAttribute(9, 2, 0.75);
      segment = v.createEntity('IfcCurveSegment', ['.CONTINUOUS.', '#8', '4', 2.5, '#3']).expressId;
      created = v.createEntity('IfcFixedReferenceSweptAreaSolid', [
        '#2', null, '#3', 1.5, { typed: { type: 'IfcLengthMeasure', value: 4 } }, '#4',
      ]).expressId;
      v.setPositionalAttribute(created, 4, 5);
    }, how);
    expect(parseLineAttrs(text, 5, solid).slice(3, 5)).toEqual([['IFCPARAMETERVALUE', 0.25], ['IFCLENGTHMEASURE', 3]]);
    expect(parseLineAttrs(text, 9, 'IFCCURVESEGMENT')[2]).toEqual(['IFCLENGTHMEASURE', 1]);
    expect(parseLineAttrs(text, segment, 'IFCCURVESEGMENT').slice(2, 4)).toEqual([null, null]);
    expect(parseLineAttrs(text, created, solid).slice(3, 5)).toEqual([null, ['IFCLENGTHMEASURE', 4]]);
    const refused = warnings.filter(w => w.includes('not written'));
    expect(refused).toHaveLength(7);
    for (const [id, attr, value] of [
      [5, 'StartParam', 2], [5, 'EndParam', 1.5], [9, 'SegmentStart', 0.75],
      [segment, 'SegmentStart', 4], [segment, 'SegmentLength', 2.5],
      [created, 'StartParam', 1.5], [created, 'EndParam', 5],
    ] as const) {
      const suffix = `entity #${id}: attribute ${attr} not written - "${value}" needs a member type for IfcCurveMeasureSelect`;
      expect(refused.some(w => w.endsWith(suffix)), suffix).toBe(true);
    }
  });

  it('rejects references in value-only SELECTs and keeps entity-bearing references (#14996)', async () => {
    let created = 0;
    let rendering = 0;
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#10=IFCCOLOURRGB($,1.,0.,0.);',
      '#11=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);',
      '#12=IFCSURFACESTYLERENDERING(#10,$,$,$,$,$,$,$,.NOTDEFINED.);',
    ], v => {
      v.setPositionalAttribute(11, 3, '#4');
      created = v.createEntity('IfcFixedReferenceSweptAreaSolid', ['#2', null, '#3', '#4', null, '#4']).expressId;
      v.setPositionalAttribute(12, 2, '#10');
      rendering = v.createEntity('IfcSurfaceStyleRendering', [
        '#10', null, '#10', null, null, null, null, null, '.NOTDEFINED.',
      ]).expressId;
    }, how);
    expect(parseLineAttrs(text, 11, solid)[3]).toEqual(['IFCPARAMETERVALUE', 0.25]);
    expect(parseLineAttrs(text, created, solid)[3]).toBeNull();
    for (const id of [12, rendering]) {
      expect(text).toContain(`#${id}=IFCSURFACESTYLERENDERING(#10,$,#10,`);
    }
    const refused = warnings.filter(w => w.includes('not written'));
    expect(refused).toHaveLength(2);
    for (const id of [11, created]) {
      const suffix = `entity #${id}: attribute StartParam not written - "#4" is not a valid member of IfcCurveMeasureSelect`;
      expect(refused.some(w => w.endsWith(suffix)), suffix).toBe(true);
    }
  });

  it('refuses high in a measure-only SELECT but accepts thick as descriptive text', async () => {
    let created = 0;
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),$,#4);',
      '#9=IFCCURVESTYLE($,$,$,$,$);',
    ], (v) => {
      v.setPositionalAttribute(5, 3, 'high');
      v.setPositionalAttribute(9, 2, 'thick');
      created = v.createEntity('IfcCurveSegment', [
        '.CONTINUOUS.', '#8', 'high', { typed: { type: 'IfcLengthMeasure', value: 2 } }, '#3',
      ]).expressId;
    }, how);
    expect(parseLineAttrs(text, 5, solid)[3]).toEqual(['IFCPARAMETERVALUE', 0.25]);
    expect(parseLineAttrs(text, 9, 'IFCCURVESTYLE')[2]).toEqual(['IFCDESCRIPTIVEMEASURE', 'thick']);
    // Required SegmentStart has no previous value. Its omission must be diagnosed by name.
    expect(parseLineAttrs(text, created, 'IFCCURVESEGMENT').slice(2, 4)).toEqual([null, ['IFCLENGTHMEASURE', 2]]);
    const refused = warnings.filter(w => w.includes('not written'));
    expect(refused).toHaveLength(2);
    for (const [id, attr] of [[5, 'StartParam'], [created, 'SegmentStart']] as const) {
      const suffix = `entity #${id}: attribute ${attr} not written - "high" is not a valid member of IfcCurveMeasureSelect`;
      expect(refused.some(w => w.endsWith(suffix)), suffix).toBe(true);
    }
  });

  it('refuses blank text in a required measure and still clears an optional one', async () => {
    let created = 0;
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#4);',
      '#9=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCPARAMETERVALUE(2.),IFCLENGTHMEASURE(4.),#3);',
    ], (v) => {
      v.setPositionalAttribute(9, 2, '   ');
      v.setPositionalAttribute(9, 3, '');
      v.setPositionalAttribute(5, 4, '   ');
      created = v.createEntity('IfcCurveSegment', [
        '.CONTINUOUS.', '#8', '\t ', { typed: { type: 'IfcLengthMeasure', value: 2 } }, '#3',
      ]).expressId;
      v.setPositionalAttribute(created, 3, '  ');
    }, how);
    expect(parseLineAttrs(text, 9, 'IFCCURVESEGMENT').slice(2, 4)).toEqual([
      ['IFCPARAMETERVALUE', 2], ['IFCLENGTHMEASURE', 4],
    ]);
    // A new record has no earlier value, so its refused SegmentStart is unset and reported.
    expect(parseLineAttrs(text, created, 'IFCCURVESEGMENT').slice(2, 4)).toEqual([null, ['IFCLENGTHMEASURE', 2]]);
    expect(parseLineAttrs(text, 5, solid).slice(3, 5)).toEqual([['IFCPARAMETERVALUE', 0.25], null]);
    const refused = warnings.filter(w => w.includes('not written'));
    expect(refused).toHaveLength(4);
    for (const [id, attr, value] of [
      [9, 'SegmentStart', '   '], [9, 'SegmentLength', ''],
      [created, 'SegmentStart', '\t '], [created, 'SegmentLength', '  '],
    ] as const) {
      const suffix = `entity #${id}: attribute ${attr} not written - ${JSON.stringify(value)} is not a valid member of IfcCurveMeasureSelect`;
      expect(refused.some(w => w.endsWith(suffix)), suffix).toBe(true);
    }
  });

  it('refuses blank text set by name in a required measure, and still clears an optional one or on an explicit $', async () => {
    let created = 0;
    const segment = 'IFCCURVESEGMENT';
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#4);',
      '#9=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);',
      '#10=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCLENGTHMEASURE(1.),IFCPARAMETERVALUE(2.),#3);',
    ], (v) => {
      v.setAttribute(5, 'StartParam', '  ');
      v.setAttribute(5, 'EndParam', '');
      created = v.createEntity('IfcCurveSegment', [
        '.CONTINUOUS.', '#8', { typed: { type: 'IfcLengthMeasure', value: 1 } }, { typed: { type: 'IfcParameterValue', value: 2 } }, '#3',
      ]).expressId;
      for (const id of [9, created]) {
        v.setAttribute(id, 'SegmentStart', '  ');
        v.setAttribute(id, 'SegmentLength', '');
      }
      v.setAttribute(10, 'SegmentLength', '$');
    }, how);
    expect(parseLineAttrs(text, 5, solid).slice(3, 5)).toEqual([null, null]);
    for (const id of [9, created]) {
      expect(parseLineAttrs(text, id, segment).slice(2, 4)).toEqual([['IFCLENGTHMEASURE', 1], ['IFCPARAMETERVALUE', 2]]);
    }
    expect(parseLineAttrs(text, 10, segment).slice(2, 4)).toEqual([['IFCLENGTHMEASURE', 1], null]);
    const refused = warnings.filter(w => w.includes('not written'));
    expect(refused).toHaveLength(4);
    for (const id of [9, created]) {
      for (const [attr, value] of [['SegmentStart', '  '], ['SegmentLength', '']] as const) {
        const suffix = `entity #${id}: attribute ${attr} not written - ${JSON.stringify(value)} is not a valid member of IfcCurveMeasureSelect`;
        expect(refused.some(w => w.endsWith(suffix)), suffix).toBe(true);
      }
    }
  });

  it('keeps explicit REAL markers in IfcValue while rejecting bare numbers (#14996)', async () => {
    let created = 0;
    const { text, warnings } = await exportDoc('IFC4', [
      "#2=IFCPROPERTYSINGLEVALUE('Edited',$,IFCLENGTHMEASURE(12.5),$);",
      "#3=IFCPROPERTYSINGLEVALUE('Bare',$,IFCLENGTHMEASURE(7.),$);",
    ], v => {
      v.setPositionalAttribute(2, 2, { real: 3 });
      v.setPositionalAttribute(3, 2, 3);
      created = v.createEntity('IfcPropertySingleValue', ['Created', null, { real: 3 }, null]).expressId;
    }, how);
    expect(text).toContain("#2=IFCPROPERTYSINGLEVALUE('Edited',$,3.,$);");
    expect(text).toContain("#3=IFCPROPERTYSINGLEVALUE('Bare',$,IFCLENGTHMEASURE(7.),$);");
    expect(text).toContain(`#${created}=IFCPROPERTYSINGLEVALUE('Created',$,3.,$);`);
    expect(warnings.filter(w => w.includes('not written'))).toEqual([
      expect.stringContaining('entity #3: attribute NominalValue not written - "3" needs a member type for IfcValue'),
    ]);
  });

  it('checks real and literal markers without interpreting quoted text as STEP syntax', async () => {
    let created = 0;
    const { text, warnings } = await exportDoc('IFC4X3', [
      ...geometry,
      '#5=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCPARAMETERVALUE(0.25),IFCLENGTHMEASURE(3.),#3);',
      '#9=IFCCURVESTYLE($,$,$,$,$);',
      '#10=IFCCOLOURRGB($,1.,0.,0.);',
      '#11=IFCSURFACESTYLERENDERING(#10,$,$,$,$,$,$,$,.NOTDEFINED.);',
    ], (v) => {
      v.setPositionalAttribute(5, 2, { real: 2 });
      v.setPositionalAttribute(5, 3, stepString('high'));
      v.setPositionalAttribute(9, 2, stepString('#10'));
      v.setPositionalAttribute(11, 2, { real: 0.5 });
      created = v.createEntity('IfcCurveSegment', [
        '.CONTINUOUS.', '#8', stepString('high'), { real: 2 }, '#3',
      ]).expressId;
    }, how);
    expect(parseLineAttrs(text, 5, 'IFCCURVESEGMENT').slice(2, 4)).toEqual([
      ['IFCPARAMETERVALUE', 0.25], ['IFCLENGTHMEASURE', 3],
    ]);
    expect(parseLineAttrs(text, created, 'IFCCURVESEGMENT').slice(2, 4)).toEqual([null, null]);
    expect(parseLineAttrs(text, 9, 'IFCCURVESTYLE')[2]).toEqual(['IFCDESCRIPTIVEMEASURE', '#10']);
    expect(parseLineAttrs(text, 11, 'IFCSURFACESTYLERENDERING')[2]).toEqual(['IFCNORMALISEDRATIOMEASURE', 0.5]);
    const refused = warnings.filter(w => w.includes('not written'));
    expect(refused).toHaveLength(4);
    const real = '"2" needs a member type for IfcCurveMeasureSelect';
    const literal = '"high" is not a valid member of IfcCurveMeasureSelect';
    for (const [id, attr, reason] of [
      [5, 'SegmentStart', real], [5, 'SegmentLength', literal],
      [created, 'SegmentStart', literal], [created, 'SegmentLength', real],
    ] as const) {
      const suffix = `entity #${id}: attribute ${attr} not written - ${reason}`;
      expect(refused.some(w => w.endsWith(suffix)), suffix).toBe(true);
    }
  });

  it('preserves IFC4 REAL, text, references and uniquely inferred members', async () => {
    const { text, warnings } = await exportDoc('IFC4', [
      ...geometry,
      '#5=IFCFIXEDREFERENCESWEPTAREASOLID(#2,$,#3,$,$,#4);',
      '#9=IFCCURVESTYLE($,$,$,$,$);',
      '#10=IFCCOLOURRGB($,1.,0.,0.);',
      '#11=IFCSURFACESTYLERENDERING(#10,$,$,$,$,$,$,$,.NOTDEFINED.);',
    ], (v) => {
      v.setPositionalAttribute(5, 3, 2);
      v.setPositionalAttribute(5, 4, { real: 4 });
      v.setPositionalAttribute(9, 2, 'thick');
      v.setPositionalAttribute(11, 2, 0.5);
      v.setPositionalAttribute(11, 6, '#10');
    }, how);
    expect(parseLineAttrs(text, 5, solid)[3]).toBe(2);
    expect(text).toContain('#3,2.,4.,#4);');
    expect(parseLineAttrs(text, 9, 'IFCCURVESTYLE')[2]).toEqual(['IFCDESCRIPTIVEMEASURE', 'thick']);
    expect(text).toContain('IFCNORMALISEDRATIOMEASURE(0.5),$,$,$,#10,$,.NOTDEFINED.');
    expect(warnings.filter(w => w.includes('not written'))).toEqual([]);
  });
});

// #14996: equal numeric payloads do not make different SELECT members equivalent.
it.each(['alone', 'in a merge'] as const)('changes the member, keeping the same numeric value, %s', async how => {
  let added = 0;
  const { text, warnings } = await exportDoc('IFC4X3', [
    '#3=IFCPOLYLINE((#6,#7));',
    '#5=IFCCURVESEGMENT(.CONTINUOUS.,#8,IFCPARAMETERVALUE(2.),IFCLENGTHMEASURE(4.),#3);',
    '#6=IFCCARTESIANPOINT((0.,0.,0.));',
    '#7=IFCCARTESIANPOINT((0.,0.,5.));',
    '#8=IFCAXIS2PLACEMENT3D(#6,$,$);',
  ], view => {
    view.setPositionalAttribute(5, 2, { typed: { type: 'IfcLengthMeasure', value: 2 } });
    view.setPositionalAttribute(5, 3, stepString('4'));
    added = view.createEntity('IfcCurveSegment', [
      '.CONTINUOUS.', '#8', { typed: { type: 'IfcLengthMeasure', value: 2 } },
      { typed: { type: 'IfcParameterValue', value: 4 } }, '#3',
    ]).expressId;
    view.setPositionalAttribute(added, 2, { typed: { type: 'IfcParameterValue', value: 2 } });
  }, how);
  expect(parseLineAttrs(text, 5, 'IFCCURVESEGMENT').slice(2, 4)).toEqual([
    ['IFCLENGTHMEASURE', 2], ['IFCLENGTHMEASURE', 4],
  ]);
  expect(parseLineAttrs(text, added, 'IFCCURVESEGMENT').slice(2, 4)).toEqual([
    ['IFCPARAMETERVALUE', 2], ['IFCPARAMETERVALUE', 4],
  ]);
  const refused = warnings.filter(w => w.includes('not written'));
  expect(refused).toHaveLength(1);
  expect(refused[0].endsWith('entity #5: attribute SegmentLength not written - "4" is not a valid member of IfcCurveMeasureSelect')).toBe(true);
});
