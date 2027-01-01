/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcError, open } from '../index.js';
import { fileOf } from '../model.js';
import type { Model, Part } from '../types/model.js';

const ID = { wall: '000000000000000000Wall', stair: '00000000000000000Stair', flight: '0000000000000000Flight', room: '000000000000000000Room', hole: '000000000000000000Hole', type: '00000000000000WallType', storey: '00000000000000000Storey'.slice(-22) };

interface Options { at?: readonly [number, number, number]; unit?: string; only?: 'type'; schema?: string }

/** A wall with a hole, a stair of one flight, a room and a wall type with a shape that nobody uses. Each is a box of 2 x 1 x 3 m with a corner at `at`. */
function boxes({ at = [0, 0, 0], unit = '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', only, schema = 'IFC4' }: Options = {}): Uint8Array {
  const point = (p: readonly number[]) => `(${p.map((n) => (Number.isInteger(n) ? `${n}.` : String(n))).join(',')})`;
  const element = only ? '' : `
#40=IFCWALL('${ID.wall}',$,'Wall',$,$,#21,#33,$,$);
#41=IFCSTAIR('${ID.stair}',$,'Stair',$,$,#21,$,$,$);
#42=IFCSTAIRFLIGHT('${ID.flight}',$,'Flight',$,$,#21,#33,$,$,$,$,$,$);
#43=IFCSPACE('${ID.room}',$,'Room',$,$,#21,#33,$,.ELEMENT.,$,$);
#44=IFCOPENINGELEMENT('${ID.hole}',$,'Hole',$,$,#23,#38,$,$);
#50=IFCRELVOIDSELEMENT('0000000000000000000R50',$,$,$,#40,#44);
#51=IFCRELAGGREGATES('0000000000000000000R51',$,$,$,#41,(#42));
#52=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000R52',$,$,$,(#40,#41),#13);
#53=IFCRELAGGREGATES('0000000000000000000R53',$,$,$,#13,(#43));`;
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('boxes.ifc','2027-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${unit}
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#10=IFCPROJECT('000000000000000Project',$,'Boxes',$,$,$,$,(#5),#2);
#11=IFCSITE('000000000000000000Site',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#12=IFCBUILDING('00000000000000Building',$,'House',$,$,$,$,$,.ELEMENT.,$,$,$);
#13=IFCBUILDINGSTOREY('${ID.storey}',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#14=IFCRELAGGREGATES('0000000000000000000R14',$,$,$,#10,(#11));
#15=IFCRELAGGREGATES('0000000000000000000R15',$,$,$,#11,(#12));
#16=IFCRELAGGREGATES('0000000000000000000R16',$,$,$,#12,(#13));
#17=IFCCARTESIANPOINT(${point(at)});
#18=IFCAXIS2PLACEMENT3D(#17,$,$);
#21=IFCLOCALPLACEMENT($,#18);
#22=IFCAXIS2PLACEMENT3D(#3,$,$);
#23=IFCLOCALPLACEMENT(#21,#22);
#24=IFCCARTESIANPOINT((1.,0.5));
#25=IFCAXIS2PLACEMENT2D(#24,$);
#26=IFCRECTANGLEPROFILEDEF(.AREA.,$,#25,2.,1.);
#27=IFCDIRECTION((0.,0.,1.));
#28=IFCEXTRUDEDAREASOLID(#26,#4,#27,3.);
#29=IFCCOLOURRGB($,1.,0.5,0.);
#30=IFCSURFACESTYLERENDERING(#29,0.25,$,$,$,$,$,$,.FLAT.);
#31=IFCSURFACESTYLE($,.BOTH.,(#30));
#32=IFCSTYLEDITEM(#28,(#31),$);
#34=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#28));
#33=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));
#35=IFCRECTANGLEPROFILEDEF(.AREA.,$,#25,1.,2.);
#36=IFCEXTRUDEDAREASOLID(#35,#4,#27,1.);
#37=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#36));
#38=IFCPRODUCTDEFINITIONSHAPE($,$,(#37));
#60=IFCREPRESENTATIONMAP(#4,#34);
#61=IFCWALLTYPE('${ID.type}',$,'Unused',$,$,$,(#60),$,$,.SOLIDWALL.);${element}
ENDSEC;
END-ISO-10303-21;
`);
}

async function collect(model: Model, what?: string | readonly string[]): Promise<Part[]> {
  const parts: Part[] = [];
  for await (const part of model.shapes(what)) parts.push(part);
  return parts;
}

const idsOf = (parts: readonly Part[]) => [...new Set(parts.map((part) => part.id))].sort();

/** The box around some parts in the project: a part's numbers are y up and count from its `zero`. */
function around(parts: readonly Part[]) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const { positions, zero } of parts) {
    for (let i = 0; i < positions.length; i += 3) {
      [positions[i] + zero.x, zero.y - positions[i + 2], positions[i + 1] + zero.height].forEach((n, axis) => {
        min[axis] = Math.min(min[axis], n);
        max[axis] = Math.max(max[axis], n);
      });
    }
  }
  return [...min, ...max];
}

describe('shapes', () => {
  it('without an argument: what stands in the building, and no rooms, openings or types', async () => {
    const parts = await collect(await open(boxes()));
    expect(idsOf(parts)).toEqual([ID.flight, ID.wall].sort());
  });

  it('gives rooms, openings and types when somebody asks for them', async () => {
    const model = await open(boxes());
    expect(idsOf(await collect(model, 'IfcSpace'))).toEqual([ID.room]);
    expect(idsOf(await collect(model, 'IfcOpeningElement'))).toEqual([ID.hole]);
    expect(idsOf(await collect(model, 'IfcWallType'))).toEqual([ID.type]);
  });

  it('a whole stands for its pieces, and every piece names its whole and its record', async () => {
    const model = await open(boxes());
    for (const what of [ID.stair, 'IfcStair', [ID.flight]]) {
      const parts = await collect(model, what);
      expect(idsOf(parts)).toEqual([ID.flight]);
      expect(parts.every((part) => part.partOf.join() === ID.stair && part.record === 42)).toBe(true);
    }
    expect((await collect(model, ID.wall)).every((part) => part.partOf.length === 0)).toBe(true);
  });

  it('gives each part its place in metres, its colour and how clear it is', async () => {
    const parts = await collect(await open(boxes({ at: [10, 20, 5] })), ID.flight);
    around(parts).forEach((n, i) => expect(n).toBeCloseTo([10, 20, 5, 12, 21, 8][i], 5));
    for (const part of parts) {
      expect(part.color).toBe('#ff8000');
      expect(part.opacity).toBeCloseTo(0.75, 2);
      expect(part.normals.length).toBe(part.positions.length);
      expect(Math.max(...part.indices)).toBeLessThan(part.positions.length / 3);
    }
  });

  it.each([[[1_700, -2_600, 0]], [[2_600_000, 1_200_000, 430]]] as const)('keeps its size to the millimetre at %j', async (at) => {
    const model = await open(boxes({ at }));
    const parts = await collect(model, ID.flight);
    const [x, y, z] = at;
    around(parts).forEach((n, i) => expect(Math.abs(n - [x, y, z, x + 2, y + 1, z + 3][i])).toBeLessThan(0.001));
    expect(Math.hypot(parts[0].zero.x - x, parts[0].zero.y - y)).toBeLessThan(1_000);
    expect(new Set([...parts, ...await collect(model, 'IfcSpace')].map((part) => part.zero)).size).toBe(1);
    expect(await fileOf(model).zero()).toBe(parts[0].zero);
  });

  it('cuts the openings', async () => {
    const model = await open(boxes());
    const triangles = async (id: string) => (await collect(model, id)).reduce((n, part) => n + part.indices.length / 3, 0);
    expect(await triangles(ID.wall)).toBeGreaterThan(await triangles(ID.flight));
  });

  it('a file with nothing but types gives nothing without an argument, and says how to see them', async () => {
    const model = await open(boxes({ only: 'type' }));
    expect(await collect(model)).toEqual([]);
    const { reports } = await fileOf(model).now();
    expect(reports.soFar()).toEqual([{ code: 'unclear', ids: [], message: expect.stringContaining("'IfcTypeProduct'") }]);
    expect(idsOf(await collect(model, 'IfcTypeProduct'))).toEqual([ID.type]);
  });

  it('says nothing about types when there is a building', async () => {
    const model = await open(boxes());
    await collect(model);
    expect((await fileOf(model).now()).reports.soFar()).toEqual([]);
  });

  it("knows its zero before anybody asks for shapes, also with 'none', and keeps it", async () => {
    const at = [2_600_000, 1_200_000, 430] as const;
    const model = await open(boxes({ at }), { shapes: 'none' });
    const [zero, again] = await Promise.all([fileOf(model).zero(), fileOf(model).zero()]);
    expect(Math.hypot(zero.x - at[0], zero.y - at[1])).toBeLessThan(1_000);
    expect(again).toBe(zero);
    expect((await collect(model))[0].zero).toBe(zero);
    expect(await fileOf(await open(boxes({ only: 'type' }))).zero()).toEqual({ x: 0, y: 0, height: 0 });
  });

  it('an empty list gives nothing, an unknown id or class is an error', async () => {
    const model = await open(boxes());
    expect(await collect(model, [])).toEqual([]);
    await expect(collect(model, 'not-there')).rejects.toMatchObject({ code: 'not-found' });
    await expect(collect(model, 'IfcWal')).rejects.toMatchObject({ code: 'unknown-name' });
  });

  it("a class that this version of IFC doesn't have is told once, in the problems of the model", async () => {
    const model = await open(boxes());
    expect(await collect(model, 'IfcRail')).toEqual([]);
    await collect(model, 'IfcRail');
    const { reports } = await fileOf(model).now();
    expect(reports.soFar().filter((problem) => problem.code === 'unknown-name')).toHaveLength(1);
  });

  it("a file with an unusable unit is an error, not an empty building", async () => {
    const broken = '#1=IFCCONVERSIONBASEDUNIT(#6,.LENGTHUNIT.,\'NOTHING\',#7);\n#6=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#7=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#8);\n#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);';
    await expect(collect(await open(boxes({ unit: broken })))).rejects.toMatchObject({ name: 'IfcError', code: 'no-unit' });
  });

  it('two at the same time, also one inside the other', async () => {
    const [one, two] = await Promise.all([open(boxes()), open(boxes())]);
    const both = await Promise.all([collect(one), collect(one), collect(two)]);
    expect(both.map((parts) => parts.length)).toEqual([both[0].length, both[0].length, both[0].length]);
    let inside = 0;
    for await (const part of one.shapes()) inside += (await collect(two, part.id)).length;
    expect(inside).toBeGreaterThan(0);
  });

  it('closing the model ends the stream, and the next model still works', async () => {
    const model = await open(boxes());
    const parts = model.shapes()[Symbol.asyncIterator]();
    await parts.next();
    model.close();
    await expect(parts.next()).rejects.toBeInstanceOf(IfcError);
    expect((await collect(await open(boxes()))).length).toBeGreaterThan(0);
  });

  it('whoever stops early leaves the engine free for others', async () => {
    const model = await open(boxes());
    for await (const part of model.shapes()) { void part; break; }
    expect((await collect(model)).length).toBeGreaterThan(0);
  });
});
