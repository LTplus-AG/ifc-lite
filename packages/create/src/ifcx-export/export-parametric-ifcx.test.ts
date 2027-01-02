/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { uuidToIfcGuid } from '@ifc-lite/encoding';
import type { ExportElement, IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import { baked, catalogExample, digestOf, model, moved, node, PROJECT, readBack, rows, TETRAHEDRON, volume, worldTriangles, type NodeOptions } from './__test__/ifcx-models.oracle.js';
import { exportParametricIfcx } from './export-parametric-ifcx.js';
import { shapesOf } from './shapes.js';

const catalog = catalogExample();
const SCHEMAS = ['IFC4', 'IFC4X3'] as const;

const guids = (content: string): string[] => [...content.matchAll(/^#\d+=(IFC\w+)\('([0-9A-Za-z_$]{22})',\$/gm)].map(([, type, id]) => `${type} ${id}`);
const dropped = (issues: { effect: string; path: string; code: string }[]): string[][] =>
  issues.filter(({ effect }) => effect === 'dropped').map(({ path, code }) => [path, code]);

/** A project with one storey that holds the given elements. */
const storeyModel = (elements: Record<string, IfcxNode>, others: IfcxNode[] = [], storey: NodeOptions = {}): IfcxFile => model([
  node(PROJECT, 'IfcProject', { children: { Level: 'storey' } }),
  node('storey', 'IfcBuildingStorey', { ...storey, children: Object.fromEntries(Object.entries(elements).map(([name, { path }]) => [name, path])) }),
  ...Object.values(elements), ...others,
]);

describe('exportParametricIfcx: the catalogue example of ifcx-param', () => {
  it.each(SCHEMAS)('writes types, occurrences, maps and places in %s', async schema => {
    const { content, issues, entityCount } = await exportParametricIfcx([catalog], { schema });
    expect(content).toContain(schema === 'IFC4' ? "FILE_SCHEMA(('IFC4'));" : "FILE_SCHEMA(('IFC4X3_ADD2'));");
    expect(content).toContain(`FILE_DESCRIPTION(('ViewDefinition [${schema === 'IFC4' ? 'ReferenceView_V1.2' : 'ReferenceView'}]'),'2;1');`);
    expect(content).toContain("FILE_NAME('example-catalog-products.ifc','2026-12-04T00:00:00Z',");
    expect(content.match(/^#\d+=/gm)).toHaveLength(entityCount);

    const file = await readBack(content);
    const names = (type: string) => file.of(type).map(({ attributes }) => attributes[2]);
    expect(names('IfcProject')).toEqual(['example-catalog-products']);
    expect(names('IfcBuildingStorey')).toEqual(['Level_1']);
    expect(names('IfcSanitaryTerminalType')).toEqual(['B600', 'B500']);
    expect(names('IfcPipeFittingType')).toEqual(['DN25-90']);
    expect(names('IfcSanitaryTerminal')).toEqual(['Basin_1', 'Basin_2', 'Basin_3']);
    expect(names('IfcPipeFitting')).toEqual(['Elbow_1']);
    // Tag is the article number, and the elbow has none.
    expect(file.of('IfcSanitaryTerminalType').map(({ attributes }) => attributes[7])).toEqual(['WB-600-450', 'WB-500-400']);

    const typed = file.of('IfcRelDefinesByType').map(({ attributes }) =>
      [file.get(attributes[5]).attributes[2], (attributes[4] as number[]).map(id => file.get(id).attributes[2])]);
    expect(typed).toEqual([['B600', ['Basin_1', 'Basin_2']], ['B500', ['Basin_3']], ['DN25-90', ['Elbow_1']]]);
    // Two basins with one type share its geometry: a body and a clearance map for each basin type, a body for the elbow.
    expect(file.of('IfcRepresentationMap')).toHaveLength(5);
    expect(file.of('IfcTriangulatedFaceSet')).toHaveLength(7);
    expect(file.of('IfcMappedItem')).toHaveLength(7);
    expect(file.of('IfcShapeAspect').map(({ attributes }) => attributes.slice(1, 3))).toEqual([
      ['functional', 'functional'], ['installation', 'installation'], ['functional', 'functional'], ['installation', 'installation'],
    ]);
    const [contained] = file.of('IfcRelContainedInSpatialStructure');
    expect(contained.attributes[4]).toHaveLength(4);
    expect(file.get(contained.attributes[5]).attributes[2]).toBe('Level_1');

    // Two ports for each of four occurrences and three types.
    expect(file.of('IfcDistributionPort')).toHaveLength(14);
    expect(file.of('IfcRelNests')).toHaveLength(7);
    expect(file.of('IfcMaterial').map(({ attributes }) => attributes[0])).toEqual(['CERAMIC', 'COPPER']);
    expect(file.of('IfcRelAssociatesMaterial')).toHaveLength(3);
    expect(file.of('IfcClassificationReference').map(({ attributes }) => attributes[1])).toEqual(['MC000287']);
    expect(file.of('IfcRelAssociatesLibrary')).toHaveLength(3);
    expect(issues).toEqual([]);
  });

  it('repeats each schema byte for byte and preserves unique GlobalIds across schemas (ifcx-param#95)', async () => {
    const repeat = async (schema: typeof SCHEMAS[number]) => {
      const write = async () => (await exportParametricIfcx([structuredClone(catalog)], { schema })).content;
      const [first, second] = await Promise.all([write(), write()]);
      expect(second).toBe(first);
      const pairs = guids(first);
      expect(pairs).toHaveLength(85);
      // An id reused by two different IFC classes is still a collision.
      expect(new Set(pairs.map(pair => pair.split(' ')[1])).size).toBe(85);
      return pairs;
    };
    const ids = await repeat('IFC4');
    expect(await repeat('IFC4X3')).toEqual(ids);
    // Pinned against the reference exporter of ifcx-param: a node's own id, and one for an entity that is no node.
    expect(ids).toContain('IFCPROJECT 1BFt2yqnDSZANNYTMiYRmE');
    expect(ids).toContain('IFCSITE 1RluO5E4DJxQatxLDNw$TX');
    expect(ids).toContain('IFCRELDECLARES 3IlkrMjXvJpBKpTEvx0owL');
  });

  it('withholds geometry whose digest does not match and keeps the element', async () => {
    const changed = structuredClone(catalog);
    const body = changed.data.find(({ path }) => path === changed.data.find(({ children }) => children?.Body)?.children?.Body)!;
    const mesh = (body.attributes as { 'usd::usdgeom::mesh': { points: number[][] } })['usd::usdgeom::mesh'];
    mesh.points[0][0] += 0.001;
    const { content, issues } = await exportParametricIfcx([changed], { schema: 'IFC4' });
    expect((await readBack(content)).of('IfcSanitaryTerminal')).toHaveLength(3);
    expect(issues.filter(({ code }) => code === 'geometryNotVerified').length).toBeGreaterThan(0);
  });

  it.each([
    ['another body and no digests', { Body: 'other' }, undefined],
    ['no body and no digests', { Body: null }, undefined],
    ['digests that are no record', {}, 'x'],
  ])('withholds the geometry of an instance with %s, and says so', async (_, children, outputDigest) => {
    const changed = structuredClone(catalog);
    const at = (name: string): IfcxNode => changed.data.find(({ path }) => changed.data.some(entry => entry.children?.[name] === path))!;
    const basin = at('Basin_3');
    const other = at('Elbow_1').children!.Body!;
    basin.children = { ...basin.children, ...Object.fromEntries(Object.entries(children).map(([name, path]) => [name, path && other])) };
    (basin.attributes!['ifcxparam::derived'] as Record<string, unknown>).outputDigest = outputDigest;
    const { content, issues } = await exportParametricIfcx([changed], { schema: 'IFC4' });
    expect(issues.filter(({ path, code }) => path === basin.path && code === 'geometryNotVerified')).toHaveLength(1);
    const written = (await readBack(content)).of('IfcSanitaryTerminal').find(({ attributes }) => attributes[2] === 'Basin_3');
    expect(written?.attributes[6]).toBeFalsy();
  });

  it('leaves out an instance whose values changed after its geometry was stored', async () => {
    const width = 'ifcxparam::value::org.example::sanitary.wall-basin::width';
    const type = catalog.data.find(({ attributes }) => attributes?.['bsi::ifc::prop::TypeName'] === 'B600')!;
    const overlay = model([{ path: type.path, attributes: { [width]: 0.7 } }], 'overlay');
    const { content, issues } = await exportParametricIfcx([catalog, overlay], { schema: 'IFC4' });
    expect((await readBack(content)).of('IfcSanitaryTerminal').map(({ attributes }) => attributes[2])).toEqual(['Basin_3']);
    expect(dropped(issues).map(([, code]) => code)).toEqual(['instanceStatus', 'instanceStatus']);
  });

  it('counts no inputs that come through an edge which is not that to the type', async () => {
    const file = baked(storeyModel({ V: node('v', 'IfcValve', { mesh: true, inherits: { valveType: 't' } }) },
      [node('t', 'IfcValve', { attributes: { 'ifcxparam::row': 'DN25' } })]));
    const valve = file.data.find(({ path }) => path === 'v')!;
    valve.inherits = { wallType: 't' };
    const result = async (): Promise<unknown[]> => {
      const { content, issues } = await exportParametricIfcx([file], { schema: 'IFC4' });
      expect(issues.some(({ path, message }) => path === 'v' && message.includes('wallType'))).toBe(true);
      return [(await readBack(content)).of('IfcValve').length, dropped(issues)];
    };
    // Its stamp still has the row of the type, which it has no more.
    expect(await result()).toEqual([0, [['v', 'instanceStatus']]]);
    // The pin comes through any edge, and it is all that a current stamp covers.
    const pin = file.data.find(({ path }) => path === 't')!.attributes!['ifcxparam::ref'];
    (valve.attributes!['ifcxparam::derived'] as { inputsHash: string }).inputsHash = digestOf({ v: 'ifcx-param-inputs/1', attributes: { 'ifcxparam::ref': pin } });
    expect(await result()).toEqual([1, []]);
  });
});

describe('exportParametricIfcx: placement', () => {
  const turn = rows([0, 1, 0], [-1, 0, 0], [0, 0, 1], [4, 5, 6]);
  const mirrorX = rows([-1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 2, 3]);
  const apply = (p: number[], m: number[][]): number[] => [0, 1, 2].map(c => p[0] * m[0][c] + p[1] * m[1][c] + p[2] * m[2][c] + m[3][c]);
  const flat = (triangles: number[][][]) => triangles
    .map(triangle => triangle.map(p => p.map(v => (Math.round(v * 1e9) / 1e9 + 0).toString()).join()).sort().join(' ')).sort();

  /** World triangles as IFCX defines them, the innermost transform first. */
  function expected(...chain: number[][][]): number[][][] {
    const { points, faceVertexIndices: indices } = TETRAHEDRON;
    const world = points.map(p => chain.reduce(apply, p));
    return [0, 3, 6, 9].map(i => indices.slice(i, i + 3).map(index => world[index]));
  }

  it.each([
    ['turned', turn, moved(1, 0, 0)], ['mirrored', mirrorX, moved(1, 0, 0)],
    ['below a mirrored host', moved(1, 0, 0), mirrorX], ['mirrored below a mirrored host', mirrorX, mirrorX],
    ['turned below a mirrored host', turn, mirrorX],
  ])('puts a part that is %s where the IFCX file has it, facing outwards', async (_, part, host) => {
    const file = await readBack((await exportParametricIfcx([storeyModel(
      { Host: node('host', 'IfcWall', { transform: host, mesh: true, children: { Part: 'part' } }) },
      [node('part', 'IfcValve', { transform: part, mesh: true })], { transform: turn },
    )], { schema: 'IFC4' })).content);
    for (const [type, chain] of [['IfcWall', [host, turn]], ['IfcValve', [part, host, turn]]] as const) {
      const triangles = worldTriangles(file, file.of(type)[0]);
      expect(flat(triangles)).toEqual(flat(expected(...chain)));
      expect(volume(triangles)).toBeCloseTo(1, 9);
    }
  });

  it('reports a transform that is no rotation, mirror and translation, and drops what the element hosts', async () => {
    const scaled = rows([2, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]);
    const { content, issues } = await exportParametricIfcx([storeyModel(
      { Wall: node('wall', 'IfcWall', { transform: scaled, children: { Valve: 'valve' } }) }, [node('valve', 'IfcValve')],
    )], { schema: 'IFC4' });
    expect(dropped(issues)).toEqual([['wall', 'placement'], ['valve', 'notInProject']]);
    expect(content).not.toMatch(/IFCWALL|IFCVALVE/);
  });

  it('stops at a mirrored or scaled storey, since everything stands in it', async () => {
    for (const transform of [mirrorX, rows([2, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0])]) {
      await expect(exportParametricIfcx([storeyModel({}, [], { transform })], { schema: 'IFC4' })).rejects.toThrow(/spatial node/);
    }
  });

  it('keeps the transform of a node without a class for what stands below it', async () => {
    const file = await readBack((await exportParametricIfcx([storeyModel(
      { Group: node('group', undefined, { transform: turn, children: { Valve: 'valve' } }) }, [node('valve', 'IfcValve', { transform: moved(1, 0, 0), mesh: true })],
    )], { schema: 'IFC4' })).content);
    expect(flat(worldTriangles(file, file.of('IfcValve')[0]))).toEqual(flat(expected(moved(1, 0, 0), turn)));
  });
});

describe('exportParametricIfcx: types and structure', () => {
  const valveType = (extra: NodeOptions = {}) => node('type', 'IfcValve', { attributes: { 'bsi::ifc::prop::TypeName': 'V1' }, ...extra });
  const valve = (path: string, options: NodeOptions = {}) => node(path, 'IfcValve', { inherits: { valveType: 'type' }, ...options });

  it('writes own geometry for a type as soon as one occurrence is mirrored', async () => {
    const body = node('body', undefined, { mesh: true });
    const export2 = async (transform: number[][]) => readBack((await exportParametricIfcx([baked(storeyModel(
      { A: valve('a', { children: { Body: 'body' } }), B: valve('b', { children: { Body: 'body' }, transform }) }, [valveType(), body],
    ))], { schema: 'IFC4' })).content);
    const shared = await export2(moved(1, 0, 0));
    expect([shared.of('IfcRepresentationMap').length, shared.of('IfcTriangulatedFaceSet').length]).toEqual([1, 1]);
    const own = await export2(rows([1, 0, 0], [0, 1, 0], [0, 0, -1], [0, 0, 0]));
    expect([own.of('IfcRepresentationMap').length, own.of('IfcTriangulatedFaceSet').length]).toEqual([0, 2]);
    expect(own.of('IfcValveType')[0].attributes[6]).toBeNull();
  });

  it('drops the occurrences of a type that cannot be written', async () => {
    const type = valveType({ attributes: { 'ifcxparam::ifc': { type: { PredefinedType: 'NONSENSE' } } } });
    const { content, issues } = await exportParametricIfcx([baked(storeyModel({ A: valve('a'), Wall: node('wall', 'IfcWall') }, [type]))], { schema: 'IFC4' });
    expect(dropped(issues)).toEqual([['type', 'enumeration'], ['a', 'typeNotWritten']]);
    expect(content).not.toContain('IFCVALVE');
    expect(content).toContain('IFCWALL(');
  });

  it('writes a class only where the target schema has it, and a StandardCase class as its base', async () => {
    const file = baked(storeyModel(
      { Kerb: node('kerb', 'IfcKerb'), Civil: node('civil', 'IfcCivilElement'), Wall: node('wall', 'IfcWallStandardCase', { inherits: { wallStandardCaseType: 'type' } }) },
      [node('type', 'IfcWallStandardCase')]));
    const ifc4 = await exportParametricIfcx([file], { schema: 'IFC4' });
    expect(dropped(ifc4.issues)).toEqual([['kerb', 'classNotInSchema']]);
    expect(ifc4.content).toMatch(/=IFCWALL\([\s\S]*=IFCRELDEFINESBYTYPE\(/);
    expect(ifc4.content).toContain('=IFCWALLTYPE(');
    const ifc4x3 = await exportParametricIfcx([file], { schema: 'IFC4X3' });
    expect(dropped(ifc4x3.issues)).toEqual([['civil', 'classNotInSchema']]);
  });

  it('writes the replacement of a deprecated class or value in IFC4.3, and says so for type and occurrence', async () => {
    const file = baked(storeyModel({
      Board: node('board', 'IfcElectricDistributionBoard', { inherits: { electricDistributionBoardType: 'boards' } }),
      Tee: node('tee', 'IfcCableCarrierFitting', { attributes: { 'ifcxparam::ifc': { occurrence: { PredefinedType: 'TEE' } } } }),
    }, [node('boards', 'IfcElectricDistributionBoard', { attributes: { 'ifcxparam::ifc': { type: { PredefinedType: 'SWITCHBOARD' } } } })]));
    const replaced = async (schema: 'IFC4' | 'IFC4X3') => {
      const { content, issues } = await exportParametricIfcx([file], { schema });
      expect(dropped(issues)).toEqual([]);
      return { content, paths: issues.filter(({ code, effect }) => code === 'deprecated' && effect === 'loss').map(({ path }) => path) };
    };
    const ifc4 = await replaced('IFC4');
    expect(ifc4.paths).toEqual([]);
    expect(ifc4.content).toMatch(/=IFCELECTRICDISTRIBUTIONBOARDTYPE\(.*\.SWITCHBOARD\.\)/);
    expect(ifc4.content).toMatch(/=IFCCABLECARRIERFITTING\(.*\.TEE\.\)/);
    const ifc4x3 = await replaced('IFC4X3');
    expect(ifc4x3.paths.sort()).toEqual(['board', 'boards', 'tee']);
    expect(ifc4x3.content).toMatch(/=IFCDISTRIBUTIONBOARDTYPE\(.*\.SWITCHBOARD\.\)/);
    expect(ifc4x3.content).toMatch(/=IFCRELDEFINESBYTYPE\(/);
    expect(ifc4x3.content).toMatch(/=IFCCABLECARRIERFITTING\(.*\.JUNCTION\.\)/);
    expect(ifc4x3.content).not.toContain('IFCELECTRICDISTRIBUTIONBOARD');
  });

  it('writes a class that only the documentation deprecates, and says so', async () => {
    const { content, issues } = await exportParametricIfcx([storeyModel({ F: node('f', 'IfcFurnishingElement') })], { schema: 'IFC4X3' });
    expect(content).toContain('=IFCFURNISHINGELEMENT(');
    expect(issues.map(({ path, code, effect }) => [path, code, effect])).toEqual([['f', 'deprecated', 'notice']]);
  });

  it('puts what stands in a space into the storey around it, at its place', async () => {
    const space = node('space', 'IfcSpace', { transform: moved(1, 2, 3), children: { V: 'v' } });
    const { content, issues } = await exportParametricIfcx([storeyModel({ Room: space }, [node('v', 'IfcValve', { transform: moved(1, 0, 0), mesh: true })])], { schema: 'IFC4' });
    expect(dropped(issues)).toEqual([['space', 'unsupportedClass']]);
    const file = await readBack(content);
    const [contained] = file.of('IfcRelContainedInSpatialStructure');
    expect([contained.attributes[4], file.get(contained.attributes[5]).type]).toEqual([[file.of('IfcValve')[0].id], 'IFCBUILDINGSTOREY']);
    expect(worldTriangles(file, file.of('IfcValve')[0]).flat()).toContainEqual([2, 2, 3]);
  });

  it('writes one view of a representation, and several meshes without a bake as named parts of one body', async () => {
    const wall = node('wall', 'IfcWall', { children: { Core: 'core', Finish: 'finish' } });
    const parts = ['core', 'finish'].map(path => node(path, undefined, { mesh: true }));
    const file = await readBack((await exportParametricIfcx([storeyModel({ Wall: wall }, parts)], { schema: 'IFC4' })).content);
    expect(file.of('IfcShapeAspect').map(({ attributes }) => attributes[1])).toEqual(['Core', 'Finish']);
    expect(file.of('IfcTriangulatedFaceSet')).toHaveLength(2);

    const mesh = { points: TETRAHEDRON.points, indices: TETRAHEDRON.faceVertexIndices, key: 'k' };
    const element = { meshes: ['Body', 'Body@PLAN_VIEW', 'Axis@PLAN_VIEW', 'Axis@SECTION_VIEW'].map(name => ({ ...mesh, name })) } as unknown as ExportElement;
    const lost: string[] = [];
    expect(shapesOf(element, (_, message) => lost.push(message)).map(({ identifier, view }) => [identifier, view]))
      .toEqual([['Body', 'MODEL_VIEW'], ['Axis', 'PLAN_VIEW']]);
    expect(lost).toHaveLength(2);
  });

  it.each(SCHEMAS)('refuses a generic flow class in %s, and takes the exact ones below it', async schema => {
    const { content, issues } = await exportParametricIfcx([storeyModel({
      Generic: node('generic', 'IfcFlowTerminal'), Device: node('device', 'IfcEnergyConversionDevice'), Basin: node('basin', 'IfcSanitaryTerminal'),
    })], { schema });
    expect(dropped(issues)).toEqual([['device', 'classNotInSchema'], ['generic', 'classNotInSchema']]);
    expect(content).toContain('=IFCSANITARYTERMINAL(');
  });

  it('contains a hosted element in the storey of its host, and makes a generated one a part of it', async () => {
    const pin = { definition: 'example.org/a@1.0.0', digest: 'sha256-0' };
    const host = node('host', 'IfcWall', { children: { Hosted: 'hosted' } });
    const file = await readBack((await exportParametricIfcx([storeyModel({ Host: host }, [node('hosted', 'IfcValve')])], { schema: 'IFC4' })).content);
    expect(file.of('IfcRelContainedInSpatialStructure')[0].attributes[4]).toHaveLength(2);

    const using = structuredClone(catalog);
    const basin = using.data.find(({ children }) => children?.Body)!;
    basin.children!.Trap = 'trap';
    const derived = basin.attributes!['ifcxparam::derived'] as { dependencies: { uses?: object } };
    derived.dependencies.uses = { Trap: pin };
    using.data.push(node('trap', 'IfcValve'));
    const parts = await readBack((await exportParametricIfcx([using], { schema: 'IFC4' })).content);
    const names = parts.of('IfcRelAggregates').map(({ attributes }) =>
      [parts.get(attributes[4]).type, (attributes[5] as number[]).map(id => parts.get(id).attributes[2])]);
    expect(names).toContainEqual(['IFCSANITARYTERMINAL', ['Trap']]);
    expect(parts.of('IfcRelContainedInSpatialStructure')[0].attributes[4]).toHaveLength(4);
  });

  it.each([
    ['nothing above the element', { V: 'v' }, [node('v', 'IfcValve')], 1, [null]],
    ['a building without a storey', { B: 'b' }, [node('b', 'IfcBuilding', { children: { V: 'v' } }), node('v', 'IfcValve')], 1, [null]],
    ['a building with storeys', { B: 'b' }, [
      node('b', 'IfcBuilding', { children: { V: 'v', Two: 's2', One: 's1' } }), node('s1', 'IfcBuildingStorey'), node('s2', 'IfcBuildingStorey'), node('v', 'IfcValve'),
    ], 2, ['One']],
    ['storeys whose names are numbers', { B: 'b' }, [
      node('b', 'IfcBuilding', { children: { V: 'v', 2: 's2', 10: 's1' } }), node('s2', 'IfcBuildingStorey'), node('s1', 'IfcBuildingStorey'), node('v', 'IfcValve'),
    ], 2, ['10']],
    // By UTF-16 units U+1F3E0 would come first.
    ['storeys by code points', { B: 'b' }, [
      node('b', 'IfcBuilding', { children: { V: 'v', '\u{1f3e0}': 's1', '\uff21': 's2' } }), node('s1', 'IfcBuildingStorey'), node('s2', 'IfcBuildingStorey'), node('v', 'IfcValve'),
    ], 2, ['\uff21']],
    ['a storey in a group before another one', { B: 'b' }, [
      node('b', 'IfcBuilding', { children: { V: 'v', B: 's1', A: 'a' } }), node('s1', 'IfcBuildingStorey'),
      node('a', undefined, { children: { Z: 's2' } }), node('s2', 'IfcBuildingStorey'), node('v', 'IfcValve'),
    ], 2, ['Z']],
    ['an element beside two buildings', { V: 'v', B: 'b', A: 'a' }, [
      node('a', 'IfcBuilding', { children: { One: 's1' } }), node('b', 'IfcBuilding', { children: { Two: 's2' } }),
      node('s1', 'IfcBuildingStorey'), node('s2', 'IfcBuildingStorey'), node('v', 'IfcValve'),
    ], 2, ['One'], 2],
    ['an element beside a building that is made and one of the file', { V: 'v', S: 's', T: 't' }, [
      node('t', 'IfcSite', { children: { B: 'b' } }), node('b', 'IfcBuilding', { children: { Two: 's2' } }), node('s2', 'IfcBuildingStorey'),
      node('s', 'IfcSite', { children: { One: 's1' } }), node('s1', 'IfcBuildingStorey'), node('v', 'IfcValve'),
    ], 2, ['One'], 2, 2],
    ['an element beside a building', { V: 'v', B: 'b' }, [
      node('b', 'IfcBuilding', { children: { One: 's1' } }), node('s1', 'IfcBuildingStorey'), node('v', 'IfcValve'),
    ], 1, ['One']],
    ['a storey and an element in a site', { S: 's' }, [
      node('s', 'IfcSite', { children: { V: 'v', One: 's1' } }), node('s1', 'IfcBuildingStorey'), node('v', 'IfcValve'),
    ], 1, ['One']],
  ])('finds or makes a storey with %s', async (_, children, nodes, storeys, storeyNames, buildings = 1, sites = 1) => {
    const file = await readBack((await exportParametricIfcx([model([node(PROJECT, 'IfcProject', { children }), ...nodes])], { schema: 'IFC4' })).content);
    expect(['IfcProject', 'IfcSite', 'IfcBuilding', 'IfcBuildingStorey'].map(type => file.of(type).length)).toEqual([1, sites, buildings, storeys]);
    expect(file.of('IfcRelContainedInSpatialStructure').map(({ attributes }) => file.get(attributes[5]).attributes[2])).toEqual(storeyNames);
    // Every level but the project is a part of exactly one other.
    const parts = file.of('IfcRelAggregates').flatMap(({ attributes }) => attributes[5] as number[]);
    expect(parts).toHaveLength(sites + buildings + storeys);
    expect(new Set(parts).size).toBe(parts.length);
  });

  it('names the storey of an element that the file puts in none, once and not for what it hosts', async () => {
    const noted = async (building: Record<string, string>, ...nodes: IfcxNode[]): Promise<string[][]> => {
      const file = model([node(PROJECT, 'IfcProject', { children: { B: 'b' } }), node('b', 'IfcBuilding', { children: building }),
        node('v', 'IfcValve', { children: { Hosted: 'hosted' } }), node('hosted', 'IfcValve'), ...nodes]);
      const { issues } = await exportParametricIfcx([file], { schema: 'IFC4' });
      return issues.filter(({ code }) => code === 'noStorey').map(({ path, effect, message }) => [path, effect, message]);
    };
    const storeys = [node('s2', 'IfcBuildingStorey'), node('s1', 'IfcBuildingStorey')];
    expect(await noted({ V: 'v', Two: 's2', One: 's1' }, ...storeys)).toEqual([['v', 'notice', 'It is in no storey of the file, and is written in the storey One, s1']]);
    expect(await noted({ V: 'v' })).toEqual([['v', 'notice', 'It is in no storey of the file, and is written in a storey that the export makes']]);
    expect(await noted({ Two: 's2' }, node('s2', 'IfcBuildingStorey', { children: { V: 'v' } }))).toEqual([]);
  });

  it('writes a node that the tree reaches twice at its first place by name', async () => {
    const file = storeyModel({ B: node('twin', 'IfcValve'), A: node('group', undefined, { transform: moved(2, 0, 0), children: { Twin: 'twin' } }) });
    const { content, issues } = await exportParametricIfcx([file], { schema: 'IFC4' });
    expect((await readBack(content)).of('IfcValve').map(({ attributes }) => attributes[2])).toEqual(['Twin']);
    expect(issues.filter(({ code }) => code === 'sharedNode').map(({ path }) => path)).toEqual(['twin']);
  });

  it('leaves the project where it is when a storey names it as a child', async () => {
    const file = storeyModel({ V: node('v', 'IfcValve') });
    const { content } = await exportParametricIfcx([file], { schema: 'IFC4' });
    file.data.find(({ path }) => path === 'storey')!.children!.Home = PROJECT;
    const looped = await exportParametricIfcx([file], { schema: 'IFC4' });
    expect(looped.content).toBe(content);
    expect(looped.issues.filter(({ code }) => code === 'sharedNode').map(({ path }) => path)).toEqual([PROJECT]);
  });

  it('gives the same file whatever the order in which nodes name their children', async () => {
    const levels = storeyModel({ B: node('b', 'IfcValve'), A: node('a', 'IfcWall') }, [], { transform: moved(0, 0, 3) });
    for (const file of [catalog, levels]) {
      const turned = structuredClone(file);
      for (const entry of turned.data) if (entry.children) entry.children = Object.fromEntries(Object.entries(entry.children).reverse());
      const [one, other] = await Promise.all([file, turned].map(layer => exportParametricIfcx([layer], { schema: 'IFC4' })));
      expect(other.content).toBe(one.content);
    }
  });

  it('states the elevation of a storey in IFC4, where IFC4.3 deprecates it', async () => {
    const at = async (schema: 'IFC4' | 'IFC4X3', transform?: number[][]) =>
      (await readBack((await exportParametricIfcx([storeyModel({}, [], { transform })], { schema })).content)).of('IfcBuildingStorey')[0].attributes[9];
    expect(await at('IFC4', moved(0, 0, 3.5))).toBe(3.5);
    expect(await at('IFC4')).toBeNull();
    expect(await at('IFC4X3', moved(0, 0, 3.5))).toBeNull();
  });

  it('stops at a building below a storey', async () => {
    await expect(exportParametricIfcx([storeyModel({ B: node('b', 'IfcBuilding') })], { schema: 'IFC4' })).rejects.toThrow(/IfcBuilding below IfcBuildingStorey/);
  });

  it('stops without a project', async () => {
    await expect(exportParametricIfcx([model([node('s', 'IfcSite')])], { schema: 'IFC4' })).rejects.toThrow(/IfcProject/);
  });
});

describe('exportParametricIfcx: strings and reports', () => {
  it('encodes names and texts, and a reader gets them back', async () => {
    const names = ['*/ENDSEC;', "Tür 'links' \\ #1);", 'Zeile\r\nzwei\tTab\u0000\u0007', '\u{1F3E0} 洗面器'];
    const file = storeyModel(Object.fromEntries(names.map((name, i) =>
      [name, node(`v${i}`, 'IfcValve', { attributes: { 'ifcxparam::ifc': { occurrence: { Description: name } } } })])));
    const { content } = await exportParametricIfcx([file], { schema: 'IFC4' });
    expect(content).toMatch(/^[\x20-\x7E\n]*$/);
    const read = (await readBack(content)).of('IfcValve').map(({ attributes }) => [attributes[2], attributes[3]]);
    expect(read).toEqual(names.map(name => [name, name]));
  });

  it('writes a string in NFC', async () => {
    const { content } = await exportParametricIfcx([storeyModel({ 'Tu\u0308r': node('d', 'IfcDoor') })], { schema: 'IFC4' });
    expect(content).toContain("'T\\X2\\00FC\\X0\\r'");
  });

  it('writes a fixed time stamp for a file that has none, so that two exports stay the same', async () => {
    for (const timestamp of ['', '2026-13-45T99:00:00Z', 'yesterday', '2026-02-30T10:00:00Z', '2026-02-20T24:00:00Z']) {
      const file = storeyModel({});
      file.header.timestamp = timestamp;
      const { content, issues } = await exportParametricIfcx([file], { schema: 'IFC4' });
      expect(content).toContain("'model.ifc','1970-01-01T00:00:00Z',");
      expect(issues.map(({ path }) => path)).toEqual([PROJECT]);
    }
  });

  it('writes a file whose header says nothing', async () => {
    const file = storeyModel({});
    Object.assign(file, { header: { ifcxVersion: 'ifcx_alpha' } });
    const { content, issues } = await exportParametricIfcx([file], { schema: 'IFC4' });
    expect(content).toContain("FILE_NAME('model.ifc','1970-01-01T00:00:00Z',(''),");
    expect(content).toMatch(/=IFCPROJECT\('[^']{22}',\$,'model',/);
    expect(issues.map(({ path }) => path)).toEqual([PROJECT, PROJECT]);
  });

  it('gives two nodes whose paths differ in case two GlobalIds, and the one in lower case its own bits', async () => {
    const uuid = 'abcdef00-0000-4000-8000-00000000abcd';
    const { content } = await exportParametricIfcx([storeyModel({ A: node(uuid, 'IfcValve'), B: node(uuid.toUpperCase(), 'IfcValve') })], { schema: 'IFC4' });
    const ids = guids(content).filter(id => id.startsWith('IFCVALVE '));
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain(`IFCVALVE ${uuidToIfcGuid(uuid)}`);
  });

  it('stops when two nodes that are written have one GlobalId, and names it', async () => {
    const uuid = '00000000-0000-4000-8000-0000000000aa';
    const kept = uuidToIfcGuid(uuid);
    const both = (first: string, second: string) => exportParametricIfcx([storeyModel({ A: node(uuid, first), B: node(kept, second) })], { schema: 'IFC4' });
    await expect(both('IfcWall', 'IfcValve')).rejects.toThrow(kept);
    // A type and an occurrence too.
    await expect(exportParametricIfcx([baked(storeyModel(
      { A: node(uuid, 'IfcWall'), V: node('v', 'IfcValve', { inherits: { valveType: kept } }) }, [node(kept, 'IfcValve')]))], { schema: 'IFC4' })).rejects.toThrow(kept);
    // One that is not written takes nothing from the other.
    const { content, issues } = await both('IfcWall', 'IfcKerb');
    expect(guids(content)).toContain(`IFCWALL ${kept}`);
    expect(dropped(issues)).toEqual([[kept, 'classNotInSchema']]);
  });

  it('leaves out an occurrence whose class is not that of its type, by the classes that are written', async () => {
    const typed = (className: string, typeClass: string, schema: 'IFC4' | 'IFC4X3') => {
      const edge = `${className[3].toLowerCase()}${className.slice(4)}Type`;
      const file = baked(storeyModel({ A: node('a', className, { inherits: { [edge]: 'type' } }), W: node('w', 'IfcWall') }, [node('type', typeClass)]));
      return exportParametricIfcx([file], { schema });
    };
    const { content, issues } = await typed('IfcTank', 'IfcPipeFitting', 'IFC4');
    expect(dropped(issues)).toEqual([['a', 'typeNotWritten']]);
    expect(issues.find(({ effect }) => effect === 'dropped')?.message).toMatch(/IfcTank.*IfcPipeFitting/);
    expect(content).toContain('=IFCWALL(');
    expect(content).not.toMatch(/=IFCTANK\(|=IFCRELDEFINESBYTYPE\(/);
    // IFC4.3 writes both as IfcDistributionBoard.
    const replaced = await typed('IfcDistributionBoard', 'IfcElectricDistributionBoard', 'IFC4X3');
    expect(dropped(replaced.issues)).toEqual([]);
    expect(replaced.content).toContain('=IFCRELDEFINESBYTYPE(');
  });

  it('writes the occurrences of a type that pins no definition without a type', async () => {
    const file = storeyModel({ A: node('a', 'IfcValve', { inherits: { valveType: 'type' }, mesh: true }) }, [node('type', 'IfcValve')]);
    const { content, issues } = await exportParametricIfcx([file], { schema: 'IFC4' });
    expect(issues.map(({ path, effect }) => [path, effect])).toEqual([['a', 'loss'], ['type', 'dropped']]);
    expect(content).toContain('=IFCVALVE(');
    expect(content).not.toMatch(/IFCVALVETYPE|IFCRELDEFINESBYTYPE/);
  });

  it('leaves out the one mesh that cannot be written, and goes on', async () => {
    const outside = { points: TETRAHEDRON.points, faceVertexIndices: [0, 2, 1, 0, 1, 4] };
    const long = 'x'.repeat(256);
    const valve = (path: string, name: string, mesh: unknown) =>
      [node(path, 'IfcValve', { inherits: { valveType: 'type' }, children: { [name]: `${path}-mesh` } }), node(`${path}-mesh`, undefined, { attributes: { 'usd::usdgeom::mesh': mesh } })];
    const [[a, aMesh], [b, bMesh], [c, cMesh]] = [valve('a', 'Body', outside), valve('b', `Clearance.${long}`, TETRAHEDRON), valve('c', 'Body', TETRAHEDRON)];
    const { content, issues } = await exportParametricIfcx([baked(storeyModel({ A: a, B: b, C: c }, [aMesh, bMesh, cMesh, node('type', 'IfcValve')]))], { schema: 'IFC4' });
    expect(issues.filter(({ code }) => ['geometryNotWritten', 'stringLength'].includes(code)).map(({ path, code }) => [path, code]))
      .toEqual([['a', 'geometryNotWritten'], ['b', 'stringLength']]);
    const file = await readBack(content);
    expect(file.of('IfcValve').map(({ attributes }) => [attributes[2], attributes[6] !== null])).toEqual([['A', false], ['B', false], ['C', true]]);
    expect(content).not.toContain('xxxx');
  });

  it('writes no void as a body, and a clearance without a bake as one', async () => {
    const wall = node('wall', 'IfcWall', { children: { Void: 'v', BodyBase: 'b', 'Clearance.service': 'c', Core: 'core' } });
    const { content, issues } = await exportParametricIfcx([storeyModel({ Wall: wall }, ['v', 'b', 'c', 'core'].map(path => node(path, undefined, { mesh: true })))], { schema: 'IFC4' });
    const file = await readBack(content);
    expect(file.of('IfcShapeRepresentation').map(({ attributes }) => attributes[1]).sort()).toEqual(['Body', 'Clearance', 'Clearance']);
    expect(file.of('IfcTriangulatedFaceSet')).toHaveLength(2);
    expect(issues.filter(({ code }) => code === 'geometryNotWritten').map(({ message }) => message)).toEqual([expect.stringMatching(/BodyBase, Void/)]);
  });

  it('takes a name with nothing after its sign for a part, and for no baked representation', async () => {
    const valve = node('valve', 'IfcValve', { inherits: { valveType: 'type' }, children: { Body: 'm', 'Body.': 'm' } });
    const wall = node('wall', 'IfcWall', { children: { 'Body.': 'm', 'Body@': 'm' } });
    const file = baked(storeyModel({ Valve: valve, Wall: wall }, [node('m', undefined, { mesh: true }), node('type', 'IfcValve')]));
    const { content, issues } = await exportParametricIfcx([file], { schema: 'IFC4' });
    expect(issues.filter(({ code }) => code === 'geometryNotWritten')).toEqual([
      { path: 'valve', code: 'geometryNotWritten', effect: 'loss', message: expect.stringMatching(/^Body\. is left out/) },
    ]);
    const written = await readBack(content);
    expect(written.of('IfcShapeAspect').map(({ attributes }) => attributes[0])).toHaveLength(2);
    expect(new Set(written.of('IfcShapeRepresentation').map(({ attributes }) => attributes[1]))).toEqual(new Set(['Body']));
    expect(content).toMatch(/=IFCSHAPEASPECT\([^;]*'Body\.',[^;]*;[^]*=IFCSHAPEASPECT\([^;]*'Body@',/);
  });

  it('names the layer of what it leaves out: a path of child names, and a node that is not below the project', async () => {
    const base = storeyModel({ Wall: node('w', 'IfcWall', { children: { V: 'v' } }) }, [node('v', 'IfcValve')]);
    const over = (id: string, ...paths: string[]): IfcxFile => model(paths.map(path => node(path, undefined, { transform: moved(5, 0, 0) })), id);
    const { issues } = await exportParametricIfcx([base, over('second', 'w/V', 'nowhere/V', 'loose'), over('third', 'w/V', 'loose')], { schema: 'IFC4' });
    // No node is called `nowhere`, so `nowhere/V` is the path of a node of its own, as `loose` is.
    expect(issues.map(({ path, code, effect, message }) => [path, code, effect, message.match(/layer \d \(\w+\)/g)])).toEqual([
      ['nowhere/V', 'notInProject', 'dropped', ['layer 2 (second)']], ['loose', 'notInProject', 'dropped', ['layer 2 (second)', 'layer 3 (third)']],
      ['w/V', 'notMapped', 'dropped', ['layer 2 (second)']], ['w/V', 'notMapped', 'dropped', ['layer 3 (third)']],
    ]);
  });

  it('names every node and value that is left out', async () => {
    const file = storeyModel(
      {
        Opening: node('opening', 'IfcOpeningElement'), Grid: node('grid', 'IfcGrid', { children: { Below: 'below' } }),
        Valve: node('valve', 'IfcValve', { attributes: {
          'bsi::ifc::presentation::diffuseColor': [1, 0, 0],
          'ifcxparam::ifc': { occurrence: { Name: 'x' } },
          'usd::usdgeom::mesh': { points: [[0, 0, 0]], faceVertexIndices: [0, 1, 2] },
        } }),
        Long: node('long', 'IfcValve'), ['x'.repeat(256)]: node('longName', 'IfcValve'),
      },
      [node('below', 'IfcValve'), node('loose', 'IfcWall'), node('second', 'IfcProject')]);
    const { content, issues } = await exportParametricIfcx([file], { schema: 'IFC4' });
    expect(dropped(issues).sort()).toEqual([
      ['grid', 'unsupportedClass'], ['longName', 'stringLength'], ['loose', 'notInProject'], ['opening', 'unsupportedClass'], ['second', 'unsupportedClass'],
    ]);
    expect(issues.filter(({ path, effect }) => path === 'valve' && effect === 'loss').map(({ code }) => code).sort())
      .toEqual(['attribute', 'geometryNotWritten', 'notMapped']);
    expect(issues.find(({ path, code }) => path === 'valve' && code === 'notMapped')?.message).toMatch(/diffuseColor/);
    expect(content.match(/=IFCVALVE\(/g)).toHaveLength(3);
  });
});
