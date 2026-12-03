/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12290: a merge that unifies a product by GlobalId drops the later record.
 * Its shape, representations and placement used to be written anyway, with no
 * product owning them. Only the records no written record names are withheld;
 * records that pointed into them lose that target.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MergedExporter, type MergeModelInput } from './merged-exporter.js';
import { withholdOrphanedShapes } from './merged-orphan-shape.js';

const WALL = '00000000000000000000WA';
const SLAB = '00000000000000000000SL';

const HEAD = [
  `#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);`,
  `#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);`,
  `#11=IFCAXIS2PLACEMENT3D(#12,$,$);`, `#12=IFCCARTESIANPOINT((0.,0.,0.));`,
  `#20=IFCUNITASSIGNMENT((#21));`, `#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
  `#30=IFCLOCALPLACEMENT($,#31);`, `#31=IFCAXIS2PLACEMENT3D(#12,$,$);`,
  `#54=IFCDIRECTION((0.,0.,1.));`, `#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);`,
];
const wall = (shape: string) => `#40=IFCWALL('${WALL}',$,'W',$,$,#30,${shape},$,$);`;
const sheet = (height: number, item = `#52=IFCEXTRUDEDAREASOLID(#53,#11,#54,${height}.);`) =>
  [`#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));`, `#51=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#52));`, item];
/** A second product, in the second file only, with a shape of its own that shares the profile. */
const SLAB_SHAPE = [
  `#60=IFCSLAB('${SLAB}',$,'S',$,$,#61,#100,$,$);`, `#61=IFCLOCALPLACEMENT(#30,#62);`, `#62=IFCAXIS2PLACEMENT3D(#12,$,$);`,
  `#100=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));`, `#102=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#101));`,
  `#101=IFCEXTRUDEDAREASOLID(#53,#11,#54,2.);`,
];

async function model(id: string, lines: string[]): Promise<MergeModelInput> {
  const text = ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');",
    "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;'].join('\n');
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  return { id, name: id, dataStore };
}

/** Merge a first file with a wall of height 3 and `second`, through both writers, which must agree. */
async function merge(second: string[]): Promise<Map<number, string>> {
  const build = async () => [await model('a', [...HEAD, wall('#50'), ...sheet(3)]), await model('b', second)];
  const sync = new MergedExporter(await build()).export({ schema: 'IFC4' });
  const streamed = await new MergedExporter(await build()).exportAsync({ schema: 'IFC4' });
  const undated = (bytes: Uint8Array) => new TextDecoder().decode(bytes).replace(/(FILE_NAME\('[^']*',)'[^']*'/, "$1''");
  expect(undated(streamed.content)).toBe(undated(sync.content));
  const records = new Map<number, string>();
  for (const line of new TextDecoder().decode(sync.content).split('\n')) {
    const m = /^#(\d+)=(.*);$/.exec(line);
    if (m) records.set(Number(m[1]), m[2]);
  }
  // Whatever is withheld, no written record may name a record that is not there.
  for (const [id, body] of records) {
    for (const ref of body.replace(/'[^']*'/g, '').matchAll(/#(\d+)/g)) {
      expect(records.has(Number(ref[1])), `#${id} names missing #${ref[1]}: ${body}`).toBe(true);
    }
  }
  return records;
}

const all = (records: Map<number, string>, type: string) => [...records].filter(([, body]) => body.startsWith(`${type}(`));
const ofProduct = (records: Map<number, string>, type: string, guid: string) => [...records].find(([, body]) => body.startsWith(`${type}('${guid}'`))!;
const arg = (body: string, index: number) => body.slice(body.indexOf('(') + 1, body.lastIndexOf(')')).split(',')[index];

describe('records only a merge-dropped product reached are withheld (#12290)', () => {
  it('withholds the dropped product\'s own shape, representations, items and placement', async () => {
    const records = await merge([...HEAD, wall('#50'), ...sheet(7)]);
    expect(all(records, 'IFCPRODUCTDEFINITIONSHAPE')).toHaveLength(1); // the first file's
    expect(all(records, 'IFCSHAPEREPRESENTATION')).toHaveLength(1);
    expect(all(records, 'IFCEXTRUDEDAREASOLID').map(([, body]) => arg(body, 3))).toEqual(['3.']);
    expect(all(records, 'IFCLOCALPLACEMENT')).toHaveLength(1);
    expect(all(records, 'IFCWALL')).toHaveLength(1);
  });

  it('keeps a placement another product hangs from, and a profile another shape uses', async () => {
    const records = await merge([...HEAD, wall('#50'), ...sheet(7), ...SLAB_SHAPE]);
    const [, slab] = ofProduct(records, 'IFCSLAB', SLAB);
    const placement = records.get(Number(arg(slab, 5).slice(1)))!;
    const parent = records.get(Number(arg(placement, 0).slice(1)));
    expect(parent?.startsWith('IFCLOCALPLACEMENT(')).toBe(true); // the dropped wall's placement, still the slab's PlacementRelTo
    expect(all(records, 'IFCRECTANGLEPROFILEDEF')).toHaveLength(2); // one per file; the second file's is the slab's too
    expect(all(records, 'IFCEXTRUDEDAREASOLID').map(([, body]) => arg(body, 3)).sort()).toEqual(['2.', '3.']); // the dropped 7. is gone
    expect(all(records, 'IFCPRODUCTDEFINITIONSHAPE')).toHaveLength(2); // first wall, slab
  });

  it('keeps a representation map a kept shape also uses', async () => {
    const records = await merge([
      ...HEAD, wall('#50'),
      ...sheet(7, `#52=IFCMAPPEDITEM(#70,#74);`),
      `#70=IFCREPRESENTATIONMAP(#11,#72);`, `#72=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#73));`, `#73=IFCEXTRUDEDAREASOLID(#53,#11,#54,5.);`,
      `#74=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$);`,
      `#60=IFCSLAB('${SLAB}',$,'S',$,$,$,#100,$,$);`,
      `#100=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));`, `#102=IFCSHAPEREPRESENTATION(#10,'Body','MappedRepresentation',(#101));`,
      `#101=IFCMAPPEDITEM(#70,#75);`, `#75=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$);`,
    ]);
    expect(all(records, 'IFCREPRESENTATIONMAP')).toHaveLength(1);
    expect(all(records, 'IFCEXTRUDEDAREASOLID').map(([, body]) => arg(body, 3)).sort()).toEqual(['3.', '5.']);
    expect(all(records, 'IFCMAPPEDITEM')).toHaveLength(1); // the slab's; the dropped wall's is gone
    expect(all(records, 'IFCCARTESIANTRANSFORMATIONOPERATOR3D')).toHaveLength(1);
  });

  it('drops a styled item on a withheld item and takes only that member out of a layer assignment', async () => {
    const records = await merge([
      ...HEAD, wall('#50'), ...sheet(7), ...SLAB_SHAPE,
      `#90=IFCSTYLEDITEM(#52,(#91),$);`, `#91=IFCSURFACESTYLE('s',.BOTH.,(#92));`, `#92=IFCSURFACESTYLESHADING(#93,$);`, `#93=IFCCOLOURRGB($,1.,0.,0.);`,
      `#94=IFCSTYLEDITEM(#101,(#91),$);`,
      `#95=IFCPRESENTATIONLAYERASSIGNMENT('L',$,(#52,#101),$);`,
      `#96=IFCPRESENTATIONLAYERASSIGNMENT('M',$,(#52),$);`,
      `#97=IFCSHAPEASPECT((#51),'a',$,.T.,#50);`,
    ]);
    expect(all(records, 'IFCSTYLEDITEM')).toHaveLength(1); // the one on the slab's item
    const layers = all(records, 'IFCPRESENTATIONLAYERASSIGNMENT');
    expect(layers).toHaveLength(1); // 'M' named only the withheld item
    const [, layer] = layers[0];
    const slabExtrusion = all(records, 'IFCEXTRUDEDAREASOLID').find(([, body]) => arg(body, 3) === '2.');
    expect(slabExtrusion).toBeDefined();
    // The member left is the slab's own item, not just some record that exists.
    expect(layer).toBe(`IFCPRESENTATIONLAYERASSIGNMENT('L',$,(#${slabExtrusion![0]}),$)`);
    expect(all(records, 'IFCSHAPEASPECT')).toHaveLength(0);
    expect(all(records, 'IFCSURFACESTYLE')).toHaveLength(1); // still named by the kept styled item
  });
});

/**
 * The merge copies a source's STEP comments as written, so the finished lines
 * can carry them (merged-remap.ts). These run the withholding on such lines
 * directly. The dropped wall's shape is #50 -> #51 -> #52; the slab's own is
 * #100 -> #102 -> #101.
 */
describe('withholding reads STEP comments and merged ids as the grammar does (#12290)', () => {
  const wallShape = [`#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));`, `#51=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#52));`, `#52=IFCEXTRUDEDAREASOLID($,$,$,1.);`];
  const slabShape = [`#100=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));`, `#102=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#101));`, `#101=IFCEXTRUDEDAREASOLID($,$,$,2.);`];
  const slab = (shape: string, head = '#60=') => `${head}IFCSLAB('x',$,$,$,$,$,${shape},$,$);`;
  const layer = (members: string) => `#95=IFCPRESENTATIONLAYERASSIGNMENT('L',$,${members},$);`;

  it('keeps the surviving member of a layer whose list has a comment before it', () => {
    const lines = [...wallShape, ...slabShape, slab('#100'), layer('/* note */(#52,#101)')];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(3);
    expect(lines).toContain(layer('(#101)'));
  });

  it('keeps the surviving member of a layer whose list has a comment after it', () => {
    const lines = [...wallShape, ...slabShape, slab('#100'), layer('(#52,#101)/* note */')];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(3);
    expect(lines).toContain(layer('(#101)'));
  });

  it('keeps a shape a kept record names after a comment with an apostrophe', () => {
    const lines = [...wallShape, slab(`/* ' */#50`)];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(0);
    expect(lines).toHaveLength(4);
  });

  it('does not count a #N inside a comment as a reference', () => {
    const lines = [...wallShape, ...slabShape, slab(`/* was #52 */#100`)];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(3);
    expect(lines.some((line) => line.startsWith('#52='))).toBe(false);
  });

  it('indexes a record with a comment in its head, so its shape stays', () => {
    for (const head of ['#60=/* c */', '#60/* c */=', '/* c */#60=']) {
      const lines = [...wallShape, slab('#50', head)];
      expect(withholdOrphanedShapes(lines, new Set([50])), head).toBe(0);
      expect(lines, head).toHaveLength(4);
    }
  });

  it('reads merged ids beyond the source-id limit, so a layer keeps its surviving member', () => {
    const big = (n: number) => 5_000_000_000 + n;
    const lines = [
      `#${big(50)}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${big(51)}));`, `#${big(51)}=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#${big(52)}));`,
      `#${big(52)}=IFCEXTRUDEDAREASOLID($,$,$,1.);`, `#${big(101)}=IFCEXTRUDEDAREASOLID($,$,$,2.);`,
      `#${big(60)}=IFCSLAB('x',$,$,$,$,$,#${big(101)},$,$);`,
      `#${big(95)}=IFCPRESENTATIONLAYERASSIGNMENT('L',$,(#${big(52)},#${big(101)}),$);`,
    ];
    expect(withholdOrphanedShapes(lines, new Set([big(50)]))).toBe(3);
    expect(lines).toContain(`#${big(95)}=IFCPRESENTATIONLAYERASSIGNMENT('L',$,(#${big(101)}),$);`);
  });
});
