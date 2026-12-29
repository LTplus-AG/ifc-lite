/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Elements drawn in several pieces keep every colour and opacity, in any order of the pieces (#14901). */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { ATTR, IFCX_IMAGE, parseFederatedIfcx, parseIfcx, type IfcxFile, type IfcxNode, type IfcxPixels } from '@ifc-lite/ifcx';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { Ifc5Exporter, exportIfcxToStep, type Ifc5ExportOptions } from './ifc5-exporter.js';
import { ALL_OFFICIAL_SCHEMAS, validateValue } from './__fixtures__/ifc5-official-schemas.js';

const WALL = '0000000000000000000005';
const DOOR = '0000000000000000000006';
const model = (id = (guid: string) => guid) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('pieces.ifc','2026-12-24T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${id('0000000000000000000001')}',$,'Project',$,$,$,$,$,$);
#2=IFCSITE('${id('0000000000000000000002')}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('${id('0000000000000000000003')}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('${id('0000000000000000000004')}',$,'Storey',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCWALL('${id(WALL)}',$,'Wall',$,$,$,$,$,$);
#6=IFCDOOR('${id(DOOR)}',$,'Door',$,$,$,$,$,$,$,$,$,$);
#7=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#1,(#2));
#8=IFCRELAGGREGATES('0000000000000000000008',$,$,$,#2,(#3));
#9=IFCRELAGGREGATES('0000000000000000000009',$,$,$,#3,(#4));
#10=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000010',$,$,$,(#5,#6),#4);
ENDSEC;
END-ISO-10303-21;`;

type Rgba = MeshData['color'];
const GREY: Rgba = [0.75, 0.75, 0.75, 1];
const CLEAR: Rgba = [0.75, 0.75, 0.75, 0];
const RED: Rgba = [1, 0, 0, 1];
const GLASS: Rgba = [0.25, 0.5, 1, 0.5];

/** One triangle whose corner sits at `x`, so a piece can be told from any other by its coordinates. */
function piece(expressId: number, x: number, color: Rgba, extra: Partial<MeshData> = {}): MeshData {
  return { expressId, color, positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), ...extra };
}
const pixels = (value: number) => ({ rgba: new Uint8Array([value, 0, 0, 255]), width: 1, height: 1, repeatS: true, repeatT: false });
const textured = (expressId: number, x: number, value: number, u = 0): MeshData =>
  piece(expressId, x, GREY, { uvs: new Float32Array([u, 0, 1, 0, 0, 1]), texture: pixels(value) });

async function write(meshes: MeshData[], options: Ifc5ExportOptions = {}, step = model()) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } };
  const geometry: GeometryResult = { meshes, totalVertices: meshes.length * 3, totalTriangles: meshes.length,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false } };
  const result = new Ifc5Exporter(store, geometry).export(options);
  const file: IfcxFile = JSON.parse(result.content);
  return { ...result, file };
}
const bytes = (content: string) => new TextEncoder().encode(content).buffer as ArrayBuffer;
const nodeAt = (file: IfcxFile, path: string): IfcxNode => file.data.find((node) => node.path === path)!;
const meshNodes = (file: IfcxFile) => file.data.filter((node) => node.attributes?.[ATTR.MESH]);
const partsOf = (file: IfcxFile, path: string) =>
  Object.values(nodeAt(file, path).children ?? {}).map((child) => nodeAt(file, child!));

/** What an opened file draws: owner, colour and the X of every triangle's first corner. */
function drawn(opened: Awaited<ReturnType<typeof parseIfcx>>): string[] {
  const out: string[] = [];
  for (const mesh of opened.meshes) {
    for (let i = 0; i < mesh.indices.length; i += 3) {
      out.push(`${opened.idToPath.get(mesh.expressId)} ${mesh.color.join(',')} x${mesh.positions[mesh.indices[i] * 3]}`);
    }
  }
  return out.sort();
}
const tree = (opened: Awaited<ReturnType<typeof parseIfcx>>) =>
  JSON.stringify({ project: opened.spatialHierarchy?.project, storeys: [...(opened.spatialHierarchy?.byStorey ?? [])], ids: [...opened.pathToId] });

/** Repeatable shuffle. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed;
  for (let i = out.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
async function expectOrderIndependent(meshes: MeshData[]): Promise<void> {
  const reference = JSON.stringify((await write(meshes)).file.data);
  for (const order of [[...meshes].reverse(), ...[1, 2].map((seed) => shuffled(meshes, seed))]) {
    expect(JSON.stringify((await write(order)).file.data)).toBe(reference);
  }
}

describe('IFCX elements with several pieces (#14901)', () => {
  it('keeps every colour and opacity of an element through a round trip', async () => {
    const { content, file, stats } = await write([
      piece(5, 0, GREY), piece(5, 10, RED), piece(5, 20, GREY), piece(5, 30, GLASS), piece(6, 40, RED)]);
    const expected = [
      `${WALL} 0.75,0.75,0.75,1 x0`, `${WALL} 1,0,0,1 x10`, `${WALL} 0.75,0.75,0.75,1 x20`,
      `${WALL} 0.25,0.5,1,0.5 x30`, `${DOOR} 1,0,0,1 x40`].sort();
    expect(drawn(await parseIfcx(bytes(content)))).toEqual(expected);
    expect(drawn(await parseFederatedIfcx([{ name: 'a.ifcx', buffer: bytes(content) }]))).toEqual(expected);
    // One node per colour, not per piece, and the element itself states no colour that only some pieces have.
    expect(partsOf(file, WALL)).toHaveLength(3);
    expect(Object.keys(nodeAt(file, WALL).attributes!).filter((key) => key.startsWith('usd::') || key.includes('presentation'))).toEqual([]);
    expect(stats.meshCount).toBe(4);
    expect(stats.meshCount).toBe(meshNodes(file).length);
    for (const part of meshNodes(file)) for (const [key, value] of Object.entries(part.attributes!)) {
      expect(validateValue(value, ALL_OFFICIAL_SCHEMAS[key].value, key)).toEqual([]);
    }
  });

  it('keeps the opaque pieces opaque when the first piece is fully transparent, and drops neither', async () => {
    const { content, file } = await write([piece(5, 0, CLEAR), piece(5, 10, GREY)]);
    expect(drawn(await parseIfcx(bytes(content)))).toEqual([`${WALL} 0.75,0.75,0.75,0 x0`, `${WALL} 0.75,0.75,0.75,1 x10`]);
    // Every part states its opacity, also when it is 1.
    expect(partsOf(file, WALL).map((part) => part.attributes![ATTR.OPACITY])).toEqual([1, 0]);
  });

  it('opens with the same elements, ids and tree as the same element in one colour', async () => {
    const several = await parseIfcx(bytes((await write([piece(5, 0, CLEAR), piece(5, 10, RED), piece(6, 20, RED)])).content));
    const single = await parseIfcx(bytes((await write([piece(5, 0, RED), piece(5, 10, RED), piece(6, 20, RED)])).content));
    expect(several.entities.count).toBe(6);
    expect(tree(several)).toBe(tree(single));
    expect(several.entities.hasGeometry(several.pathToId.get(WALL)!)).toBe(true);
    expect(several.meshes.map((mesh) => mesh.ifcType)).toEqual(['IfcWall', 'IfcWall', 'IfcDoor']);
  });

  it('writes the same data whatever order the pieces arrive in', async () => {
    await expectOrderIndependent([
      piece(5, 0, CLEAR), piece(5, 10, GREY), piece(5, 20, RED), piece(5, 30, GREY), piece(5, 40, GLASS),
      // One colour only: still one mesh, whose points must not depend on the order either.
      piece(6, 0, RED), piece(6, 5, RED), piece(6, 5, RED, { indices: new Uint32Array([0, 2, 1]) }), piece(6, 7, RED),
    ]);
  });

  it('writes the same data for textured pieces in any order', async () => {
    await expectOrderIndependent([
      textured(5, 0, 10), textured(5, 0, 20), textured(5, 0, 10, 0.5), piece(5, 0, GREY), piece(5, 3, RED), textured(5, 9, 20),
      textured(6, 0, 20), piece(6, 0, CLEAR)]);
  });

  it.each([
    ['the image files differ in length', [1], [1, 2], 'image/png', 'image/png'],
    ['the image files differ in one byte', [1], [2], 'image/png', 'image/png'],
    ['only one piece has its image file', undefined, [1], 'image/png', 'image/png'],
    ['one image file is a PNG and one a JPEG', [1], [1], 'image/png', 'image/jpeg'],
  ] as const)('writes the same data in any order when equal pixels come from different files: %s', async (_name, a, b, mimeA, mimeB) => {
    const from = (tail: readonly number[] | undefined, mimeType: 'image/png' | 'image/jpeg'): MeshData => {
      const mesh = textured(5, 0, 10);
      const magic = mimeType === 'image/png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
      const texture: IfcxPixels = { ...mesh.texture!, ...(tail && { original: { mimeType, bytes: new Uint8Array([...magic, ...tail]) } }) };
      return { ...mesh, texture };
    };
    const pieces = [from(a, mimeA), from(b, mimeB)];
    expect((await write(pieces)).file.data.filter((node) => node.attributes?.[IFCX_IMAGE])).toHaveLength(2);
    await expectOrderIndependent(pieces);
  });

  it('does not order by ids or by the split into origin and position: a reopened piece can differ in both', async () => {
    const first = [piece(5, 0, GREY, { geometryItemId: 90 }), piece(5, 10, GREY, { geometryItemId: 80 }), piece(5, 20, RED, { geometryItemId: 70 })];
    const reopened = [piece(5, 16, RED, { origin: [4, 0, 0] }), piece(5, 10, GREY, { origin: [0, 0, 0] }), piece(5, 0, GREY, { geometryItemId: 99 })];
    expect(JSON.stringify((await write(reopened)).file.data)).toBe(JSON.stringify((await write(first)).file.data));
  });

  it('takes a colour and its single precision copy as one colour', async () => {
    const authored: Rgba = [0.1, 0.2, 0.3, 0.7];
    const stored = authored.map(Math.fround) as Rgba;
    const mixed = await write([piece(5, 0, authored), piece(5, 10, stored)]);
    expect(nodeAt(mixed.file, WALL).children).toBeUndefined();
    expect(mixed.stats.meshCount).toBe(1);
    expect(JSON.stringify(mixed.file.data)).toBe(JSON.stringify((await write([piece(5, 0, stored), piece(5, 10, stored)])).file.data));
    // A colour every piece agrees on is written as it came.
    const same = await write([piece(5, 0, authored), piece(5, 10, authored)]);
    expect(nodeAt(same.file, WALL).attributes![ATTR.DIFFUSE_COLOR]).toEqual([0.1, 0.2, 0.3]);
  });

  it('leaves an element in one colour as it was: one mesh on the element itself', async () => {
    const { file, stats } = await write([piece(5, 0, GREY), piece(5, 10, GREY), piece(6, 20, GLASS)]);
    expect(nodeAt(file, WALL)).toEqual({ path: WALL, attributes: {
      [ATTR.CLASS]: { code: 'IfcWall', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall' },
      'bsi::ifc::prop::Name': 'Wall',
      [ATTR.MESH]: { points: [[0, 0, 0], [1, 0, 0], [0, 0, 1], [10, 0, 0], [11, 0, 0], [10, 0, 1]], faceVertexIndices: [0, 1, 2, 3, 4, 5] },
      [ATTR.DIFFUSE_COLOR]: [0.75, 0.75, 0.75],
    } });
    expect(nodeAt(file, DOOR).attributes![ATTR.OPACITY]).toBe(0.5);
    expect(stats.meshCount).toBe(2);
  });

  it('names the parts after their element, so another element does not change them', async () => {
    const wall = [piece(5, 0, GREY), piece(5, 10, RED)];
    const alone = partsOf((await write([...wall])).file, WALL);
    const beside = partsOf((await write([textured(6, 0, 1), piece(6, 1, RED), ...wall])).file, WALL);
    expect(beside).toEqual(alone);
    expect(new Set(alone.map((part) => part.path)).size).toBe(2);
    for (const part of alone) expect(part.path).toContain(WALL);
  });

  it.each([
    ['A/B', 'A-B'], ['A/B', 'A%2FB'], ['A%2FB', 'A%252FB'],
  ])('keeps the part paths of an element when another one with a similar path is left out: %s and %s', async (wall, door) => {
    const step = model((guid) => (guid === WALL ? wall : guid === DOOR ? door : guid));
    const meshes = [piece(5, 0, GREY), piece(5, 10, RED), piece(6, 0, GREY), piece(6, 10, RED)];
    const paths = (file: IfcxFile, owner: string) => partsOf(file, owner).map((part) => part.path);
    const both = (await write(meshes, {}, step)).file;
    const doorOnly = (await write(meshes, { visibleOnly: true, hiddenEntityIds: new Set([5]) }, step)).file;
    expect(nodeAt(doorOnly, wall)).toBeUndefined();
    expect(paths(doorOnly, door)).toHaveLength(2);
    expect(paths(doorOnly, door)).toEqual(paths(both, door));
    for (const path of [...paths(both, wall), ...paths(both, door)]) expect(path).not.toContain('/');
  });

  it.each([
    ['a single model', '', undefined, `/${WALL}`],
    ['a slot of a shared room', '/m1', undefined, `/m1/${WALL}`],
    ['a slot whose prefix is taken off', '/m1', '/m1', `/${WALL}`],
  ])('reads the parts back when the path of the element has slashes: %s', async (_name, slot, stripPathPrefix, wall) => {
    const { content, file } = await write([piece(5, 0, GREY), piece(5, 10, RED)], { stripPathPrefix }, model((guid) => `${slot}/${guid}`));
    const parts = partsOf(file, wall);
    expect(parts).toHaveLength(2);
    for (const part of parts) expect(part.path).not.toContain('/');
    const expected = [`${wall} 0.75,0.75,0.75,1 x0`, `${wall} 1,0,0,1 x10`];
    expect(drawn(await parseIfcx(bytes(content)))).toEqual(expected);

    // As a layer: alone, over itself, and under a layer that edits the element or one part of it.
    const source = { name: 'source.ifcx', buffer: bytes(content) };
    const edit = (data: IfcxNode[]) => ({ name: 'edit.ifcx', buffer: bytes(JSON.stringify({ ...file, data })) });
    const layered = async (...layers: Parameters<typeof parseFederatedIfcx>[0]) => {
      const opened = await parseFederatedIfcx(layers);
      return { drawn: drawn(opened), name: opened.entities.getName(opened.pathToId.get(wall)!) };
    };
    expect(await layered(source)).toEqual({ drawn: expected, name: 'Wall' });
    expect(await layered(source, { ...source, name: 'again.ifcx' })).toEqual({ drawn: expected, name: 'Wall' });
    expect(await layered(source, edit([{ path: wall, attributes: { 'bsi::ifc::prop::Name': 'Renamed' } }]))).toEqual({ drawn: expected, name: 'Renamed' });
    expect((await layered(source, edit([{ path: parts[1].path, attributes: { [ATTR.DIFFUSE_COLOR]: [0, 1, 0] } }]))).drawn)
      .toEqual([`${wall} 0,1,0,1 x10`, `${wall} 0.75,0.75,0.75,1 x0`]);
  });
});

describe('a changes-only file over a source with geometry (#14901)', () => {
  const changesOnly: Ifc5ExportOptions = { changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([5]) };
  const one = [piece(5, 0, RED), piece(5, 10, RED)], two = [piece(5, 0, RED), piece(5, 10, GLASS)];
  const three = [piece(5, 0, RED), piece(5, 10, GLASS), piece(5, 20, GREY)], image = [textured(5, 0, 1), textured(5, 10, 2)];
  // An earlier version wrote the source with one merged mesh on the element, as `one colour` still is.
  const shapes: Array<[string, MeshData[], MeshData[]]> = [
    ['one colour, then several', one, two], ['several, then one', two, one], ['more, then fewer', three, two], ['fewer, then more', two, three],
    ['the same', two, two], ['one colour, then textured', one, image], ['textured, then one colour', image, one],
  ];

  it.each(shapes)('refuses a second geometry, and draws that of the source once without it: %s', async (_name, before, after) => {
    const source = (await write(before)).content;
    await expect(write(after, changesOnly)).rejects.toThrow('changesOnly cannot be combined with geometry');
    const { content, file, stats } = await write(after, { ...changesOnly, includeGeometry: false });
    expect(nodeAt(file, WALL).attributes).toMatchObject({ 'bsi::ifc::prop::Name': 'Wall' });
    expect({ nodes: meshNodes(file), count: stats.meshCount }).toEqual({ nodes: [], count: 0 });
    const over = await parseFederatedIfcx([{ name: 'source.ifcx', buffer: bytes(source) }, { name: 'changes.ifcx', buffer: bytes(content) }]);
    expect(drawn(over)).toEqual(drawn(await parseIfcx(bytes(source))));
    expect(drawn(over)).toHaveLength(before.length);
  });

  it('needs no option when the exporter has no meshes', async () => {
    expect(nodeAt((await write([], changesOnly)).file, WALL)).toBeDefined();
  });
});

describe('IFCX elements with several pieces to STEP (#14901)', () => {
  /** The first X of every face set with the colour and transparency its styled item gives it. */
  function styledFaceSets(step: string): string[] {
    const records = new Map([...step.matchAll(/^#(\d+)=(.*);$/gm)].map((m) => [m[1], m[2]]));
    const refs = (record: string) => [...record.matchAll(/#(\d+)/g)].map((m) => records.get(m[1])!);
    return [...records.values()].filter((record) => record.startsWith('IFCSTYLEDITEM(')).map((item) => {
      const [faceSet, style] = refs(item);
      const rendering = refs(style)[0];
      const colour = refs(rendering)[0].match(/\$,(.*)\)$/)![1];
      const transparency = rendering.match(/^IFCSURFACESTYLERENDERING\(#\d+,([^,]*),/)![1];
      return `x${Number(refs(faceSet)[0].match(/\(\(\(([^,]*),/)![1])} ${colour} ${transparency}`;
    }).sort();
  }

  it('gives each colour its own styled face set on the one element, and restores the document', async () => {
    const { file, content } = await write([piece(5, 0, CLEAR), piece(5, 10, RED), piece(5, 20, GLASS), piece(6, 30, RED)]);
    const converted = exportIfcxToStep(content);
    const step = new TextDecoder().decode(converted.content);
    expect(styledFaceSets(step)).toEqual(['x0 0.75,0.75,0.75 1.', 'x10 1.,0.,0. 0.', 'x20 0.25,0.5,1. 0.5', 'x30 1.,0.,0. $']);
    expect(step.match(/=IFCWALL\(/g)).toHaveLength(1);
    expect(step).not.toContain('IFCBUILDINGELEMENTPROXY');
    expect(step.match(/'Body','Tessellation',\(#\d+,#\d+,#\d+\)/g)).toHaveLength(1);

    const store = await new IfcParser().parseColumnar(bytes(step), { disableWorkerScan: true });
    const restored = new Ifc5Exporter(store).export({ preserveStep: true });
    expect(JSON.parse(restored.content)).toEqual(file);
    expect(restored.stats.meshCount).toBe(4);
  });

  it('keeps the source STEP records of a file with preserved provenance', async () => {
    const { content, file } = await write([piece(5, 0, CLEAR), piece(5, 10, RED)], { preserveStep: true });
    expect(partsOf(file, WALL)).toHaveLength(2);
    expect(new TextDecoder().decode(exportIfcxToStep(content).content).trim()).toBe(model().trim());
  });
});
