/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `extractGridAxesForStorey` (#6232 D3): the design-grid axes a storey shows,
 * in storey-local metres, from a FILE (a millimetre model, the grid contained
 * in the building above the storey, placed turned, one axis a polyline and one
 * an IfcTrimmedCurve over an IfcLine) and from grids AUTHORED this session
 * (`addGridToStore`), through the same overlay-aware reader.
 */

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { addGridToStore, rectangularGridAxes } from './grid.js';
import { extractGridAxesForStorey } from './extract-grids.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';

const parse = async (text: string) => new IfcParser().parseColumnar(
  new TextEncoder().encode(text).buffer as ArrayBuffer,
  { disableWorkerScan: true },
);

/**
 * A millimetre model: building #40, storey #50 at (1000, 2000) mm, and a grid
 * contained in the BUILDING (not the storey), placed at (500, 0) and turned 90°
 * (its X runs along storey +Y). Axis '1' is a polyline (0,0)->(0,8000) in the
 * grid's frame; axis 'A' an IfcTrimmedCurve over the line through (0,3000)
 * along +X, trimmed by parameters 0 and 6000.
 */
const FILE_GRID = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#20),#30);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#40=IFCBUILDING('1hQBAVPOr5VxhS3Jl0O47h',$,'B',$,$,#45,$,$,.ELEMENT.,$,$,$);
#45=IFCLOCALPLACEMENT($,#46);
#46=IFCAXIS2PLACEMENT3D(#47,$,$);
#47=IFCCARTESIANPOINT((0.,0.,0.));
#50=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#51,$,$,.ELEMENT.,0.);
#51=IFCLOCALPLACEMENT(#45,#52);
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#53=IFCCARTESIANPOINT((1000.,2000.,0.));
#60=IFCLOCALPLACEMENT(#51,#61);
#61=IFCAXIS2PLACEMENT3D(#62,$,#63);
#62=IFCCARTESIANPOINT((500.,0.,0.));
#63=IFCDIRECTION((0.,1.,0.));
#70=IFCCARTESIANPOINT((0.,0.));
#71=IFCCARTESIANPOINT((0.,8000.));
#72=IFCPOLYLINE((#70,#71));
#73=IFCGRIDAXIS('1',#72,.T.);
#74=IFCCARTESIANPOINT((0.,3000.));
#75=IFCDIRECTION((1.,0.));
#76=IFCVECTOR(#75,1.);
#77=IFCLINE(#74,#76);
#78=IFCTRIMMEDCURVE(#77,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(6000.)),.T.,.PARAMETER.);
#79=IFCGRIDAXIS('A',#78,.T.);
#80=IFCGRID('3hQBAVPOr5VxhS3Jl0O47h',$,'Grid',$,$,#60,$,(#73),(#79),$,.RECTANGULAR.);
#90=IFCRELAGGREGATES('4hQBAVPOr5VxhS3Jl0O47h',$,$,$,#1,(#40));
#91=IFCRELAGGREGATES('5hQBAVPOr5VxhS3Jl0O47h',$,$,$,#40,(#50));
#92=IFCRELCONTAINEDINSPATIALSTRUCTURE('6hQBAVPOr5VxhS3Jl0O47h',$,$,$,(#80),#40);
ENDSEC;
END-ISO-10303-21;
`;

const round = (p: readonly number[]) => p.map((v) => Math.round(v * 1e6) / 1e6);

describe('extractGridAxesForStorey: a file grid (#6232 D3)', () => {
  const unplacedGrid = FILE_GRID.replace("$,$,#60,$,(#73),(#79)", "$,$,$,$,(#73),(#79)");

  it('refuses an unplaced grid on a translated storey instead of inventing local axes (#6511 review)', async () => {
    const result = extractGridAxesForStorey(await parse(unplacedGrid), 50);
    expect(result.gridIds).toEqual([80]);
    expect(result.axes).toEqual([]);
    expect(result.skippedAxes).toBe(2);
  });

  it('refuses an unplaced grid when the containing storey record cannot be read (#6511 review)', async () => {
    const source = unplacedGrid.replace(/^#50=IFCBUILDINGSTOREY.*\n/m, '');
    const result = extractGridAxesForStorey(await parse(source), 50);
    expect(result.gridIds).toEqual([80]);
    expect(result.axes).toEqual([]);
    expect(result.skippedAxes).toBe(2);
  });

  it('keeps identity axes when both grid and readable storey omit ObjectPlacement (#6511 review)', async () => {
    const source = unplacedGrid.replace("'L0',$,$,#51,$,$", "'L0',$,$,$,$,$");
    const result = extractGridAxesForStorey(await parse(source), 50);
    expect(result.skippedAxes).toBe(0);
    expect(result.axes.map(axis => [axis.AxisTag, round(axis.a), round(axis.b)])).toEqual([
      ['1', [0, 0], [0, 8]], ['A', [0, 3], [6, 3]],
    ]);
  });

  it("reads a building-level grid's axes in storey-local metres through its turned placement", async () => {
    const store = await parse(FILE_GRID);
    const { axes, gridIds, skippedAxes } = extractGridAxesForStorey(store, 50);
    expect(gridIds).toEqual([80]);
    expect(skippedAxes).toBe(0);
    const byTag = new Map(axes.map((a) => [a.AxisTag, a]));
    // Grid-frame (0,0)->(0,8) m at grid origin (0.5, 0) turned 90°: X -> +Y, Y -> -X.
    expect(round(byTag.get('1')!.a)).toEqual([0.5, 0]);
    expect(round(byTag.get('1')!.b)).toEqual([-7.5, 0]);
    expect(byTag.get('1')!.family).toBe('U');
    // The trimmed line (0,3)->(6,0..) in the grid frame: (-2.5, 0) -> (-2.5, 6).
    expect(round(byTag.get('A')!.a)).toEqual([-2.5, 0]);
    expect(round(byTag.get('A')!.b)).toEqual([-2.5, 6]);
    expect(byTag.get('A')!.family).toBe('V');
  });

  it('offers nothing for a storey with no grid above or on it', async () => {
    const store = await parse(FILE_GRID.replace('#92=IFCRELCONTAINEDINSPATIALSTRUCTURE(\'6hQBAVPOr5VxhS3Jl0O47h\',$,$,$,(#80),#40);', ''));
    expect(extractGridAxesForStorey(store, 50).axes).toEqual([]);
  });

  it('shows a grid contained in a sibling storey on this storey too (#12775)', async () => {
    // L0 (#50) is at (1, 2) m; L1 (#55) has a distinct placement at (4, -0.5, 3) m
    // (offset (+3, -2.5) m from L0) and anchors the 90°-turned grid (#60 -> #56).
    const source = FILE_GRID
      .replace('#60=IFCLOCALPLACEMENT(#51,#61);', '#60=IFCLOCALPLACEMENT(#56,#61);')
      .replace("#92=IFCRELCONTAINEDINSPATIALSTRUCTURE('6hQBAVPOr5VxhS3Jl0O47h',$,$,$,(#80),#40);",
        "#92=IFCRELCONTAINEDINSPATIALSTRUCTURE('6hQBAVPOr5VxhS3Jl0O47h',$,$,$,(#80),#55);")
      .replace("#91=IFCRELAGGREGATES('5hQBAVPOr5VxhS3Jl0O47h',$,$,$,#40,(#50));",
        [
          "#58=IFCCARTESIANPOINT((4000.,-500.,3000.));",
          "#57=IFCAXIS2PLACEMENT3D(#58,$,$);",
          "#56=IFCLOCALPLACEMENT(#45,#57);",
          "#55=IFCBUILDINGSTOREY('8hQBAVPOr5VxhS3Jl0O47h',$,'L1',$,$,#56,$,$,.ELEMENT.,3000.);",
          "#91=IFCRELAGGREGATES('5hQBAVPOr5VxhS3Jl0O47h',$,$,$,#40,(#50,#55));",
        ].join('\n'));
    const store = await parse(source);

    // On L1 (#55), the grid sits at (0.5, 0) turned 90°: (gx, gy) -> (0.5 - gy, gx).
    const onL1 = extractGridAxesForStorey(store, 55);
    expect(onL1.gridIds).toEqual([80]);
    expect(onL1.skippedAxes).toBe(0);
    expect(onL1.axes).toHaveLength(2);
    const l1ByTag = new Map(onL1.axes.map((a) => [a.AxisTag, [round(a.a), round(a.b)]]));
    expect(l1ByTag.get('1')).toEqual([[0.5, 0], [-7.5, 0]]);
    expect(l1ByTag.get('A')).toEqual([[-2.5, 0], [-2.5, 6]]);

    // On L0 (#50), L1's frame is shifted by (+3, -2.5) m relative to L0.
    const onL0 = extractGridAxesForStorey(store, 50);
    expect(onL0.gridIds).toEqual([80]);
    expect(onL0.skippedAxes).toBe(0);
    expect(onL0.axes).toHaveLength(2);
    const l0ByTag = new Map(onL0.axes.map((a) => [a.AxisTag, [round(a.a), round(a.b)]]));
    expect(l0ByTag.get('1')).toEqual([[3.5, -2.5], [-4.5, -2.5]]);
    expect(l0ByTag.get('A')).toEqual([[0.5, -2.5], [0.5, 3.5]]);
  });

  it('skips a bent polyline axis instead of inventing a straight snap line (#6511 review)', async () => {
    const bent = FILE_GRID.replace('#72=IFCPOLYLINE((#70,#71));', '#69=IFCCARTESIANPOINT((3000.,4000.));\n#72=IFCPOLYLINE((#70,#69,#71));')
      .replace('.RECTANGULAR.', '.IRREGULAR.');
    const { axes, skippedAxes } = extractGridAxesForStorey(await parse(bent), 50);
    expect(axes.map((axis) => axis.AxisTag)).toEqual(['A']);
    expect(skippedAxes).toBe(1);
  });

  it('keeps a straight polyline with an intermediate collinear point (#6511 review)', async () => {
    const straight = FILE_GRID.replace('#72=IFCPOLYLINE((#70,#71));', '#69=IFCCARTESIANPOINT((0.,4000.));\n#72=IFCPOLYLINE((#70,#69,#71));');
    const { axes, skippedAxes } = extractGridAxesForStorey(await parse(straight), 50);
    expect(skippedAxes).toBe(0);
    const axis = axes.find((item) => item.AxisTag === '1');
    expect(axis).toBeDefined();
    if (!axis) throw new Error('Expected the straight axis');
    expect(round(axis.a)).toEqual([0.5, 0]);
    expect(round(axis.b)).toEqual([-7.5, 0]);
  });

  it('skips an axis that extends beyond its endpoint before backtracking (#6511 review)', async () => {
    const backtracking = FILE_GRID.replace('#72=IFCPOLYLINE((#70,#71));', '#69=IFCCARTESIANPOINT((0.,12000.));\n#72=IFCPOLYLINE((#70,#69,#71));')
      .replace('.RECTANGULAR.', '.IRREGULAR.');
    const { axes, skippedAxes } = extractGridAxesForStorey(await parse(backtracking), 50);
    expect(axes.map((axis) => axis.AxisTag)).toEqual(['A']);
    expect(skippedAxes).toBe(1);
  });
});

describe('indexed polycurve axes, as Revit exports them (#14108)', () => {
  /** Axis '1' drawn as an IfcIndexedPolyCurve over the given point list. */
  const indexed = (list: string, segments = '$') => FILE_GRID.replace('#72=IFCPOLYLINE((#70,#71));',
    `#69=${list};\n#72=IFCINDEXEDPOLYCURVE(#69,${segments},.F.);`);
  const line = 'IFCCARTESIANPOINTLIST2D(((0.,0.),(0.,8000.)))';
  /** `count` points along the same segment. */
  function straightRows(count: number): string {
    return Array.from({ length: count }, (_, i) => `(0.,${((8000 * i) / (count - 1)).toFixed(3)})`).join(',');
  }

  it.each([
    ['2D list', line],
    ['3D list', 'IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,8000.,0.)))'],
    ['collinear middle point', 'IFCCARTESIANPOINTLIST2D(((0.,0.),(0.,4000.),(0.,8000.)))'],
    ['list as long as the cap', `IFCCARTESIANPOINTLIST2D((${straightRows(4096)}))`],
  ])('reads the same segment as the polyline axis from a %s', async (_label, list) => {
    const { axes, skippedAxes } = extractGridAxesForStorey(await parse(indexed(list)), 50);
    expect(skippedAxes).toBe(0);
    const axis = axes.find((item) => item.AxisTag === '1');
    expect(axis && [round(axis.a), round(axis.b)]).toEqual([[0.5, 0], [-7.5, 0]]);
  });

  it.each([
    ['a bent run', indexed('IFCCARTESIANPOINTLIST2D(((0.,0.),(3000.,4000.),(0.,8000.)))')],
    ['a segment over part of a straight list',
      indexed('IFCCARTESIANPOINTLIST2D(((0.,0.),(0.,4000.),(0.,8000.)))', '(IFCLINEINDEX((2,3)))')],
    ['an arc segment', indexed('IFCCARTESIANPOINTLIST2D(((0.,0.),(3000.,4000.),(0.,8000.)))', '(IFCARCINDEX((1,2,3)))')],
    ['one point', indexed('IFCCARTESIANPOINTLIST2D(((0.,0.)))')],
    ['a 3D row without Z', indexed('IFCCARTESIANPOINTLIST3D(((0.,0.),(0.,8000.)))')],
    ['a 3D row with a null Z', indexed('IFCCARTESIANPOINTLIST3D(((0.,0.,$),(0.,8000.,0.)))')],
    ['a 3D row with an infinite Z', indexed('IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,8000.,1.E309)))')],
    ['a 3D middle row with an infinite Z', indexed('IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,4000.,1.E309),(0.,8000.,0.)))')],
    ['a Z the f32 renderer cannot hold', indexed('IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,8000.,1.E39)))')],
    ['a 2D row with three values', indexed('IFCCARTESIANPOINTLIST2D(((0.,0.,0.),(0.,8000.,0.)))')],
    ['more points than the cap', indexed(`IFCCARTESIANPOINTLIST2D((${straightRows(4097)}))`)],
    ['a polyline with more points than the cap',
      FILE_GRID.replace('#72=IFCPOLYLINE((#70,#71));', `#72=IFCPOLYLINE((${'#70,'.repeat(4096)}#71));`)],
  ])('skips and counts %s instead of inventing a snap line', async (_label, text) => {
    const { axes, skippedAxes } = extractGridAxesForStorey(await parse(text), 50);
    expect(axes.map((axis) => axis.AxisTag)).toEqual(['A']);
    expect(skippedAxes).toBe(1);
  });
});

describe('trimmed grid lines require a readable typed basis (#6511 / #6232)', () => {
  const malformed = [
    ['missing magnitude', '#76=IFCVECTOR(#75,1.);', '#76=IFCVECTOR(#75,$);'],
    ['nonfinite magnitude', '#76=IFCVECTOR(#75,1.);', '#76=IFCVECTOR(#75,1.E309);'],
    ['zero magnitude', '#76=IFCVECTOR(#75,1.);', '#76=IFCVECTOR(#75,0.);'],
    ['negative magnitude', '#76=IFCVECTOR(#75,1.);', '#76=IFCVECTOR(#75,-1.);'],
    ['wrong vector class', '#76=IFCVECTOR(#75,1.);', '#76=IFCDIRECTION(#75,1.);'],
    ['wrong orientation class', '#75=IFCDIRECTION((1.,0.));', '#75=IFCCARTESIANPOINT((1.,0.));'],
    ['missing orientation', '#76=IFCVECTOR(#75,1.);', '#76=IFCVECTOR(#999999,1.);'],
    ['zero orientation', '#75=IFCDIRECTION((1.,0.));', '#75=IFCDIRECTION((0.,0.));'],
    ['nonfinite orientation', '#75=IFCDIRECTION((1.,0.));', '#75=IFCDIRECTION((1.E309,0.));'],
    ['wrong orientation dimension', '#75=IFCDIRECTION((1.,0.));', '#75=IFCDIRECTION((1.,0.,1.));'],
    ['wrong origin dimension', '#74=IFCCARTESIANPOINT((0.,3000.));', '#74=IFCCARTESIANPOINT((0.,3000.,1.));'],
  ] as const;

  function pointTrims(text: string): string {
    return text.replace('#78=IFCTRIMMEDCURVE(#77,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(6000.)),.T.,.PARAMETER.);',
      '#81=IFCCARTESIANPOINT((6000.,3000.));\n#78=IFCTRIMMEDCURVE(#77,(#74),(#81),.T.,.CARTESIAN.);');
  }

  for (const trims of ['parameter', 'point'] as const) {
    it.each(malformed)(`${trims} trims refuse %s without dropping the valid U axis`, async (_label, before, after) => {
      const text = (trims === 'point' ? pointTrims(FILE_GRID) : FILE_GRID).replace(before, after);
      const { axes, skippedAxes } = extractGridAxesForStorey(await parse(text), 50);
      expect(axes.map((axis) => axis.AxisTag)).toEqual(['1']);
      expect(axes.map((axis) => [round(axis.a), round(axis.b)])).toEqual([[[0.5, 0], [-7.5, 0]]]);
      expect(skippedAxes).toBe(1);
    });
  }

  it.each(['4.', '1.E-310'])('parameter trims normalize legitimate 2D direction %s and apply vector magnitude once', async (ratio) => {
    const text = FILE_GRID.replace('#75=IFCDIRECTION((1.,0.));', `#75=IFCDIRECTION((${ratio},0.));`)
      .replace('#76=IFCVECTOR(#75,1.);', '#76=IFCVECTOR(#75,2.);');
    const { axes, skippedAxes } = extractGridAxesForStorey(await parse(text), 50);
    const axis = axes.find((item) => item.AxisTag === 'A');
    expect(axis).toBeDefined();
    expect([round(axis!.a), round(axis!.b)]).toEqual([[-2.5, 0], [-2.5, 12]]);
    expect(skippedAxes).toBe(0);
  });

  it.each([
    ['nonfinite trim parameter', FILE_GRID.replace('IFCPARAMETERVALUE(6000.)', 'IFCPARAMETERVALUE(1.E309)')],
    ['overflowed endpoint', FILE_GRID.replace('#76=IFCVECTOR(#75,1.);', '#76=IFCVECTOR(#75,1.E308);')],
  ])('refuses a %s instead of offering nonfinite snap coordinates', async (_label, text) => {
    const { axes, skippedAxes } = extractGridAxesForStorey(await parse(text), 50);
    expect(axes.map((axis) => axis.AxisTag)).toEqual(['1']);
    expect(skippedAxes).toBe(1);
  });

  it('point trims retain their authored endpoints with a valid 2D basis', async () => {
    const { axes, skippedAxes } = extractGridAxesForStorey(await parse(pointTrims(FILE_GRID)), 50);
    const axis = axes.find((item) => item.AxisTag === 'A');
    expect(axis).toBeDefined();
    expect([round(axis!.a), round(axis!.b)]).toEqual([[-2.5, 0], [-2.5, 6]]);
    expect(skippedAxes).toBe(0);
  });
});

describe('extractGridAxesForStorey: an authored grid (#6232 D3)', () => {
  const SAMPLE = new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url);

  async function session() {
    const bytes = await readFile(SAMPLE);
    const store = await new IfcParser().parseColumnar(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);
    return { store, view, editor, anchor: resolveSpatialAnchor(store, 42, view) };
  }

  it('finds the axes addGridToStore wrote, tagged, at the grid position, and drops them with the grid', async () => {
    const { store, view, editor, anchor } = await session();
    expect(extractGridAxesForStorey(store, 42, view).axes).toEqual([]);
    const grid = addGridToStore(editor, anchor, {
      Position: [2, 3, 0],
      ...rectangularGridAxes({ UOffsets: [0, 6], VOffsets: [0, 4, 8], Overhang: 1 }),
    });
    const { axes, gridIds } = extractGridAxesForStorey(store, 42, view);
    expect(gridIds).toEqual([grid.gridId]);
    expect(axes.map((a) => `${a.family}${a.AxisTag}`)).toEqual(['U1', 'U2', 'VA', 'VB', 'VC']);
    // U axis '2' is the line x = 6 in the grid frame, y from -1 to 9: storey-local (8, 2) -> (8, 12).
    const u2 = axes.find((a) => a.AxisTag === '2')!;
    expect(round(u2.a)).toEqual([8, 2]);
    expect(round(u2.b)).toEqual([8, 12]);
    const vc = axes.find((a) => a.AxisTag === 'C')!;
    expect(round(vc.a)).toEqual([1, 11]);
    expect(round(vc.b)).toEqual([9, 11]);

    editor.removeEntity(grid.gridId);
    expect(extractGridAxesForStorey(store, 42, view).axes).toEqual([]);
  });

  it('honours an overlay SameSense edit: a .F. axis returns its ends swapped, a .T. one is unchanged (#8159)', async () => {
    const { store, view, editor, anchor } = await session();
    const grid = addGridToStore(editor, anchor, {
      Position: [2, 3, 0],
      ...rectangularGridAxes({ UOffsets: [0, 6], VOffsets: [0, 4], Overhang: 1 }),
    });
    const ends = () => Object.fromEntries(
      extractGridAxesForStorey(store, 42, view).axes.map((a) => [`${a.family}${a.AxisTag}`, [round(a.a), round(a.b)]]),
    );
    const before = ends();
    expect(before.U2).toEqual([[8, 2], [8, 8]]);
    editor.setPositionalAttribute(grid.uAxisIds[1], 2, false);
    editor.setPositionalAttribute(grid.vAxisIds[0], 2, false);
    const after = ends();
    expect(after.U2).toEqual([before.U2[1], before.U2[0]]);
    expect(after.VA).toEqual([before.VA[1], before.VA[0]]);
    expect(after.U1).toEqual(before.U1);
    expect(after.VB).toEqual(before.VB);
    editor.setPositionalAttribute(grid.uAxisIds[1], 2, true);
    expect(ends().U2).toEqual(before.U2);
  });
});


describe('grid placement orientation refuses unreadable frames (#6511 / #6232)', () => {
  const malformed = [
    ['missing RefDirection', '#61=IFCAXIS2PLACEMENT3D(#62,$,#999999);'],
    ['zero RefDirection', '#61=IFCAXIS2PLACEMENT3D(#62,$,#63);', '#63=IFCDIRECTION((0.,0.,0.));'],
    ['incomplete RefDirection', '#61=IFCAXIS2PLACEMENT3D(#62,$,#63);', '#63=IFCDIRECTION((0.,1.));'],
    ['oversized RefDirection', '#61=IFCAXIS2PLACEMENT3D(#62,$,#63);', '#63=IFCDIRECTION((0.,1.,0.,0.));'],
    ['wrong RefDirection class', '#61=IFCAXIS2PLACEMENT3D(#62,$,#63);', '#63=IFCCARTESIANPOINT((0.,1.,0.));'],
    ['nonfinite RefDirection', '#61=IFCAXIS2PLACEMENT3D(#62,$,#63);', '#63=IFCDIRECTION((0.,1.E309,0.));'],
    ['parallel RefDirection', '#61=IFCAXIS2PLACEMENT3D(#62,$,#63);', '#63=IFCDIRECTION((0.,0.,1.));'],
    ['missing Axis', '#61=IFCAXIS2PLACEMENT3D(#62,#999999,#63);'],
    ['zero Axis', '#61=IFCAXIS2PLACEMENT3D(#62,#94,#63);', '#94=IFCDIRECTION((0.,0.,0.));'],
    ['incomplete Axis', '#61=IFCAXIS2PLACEMENT3D(#62,#94,#63);', '#94=IFCDIRECTION((0.,0.));'],
    ['nonplanar Axis', '#61=IFCAXIS2PLACEMENT3D(#62,#94,#63);', '#94=IFCDIRECTION((1.,0.,1.));'],
  ] as const;

  function altered(placement: string, direction?: string): string {
    let text = FILE_GRID.replace('#61=IFCAXIS2PLACEMENT3D(#62,$,#63);', placement);
    if (direction) text = direction.startsWith('#63=')
      ? text.replace('#63=IFCDIRECTION((0.,1.,0.));', direction)
      : text.replace('ENDSEC;\nEND-ISO-10303-21;', `${direction}\nENDSEC;\nEND-ISO-10303-21;`);
    return text;
  }

  it.each(malformed)('refuses explicit %s instead of inventing straight snap axes', async (_label, placement, direction?: string) => {
    const result = extractGridAxesForStorey(await parse(altered(placement, direction)), 50);
    expect(result.axes).toEqual([]);
    expect(result.skippedAxes).toBe(2);
  });

  it('omitted optional Axis and RefDirection retain the canonical default orientation', async () => {
    const axes = extractGridAxesForStorey(await parse(altered('#61=IFCAXIS2PLACEMENT3D(#62,$,$);')), 50).axes;
    expect(axes.map((axis) => [axis.AxisTag, round(axis.a), round(axis.b)])).toEqual([
      ['1', [0.5, 0], [0.5, 8]], ['A', [0.5, 3], [6.5, 3]],
    ]);
  });

  it('an unreadable intermediate placement cannot succeed with its partial child frame', async () => {
    const text = FILE_GRID.replace('#60=IFCLOCALPLACEMENT(#51,#61);', '#60=IFCLOCALPLACEMENT(#900,#61);')
      .replace('ENDSEC;\nEND-ISO-10303-21;', '#900=IFCLOCALPLACEMENT(#51,#901);\n#901=IFCAXIS2PLACEMENT3D(#22,$,#999999);\nENDSEC;\nEND-ISO-10303-21;');
    expect(extractGridAxesForStorey(await parse(text), 50).axes).toEqual([]);
  });

  it('an unreadable storey frame cannot succeed with coordinates in its parent frame', async () => {
    const text = FILE_GRID.replace('#60=IFCLOCALPLACEMENT(#51,#61);', '#60=IFCLOCALPLACEMENT(#45,#61);')
      .replace('#52=IFCAXIS2PLACEMENT3D(#53,$,$);', '#52=IFCAXIS2PLACEMENT3D(#53,$,#999999);');
    expect(extractGridAxesForStorey(await parse(text), 50).axes).toEqual([]);
  });

  it('live direction edits and deletion refuse the same source-backed placement, and clearing them restores its axes', async () => {
    const store = await parse(FILE_GRID);
    const view = new MutablePropertyView(null, 'm');
    const before = extractGridAxesForStorey(store, 50, view).axes;
    expect(before).toHaveLength(2);
    view.setPositionalAttribute(63, 0, [0, 1]);
    expect(extractGridAxesForStorey(store, 50, view).axes).toEqual([]);
    view.removePositionalMutation(63, 0);
    expect(extractGridAxesForStorey(store, 50, view).axes).toEqual(before);
    view.deleteEntity(63);
    expect(extractGridAxesForStorey(store, 50, view).axes).toEqual([]);
    view.restoreFromTombstone(63);
    expect(extractGridAxesForStorey(store, 50, view).axes).toEqual(before);
    view.setEntityType(63, 'IfcCartesianPoint', undefined, 'IfcDirection', true);
    expect(extractGridAxesForStorey(store, 50, view).axes).toEqual([]);
    view.removeTypeMutation(63);
    expect(extractGridAxesForStorey(store, 50, view).axes).toEqual(before);
  });
});

describe('extractGridAxesForStorey: IfcGridAxis.SameSense (#8159)', () => {
  // Grid placed at (500,0) and turned 90 degrees, storey at (1000,2000) mm:
  // axis '1' is (0.5,0)->(-7.5,0) and axis 'A' (-2.5,0)->(-2.5,6) as authored.
  const ends = async (text: string) => {
    const axes = extractGridAxesForStorey(await parse(text), 50).axes;
    return Object.fromEntries(axes.map((axis) => [axis.AxisTag, [round(axis.a), round(axis.b)]]));
  };
  it('swaps the ends of a polyline axis whose SameSense is .F., and not its neighbour', async () => {
    const result = await ends(FILE_GRID.replace("#73=IFCGRIDAXIS('1',#72,.T.);", "#73=IFCGRIDAXIS('1',#72,.F.);"));
    expect(result['1']).toEqual([[-7.5, 0], [0.5, 0]]);
    expect(result.A).toEqual([[-2.5, 0], [-2.5, 6]]);
  });
  it('leaves .T. axes unchanged', async () => {
    const result = await ends(FILE_GRID);
    expect(result['1']).toEqual([[0.5, 0], [-7.5, 0]]);
    expect(result.A).toEqual([[-2.5, 0], [-2.5, 6]]);
  });
  it('swaps a trimmed-line axis whose SameSense is .F.', async () => {
    const result = await ends(FILE_GRID.replace("#79=IFCGRIDAXIS('A',#78,.T.);", "#79=IFCGRIDAXIS('A',#78,.F.);"));
    expect(result.A).toEqual([[-2.5, 6], [-2.5, 0]]);
    expect(result['1']).toEqual([[0.5, 0], [-7.5, 0]]);
  });
});

describe('extractGridAxesForStorey: structural overlay views', () => {
  it('honors named attribute edits from structural overlay views without instanceof MutablePropertyView', async () => {
    const store = await parse(FILE_GRID);
    const view = new MutablePropertyView(null, 'm');
    view.setAttribute(73, 'AxisTag', '1B');
    const structuralOverlay = {
      isDeleted: (id: number) => view.isDeleted(id),
      getNewEntities: () => view.getNewEntities(),
      getNewEntity: (id: number) => view.getNewEntity(id),
      getEntityTypeMutation: (id: number) => view.getEntityTypeMutation(id),
      getAttributeMutationsForEntity: (id: number) => view.getAttributeMutationsForEntity(id),
      getPositionalMutationsForEntity: (id: number) => view.getPositionalMutationsForEntity(id),
    };
    const structuralAxes = extractGridAxesForStorey(store, 50, structuralOverlay).axes;
    expect(structuralAxes.map((axis) => axis.AxisTag)).toEqual(['1B', 'A']);

    const positionalOverlay = {
      getNewEntities: () => [],
      getPositionalMutationsForEntity: (id: number) => (id === 73 ? new Map([[0, '1C']]) : null),
    };
    const positionalAxes = extractGridAxesForStorey(store, 50, positionalOverlay).axes;
    expect(positionalAxes.map((axis) => axis.AxisTag)).toEqual(['1C', 'A']);
  });
});
