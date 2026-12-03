/* SPDX-License-Identifier: MPL-2.0 */
/** #12565, as Rust `schema_tessellation_tests.rs`: tessellated face sets reach IFC2X3 as faceted breps or surface models. */
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter, exportToStep } from './step-exporter.js';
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

const CONTEXT = `#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));`;
const CUBE_POINTS = '((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.))';
const CUBE_TRIANGLES = '((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8))';
const shape = (id: number, items: string, type = 'Tessellation') => `#${id}=IFCSHAPEREPRESENTATION(#2,'Body','${type}',(${items}));`;
const cube = (closed: string, normals = '$') => `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(${CUBE_POINTS});
#11=IFCTRIANGULATEDFACESET(#10,${normals},${closed},${CUBE_TRIANGLES},$);
${shape(12, '#11')}`;

describe('tessellated face sets in an IFC2X3 conversion (#12565)', () => {
  it('writes a closed triangulated set as a faceted brep with shared points and a Brep representation', async () => {
    const { step } = await convert(cube('.T.'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(#\d+\);$/);
    const shell = /^#11=IFCFACETEDBREP\(#(\d+)\);$/.exec(record(step, 11)!)![1];
    const faces = /^#\d+=IFCCLOSEDSHELL\(\((.*)\)\);$/.exec(record(step, Number(shell))!)![1].split(',');
    expect(faces).toHaveLength(12);
    // 8 points for 12 triangles, plus the context's own origin: one point per index would be 36.
    expect(ofType(step, 'IFCCARTESIANPOINT')).toHaveLength(9);
    expect(ofType(step, 'IFCFACE')).toHaveLength(12);
    expect(ofType(step, 'IFCPOLYLOOP')).toHaveLength(12);
    expect(ofType(step, 'IFCFACEOUTERBOUND')).toHaveLength(12);
    expect(ofType(step, 'IFCFACEBOUND')).toHaveLength(0);
    expect(step).not.toMatch(/IFCCARTESIANPOINTLIST3D|IFCTRIANGULATEDFACESET/);
    expect(record(step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));");
    expect(record(step, 10)).toBeUndefined();
  });

  it('reads CoordIndex as 1-based: the first loop names points 1, 3, 2 of the list', async () => {
    const { step } = await convert(cube('.T.'));
    const loop = lines(step).find((l) => l.includes('=IFCPOLYLOOP('))!;
    const coords = [...loop.matchAll(/#(\d+)/g)].slice(1).map((m) => /\(\((.*)\)\)/.exec(record(step, Number(m[1]))!)![1]);
    expect(coords).toEqual(['0.,0.,0.', '1.,1.,0.', '1.,0.,0.']);
  });

  it('writes an open set as a face based surface model with a SurfaceModel representation', async () => {
    const { step } = await convert(cube('.F.'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(#\d+\)\);$/);
    expect(ofType(step, 'IFCCONNECTEDFACESET')).toHaveLength(1);
    expect(ofType(step, 'IFCCLOSEDSHELL')).toHaveLength(0);
    expect(record(step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11));");
  });

  it('writes a set with Closed unset as a surface model and says so', async () => {
    const { step, warnings } = await convert(cube('$'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(/);
    expect(warnings.join('\n')).toContain('1 face set(s) leave Closed unset');
  });

  it('drops Normals and reports them', async () => {
    const { step, warnings } = await convert(cube('.T.', '(((0.,0.,1.)))'));
    expect(step).not.toContain('(0.,0.,1.)))');
    expect(warnings.join('\n')).toMatch(/1 face set Normals.* dropped/);
  });

  it('indexes CoordIndex through PnIndex', async () => {
    const data = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(5.,0.,0.),(5.,5.,0.),(9.,9.,9.)));
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),(3,1,2));
${shape(12, '#11')}`;
    const { step } = await convert(data);
    const loop = lines(step).find((l) => l.includes('=IFCPOLYLOOP('))!;
    const coords = [...loop.matchAll(/#(\d+)/g)].slice(1).map((m) => /\(\((.*)\)\)/.exec(record(step, Number(m[1]))!)![1]);
    // 1 -> PnIndex[0] = 3, 2 -> PnIndex[1] = 1, 3 -> PnIndex[2] = 2.
    expect(coords).toEqual(['5.,5.,0.', '0.,0.,0.', '5.,0.,0.']);
    expect(ofType(step, 'IFCCARTESIANPOINT')).toHaveLength(4); // 3 used + the context origin; the unused point is not written
  });

  it('shares points between two face sets over one list', async () => {
    const data = `${CUBE_POINTS_DATA()}
#13=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
${shape(12, '#11,#13')}`;
    const { step } = await convert(data);
    expect(ofType(step, 'IFCCARTESIANPOINT')).toHaveLength(9);
    expect(record(step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11,#13));");
    expect(step).toContain('#11=IFCFACEBASEDSURFACEMODEL(');
  });

  it('writes the closed set of a mixed representation as a surface model and says so', async () => {
    const data = `${CUBE_POINTS_DATA()}
#13=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
${shape(12, '#11,#13')}`;
    const { warnings } = await convert(data);
    expect(warnings.join('\n')).toContain('1 closed face set(s) share a representation with an open one');
  });

  it('writes a polygonal set with voids: inner coordinate indices become IfcFaceBound', async () => {
    const data = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4.,0.,0.),(4.,4.,0.),(0.,4.,0.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.),(1.,2.,0.)));
#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3,4),((5,6,7,8)));
#21=IFCINDEXEDPOLYGONALFACE((1,2,3,4));
#11=IFCPOLYGONALFACESET(#10,.F.,(#20,#21),$);
${shape(12, '#11')}`;
    const { step } = await convert(data);
    expect(ofType(step, 'IFCFACE')).toHaveLength(2);
    expect(ofType(step, 'IFCFACEOUTERBOUND')).toHaveLength(2);
    expect(ofType(step, 'IFCFACEBOUND')).toHaveLength(1);
    expect(ofType(step, 'IFCPOLYLOOP')).toHaveLength(3);
    expect(ofType(step, 'IFCCARTESIANPOINT')).toHaveLength(9);
    expect(step).not.toMatch(/IFCINDEXEDPOLYGONALFACE|IFCPOLYGONALFACESET|POINTLIST3D/);
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(/);
  });

  it('drops colour maps and reports them', async () => {
    const data = `${cube('.T.')}
#30=IFCCOLOURRGBLIST(((1.,0.,0.)));
#31=IFCINDEXEDCOLOURMAP(#11,$,#30,(1,1,1,1,1,1,1,1,1,1,1,1));`;
    const { step, warnings } = await convert(data);
    expect(step).not.toMatch(/IFCINDEXEDCOLOURMAP|IFCCOLOURRGBLIST/);
    expect(warnings.join('\n')).toMatch(/1 IfcIndexedColourMap dropped/);
  });

  it('refuses an index outside the point list', async () => {
    const data = cube('.T.').replace('(1,3,2)', '(1,3,99)');
    await expect(convert(data)).rejects.toThrow(/#11 \(IFCTRIANGULATEDFACESET\).*index 99 of 8/);
  });

  it('converts an IFC4X3 source, whose point list carries a TagList slot', async () => {
    const data = cube('.T.').replace(`POINTLIST3D(${CUBE_POINTS})`, `POINTLIST3D(${CUBE_POINTS},$)`);
    const { step } = await convert(data, 'IFC4X3');
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP/);
    expect(ofType(step, 'IFCFACE')).toHaveLength(12);
  });

  it('previews the conversion as lossy, not blocked, so the CLI does not stop before it runs', async () => {
    const report = analyzeConversionLoss(await parse(model('IFC4', cube('.T.', '(((0.,0.,1.)))'))), 'IFC4', 'IFC2X3');
    expect(report.hasBlocking).toBe(false);
    expect(report.entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET')).toMatchObject({ targetType: 'IFCFACETEDBREP', kind: 'lossy', droppedAttributes: ['Normals'] });
  });

  it('leaves the same file untouched when the schema does not change', async () => {
    const store = await parse(model('IFC4', cube('.T.')));
    expect(exportToStep(store, { schema: 'IFC4' })).toContain('#11=IFCTRIANGULATEDFACESET(');
  });
});

function CUBE_POINTS_DATA(): string {
  return `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(${CUBE_POINTS});
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,${CUBE_TRIANGLES},$);`;
}
