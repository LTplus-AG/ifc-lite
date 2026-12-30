/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { DefinitionEvaluator } from '@ifc-lite/ifcx';
import { bend, block, BLOCK_MESH, cut, evaluatorOf, joined, walls } from './__test__/evaluated-models.oracle.js';
import { catalogExample, moved, readBack, rows, TETRAHEDRON } from './__test__/ifcx-models.oracle.js';
import { exportParametricIfcx } from './export-parametric-ifcx.js';

type Points = number[][];
const POSITION = [2, 3, 4];

type File = Awaited<ReturnType<typeof readBack>>;
const add = (a: number[], b: number[], by = 1): number[] => a.map((c, i) => c + by * b[i]);
const cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const numbers = (file: File, id: unknown): number[] => file.get(id).attributes[0] as number[];

/** The point of an `IfcAxis2Placement3D` at these coordinates. */
function at(file: File, placement: unknown, [x, y, z]: number[]): number[] {
  const [location, axis, ref] = file.get(placement).attributes;
  const [Z, X] = [axis ? numbers(file, axis) : [0, 0, 1], ref ? numbers(file, ref) : [1, 0, 0]];
  return add(add(add(numbers(file, location), X, x), cross(Z, X), y), Z, z);
}

/** The corners of a swept solid at both ends of its sweep, in the frame of the storey. */
function ends(file: File, solid: File extends { of(type: string): (infer E)[] } ? E : never): Points {
  const [profile, position] = solid.attributes;
  const [, , curve] = file.get(profile).attributes;
  const outline = file.get(file.get(curve).attributes[0]).attributes[0] as Points;
  const [, placement] = file.of('IfcWall')[0].attributes.slice(4);
  const place = (p: number[]): number[] => at(file, file.get(placement).attributes[1], at(file, position, p));
  if (solid.type === 'IFCEXTRUDEDAREASOLID') {
    const [direction, depth] = [numbers(file, solid.attributes[2]), solid.attributes[3] as number];
    return [0, depth].flatMap(d => outline.map(([u, v]) => place(add([u, v, 0], direction, d))));
  }
  const [, axis] = file.get(solid.attributes[2]).attributes;
  const angle = (solid.attributes[3] as number) * numbers(file, axis)[1];
  return [0, angle].flatMap(t => outline.map(([u, v]) => place([u * Math.cos(t), v, -u * Math.sin(t)])));
}

const sorted = (points: Points): string[] => points.map(p => p.map(c => (Math.round(c * 1e6) / 1e6 + 0).toFixed(6)).join()).sort();
const MIRROR = rows([-1, 0, 0], [0, 1, 0], [0, 0, 1], POSITION);

describe('exportParametricIfcx with an evaluator', () => {
  it.each(['IFC4', 'IFC4X3'] as const)('changes nothing but representation items and types in %s', async schema => {
    const { attributes } = catalogExample().data.find(({ children }) => children?.Body)!;
    const { sourceHash } = attributes!['ifcxparam::derived'] as { sourceHash: string };
    const evaluator: DefinitionEvaluator = {
      evaluate: async ({ values }) => (values.width === 0.6 ? {
        status: 'ok', sourceHash, sharedChildren: {},
        records: { representations: { Body: [block] }, envelopes: { functional: block, installation: { ...block, frames: [] } } },
      } : { status: 'failed', message: 'not now' }),
    };
    const stored = await exportParametricIfcx([catalogExample()], { schema });
    const evaluated = await exportParametricIfcx([catalogExample()], { schema, evaluator });
    const rest = (content: string): string[] => content.split('\n')
      .filter(line => !/=IFC(TRIANGULATED|CARTESIANPOINTLIST|EXTRUDED|ARBITRARY|INDEXED|CARTESIANPOINT\(|DIRECTION|AXIS2)/.test(line))
      .map(line => line.replaceAll(/#\d+/g, '#').replace(/'(Tessellation|SweptSolid)'/, '')
        // How many items there are.
        .replace(/(SHAPEREPRESENTATION\(.*)\((#,?)+\)\);/, '$1'));
    expect(rest(evaluated.content)).toEqual(rest(stored.content));
    const file = await readBack(evaluated.content);
    expect(file.of('IfcExtrudedAreaSolid')).toHaveLength(3);
    expect(file.of('IfcTriangulatedFaceSet')).toHaveLength(4);
    expect(evaluated.issues.map(({ code, effect }) => [code, effect])).toEqual([['storedGeometry', 'notice'], ['storedGeometry', 'notice']]);
  });

  it.each([
    ['as it is', moved(...POSITION), 1], ['mirrored', MIRROR, -1],
  ])('puts an extrusion and a revolution where the definition does, %s', async (_, transform, sign) => {
    const { content, issues } = await exportParametricIfcx([walls(BLOCK_MESH, [transform])], { schema: 'IFC4', evaluator: evaluatorOf(block, bend) });
    expect(issues).toEqual([]);
    const file = await readBack(content);
    const world = (points: Points): string[] => sorted(points.map(([x, y, z]) => add([sign * x, y, z], POSITION)));
    expect(sorted(ends(file, file.of('IfcExtrudedAreaSolid')[0]))).toEqual(world(BLOCK_MESH.points));
    // The frame stands the profile upright, and it turns from x towards y.
    const profile = [[1, 0, 1], [2, 0, 1], [2, 0, 2]];
    expect(sorted(ends(file, file.of('IfcRevolvedAreaSolid')[0]))).toEqual(world([...profile, ...profile.map(([x, , z]) => [0, x, z])]));
  });

  it('writes profiles that the Reference View has, with exact arcs and holes', async () => {
    const pipe = { record: 'extrude', path: '#/a', frames: [], profile: { profile: 'circleHollow', origin: [1, 0], radius: 0.5, wall: 0.1 }, depth: 2 };
    const duct = { record: 'extrude', path: '#/b', frames: [], profile: { profile: 'rectangleHollow', origin: [0, 0], x: 1, y: 2, wall: 0.25 }, depth: 2 };
    const { content } = await exportParametricIfcx([walls(BLOCK_MESH)], { schema: 'IFC4X3', evaluator: evaluatorOf(pipe, duct) });
    expect(content).toMatch(/=IFCCARTESIANPOINTLIST2D\(\(\(1\.5,0\.\),\(1\.,0\.5\),\(0\.5,0\.\),\(1\.,-0\.5\)\)/);
    expect(content.match(/=IFCINDEXEDPOLYCURVE\(#\d+,\(IFCARCINDEX\(\(1,2,3\)\),IFCARCINDEX\(\(3,4,1\)\)\),\$\)/g)).toHaveLength(2);
    expect(content.match(/=IFCINDEXEDPOLYCURVE\(#\d+,\(IFCLINEINDEX\(\(1,2,3,4,1\)\)\),\$\)/g)).toHaveLength(2);
    expect(content).toMatch(/=IFCCARTESIANPOINTLIST2D\(\(\(0\.25,0\.25\),\(0\.75,0\.25\),\(0\.75,1\.75\),\(0\.25,1\.75\)\)/);
    expect(content.match(/=IFCARBITRARYPROFILEDEFWITHVOIDS\(\.AREA\.,\$,#\d+,\(#\d+\)\)/g)).toHaveLength(2);
    expect(content).not.toMatch(/=IFC(CIRCLE|RECTANGLE)/);
  });

  it('keeps an arc on its circle when the profile is turned in its plane', async () => {
    const frame = { origin: [3, 0, 0], axis: [0, 0, 1], refDirection: [0, 1, 0] };
    const rod = { record: 'extrude', path: '#/a', frames: [], profile: { profile: 'circle', origin: [1, 0], radius: 0.5, frame }, depth: 2 };
    const { content } = await exportParametricIfcx([walls(BLOCK_MESH)], { schema: 'IFC4', evaluator: evaluatorOf(rod) });
    expect(content).toMatch(/=IFCCARTESIANPOINTLIST2D\(\(\(3\.,1\.5\),\(2\.5,1\.\),\(3\.,0\.5\),\(3\.5,1\.\)\)/);
  });

  it('writes a body with a boolean as its stored triangles alone, and names the op', async () => {
    const body = joined(BLOCK_MESH, TETRAHEDRON);
    const { content, issues } = await exportParametricIfcx([walls(body)], { schema: 'IFC4', evaluator: evaluatorOf(block, cut) });
    const file = await readBack(content);
    expect(content).not.toMatch(/=IFC(BOOLEANRESULT|EXTRUDEDAREASOLID)/);
    const items = (file.of('IfcShapeRepresentation').find(({ attributes }) => attributes[2] !== 'MappedRepresentation')!.attributes);
    expect(items[2]).toBe('Tessellation');
    expect((items[3] as number[]).map(id => file.get(id).type)).toEqual(['IFCTRIANGULATEDFACESET']);
    const [faces] = file.of('IfcTriangulatedFaceSet');
    expect(file.get(faces.attributes[0]).attributes[0]).toEqual(body.points);
    expect((faces.attributes[3] as Points).flat()).toEqual(body.faceVertexIndices.map(i => i + 1));
    expect(issues).toEqual([{
      path: 'w0', code: 'storedGeometry', effect: 'notice',
      message: 'Body is written as a mesh, as a whole, with the triangles that the file stores: difference at #/representations/0/ops/1',
    }]);
  });

  it('leaves out an instance whose record does not have the hash of the evaluation, and its type stays', async () => {
    const { content, issues } = await exportParametricIfcx([walls(BLOCK_MESH, [moved(0, 0, 0)], `sha256-${'2'.repeat(64)}`)], { schema: 'IFC4', evaluator: evaluatorOf(block) });
    expect(issues.map(({ path, code, effect }) => [path, code, effect])).toEqual([['w0', 'instanceStatus', 'dropped']]);
    expect(content).not.toContain('=IFCWALL(');
    expect(content).toContain('=IFCWALLTYPE(');
  });
});
