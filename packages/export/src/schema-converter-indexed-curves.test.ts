/* SPDX-License-Identifier: MPL-2.0 */
/** #12611, as Rust `schema_indexed_curves_tests.rs`: an indexed poly curve of straight segments reaches IFC2X3 as an IfcPolyline. */
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { analyzeConversionLoss } from './schema-conversion-loss-report.js';

const model = (schema: string, data: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
const lines = (step: string): string[] => step.split('\n').filter((l) => l.startsWith('#'));
const record = (step: string, id: number): string | undefined => lines(step).find((l) => l.startsWith(`#${id}=`));
const ofType = (step: string, type: string): string[] => lines(step).filter((l) => l.includes(`=${type}(`));
const convert = async (data: string, schema = 'IFC4') => {
  const result = new StepExporter(await parse(model(schema, data))).export({ schema: 'IFC2X3' });
  return { step: new TextDecoder().decode(result.content), warnings: result.stats.warnings };
};
/** The coordinates of the points a polyline names, in order. */
const through = (step: string, id: number): string[] =>
  [...record(step, id)!.matchAll(/#(\d+)/g)].slice(1).map((m) => /\(\((.*)\)\)/.exec(record(step, Number(m[1]))!)![1]);

const CONTEXT = `#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));`;
const curve = (list: string, segments: string) => `${CONTEXT}
#10=${list};
#11=IFCINDEXEDPOLYCURVE(#10,${segments},$);
#12=IFCSHAPEREPRESENTATION(#2,'Axis','Curve2D',(#11));`;
const SQUARE = 'IFCCARTESIANPOINTLIST2D(((0.,0.),(2.,0.),(2.,1.),(0.,1.)))';

describe('indexed poly curves in an IFC2X3 conversion (#12611)', () => {
  it('writes a curve with no Segments as a polyline through the whole list', async () => {
    const { step, warnings } = await convert(curve(SQUARE, '$'));
    expect(record(step, 11)).toMatch(/^#11=IFCPOLYLINE\(\(#\d+,#\d+,#\d+,#\d+\)\);$/);
    expect(through(step, 11)).toEqual(['0.,0.', '2.,0.', '2.,1.', '0.,1.']);
    expect(step).not.toMatch(/IFCINDEXEDPOLYCURVE|IFCCARTESIANPOINTLIST2D/);
    expect(record(step, 10)).toBeUndefined();
    expect(record(step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Axis','Curve2D',(#11));");
    expect(warnings.join('\n')).toContain('1 IfcIndexedPolyCurve(s) were written as IfcPolyline');
  });

  it('follows an IfcLineIndex run, 1-based, and a closed run names its first point again', async () => {
    const { step } = await convert(curve(SQUARE, '(IFCLINEINDEX((1,2,3,4,1)))'));
    expect(through(step, 11)).toEqual(['0.,0.', '2.,0.', '2.,1.', '0.,1.', '0.,0.']);
    const ids = [...record(step, 11)!.matchAll(/#(\d+)/g)].slice(1).map((m) => m[1]);
    expect(ids[4]).toBe(ids[0]); // the same point, not a copy
    expect(ofType(step, 'IFCCARTESIANPOINT')).toHaveLength(5); // 4 used + the context origin
  });

  it('reads a signed index as the same index', async () => {
    const { step } = await convert(curve(SQUARE, '(IFCLINEINDEX((+1,+2,3)))'));
    expect(through(step, 11)).toEqual(['0.,0.', '2.,0.', '2.,1.']);
  });

  it('reads past a comment in a coordinate', async () => {
    const { step } = await convert(curve('IFCCARTESIANPOINTLIST2D(((0.,0.),(/* s */2.,0.)))', '$'));
    expect(through(step, 11)).toEqual(['0.,0.', '/* s */2.,0.']);
  });

  it('reads past comments around a segment and between its indices', async () => {
    const { step } = await convert(curve(SQUARE, '(IFCLINEINDEX/* run */((1,/* join */2,3)))'));
    expect(through(step, 11)).toEqual(['0.,0.', '2.,0.', '2.,1.']);
  });

  it('joins consecutive runs at their shared point and skips unused points', async () => {
    const { step } = await convert(curve(SQUARE, '(IFCLINEINDEX((3,4)),IFCLINEINDEX((4,1)))'));
    expect(through(step, 11)).toEqual(['2.,1.', '0.,1.', '0.,0.']);
    expect(ofType(step, 'IFCCARTESIANPOINT')).toHaveLength(4); // 3 used + the context origin
  });

  it('keeps three dimensions for a 3D list', async () => {
    const { step } = await convert(curve('IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,2.,3.)))', '(IFCLINEINDEX((1,2)))'));
    expect(through(step, 11)).toEqual(['0.,0.,0.', '1.,2.,3.']);
    expect(step).not.toContain('IFCCARTESIANPOINTLIST3D');
  });

  it('shares points between two curves over one list', async () => {
    const data = `${curve(SQUARE, '(IFCLINEINDEX((1,2)))')}\n#13=IFCINDEXEDPOLYCURVE(#10,(IFCLINEINDEX((2,3))),$);`;
    const { step } = await convert(data);
    expect(through(step, 11)).toEqual(['0.,0.', '2.,0.']);
    expect(through(step, 13)).toEqual(['2.,0.', '2.,1.']);
    expect(ofType(step, 'IFCCARTESIANPOINT')).toHaveLength(4); // points 1, 2, 3 + the context origin
  });

  it('keeps, and so refuses, a point list a curve it cannot convert still names', async () => {
    const data = `${curve(SQUARE, '$')}\n#13=IFCINDEXEDPOLYCURVE(#10,(IFCLINEINDEX((1,2)),IFCLINEINDEX((3,4))),$);`;
    await expect(convert(data)).rejects.toThrow(/Cannot convert #10=IFCCARTESIANPOINTLIST2D\(.*no representation in IFC2X3/);
  });

  it('refuses a curve with an arc segment, naming the segment', async () => {
    await expect(convert(curve(SQUARE, '(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)))'))).rejects.toThrow(/#11 \(IfcIndexedPolyCurve\).*IfcArcIndex/);
  });

  it('names the first arc curve when two share a point list', async () => {
    const data = `${curve(SQUARE, '(IFCARCINDEX((1,2,3)))')}\n#13=IFCINDEXEDPOLYCURVE(#10,(IFCARCINDEX((2,3,4))),$);`;
    await expect(convert(data)).rejects.toThrow(/#11 \(IfcIndexedPolyCurve\)/);
  });

  it('leaves a curve with an index outside its list to the generic refusal, as the Rust twin does', async () => {
    await expect(convert(curve(SQUARE, '(IFCLINEINDEX((1,9)))'))).rejects.toThrow(/Cannot convert #10=IFCCARTESIANPOINTLIST2D\(.*no representation in IFC2X3/);
  });

  it('leaves a curve whose runs do not join to the generic refusal', async () => {
    await expect(convert(curve(SQUARE, '(IFCLINEINDEX((1,2)),IFCLINEINDEX((3,4)))'))).rejects.toThrow(/Cannot convert #10=IFCCARTESIANPOINTLIST2D\(.*no representation in IFC2X3/);
  });

  it('reports a SelfIntersect flag and a TagList it drops, as the Rust twin does', async () => {
    const data = curve("IFCCARTESIANPOINTLIST2D(((0.,0.),(2.,0.)),('a','b'))", '$').replace('IFCINDEXEDPOLYCURVE(#10,$,$)', 'IFCINDEXEDPOLYCURVE(#10,$,.F.)');
    const { step, warnings } = await convert(data, 'IFC4X3');
    expect(through(step, 11)).toEqual(['0.,0.', '2.,0.']);
    expect(warnings.join('\n')).toContain('1 SelfIntersect flag(s) and 1 point-list TagList(s) were dropped');
  });

  it('the loss preview agrees: a line-only curve does not block, an arc does, and a SelfIntersect flag is reported lost', async () => {
    const preview = async (data: string) => analyzeConversionLoss(await parse(model('IFC4', data)), 'IFC4', 'IFC2X3');
    const lineOnly = await preview(curve(SQUARE, '(IFCLINEINDEX((1,2,3)))'));
    expect(lineOnly.hasBlocking).toBe(false);
    expect(lineOnly.entries.map((e) => e.sourceType)).not.toContain('IFCINDEXEDPOLYCURVE');
    expect(lineOnly.hasLoss).toBe(false);
    expect(lineOnly.converted).toMatchObject([{ sourceType: 'IFCINDEXEDPOLYCURVE', targetType: 'IFCPOLYLINE', count: 1, expressIds: [11] }]);
    expect(lineOnly.describe()).toContain('1 × IFCINDEXEDPOLYCURVE (#11) will be written as IFCPOLYLINE, nothing lost.');
    const flagged = await preview(curve(SQUARE, '$').replace('IFCINDEXEDPOLYCURVE(#10,$,$)', 'IFCINDEXEDPOLYCURVE(#10,$,.F.)'));
    expect(flagged.hasBlocking).toBe(false);
    expect(flagged.entries.find((e) => e.sourceType === 'IFCINDEXEDPOLYCURVE')).toMatchObject({ kind: 'lossy', targetType: 'IFCPOLYLINE', droppedAttributes: ['SelfIntersect'], expressIds: [11] });
    expect(flagged.converted).toEqual([]); // listed once, as lossy
    const arc = await preview(curve(SQUARE, '(IFCARCINDEX((1,2,3)))'));
    expect(arc.hasBlocking).toBe(true);
    expect(arc.entries.find((e) => e.sourceType === 'IFCINDEXEDPOLYCURVE')).toMatchObject({ kind: 'blocked', expressIds: [11] });
    expect(arc.converted).toEqual([]);
    // A merge runs no source pre-pass, so its preview keeps the curve blocked.
    const merge = analyzeConversionLoss(await parse(model('IFC4', curve(SQUARE, '$'))), 'IFC4', 'IFC2X3', { sourcePrePasses: false });
    expect(merge.hasBlocking).toBe(true);
  });

  it('does nothing for an IFC4 to IFC4X3 conversion', async () => {
    const result = new StepExporter(await parse(model('IFC4', curve(SQUARE, '$')))).export({ schema: 'IFC4X3' });
    expect(new TextDecoder().decode(result.content)).toContain('IFCINDEXEDPOLYCURVE(#10,$,$)');
  });
});
