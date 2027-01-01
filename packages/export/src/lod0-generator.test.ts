/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { generateLod0 } from './lod0-generator.js';

const IFC_WITH_BOUNDING_BOX = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('lod0.ifc','2026-05-27T00:00:00',$,$,'ifc-lite','ifc-lite',$);
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('project',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCLOCALPLACEMENT($,#11);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((10.,20.,30.));
#20=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));
#31=IFCSHAPEREPRESENTATION($,'Body','BoundingBox',(#32));
#32=IFCBOUNDINGBOX(#20,2.,3.,4.);
#40=IFCWALL('wall-guid',$,'Wall; with semicolon',$,$,#10,#30,$,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;`;

// #2032's sibling: `findAttrIndex` used the IFC4-pinned registry, so an
// IFC4X3-only leaf resolved zero attributes, `ObjectPlacement` came back
// null, and the walk's `continue` dropped the element from the export
// entirely — silently, with no skip reason recorded anywhere.
const IFC4X3_SIGNAL = IFC_WITH_BOUNDING_BOX
  .replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC4X3'))")
  .replace(
    "#40=IFCWALL('wall-guid',$,'Wall; with semicolon',$,$,#10,#30,$,.NOTDEFINED.);",
    "#40=IFCSIGNAL('signal-guid',$,'Signal',$,$,#10,#30,$,$);",
  );

describe('generateLod0', () => {
  it('uses the shared IFC scanner and preserves quoted semicolons in element names', async () => {
    const lod0 = await generateLod0(new TextEncoder().encode(IFC_WITH_BOUNDING_BOX));

    expect(lod0.elements).toHaveLength(1);
    expect(lod0.elements[0]).toMatchObject({
      expressID: 40,
      globalId: 'wall-guid',
      ifcClass: 'IFCWALL',
      name: 'Wall; with semicolon',
      bbox_source: 'shape',
    });
    expect(lod0.elements[0].bbox).toEqual({
      min: [10, 20, 30],
      max: [12, 23, 34],
    });
  });
  it('includes an IFC4X3-only element rather than silently dropping it (#2032 sibling)', async () => {
    const lod0 = await generateLod0(new TextEncoder().encode(IFC4X3_SIGNAL));

    expect(lod0.elements).toHaveLength(1);
    expect(lod0.elements[0]).toMatchObject({
      expressID: 40,
      globalId: 'signal-guid',
      ifcClass: 'IFCSIGNAL',
    });
  });
});

// #5922: an Axis of exactly -X with a `$` RefDirection. The renderer fills
// that RefDirection with (0,0,1) x Axis = (0,-1,0), so local Y is (0,0,1) and
// the 2 x 3 x 4 box spans world X [-4,0], Y [-2,0], Z [0,3].
const IFC_NEG_X_AXIS = IFC_WITH_BOUNDING_BOX
  .replace('#11=IFCAXIS2PLACEMENT3D(#12,$,$);', '#11=IFCAXIS2PLACEMENT3D(#12,#13,$);\n#13=IFCDIRECTION((-1.,0.,0.));')
  .replace('#12=IFCCARTESIANPOINT((10.,20.,30.));', '#12=IFCCARTESIANPOINT((0.,0.,0.));');

describe('generateLod0 - absent RefDirection (#5922)', () => {
  it('places a -X Axis box in the frame the renderer draws', async () => {
    const lod0 = await generateLod0(new TextEncoder().encode(IFC_NEG_X_AXIS));
    expect(lod0.elements).toHaveLength(1);
    const { min, max } = lod0.elements[0].bbox;
    const expected = { min: [-4, -2, 0], max: [0, 0, 3] };
    for (let i = 0; i < 3; i++) {
      expect(min[i]).toBeCloseTo(expected.min[i]!, 9);
      expect(max[i]).toBeCloseTo(expected.max[i]!, 9);
    }
  });
});

/**
 * Every fixture above is METRE-scaled with its bounding-box corner at the local
 * origin — two constants that make the unit multiply and the corner offset
 * IDENTITIES. A mutation sweep confirmed it: deleting `* unitScale` from the
 * coordinate reader and from `IfcBoundingBox.XDim`, and discarding
 * `IfcBoundingBox.Corner` entirely, all left the suite green, as did emitting
 * the bbox min in place of the centroid, flipping the declared output unit to
 * `mm`, and growing the no-representation fallback cube fivefold.
 *
 * A millimetre model with an off-origin corner is the ordinary case in the
 * wild — Revit exports millimetres — and every one of those mutations puts an
 * element in the wrong place, or at 1000x its size, in the LOD0 output another
 * tool consumes.
 */
const IFC_MILLIMETRE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('lod0-mm.ifc','2026-05-27T00:00:00',$,$,'ifc-lite','ifc-lite',$);
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('project',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCLOCALPLACEMENT($,#11);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((10000.,20000.,30000.));
#20=IFCCARTESIANPOINT((1000.,2000.,3000.));
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));
#31=IFCSHAPEREPRESENTATION($,'Body','BoundingBox',(#32));
#32=IFCBOUNDINGBOX(#20,2000.,3000.,4000.);
#40=IFCWALL('wall-mm-guid',$,'MM Wall',$,$,#10,#30,$,.NOTDEFINED.);
#50=IFCWALL('no-shape-guid',$,'No Shape',$,$,#10,$,$,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;`;

describe('generateLod0 — millimetre model with an off-origin bounding box', () => {
  it('applies the length-unit scale to placements, corners and dimensions alike', async () => {
    const lod0 = await generateLod0(new TextEncoder().encode(IFC_MILLIMETRE));
    const wall = lod0.elements.find((e) => e.globalId === 'wall-mm-guid')!;

    // placement (10,20,30) m + corner (1,2,3) m, dims (2,3,4) m.
    // Distinct per axis so a scale dropped on one axis is visible; corner
    // distinct from the placement so neither can stand in for the other.
    expect(wall.bbox.min.map((v) => Number(v.toFixed(6)))).toEqual([11, 22, 33]);
    expect(wall.bbox.max.map((v) => Number(v.toFixed(6)))).toEqual([13, 25, 37]);
    expect(wall.bbox_source).toBe('shape');
  });

  it('reports the centroid as the bbox midpoint, not a corner', async () => {
    const lod0 = await generateLod0(new TextEncoder().encode(IFC_MILLIMETRE));
    const wall = lod0.elements.find((e) => e.globalId === 'wall-mm-guid')!;
    // Asymmetric about the origin on every axis, so min/max/midpoint all differ.
    expect(wall.centroid.map((v) => Number(v.toFixed(6)))).toEqual([12, 23.5, 35]);
  });

  it('declares metres regardless of the source file unit', async () => {
    const lod0 = await generateLod0(new TextEncoder().encode(IFC_MILLIMETRE));
    expect(lod0.units).toBe('m');
    expect(lod0.lod).toBe(0);
    expect(lod0.schema).toBe('ifc-lite-geometry');
  });

  it('falls back to a 0.2 m cube at the placement for an element with no representation', async () => {
    // The untested third state: `Representation` is `$`, so there is no shape
    // bbox to find and the fallback branch is the only thing that runs.
    const lod0 = await generateLod0(new TextEncoder().encode(IFC_MILLIMETRE));
    const bare = lod0.elements.find((e) => e.globalId === 'no-shape-guid')!;

    expect(bare.bbox_source).toBe('fallback');
    expect(bare.bbox.min.map((v) => Number(v.toFixed(6)))).toEqual([9.9, 19.9, 29.9]);
    expect(bare.bbox.max.map((v) => Number(v.toFixed(6)))).toEqual([10.1, 20.1, 30.1]);
  });
});

// #7790: a placement chain with a PlacementRelTo cycle overflowed the stack.
describe('generateLod0 - PlacementRelTo cycles (#7790)', () => {
  const withPlacement = (placements: string) =>
    IFC_WITH_BOUNDING_BOX.replace('#10=IFCLOCALPLACEMENT($,#11);', placements);

  it('refuses and reports an element whose placement references itself', async () => {
    const ifc = withPlacement('#10=IFCLOCALPLACEMENT(#10,#11);');
    const lod0 = await generateLod0(new TextEncoder().encode(ifc));
    expect(lod0.elements).toHaveLength(0);
    expect(lod0.skipped).toEqual([
      { expressID: 40, reason: expect.stringContaining('PlacementRelTo cycle') },
    ]);
  });

  it('refuses a two-placement cycle and an element chained into it', async () => {
    const ifc = withPlacement('#10=IFCLOCALPLACEMENT(#50,#11);\n#50=IFCLOCALPLACEMENT(#10,#11);')
      .replace('#10=IFCLOCALPLACEMENT(#50,#11);', '#10=IFCLOCALPLACEMENT(#50,#11);\n#41=IFCWALL(\'w2\',$,\'Other\',$,$,#10,#30,$,.NOTDEFINED.);');
    const lod0 = await generateLod0(new TextEncoder().encode(ifc));
    expect(lod0.elements).toHaveLength(0);
    expect(lod0.skipped?.map((s) => s.expressID).sort()).toEqual([40, 41]);
  });

  it('a long acyclic chain composes iteratively (no recursion limit)', async () => {
    const n = 20000;
    // #10 sits at the end of a chain of n placements rooted at #1000.
    let chain = `#10=IFCLOCALPLACEMENT(#${1000 + n - 1},#11);\n#1000=IFCLOCALPLACEMENT($,#11);`;
    for (let i = 1; i < n; i++) chain += `\n#${1000 + i}=IFCLOCALPLACEMENT(#${1000 + i - 1},#11);`;
    const lod0 = await generateLod0(new TextEncoder().encode(withPlacement(chain)));
    expect(lod0.elements).toHaveLength(1);
    expect(lod0.skipped).toBeUndefined();
  });
});

// #14634: a file merged from two models keeps both projects, each with its own length unit. The same box is in both,
// written once in metres and once in millimetres.
describe('generateLod0 - projects with different length units (#14634)', () => {
  const project = (o: number, unit: string, k: number) => {
    const n = (v: number) => `${v * k}.`;
    return `#${o + 1}=IFCPROJECT('project${o}',$,'P',$,$,$,$,$,#${o + 2});
#${o + 2}=IFCUNITASSIGNMENT((#${o + 3}));
#${o + 3}=IFCSIUNIT(*,.LENGTHUNIT.,${unit},.METRE.);
#${o + 4}=IFCSITE('site${o}',$,'S',$,$,$,$,$,$,$,$,$,$,$);
#${o + 5}=IFCRELAGGREGATES('agg${o}',$,$,$,#${o + 1},(#${o + 4}));
#${o + 6}=IFCRELCONTAINEDINSPATIALSTRUCTURE('cont${o}',$,$,$,(#${o + 40}),#${o + 4});
#${o + 10}=IFCLOCALPLACEMENT($,#${o + 11});
#${o + 11}=IFCAXIS2PLACEMENT3D(#${o + 12},$,$);
#${o + 12}=IFCCARTESIANPOINT((${n(10)},${n(20)},${n(30)}));
#${o + 20}=IFCCARTESIANPOINT((0.,0.,0.));
#${o + 30}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${o + 31}));
#${o + 31}=IFCSHAPEREPRESENTATION($,'Body','BoundingBox',(#${o + 32}));
#${o + 32}=IFCBOUNDINGBOX(#${o + 20},${n(2)},${n(3)},${n(4)});
#${o + 40}=IFCWALL('wall${o}',$,'W',$,$,#${o + 10},#${o + 30},$,.NOTDEFINED.);`;
  };
  const [head, tail] = [IFC_WITH_BOUNDING_BOX.split('#1=')[0], 'ENDSEC;\nEND-ISO-10303-21;'];

  it.each([
    ['metres first', '$', 1, '.MILLI.', 1000],
    ['millimetres first', '.MILLI.', 1000, '$', 1],
  ])('places and sizes the element of each project in its own unit: %s', async (_name, unitA, kA, unitB, kB) => {
    const text = `${head}${project(0, unitA, kA)}\n${project(100, unitB, kB)}\n${tail}`;
    const lod0 = await generateLod0(new TextEncoder().encode(text));
    const walls = lod0.elements.filter((el) => el.ifcClass === 'IFCWALL');
    expect(walls.map((el) => el.expressID)).toEqual([40, 140]);
    for (const wall of walls) {
      expect(wall.bbox).toEqual({ min: [10, 20, 30], max: [12, 23, 34] });
      expect([wall.transform[3], wall.transform[7], wall.transform[11], wall.transform[12], wall.transform[13], wall.transform[14]]
        .filter((v) => v !== 0)).toEqual([10, 20, 30]);
    }
  });
});
