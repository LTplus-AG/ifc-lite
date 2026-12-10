/* SPDX-License-Identifier: MPL-2.0 */
/** #12565, as Rust `schema_tessellation_tests.rs`: tessellated face sets reach IFC2X3 as faceted breps or surface models. */
import { describe, expect, it, vi } from 'vitest';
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

/** One face set of one face with an inner loop `inner`. */
const voided = (inner: string, closed: string) => `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(9.,0.,0.),(9.,9.,0.),(0.,9.,0.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.)));
#11=IFCPOLYGONALFACESET(#10,${closed},(#20),$);
#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3,4),(${inner}));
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

  it('reads a comment inside CoordIndex as a space', async () => {
    const commented = cube('.T.').replace('((1,3,2),', '((1/* corner */,3,2),');
    expect(record((await convert(commented)).step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
    // A comment between two digits parts them: that is no index, the set is not converted, and
    // its point list, which a converted set would have consumed, refuses first.
    const split = cube('.T.').replace('((1,3,2),', '((1/* c */2,3,2),');
    await expect(convert(split)).rejects.toThrow(/#10=IFCCARTESIANPOINTLIST3D/);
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

  it('retypes a SurfaceOrSolidModel representation, which IFC2X3 lacks, like a Tessellation one', async () => {
    const solid = (closed: string) => cube(closed).replace("'Tessellation'", "'SurfaceOrSolidModel'");
    expect(record((await convert(solid('.T.'))).step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));");
    expect(record((await convert(solid('.F.'))).step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11));");
  });

  it('writes a set with Closed unset as a surface model and says so', async () => {
    const { step, warnings } = await convert(cube('$'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(/);
    expect(warnings.join('\n')).toContain('1 face set(s) leave Closed unset');
  });

  it('drops Normals and reports them', async () => {
    const { step, warnings } = await convert(cube('.T.', '((0.,0.,1.))'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(#\d+\);$/);
    expect(step).not.toContain('IFCTRIANGULATEDFACESET');
    expect(warnings.join('\n')).toMatch(/1 face set Normals.* dropped/);
    const control = await convert(cube('.T.', '$'));
    expect(control.warnings.join('\n')).not.toContain('Normals');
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

  it('shares points and preserves the closed B-rep in a mixed SurfaceModel', async () => {
    const data = `${CUBE_POINTS_DATA()}
#13=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
${shape(12, '#11,#13')}`;
    const { step, warnings } = await convert(data);
    expect(ofType(step, 'IFCCARTESIANPOINT')).toHaveLength(9);
    expect(record(step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11,#13));");
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
    expect(record(step, 13)).toMatch(/^#13=IFCFACEBASEDSURFACEMODEL\(/);
    expect(warnings.join('\n')).not.toContain('share a representation');
    const entries = analyzeConversionLoss(await parse(model('IFC4', data)), 'IFC4', 'IFC2X3').entries;
    expect(entries.filter((entry) => entry.sourceType === 'IFCTRIANGULATEDFACESET')).toEqual([]);
  });

  it('uses SolidModel for a B-rep sharing a representation with an existing extrusion', async () => {
    const data = `${cube('.T.').replace(shape(12, '#11'), shape(12, '#11,#22', 'SurfaceOrSolidModel'))}
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,3.);
#21=IFCDIRECTION((0.,0.,1.));
#22=IFCEXTRUDEDAREASOLID(#20,#3,#21,4.);`;
    const { step } = await convert(data);
    expect(record(step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','SolidModel',(#11,#22));");
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
    expect(record(step, 22)).toMatch(/^#22=IFCEXTRUDEDAREASOLID\(/);

    const incompatible = data.replace(',.T.,', ',.F.,');
    await expect(convert(incompatible)).rejects.toThrow(/no IFC2X3 representation type accepts all converted items/);
    const entries = analyzeConversionLoss(await parse(model('IFC4', incompatible)), 'IFC4', 'IFC2X3').entries;
    expect(entries).toContainEqual(expect.objectContaining({
      sourceType: 'IFCSHAPEREPRESENTATION', kind: 'blocked', expressIds: [12],
    }));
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
    const outerBounds = ofType(step, 'IFCFACEOUTERBOUND');
    const innerBounds = ofType(step, 'IFCFACEBOUND');
    expect(outerBounds).toHaveLength(2);
    expect(innerBounds).toHaveLength(1);
    expect(ofType(step, 'IFCPOLYLOOP')).toHaveLength(3);
    expect(ofType(step, 'IFCCARTESIANPOINT')).toHaveLength(9);
    const boundCoords = (line: string): string[] => {
      const loopId = Number(/#(\d+)/.exec(line.slice(line.indexOf('(')))?.[1]);
      const loop = record(step, loopId) ?? '';
      return [...loop.slice(loop.indexOf('(')).matchAll(/#(\d+)/g)].map((m) => {
        const pt = record(step, Number(m[1])) ?? '';
        return /\((\([^)]+\))\)/.exec(pt)?.[1] ?? '';
      });
    };
    for (const outer of outerBounds) {
      expect(boundCoords(outer)).toEqual(['(0.,0.,0.)', '(4.,0.,0.)', '(4.,4.,0.)', '(0.,4.,0.)']);
    }
    expect(boundCoords(innerBounds[0])).toEqual(['(1.,1.,0.)', '(2.,1.,0.)', '(2.,2.,0.)', '(1.,2.,0.)']);
    const faceBounds = ofType(step, 'IFCFACE').map((face) =>
      [...face.slice(face.indexOf('(')).matchAll(/#(\d+)/g)].map((m) => record(step, Number(m[1])) ?? ''),
    );
    expect(faceBounds.map((bounds) => bounds.length).sort()).toEqual([1, 2]);
    const faceOuters = faceBounds.map((bounds) => bounds.filter((b) => /=IFCFACEOUTERBOUND\(/.test(b)));
    const faceInners = faceBounds.map((bounds) => bounds.filter((b) => /=IFCFACEBOUND\(/.test(b)));
    for (const faceOuter of faceOuters) {
      expect(faceOuter).toHaveLength(1);
      expect(boundCoords(faceOuter[0]!)).toEqual(['(0.,0.,0.)', '(4.,0.,0.)', '(4.,4.,0.)', '(0.,4.,0.)']);
    }
    expect(faceInners.map((bounds) => bounds.length).sort()).toEqual([0, 1]);
    expect(boundCoords(faceInners.flat()[0]!)).toEqual(['(1.,1.,0.)', '(2.,1.,0.)', '(2.,2.,0.)', '(1.,2.,0.)']);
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

  it('keeps a map another record names, and refuses it, rather than leave that name dangling', async () => {
    const data = `${cube('.T.')}
#30=IFCCOLOURRGBLIST(((1.,0.,0.)));
#31=IFCINDEXEDCOLOURMAP(#11,$,#30,(1,1,1,1,1,1,1,1,1,1,1,1));
#32=IFCPRESENTATIONLAYERASSIGNMENT('Colours',$,(#31),$);`;
    // The layer assignment is schema-invalid on purpose (no IFC4 attribute names a map): no name may dangle.
    // The map and the colour list it names both stay; the first one written is refused.
    await expect(convert(data)).rejects.toThrow(/Cannot convert #(30=IFCCOLOURRGBLIST|31=IFCINDEXEDCOLOURMAP)/);
    const report = analyzeConversionLoss(await parse(model('IFC4', data)), 'IFC4', 'IFC2X3');
    expect(report.entries.find((e) => e.sourceType === 'IFCINDEXEDCOLOURMAP')).toMatchObject({ kind: 'blocked', expressIds: [31] });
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
    const report = analyzeConversionLoss(await parse(model('IFC4', cube('.T.', '((0.,0.,1.))'))), 'IFC4', 'IFC2X3');
    expect(report.hasBlocking).toBe(false);
    expect(report.entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET')).toMatchObject({ targetType: 'IFCFACETEDBREP', kind: 'lossy', droppedAttributes: ['Normals'] });
    expect(analyzeConversionLoss(await parse(model('IFC4', cube('.T.', '$'))), 'IFC4', 'IFC2X3').entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET')).toBeUndefined();
  });

  it('converts a record spelled in mixed case, as STEP keywords are case-insensitive', async () => {
    const { step } = await convert(cube('.T.').replace('IFCTRIANGULATEDFACESET', 'IfcTriangulatedFaceSet'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
  });

  it('reads a Closed slot with a comment around its value', async () => {
    const { step } = await convert(cube('/* solid */.T. /* yes */'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
    expect(record(step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));");
  });

  it('leaves out a face whose loop repeats a point (back to back or not), and collapses a ring that names its first point again', async () => {
    const data = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.)));
#11=IFCPOLYGONALFACESET(#10,.F.,(#20,#21,#22,#23),$);
#20=IFCINDEXEDPOLYGONALFACE((1,2,3));
#21=IFCINDEXEDPOLYGONALFACE((1,2,1));
#22=IFCINDEXEDPOLYGONALFACE((1,3,4,1));
#23=IFCINDEXEDPOLYGONALFACE((1,2,3,2));
${shape(12, '#11')}`;
    const { step, warnings } = await convert(data);
    const loops = ofType(step, 'IFCPOLYLOOP').map((l) => [...l.matchAll(/#(\d+)/g)].slice(1).map((m) => m[1]));
    expect(loops).toHaveLength(2);
    for (const loop of loops) expect(new Set(loop).size).toBe(loop.length);
    expect(loops[1]).toHaveLength(3);
    expect(warnings.join('\n')).toContain('2 face(s) whose loop has fewer than three distinct points');
  });

  it('reports an inner loop it leaves out, and writes a valid one without a warning', async () => {
    const face = (inner: string) => voided(inner, '.F.');
    const valid = await convert(face('(5,6,7)'));
    expect(ofType(valid.step, 'IFCFACEBOUND')).toHaveLength(1);
    expect(valid.warnings.join('\n')).not.toContain('inner loop');
    for (const bad of ['(5,6,5)', '(5,6,7,6)']) {
      const { step, warnings } = await convert(face(bad));
      expect(ofType(step, 'IFCFACEBOUND')).toHaveLength(0);
      expect(warnings.join('\n')).toContain('1 inner loop(s) with fewer than three distinct points');
      expect(warnings.join('\n')).not.toContain('face(s) whose loop');
      const entry = analyzeConversionLoss(await parse(model('IFC4', face(bad))), 'IFC4', 'IFC2X3').entries.find((e) => e.sourceType === 'IFCPOLYGONALFACESET');
      expect(entry).toMatchObject({ kind: 'lossy', droppedAttributes: ['Faces'] });
    }
  });

  it('accepts a STEP integer with a leading plus as an index', async () => {
    const { step } = await convert(cube('.F.').replace('((1,3,2),', '((+1,3,+2),'));
    expect(ofType(step, 'IFCFACE')).toHaveLength(12);
  });

  it('writes the patches of an open set that share no point as one connected face set each', async () => {
    const points = '((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(1.,1.,0.),(5.,0.,0.),(6.,0.,0.),(5.,1.,0.))';
    const data = (faces: string) => `${CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(${points});\n#11=IFCTRIANGULATEDFACESET(#10,$,.F.,(${faces}),$);\n${shape(12, '#11')}`;
    const apart = (await convert(data('(1,2,3),(2,4,3),(5,6,7)'))).step;
    expect(ofType(apart, 'IFCCONNECTEDFACESET').map((l) => l.split('((')[1].split(',').length).sort()).toEqual([1, 2]);
    const refs = /^#11=IFCFACEBASEDSURFACEMODEL\(\((.*)\)\);$/.exec(record(apart, 11)!)![1].split(',');
    expect(refs).toHaveLength(2);
    // Each patch holds its own faces: the two that share an edge sit at x <= 1, the lone one at x >= 5.
    const named = (id: number) => [...record(apart, id)!.split('=')[1].matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    const xs = (face: number) => named(named(named(face)[0])[0]).map((p) => Number(/\(\(([^,]+),/.exec(record(apart, p)!)![1]));
    const patches = named(11).map((set) => named(set).flatMap(xs).sort((a, b) => a - b)).sort((a, b) => a.length - b.length);
    expect(patches).toEqual([[5, 5, 6], [0, 0, 0, 1, 1, 1]]);
    expect(ofType((await convert(data('(1,2,3),(2,4,3)'))).step, 'IFCCONNECTEDFACESET')).toHaveLength(1);
  });

  it('keeps faces that meet at a point only in one connected face set: the standard asks that the faces and their loops be connected, not that they share an edge', async () => {
    const points = '((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.),(1.,1.,1.))';
    const { step } = await convert(`${CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(${points});\n#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3),(1,4,5)),$);\n${shape(12, '#11')}`);
    const set = ofType(step, 'IFCCONNECTEDFACESET')[0]!;
    expect(ofType(step, 'IFCCONNECTEDFACESET')).toHaveLength(1);
    // The one set holds both triangles, each as its own face with its own loop: dropping (1,4,5) fails here.
    const named = (line: string) => [...line.split('=')[1].matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    const faces = named(set);
    expect(new Set(faces).size).toBe(2);
    const triangle = (face: number) => {
      const loop = named(record(step, named(record(step, face)!)[0])!)[0];
      return named(record(step, loop)!).map((point) => /\(\(([^)]*)\)\)/.exec(record(step, point)!)![1]).sort();
    };
    expect(faces.map(triangle).sort()).toEqual([['0.,0.,0.', '0.,0.,1.', '1.,1.,1.'], ['0.,0.,0.', '0.,1.,0.', '1.,0.,0.']]);
  });

  it('writes a closed set of two separate solids as a surface model with one connected face set per solid', async () => {
    // The second cube sits at x = 5 and uses points 9 to 16: the two share no point.
    const apart = CUBE_POINTS.slice(1, -1).split('),(').map((p) => p.replace(/[()]/g, '').split(',').map((n) => parseFloat(n)));
    const points = `(${[...apart, ...apart.map(([x, y, z]) => [x + 5, y, z])].map(([x, y, z]) => `(${x}.,${y}.,${z}.)`).join(',')})`;
    const triangles = (n: number) => CUBE_TRIANGLES.slice(1, -1).replace(/\d+/g, (i) => String(Number(i) + n));
    const data = (closed: string, faces: string) => `${CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(${points});\n#11=IFCTRIANGULATEDFACESET(#10,$,${closed},(${faces}),$);\n${shape(12, '#11')}`;
    const both = `${triangles(0)},${triangles(8)}`;
    const { step, warnings } = await convert(data('.T.', both));
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(#\d+,#\d+\)\);$/);
    expect(ofType(step, 'IFCCLOSEDSHELL')).toHaveLength(0);
    expect(ofType(step, 'IFCCONNECTEDFACESET').map((l) => l.split('((')[1].split(',').length)).toEqual([12, 12]);
    expect(record(step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11));");
    expect(warnings.join('\n')).toContain('1 closed face set(s) hold faces that share no point');
    const [entry] = analyzeConversionLoss(await parse(model('IFC4', data('.T.', both))), 'IFC4', 'IFC2X3').entries.filter((e) => e.sourceType === 'IFCTRIANGULATEDFACESET');
    expect(entry).toMatchObject({ kind: 'lossy', targetType: 'IFCFACEBASEDSURFACEMODEL', droppedAttributes: ['Closed'] });
    // One solid over the same list stays a brep.
    expect(record((await convert(data('.T.', triangles(0)))).step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
  });

  it('refuses an index outside the list even in a face whose loop is too short to keep', async () => {
    const data = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.)));
#11=IFCPOLYGONALFACESET(#10,.F.,(#20,#21),$);
#20=IFCINDEXEDPOLYGONALFACE((1,2,3));
#21=IFCINDEXEDPOLYGONALFACE((1,99));
${shape(12, '#11')}`;
    await expect(convert(data)).rejects.toThrow(/#11 \(IFCPOLYGONALFACESET\).*index 99 of 3/);
  });

  it('drops a polygonal texture map with its texture coordinate records, so no face is left naming them', async () => {
    const data = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.)),$);
#20=IFCINDEXEDPOLYGONALFACE((1,2,3));
#11=IFCPOLYGONALFACESET(#10,.F.,(#20),$);
#29=IFCIMAGETEXTURE(.T.,.T.,$,$,$,'t.png');
#30=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(1.,1.)));
#31=IFCTEXTURECOORDINATEINDICES((1,2,3),#20);
#32=IFCINDEXEDPOLYGONALTEXTUREMAP((#29),#11,#30,(#31));
${shape(12, '#11')}`;
    const { step, warnings } = await convert(data, 'IFC4X3');
    expect(step).not.toMatch(/IFCINDEXEDPOLYGONALTEXTUREMAP|IFCTEXTURECOORDINATEINDICES|IFCTEXTUREVERTEXLIST|IFCINDEXEDPOLYGONALFACE|IFCCARTESIANPOINTLIST3D/);
    expect(record(step, 29)).toMatch(/^#29=IFCIMAGETEXTURE\(/);
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(/);
    expect(warnings.join('\n')).toMatch(/1 IfcIndexedPolygonalTextureMap dropped/);
    const report = analyzeConversionLoss(await parse(model('IFC4X3', data)), 'IFC4X3', 'IFC2X3');
    expect(report.hasBlocking).toBe(false);
    expect(report.entries.find((e) => e.sourceType === 'IFCTEXTURECOORDINATEINDICES')).toMatchObject({ kind: 'lossy', expressIds: [31] });
  });

  it('keeps a face that another record still names', async () => {
    const data = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.)),$);
#20=IFCINDEXEDPOLYGONALFACE((1,2,3));
#11=IFCPOLYGONALFACESET(#10,.F.,(#20),$);
#31=IFCTEXTURECOORDINATEINDICES((1,2,3),#20);
${shape(12, '#11')}`;
    // The face is kept, so the export refuses it by name: had it been left out, #31 would refuse instead.
    await expect(convert(data, 'IFC4X3')).rejects.toThrow(/#20=IFCINDEXEDPOLYGONALFACE/);
  });

  it('reports the TagList of an IFC4X3 point list it discards, in the export and in the preview', async () => {
    const data = cube('.T.').replace(`POINTLIST3D(${CUBE_POINTS})`, `POINTLIST3D(${CUBE_POINTS},('a','b','c','d','e','f','g','h'))`);
    expect((await convert(data, 'IFC4X3')).warnings.join('\n')).toMatch(/1 IfcCartesianPointList3D TagList.* dropped/);
    const report = analyzeConversionLoss(await parse(model('IFC4X3', data)), 'IFC4X3', 'IFC2X3');
    expect(report.entries.find((e) => e.sourceType === 'IFCCARTESIANPOINTLIST3D')).toMatchObject({ kind: 'lossy', droppedAttributes: ['TagList'], expressIds: [10] });
    const unset = analyzeConversionLoss(await parse(model('IFC4X3', cube('.T.').replace(`POINTLIST3D(${CUBE_POINTS})`, `POINTLIST3D(${CUBE_POINTS},$)`))), 'IFC4X3', 'IFC2X3');
    expect(unset.entries.find((e) => e.sourceType === 'IFCCARTESIANPOINTLIST3D')).toBeUndefined();
  });

  it('writes a set of many faces without passing its records as arguments', async () => {
    // 50,000 triangles over 25,001 points make some 250,000 records: one `push(...records)` would exceed the argument limit.
    const n = 50000;
    const points = Array.from({ length: n / 2 + 1 }, (_, i) => `(${i}.,0.,${i % 7}.)`).join(',');
    const faces = Array.from({ length: n }, (_, i) => `(${(i % (n / 2 - 1)) + 1},${(i % (n / 2 - 1)) + 2},${n / 2 + 1})`).join(',');
    const data = `${CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D((${points}));\n#11=IFCTRIANGULATEDFACESET(#10,$,.F.,(${faces}),$);\n${shape(12, '#11')}`;
    const { step } = await convert(data);
    expect(ofType(step, 'IFCFACE')).toHaveLength(n);
  }, 120_000);

  it('drains the records of many small sets without passing them as arguments', async () => {
    // 20,000 one-triangle sets make some 140,000 records, each set well under the limit, the model over it.
    const sets = Array.from({ length: 20000 }, (_, i) => `#${100 + 2 * i}=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));\n#${101 + 2 * i}=IFCTRIANGULATEDFACESET(#${100 + 2 * i},$,.F.,((1,2,3)),$);`).join('\n');
    const { step } = await convert(`${CONTEXT}\n${sets}`);
    expect(ofType(step, 'IFCFACE')).toHaveLength(20000);
  }, 120_000);

  describe('the preview names what the export does, record by record', () => {
    const preview = async (data: string, schema = 'IFC4') => analyzeConversionLoss(await parse(model(schema, data)), schema as 'IFC4', 'IFC2X3');

    it('blocks a point list no converted set consumes: the export would refuse it', async () => {
      const data = `${CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(${CUBE_POINTS});`;
      const report = await preview(data);
      expect(report.hasBlocking).toBe(true);
      expect(report.entries.find((e) => e.sourceType === 'IFCCARTESIANPOINTLIST3D')).toMatchObject({ kind: 'blocked', expressIds: [10] });
      await expect(convert(data)).rejects.toThrow(/IFCCARTESIANPOINTLIST3D/);
    });

    it('does not block the colour list a dropped colour map takes with it', async () => {
      const data = `${cube('.T.')}\n#30=IFCCOLOURRGBLIST(((1.,0.,0.)));\n#31=IFCINDEXEDCOLOURMAP(#11,$,#30,(1,1,1,1,1,1,1,1,1,1,1,1));`;
      const report = await preview(data);
      expect(report.hasBlocking).toBe(false);
      expect(report.entries.find((e) => e.sourceType === 'IFCCOLOURRGBLIST')).toMatchObject({ kind: 'lossy', expressIds: [30] });
      expect((await convert(data)).step).not.toMatch(/IFCCOLOURRGBLIST/);
    });

    it('blocks a set whose point list is not 3D, as the export refuses it', async () => {
      const data = cube('.T.').replace('(0.,0.,0.),(1.,0.,0.)', '(0.,0.),(1.,0.,0.)');
      expect((await preview(data)).hasBlocking).toBe(true);
      await expect(convert(data)).rejects.toThrow(/3D points/);
    });

    it('reports a set written without a face the source has as lossy', async () => {
      const data = `${CONTEXT}\n#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));\n#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3),(1,2,1)),$);\n${shape(12, '#11')}`;
      expect((await preview(data)).entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET')).toMatchObject({ kind: 'lossy', droppedAttributes: ['CoordIndex'] });
    });

    it.each(['IFC4', 'IFC4X3'] as const)('blocks every tessellation type from %s when no source records say how it is written', (from) => {
      // Type-only input: the index names a type and its ids, and holds no record. A set's Closed and faces are values of
      // its record, and a point list, face or map is written or left out by the set that consumes it: none of it can be planned.
      for (const type of ['IFCPOLYGONALFACESET', 'IFCTRIANGULATEDFACESET', 'IFCCARTESIANPOINTLIST3D', 'IFCINDEXEDPOLYGONALFACE',
        'IFCINDEXEDPOLYGONALFACEWITHVOIDS', 'IFCINDEXEDCOLOURMAP', 'IFCINDEXEDTRIANGLETEXTUREMAP']) {
        const entityIndex = { byType: new Map([[type, [42]]]), byId: new Map() } as unknown as IfcDataStore['entityIndex'];
        const report = analyzeConversionLoss({ entityIndex }, from, 'IFC2X3');
        expect(report.entries.find((e) => e.sourceType === type), type).toMatchObject({ kind: 'blocked', expressIds: [42], targetType: type });
        expect(report.entries.find((e) => e.sourceType === type)?.droppedAttributes, type).toEqual(expect.arrayContaining([expect.any(String)]));
        expect(report.hasBlocking, type).toBe(true);
      }
    });

    it('blocks the face set, rather than throw, when the source cannot be read record by record', async () => {
      // The wall's PredefinedType has no IFC2X3 slot: a lossy type whose records the report reads again later.
      const store = await parse(model('IFC4', `${cube('.T.')}\n#20=IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH',$,'W',$,$,$,$,$,.SOLIDWALL.);`));
      // The index still lists the records; only their bytes cannot be read.
      const read = vi.spyOn(store.source, 'decodeUtf8').mockImplementation(() => { throw new Error('source record is unavailable'); });
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        expect(analyzeConversionLoss(store, 'IFC4', 'IFC2X3').entries).toContainEqual(expect.objectContaining({ sourceType: 'IFCTRIANGULATEDFACESET', kind: 'blocked', expressIds: [11] }));
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('Could not read the tessellated records'), expect.any(Error));
      } finally {
        read.mockRestore();
        warning.mockRestore();
      }
    });

    it('names the target each set is written as, and no other', async () => {
      const closed = await preview(cube('.T.', '((0.,0.,1.))'));
      expect(closed.entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET')).toMatchObject({ targetType: 'IFCFACETEDBREP', kind: 'lossy', droppedAttributes: ['Normals'] });
      const open = await preview(cube('.F.', '((0.,0.,1.))'));
      expect(open.entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET')).toMatchObject({ targetType: 'IFCFACEBASEDSURFACEMODEL', kind: 'lossy' });
      expect((await preview(cube('.T.'))).entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET')).toBeUndefined();
    });

    it('keeps the source type for sets written as different types, and names each group its own target', async () => {
      const data = `${cube('.T.', '((0.,0.,1.))')}
#13=IFCCARTESIANPOINTLIST3D(${CUBE_POINTS});
#14=IFCTRIANGULATEDFACESET(#13,((0.,0.,1.)),.F.,${CUBE_TRIANGLES},$);
${shape(15, '#14')}`;
      const report = await preview(data);
      const entry = report.entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET');
      expect(entry).toMatchObject({ targetType: 'IFCTRIANGULATEDFACESET', kind: 'lossy', expressIds: [11, 14] });
      expect(entry?.recordGroups?.map((g) => [g.targetType, g.expressIds])).toEqual([['IFCFACETEDBREP', [11]], ['IFCFACEBASEDSURFACEMODEL', [14]]]);
      expect(report.describe().filter((d) => d.includes('IFCTRIANGULATEDFACESET →'))).toEqual([
        expect.stringContaining('→ IFCFACETEDBREP (#11)'), expect.stringContaining('→ IFCFACEBASEDSURFACEMODEL (#14)'),
      ]);
    });
  });

  it('leaves the same file untouched when the schema does not change', async () => {
    const store = await parse(model('IFC4', cube('.T.')));
    expect(exportToStep(store, { schema: 'IFC4' })).toContain('#11=IFCTRIANGULATEDFACESET(');
  });

  it('writes a closed set that loses a face with area as a surface model', async () => {
    // The second face repeats point 1 apart from itself: a loop with area that is left out.
    const pinched = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(-1.,0.,0.),(-1.,-1.,0.)));
#20=IFCINDEXEDPOLYGONALFACE((1,2,3,4));
#21=IFCINDEXEDPOLYGONALFACE((1,2,3,1,5,6));
#11=IFCPOLYGONALFACESET(#10,.T.,(#20,#21),$);
${shape(12, '#11')}`;
    const { step, warnings } = await convert(pinched);
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(/);
    expect(ofType(step, 'IFCCLOSEDSHELL')).toHaveLength(0);
    expect(record(step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#11));");
    expect(warnings.join('\n')).toContain('1 closed face set(s) lost a face or hole that may have had area');
    const [entry] = analyzeConversionLoss(await parse(model('IFC4', pinched)), 'IFC4', 'IFC2X3').entries.filter((e) => e.sourceType === 'IFCPOLYGONALFACESET');
    expect(entry).toMatchObject({ kind: 'lossy', targetType: 'IFCFACEBASEDSURFACEMODEL', droppedAttributes: ['Closed', 'Faces'] });
  });

  it('writes a closed set whose kept faces do not meet every edge twice as a surface model, and keeps a sealed one a brep', async () => {
    // (1,3,1) has no area and is left out, but it stood where (1,3,2) belongs: the eleven kept triangles leave three edges open.
    const open = cube('.T.').replace('((1,3,2),', '((1,3,1),');
    const { step, warnings } = await convert(open);
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(/);
    expect(ofType(step, 'IFCCLOSEDSHELL')).toHaveLength(0);
    expect(warnings.join('\n')).toContain('1 closed face set(s) lost a face or hole that may have had area, or kept faces that do not meet every edge once each way');
    const [entry] = analyzeConversionLoss(await parse(model('IFC4', open)), 'IFC4', 'IFC2X3').entries.filter((e) => e.sourceType === 'IFCTRIANGULATEDFACESET');
    expect(entry).toMatchObject({ kind: 'lossy', targetType: 'IFCFACEBASEDSURFACEMODEL', droppedAttributes: expect.arrayContaining(['Closed']) });
    // The whole cube with that degenerate triangle added still closes: it stays a brep.
    const extra = cube('.T.').replace('((1,3,2),', '((1,3,2),(1,3,1),');
    const kept = await convert(extra);
    expect(record(kept.step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
    expect(kept.warnings.join('\n')).not.toContain('closed face set(s) lost');
    // Two tetrahedra sharing edge 1-2 meet it four times: no IfcClosedShell, whose edges are each met twice.
    const pair = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.),(0.,-1.,0.),(0.,0.,-1.)));
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,2,3),(1,4,2),(2,4,3),(3,4,1),(1,2,5),(1,6,2),(2,6,5),(5,6,1),(1,2,1)),$);
${shape(12, '#11')}`;
    expect(record((await convert(pair)).step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(/);
  });

  it('writes a closed set that loses a hole with area as a surface model, and keeps one that loses a hole without', async () => {
    const holed = (inner: string) => voided(inner, '.T.');
    // (5,6,7,5,6) walks the triangle 5-6-7 and repeats 5 and 6: a hole with area, so filling it opens the shell.
    const { step, warnings } = await convert(holed('(5,6,7,5,6)'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(/);
    expect(warnings.join('\n')).toContain('1 closed face set(s) lost a face or hole that may have had area');
    // (5,6,5) names two points: no area, but the one face kept is no closed shell either.
    expect(record((await convert(holed('(5,6,5)'))).step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(/);
    // On a box whose six faces close, the same hole (9,10,9) is left out and the shell stays closed.
    const box = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D((${CUBE_POINTS.slice(1, -1)},(0.2,0.2,0.),(0.4,0.2,0.)));
#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,4,3,2),((9,10,9)));
#21=IFCINDEXEDPOLYGONALFACE((5,6,7,8));
#22=IFCINDEXEDPOLYGONALFACE((1,2,6,5));
#23=IFCINDEXEDPOLYGONALFACE((2,3,7,6));
#24=IFCINDEXEDPOLYGONALFACE((3,4,8,7));
#25=IFCINDEXEDPOLYGONALFACE((4,1,5,8));
#11=IFCPOLYGONALFACESET(#10,.T.,(#20,#21,#22,#23,#24,#25),$);
${shape(12, '#11')}`;
    expect(record((await convert(box)).step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
  });

  it('writes a closed set that loses a face whose hole had area as a surface model', async () => {
    // #20's outer loop names two points and is left out, and its hole (5,6,7) with it.
    const data = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(9.,0.,0.),(9.,9.,0.),(0.,9.,0.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.)));
#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,1),((5,6,7)));
#21=IFCINDEXEDPOLYGONALFACE((1,2,3,4));
#11=IFCPOLYGONALFACESET(#10,.T.,(#20,#21),$);
${shape(12, '#11')}`;
    const { step, warnings } = await convert(data);
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(/);
    expect(warnings.join('\n')).toContain('1 closed face set(s) lost a face or hole that may have had area');
  });

  it('reads past a comment before a record: its arguments name nothing, its id keeps the retype', async () => {
    const { step } = await convert(`${cube('.T.')}\n#40=IFCCARTESIANPOINT/* (#10 */((2.,2.,2.));`);
    expect(record(step, 10)).toBeUndefined();
    const noted = cube('.T.').replace('#12=IFCSHAPEREPRESENTATION', '/* note */ #12=IFCSHAPEREPRESENTATION');
    expect(record((await convert(noted)).step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));");
  });

  it('reads an escaped Tessellation label as Tessellation, and retypes it', async () => {
    const escaped = cube('.T.').replace("'Tessellation'", "'\\X2\\0054\\X0\\essellation'");
    expect(record((await convert(escaped)).step, 12)).toBe("#12=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#11));");
  });

  it('does not block a 3D point list that indexed-curve conversion omits', async () => {
    const data = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.)));
#11=IFCINDEXEDPOLYCURVE(#10,(IFCLINEINDEX((1,2,3))),$);
#12=IFCSHAPEREPRESENTATION(#2,'Axis','Curve3D',(#11));`;
    const store = await parse(model('IFC4', data));
    const report = analyzeConversionLoss(store, 'IFC4', 'IFC2X3');
    expect(report.hasBlocking).toBe(false);
    expect(report.entries.filter((e) => e.sourceType === 'IFCCARTESIANPOINTLIST3D')).toEqual([]);
    expect(exportToStep(store, { schema: 'IFC2X3' })).toContain('#11=IFCPOLYLINE(');
  });

  it('omits a 3D point list shared by a converted face set and a converted indexed polycurve, and keeps it when a third record names it', async () => {
    const shared = `${cube('.T.')}
#20=IFCINDEXEDPOLYCURVE(#10,(IFCLINEINDEX((1,2,3))),$);
#21=IFCSHAPEREPRESENTATION(#2,'Axis','Curve3D',(#20));`;
    const sharedStore = await parse(model('IFC4', shared));
    const sharedReport = analyzeConversionLoss(sharedStore, 'IFC4', 'IFC2X3');
    expect(sharedReport.hasBlocking).toBe(false);
    expect(sharedReport.hasLoss).toBe(false);
    expect(sharedReport.entries.filter((e) => e.sourceType === 'IFCCARTESIANPOINTLIST3D')).toEqual([]);
    expect(sharedReport.converted).toEqual([
      { sourceType: 'IFCINDEXEDPOLYCURVE', targetType: 'IFCPOLYLINE', kind: 'renamed', droppedAttributes: [], count: 1, expressIds: [20] },
      { sourceType: 'IFCTRIANGULATEDFACESET', targetType: 'IFCFACETEDBREP', kind: 'renamed', droppedAttributes: [], count: 1, expressIds: [11] },
    ]);
    const { step } = await convert(shared);
    expect(record(step, 10)).toBeUndefined();
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
    expect(record(step, 20)).toMatch(/^#20=IFCPOLYLINE\(/);
    // An unconverted third consumer still keeps #10 and refuses/blocks both export and preview.
    const extra = `${shared}
#22=IFCINDEXEDPOLYCURVE(#10,(IFCARCINDEX((1,2,3))),$);`;
    const extraStore = await parse(model('IFC4', extra));
    const extraReport = analyzeConversionLoss(extraStore, 'IFC4', 'IFC2X3');
    expect(extraReport.hasBlocking).toBe(true);
    expect(extraReport.entries.find((e) => e.sourceType === 'IFCCARTESIANPOINTLIST3D')).toMatchObject({ kind: 'blocked', expressIds: [10] });
    await expect(convert(extra)).rejects.toThrow(/IfcArcIndex/);
  });
});

function CUBE_POINTS_DATA(): string {
  return `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(${CUBE_POINTS});
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,${CUBE_TRIANGLES},$);`;
}

/** A second cube shifted by (1,1,1) whose first corner is the first cube's point 7. */
const touching = (closed: string) => `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.),(2.,1.,1.),(2.,2.,1.),(1.,2.,1.),(1.,1.,2.),(2.,1.,2.),(2.,2.,2.),(1.,2.,2.)));
#11=IFCTRIANGULATEDFACESET(#10,$,${closed},(${CUBE_TRIANGLES.slice(1, -1)},(7,10,9),(7,11,10),(12,13,14),(12,14,15),(7,9,13),(7,13,12),(9,10,14),(9,14,13),(10,11,15),(10,15,14),(11,7,12),(11,12,15)),$);
${shape(12, '#11')}`;

describe('tessellation follow-ups (#12610)', () => {
  it('reverses only an inner bound with the same winding as its outer bound', async () => {
    for (const [inner, flag] of [['(5,6,7)', 'F'], ['(5,7,6)', 'T']]) {
      const { step } = await convert(voided(inner, '.F.'));
      expect(ofType(step, 'IFCFACEBOUND')[0]).toMatch(new RegExp(`,\\.${flag}\\.\\);$`));
    }
  });

  it('writes a lone triangle marked Closed as a surface model', async () => {
    const { step } = await convert(cube('.T.').replace(CUBE_TRIANGLES, '((1,3,2))'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(/);
    expect(ofType(step, 'IFCCLOSEDSHELL')).toHaveLength(0);
  });

  it('writes a closed set with a face wound against its neighbours as a surface model (#12565)', async () => {
    // (1,2,3) runs each of its edges the way the neighbouring face does: every edge is still met twice.
    const flipped = cube('.T.').replace('((1,3,2),', '((1,2,3),');
    const { step, warnings } = await convert(flipped);
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(/);
    expect(ofType(step, 'IFCCLOSEDSHELL')).toHaveLength(0);
    expect(warnings.join('\n')).toContain('1 closed face set(s) lost a face or hole that may have had area, or kept faces that do not meet every edge once each way');
    const [entry] = analyzeConversionLoss(await parse(model('IFC4', flipped)), 'IFC4', 'IFC2X3').entries.filter((e) => e.sourceType === 'IFCTRIANGULATEDFACESET');
    expect(entry).toMatchObject({ kind: 'lossy', targetType: 'IFCFACEBASEDSURFACEMODEL', droppedAttributes: ['Closed'] });
  });

  it('checks a closed set with a tunnel by the direction its holes are written, whichever way they are stored (#12565)', async () => {
    // A 3 x 3 x 1 block with a 1 x 1 hole through it: the bottom and top faces each have a hole, four walls line the tunnel.
    const frame = (bottomHole: string, topHole: string) => `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(3.,0.,0.),(3.,3.,0.),(0.,3.,0.),(0.,0.,1.),(3.,0.,1.),(3.,3.,1.),(0.,3.,1.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.),(1.,2.,0.),(1.,1.,1.),(2.,1.,1.),(2.,2.,1.),(1.,2.,1.)));
#11=IFCPOLYGONALFACESET(#10,.T.,(#20,#21,#22,#23,#24,#25,#26,#27,#28,#29),$);
#20=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,4,3,2),(${bottomHole}));
#21=IFCINDEXEDPOLYGONALFACEWITHVOIDS((5,6,7,8),(${topHole}));
#22=IFCINDEXEDPOLYGONALFACE((1,2,6,5));
#23=IFCINDEXEDPOLYGONALFACE((2,3,7,6));
#24=IFCINDEXEDPOLYGONALFACE((3,4,8,7));
#25=IFCINDEXEDPOLYGONALFACE((4,1,5,8));
#26=IFCINDEXEDPOLYGONALFACE((9,13,14,10));
#27=IFCINDEXEDPOLYGONALFACE((10,14,15,11));
#28=IFCINDEXEDPOLYGONALFACE((11,15,16,12));
#29=IFCINDEXEDPOLYGONALFACE((12,16,13,9));
${shape(12, '#11')}`;
    // Holes stored against their outer loop are written .T., holes stored with it .F.: both shells close.
    for (const [bottom, top, flag] of [['(9,10,11,12)', '(13,16,15,14)', 'T'], ['(9,12,11,10)', '(13,14,15,16)', 'F']]) {
      const { step, warnings } = await convert(frame(bottom, top));
      expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
      expect(ofType(step, 'IFCFACEBOUND').map((l) => l.slice(-5))).toEqual([`.${flag}.);`, `.${flag}.);`]);
      expect(warnings.join('\n')).not.toContain('closed face set(s) lost');
    }
  });

  it('refuses a closed set whose two solids touch at one point, and writes the same faces unclosed as a surface model (#12565)', async () => {
    await expect(convert(touching('.T.'))).rejects.toThrow('Cannot convert #11 (IFCTRIANGULATEDFACESET) to IFC2X3: its closed faces touch at a point without sharing an edge there, and an IfcClosedShell must be a 2-manifold.');
    // A third cube apart from both splits the set into patches; the touching pair is still refused.
    const third = touching('.T.').replace('(1.,2.,2.)))', '(1.,2.,2.),(5.,0.,0.),(6.,0.,0.),(6.,1.,0.),(5.,1.,0.),(5.,0.,1.),(6.,0.,1.),(6.,1.,1.),(5.,1.,1.)))')
      .replace('(11,12,15))', `(11,12,15),${CUBE_TRIANGLES.slice(1, -1).replace(/\d+/g, (i) => String(Number(i) + 15))})`);
    await expect(convert(third)).rejects.toThrow('Cannot convert #11 (IFCTRIANGULATEDFACESET) to IFC2X3: its closed faces touch');
    const report = analyzeConversionLoss(await parse(model('IFC4', touching('.T.'))), 'IFC4', 'IFC2X3');
    expect(report.entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET')).toMatchObject({ kind: 'blocked', expressIds: [11] });
    expect(report.hasBlocking).toBe(true);
    // A representation written first over it and a set that converts is left to the set's refusal, which names the cause.
    const shared = touching('.T.').replace('#10=', "#9=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11,#13));\n#10=")
      .replace(shape(12, '#11'), `#13=IFCTRIANGULATEDFACESET(#10,$,.T.,${CUBE_TRIANGLES},$);`);
    await expect(convert(shared)).rejects.toThrow('Cannot convert #11 (IFCTRIANGULATEDFACESET) to IFC2X3: its closed faces touch');
    const { step } = await convert(touching('.F.'));
    expect(record(step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(\(#\d+\)\);$/);
  });

  it('drops a polygon closing vertex with equal coordinates at another index', async () => {
    const data = voided('(5,7,6)', '.F.')
      .replace('(2.,2.,0.)))', '(2.,2.,0.),(-0.,0E0,0)))')
      .replace('(1,2,3,4)', '(1,2,3,4,8)');
    const { step } = await convert(data);
    const outerBound = ofType(step, 'IFCFACEOUTERBOUND')[0];
    const loopId = Number(/#(\d+)/.exec(outerBound.slice(outerBound.indexOf('(')))?.[1]);
    const loop = record(step, loopId) ?? '';
    const outerCoords = [...loop.slice(loop.indexOf('(')).matchAll(/#(\d+)/g)].map((m) => {
      const pt = record(step, Number(m[1])) ?? '';
      return /\((\([^)]+\))\)/.exec(pt)?.[1] ?? '';
    });
    expect(outerCoords).toEqual(['(0.,0.,0.)', '(9.,0.,0.)', '(9.,9.,0.)', '(0.,9.,0.)']);
  });

  it('reports lossless face-set rewrites in converted without triggering hasLoss', async () => {
    const closedReport = analyzeConversionLoss(await parse(model('IFC4', cube('.T.'))), 'IFC4', 'IFC2X3');
    expect(closedReport.hasLoss).toBe(false);
    expect(closedReport.hasBlocking).toBe(false);
    expect(closedReport.entries).toEqual([]);
    expect(closedReport.converted).toEqual([
      { sourceType: 'IFCTRIANGULATEDFACESET', targetType: 'IFCFACETEDBREP', kind: 'renamed', droppedAttributes: [], count: 1, expressIds: [11] },
    ]);
    expect(closedReport.describe()).toContain('1 × IFCTRIANGULATEDFACESET (#11) will be written as IFCFACETEDBREP, nothing lost.');

    const openTriReport = analyzeConversionLoss(await parse(model('IFC4', cube('.F.'))), 'IFC4', 'IFC2X3');
    expect(openTriReport.hasLoss).toBe(false);
    expect(openTriReport.entries).toEqual([]);
    expect(openTriReport.converted).toEqual([
      { sourceType: 'IFCTRIANGULATEDFACESET', targetType: 'IFCFACEBASEDSURFACEMODEL', kind: 'renamed', droppedAttributes: [], count: 1, expressIds: [11] },
    ]);

    const openPolyReport = analyzeConversionLoss(await parse(model('IFC4', voided('(5,7,6)', '.F.'))), 'IFC4', 'IFC2X3');
    expect(openPolyReport.hasLoss).toBe(false);
    expect(openPolyReport.entries).toEqual([]);
    expect(openPolyReport.converted).toEqual([
      { sourceType: 'IFCPOLYGONALFACESET', targetType: 'IFCFACEBASEDSURFACEMODEL', kind: 'renamed', droppedAttributes: [], count: 1, expressIds: [11] },
    ]);

    const mixedData = `${cube('.T.')}
#13=IFCCARTESIANPOINTLIST3D(${CUBE_POINTS});
#14=IFCTRIANGULATEDFACESET(#13,$,.F.,${CUBE_TRIANGLES},$);
${shape(15, '#14')}`;
    const mixedReport = analyzeConversionLoss(await parse(model('IFC4', mixedData)), 'IFC4', 'IFC2X3');
    expect(mixedReport.hasLoss).toBe(false);
    expect(mixedReport.entries).toEqual([]);
    expect(mixedReport.converted).toHaveLength(1);
    expect(mixedReport.converted[0]).toMatchObject({
      sourceType: 'IFCTRIANGULATEDFACESET',
      targetType: 'IFCTRIANGULATEDFACESET',
      kind: 'renamed',
      droppedAttributes: [],
      count: 2,
      expressIds: [11, 14],
    });
    expect(mixedReport.converted[0].recordGroups?.map((g) => [g.targetType, g.expressIds])).toEqual([
      ['IFCFACETEDBREP', [11]],
      ['IFCFACEBASEDSURFACEMODEL', [14]],
    ]);
    expect(mixedReport.describe()).toEqual([
      '1 × IFCTRIANGULATEDFACESET (#11) will be written as IFCFACETEDBREP, nothing lost.',
      '1 × IFCTRIANGULATEDFACESET (#14) will be written as IFCFACEBASEDSURFACEMODEL, nothing lost.',
    ]);

    // A lossy face set stays in entries only, not converted.
    const lossyReport = analyzeConversionLoss(await parse(model('IFC4', cube('.T.', '((0.,0.,1.))'))), 'IFC4', 'IFC2X3');
    expect(lossyReport.hasLoss).toBe(true);
    expect(lossyReport.converted).toEqual([]);
  });
});

describe('a face set a Boolean result names as an operand (#12742)', () => {
  /** `data` with a Boolean result over set #11, as `first` or second operand, in a CSG representation. */
  const operand = (data: string, first = true) => `${data}
#20=IFCBOOLEANRESULT(.DIFFERENCE.,${first ? '#11,#21' : '#21,#11'});
#21=IFCHALFSPACESOLID(#22,.F.);
#22=IFCPLANE(#3);
${shape(23, '#20', 'CSG')}`;
  /** Two tetrahedra that share no point, in one set marked closed: written as a surface model. */
  const split = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.),(5.,0.,0.),(6.,0.,0.),(5.,1.,0.),(5.,0.,1.)));
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,3,2),(1,2,4),(2,3,4),(3,1,4),(5,7,6),(5,6,8),(6,7,8),(7,5,8)),$);
${shape(12, '#11')}`;
  const preview = async (data: string) => analyzeConversionLoss(await parse(model('IFC4', data)), 'IFC4', 'IFC2X3').entries;
  const blocked = async (data: string) => (await preview(data)).find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET');

  it('refuses a closed set split into separate solids rather than write a surface model as the operand', async () => {
    expect(record((await convert(split)).step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(/);
    for (const first of [true, false]) {
      await expect(convert(operand(split, first))).rejects.toThrow(/#11 \(IFCTRIANGULATEDFACESET\).*operand/);
    }
    expect(await blocked(operand(split))).toMatchObject({ kind: 'blocked' });
  });

  it('refuses a set that lost a face, or is open, rather than write a surface model as the operand', async () => {
    for (const data of [cube('.T.').replace('((1,3,2),', '((1,3,1),'), cube('.F.'), cube('$')]) {
      await expect(convert(operand(data))).rejects.toThrow(/#11 \(IFCTRIANGULATEDFACESET\).*operand/);
      expect(await blocked(operand(data))).toMatchObject({ kind: 'blocked' });
    }
  });

  it('refuses a closed-flagged face set demoted solely by edge-incidence when named as a Boolean operand', async () => {
    const unsealed = `${CONTEXT}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)));
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,3,2),(1,2,4),(2,3,4)),$);
${shape(12, '#11')}`;
    expect(record((await convert(unsealed)).step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(/);
    for (const first of [true, false]) {
      await expect(convert(operand(unsealed, first))).rejects.toThrow(/#11 \(IFCTRIANGULATEDFACESET\).*operand/);
    }
    expect(await blocked(operand(unsealed))).toMatchObject({ kind: 'blocked' });
  });

  it('refuses a misoriented closed face set demoted by the directed-edge check when named as a Boolean operand (#12565)', async () => {
    const flipped = cube('.T.').replace('((1,3,2),', '((1,2,3),');
    expect(record((await convert(flipped)).step, 11)).toMatch(/^#11=IFCFACEBASEDSURFACEMODEL\(/);
    for (const first of [true, false]) {
      await expect(convert(operand(flipped, first))).rejects.toThrow(/#11 \(IFCTRIANGULATEDFACESET\).*operand/);
    }
    expect(await blocked(operand(flipped))).toMatchObject({ kind: 'blocked', expressIds: [11] });
  });

  it('keeps the 2-manifold refusal when a touching closed face set is named as a Boolean operand (#12565)', async () => {
    for (const first of [true, false]) {
      await expect(convert(operand(touching('.T.'), first))).rejects.toThrow('Cannot convert #11 (IFCTRIANGULATEDFACESET) to IFC2X3: its closed faces touch at a point without sharing an edge there, and an IfcClosedShell must be a 2-manifold.');
    }
    expect(await blocked(operand(touching('.T.')))).toMatchObject({ kind: 'blocked', expressIds: [11] });
  });

  it('still writes a closed operand as a faceted brep, also when it shares a representation with an open set', async () => {
    const mixed = cube('.T.').replace(shape(12, '#11'), `#13=IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,3)),$);\n#14=IFCCARTESIANPOINTLIST3D(((2.,0.,0.),(3.,0.,0.),(2.,1.,0.)));\n${shape(12, '#11,#13')}`);
    const { step } = await convert(operand(mixed));
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
    expect(record(step, 20)).toBe('#20=IFCBOOLEANRESULT(.DIFFERENCE.,#11,#21);');
    expect((await preview(operand(mixed))).filter((e) => e.kind === 'blocked')).toEqual([]);
  });

  it('refuses surface-model face sets conservatively when a Boolean result record is unreadable', async () => {
    for (const bad of ['#20=IFCBOOLEANRESULT(.DIFFERENCE.,#11,);', '#20=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#11);']) {
      const broken = `${split}\n${bad}`;
      await expect(convert(broken)).rejects.toThrow(/#11 \(IFCTRIANGULATEDFACESET\).*unreadable Boolean result.*operand/);
      expect(await blocked(broken)).toMatchObject({ kind: 'blocked' });
    }
    const { step } = await convert(`${cube('.T.')}\n#20=IFCBOOLEANRESULT(.DIFFERENCE.,#11,);`);
    expect(record(step, 11)).toMatch(/^#11=IFCFACETEDBREP\(/);
  });
});
