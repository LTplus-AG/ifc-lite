/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #14937: a node whose path contains a slash was left out, without a message, when its file was read as a layer.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RelationshipType } from '@ifc-lite/data';
import { composeFederated, type ComposeOptions } from './federated-composition.js';
import { addIfcxOverlay, createLayerStack, parseFederatedIfcx, parseIfcx } from './index.js';
import type { IfcxNode, IfcxParseResult } from './index.js';
import { readExportScene } from './param/export-scene.js';

const buffer = (data: IfcxNode[]) => new TextEncoder().encode(JSON.stringify({
  header: { id: 'slash', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: '', timestamp: '2026-12-24T00:00:00Z' }, imports: [], schemas: {}, data,
})).buffer as ArrayBuffer;
const node = (path: string, code: string, children: Record<string, string | null> = {}, description?: string): IfcxNode => ({
  path, children,
  attributes: {
    'bsi::ifc::class': { code, uri: '' }, 'bsi::ifc::prop::Name': code, ...(description ? { 'bsi::ifc::prop::Description': description } : {}),
    ...(code === 'IfcWall' ? { 'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } : {}),
  },
});

/** Every entity with its description, its parents and whether it has a mesh. */
function content({ entities, relationships, idToPath, meshes }: IfcxParseResult): string[] {
  const drawn = new Set(meshes.map((mesh) => mesh.expressId));
  return [...idToPath].map(([id, path]) => {
    const parents = [RelationshipType.ContainsElements, RelationshipType.Aggregates]
      .flatMap((type) => relationships.getRelated(id, type, 'inverse')).map((parent) => idToPath.get(parent)).sort();
    return `${path} ${entities.getTypeName(id)} "${entities.getDescription(id)}" in ${parents.join(' and ') || 'nothing'}${drawn.has(id) ? ', drawn' : ''}`;
  }).sort();
}

/** The layers, weakest first, through every way to load them. */
async function load(...layers: IfcxNode[][]): Promise<[string, string[], IfcxParseResult][]> {
  const files = layers.map((data, i) => ({ name: `layer-${i}.ifcx`, buffer: buffer(data) }));
  let overlaid = await parseFederatedIfcx([files[0]]);
  for (const file of files.slice(1)) overlaid = await addIfcxOverlay(overlaid, file.buffer, file.name);
  const models: [string, IfcxParseResult][] = [['one file', await parseIfcx(buffer(layers.flat()))], ['layers', await parseFederatedIfcx(files)], ['overlays', overlaid]];
  return models.map(([way, model]) => [way, content(model), model]);
}

describe('nodes with a slash in their path (#14937)', () => {
  for (const [name, pathOf] of Object.entries({
    'before the GlobalId, as rooms wrote it': (id: string) => `/${id}`,
    'a room path': (id: string) => `/m0/${id}`,
    'in the middle': (id: string) => `site-1/${id}`,
    'at the end': (id: string) => `${id}/`,
  })) {
    const [project, storey, wall] = ['project', 'storey', 'wall'].map(pathOf);
    const source = [node(project, 'IfcProject', { storey }), node(storey, 'IfcBuildingStorey', { wall }), node(wall, 'IfcWall')];

    it(`${name}: a layer holds what the file alone holds`, async () => {
      const expected = [`${project} IfcProject "" in nothing`, `${storey} IfcBuildingStorey "" in ${project}`, `${wall} IfcWall "" in ${storey}, drawn`].sort();
      for (const [way, found] of await load(source)) assert.deepEqual(found, expected, way);
    });

    it(`${name}: a stronger layer changes a node, and removes one`, async () => {
      for (const [way, found] of await load(source, [node(wall, 'IfcWall', {}, 'edited')])) {
        assert.ok(found.includes(`${wall} IfcWall "edited" in ${storey}, drawn`), `${way}: ${found}`);
        assert.equal(found.length, 3, way);
      }
      for (const [way, found] of await load(source, [{ path: storey, children: { wall: null } }])) assert.equal(found.length, 2, way);
    });

    it(`${name}: the path index finds it`, async () => {
      const { pathIndex } = await parseFederatedIfcx([{ name: 'a.ifcx', buffer: buffer(source) }]);
      assert.equal(pathIndex.resolvePath(wall), wall);
      assert.deepEqual(pathIndex.getEntry(wall)?.hierarchicalPaths.includes(`${storey}/wall`), true);
    });
  }

  it('a path that no node has stays a reference by child names', async () => {
    const source = [node('project', 'IfcProject', { storey: 'storey', again: 'storey/wall' }), node('storey', 'IfcBuildingStorey', { wall: 'wall' }), node('wall', 'IfcWall')];
    for (const [way, found] of await load(source)) {
      assert.deepEqual(found.length, 3, way);
      assert.ok(found.includes('wall IfcWall "" in project and storey, drawn'), `${way}: ${found}`);
    }
  });
});

describe('a layer that names a child by the names that lead to it (#14937)', () => {
  const project = node('project', 'IfcProject', { storey: 'storey' });
  const win = { ...node('win', 'IfcWindow'), attributes: { ...node('win', 'IfcWall').attributes, 'bsi::ifc::class': { code: 'IfcWindow', uri: '' } } };
  const typed = (path: string): IfcxNode => ({ ...node(path, 'IfcWall'), inherits: { type: 'type' } });
  const edit = (path: string): IfcxNode[] => [{ path, attributes: { 'bsi::ifc::prop::Description': 'edited' } }];
  const window = (found: string[]) => found.filter((line) => line.includes('Window'));

  for (const [name, base, holders] of [
    ['nobody else refers to it', [node('storey', 'IfcBuildingStorey', { wall: 'wall' }), node('wall', 'IfcWall', { Window: 'win' })], 'wall'],
    ['another node refers to it by names', [node('storey', 'IfcBuildingStorey', { wall: 'wall', window: 'wall/Window' }), node('wall', 'IfcWall', { Window: 'win' })], 'storey and wall'],
    ['the child comes from the type', [node('storey', 'IfcBuildingStorey', { wall: 'wall', wall2: 'wall2' }), typed('wall'), typed('wall2'), node('type', 'IfcWallType', { Window: 'win' })], 'type and wall and wall2'],
  ] as [string, IfcxNode[], string][]) {
    it(`${name}: the child stays as it is, and the export names what is left out`, async (t) => {
      const warn = t.mock.method(console, 'warn', () => {});
      const source = [project, ...base, win];
      const [[, before]] = await load(source);
      for (const [way, found, model] of await load(source, edit('wall/Window'))) {
        // One file on its own has two nodes then, and the reference leads to the one without a class.
        if (!('pathIndex' in model)) continue;
        assert.deepEqual(window(found), [`win IfcWindow "" in ${holders}, drawn`], way);
        assert.deepEqual(found, before, way);
        assert.equal((model as Awaited<ReturnType<typeof parseFederatedIfcx>>).pathIndex.resolvePath('wall/Window'), 'win', way);
      }
      assert.equal(warn.mock.calls.filter(({ arguments: [text] }) => /1 node\(s\) of the layers are left out.*wall\/Window/.test(String(text))).length, 2, 'layers and overlays say so');
      const files = [source, edit('wall/Window')].map((data) => JSON.parse(new TextDecoder().decode(buffer(data))));
      for (const layers of [files, [{ ...files[0], data: files.flatMap(({ data }) => data) }]]) {
        assert.ok(readExportScene(layers).issues.some(({ path, effect }) => path === 'wall/Window' && effect === 'dropped'));
      }
    });
  }

  /** The composed paths, where each child edge leads, and which nodes the export reports as left out. */
  async function composition(layers: IfcxNode[][], options: ComposeOptions = {}) {
    const files = layers.map((data) => JSON.parse(new TextDecoder().decode(buffer(data))));
    const stack = createLayerStack();
    files.forEach((file, i) => stack.addLayer(file, buffer(layers[i]), `layer-${i}`, { type: 'file', filename: `layer-${i}` }));
    const { composed } = composeFederated(stack, options);
    return {
      paths: [...composed.keys()].sort(),
      edges: [...composed.values()].flatMap((from) => [...from.children].map(([name, to]) => `${from.path} ${name} ${to.path}`)).sort(),
      leftOut: [...new Set(readExportScene(files).issues.filter(({ message }) => message.includes('not by child names')).map(({ path }) => path))].sort(),
    };
  }
  const house = [project, node('storey', 'IfcBuildingStorey', { wall: 'wall' })];
  const mesh = node('w', 'IfcWall').attributes!['usd::usdgeom::mesh'];

  it('a longer path through such a child is one too', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const source = [...house, node('wall', 'IfcWall', { Window: 'win' }), { ...win, children: { Frame: 'frame' } }, node('frame', 'IfcMember')];
    const expected = await composition([source, []]);
    assert.deepEqual(expected.leftOut, []);
    for (const edits of [['wall/Window/Frame', 'wall/Window'], ['wall/Window', 'wall/Window/Frame'], ['wall/Window/Frame']]) {
      assert.deepEqual(await composition([source, edits.flatMap(edit)]), { ...expected, leftOut: [...edits].sort() });
    }
  });

  it('what is left out removes nothing', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const source = [...house, node('wall', 'IfcWall', { Window: 'win' }), win, node('other', 'IfcWall'), { path: 'wall/Window', children: { Part: 'other' } }];
    const { paths, leftOut } = await composition([source, [{ path: 'wall/Window', children: { Part: null } }]]);
    assert.deepEqual(paths, ['other', 'project', 'storey', 'wall', 'win']);
    assert.deepEqual(leftOut, ['wall/Window']);
  });

  for (const target of ['geometry/body-123', 'g/b', 'geometry/b']) {
    it(`the child it names may have a path with a slash and no class: ${target}`, async (t) => {
      t.mock.method(console, 'warn', () => {});
      const parts = [{ path: target, attributes: { 'usd::usdgeom::mesh': mesh } }, ...edit('wall/Body')];
      for (const order of [parts, [...parts].reverse()]) {
        const { paths, edges, leftOut } = await composition([[...house, node('wall', 'IfcWall', { Body: target }), node('holder', 'IfcWall', { Body: 'wall/Body' }), ...order], []]);
        assert.deepEqual(paths, [target, 'holder', 'project', 'storey', 'wall'].sort());
        assert.ok(edges.includes(`holder Body ${target}`), String(edges));
        assert.deepEqual(leftOut, ['wall/Body']);
      }
    });
  }

  it('a child below a node that its own parent holds at that path', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const { paths } = await composition([[...house, node('wall', 'IfcWall', { Body: 'wall/Body' }), { path: 'wall/Body', children: { Part: 'part' } }, node('part', 'IfcMember'), ...edit('wall/Body/Part')], []]);
    assert.deepEqual(paths, ['part', 'project', 'storey', 'wall', 'wall/Body']);
  });

  it('names that lead in a circle are nodes, in any order', async () => {
    const circle = [...edit('a/X'), ...edit('b/Y')];
    for (const order of [circle, [...circle].reverse()]) {
      const { edges, leftOut } = await composition([[project, node('a', 'IfcWall', { X: 'b/Y' }), node('b', 'IfcWall', { Y: 'a/X' }), ...order], []]);
      assert.deepEqual([edges, leftOut], [['a X b/Y', 'b Y a/X'], []]);
    }
  });

  it('the children count as inheritance leaves them, at any depth limit', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const chain = [1, 2, 3].map((i): IfcxNode => ({ path: `type${i}`, inherits: { type: `type${i + 1}` } }));
    const nodes = [project, { ...node('wall', 'IfcWall'), inherits: { type: 'type1' } }, ...chain, node('type4', 'IfcWallType', { Window: 'win' }), win, node('holder', 'IfcWall', { Window: 'wall/Window' })];
    for (const order of [nodes, [...nodes].reverse()]) for (let maxInheritDepth = 0; maxInheritDepth < 5; maxInheritDepth++) {
      const { edges } = await composition([order], { maxInheritDepth });
      const named = await composition([order, edit('wall/Window')], { maxInheritDepth });
      const found = edges.includes('wall Window win');
      assert.equal(named.paths.includes('wall/Window'), !found, `depth ${maxInheritDepth}`);
      if (found) assert.deepEqual(named.edges, edges);
    }
  });

  it('a type that a left-out entry would replace', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const source = [...house, { ...node('wall', 'IfcWall'), inherits: { type: 'lib/Type' } }, { path: 'lib', children: { Type: 'type' } }, node('type', 'IfcWallType', { Window: 'win' }), win];
    const { edges, paths } = await composition([source, [{ path: 'lib/Type', children: { Window: 'nothing' } }, ...edit('wall/Window')]]);
    assert.ok(edges.includes('wall Window win'), String(edges));
    assert.ok(!paths.some((path) => path.includes('/')), String(paths));
  });

  it('many shapes below one element that inherits a lot are read, and quickly', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const roles = Object.fromEntries(Array.from({ length: 65_537 }, (_, i) => [`role${i}`, 'empty']));
    const shapes = Array.from({ length: 20_000 }, (_, i): IfcxNode => ({ path: `root/shape${i}`, attributes: { 'usd::usdgeom::mesh': mesh } }));
    const started = performance.now();
    const stack = createLayerStack();
    stack.addLayer({ data: [{ path: 'root', inherits: roles }, { path: 'empty' }, ...shapes] } as never, new ArrayBuffer(0), 'l', { type: 'file', filename: 'l' });
    assert.equal(composeFederated(stack).composed.size, 20_002);
    assert.ok(performance.now() - started < 5_000);
  });

  it('a node without a class at the path its own parent gives it is a node, and is drawn', async () => {
    const body: IfcxNode = { path: 'wall/Body', attributes: { 'usd::usdgeom::mesh': node('w', 'IfcWall').attributes!['usd::usdgeom::mesh'] } };
    const wall: IfcxNode = { path: 'wall', children: { Body: 'wall/Body' }, attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' } } };
    for (const [way, found] of await load([project, node('storey', 'IfcBuildingStorey', { wall: 'wall' }), wall, body])) {
      assert.ok(found.includes('wall IfcWall "" in storey, drawn'), `${way}: ${found}`);
    }
  });

  it('a deleted node with a slash is not named as left out', () => {
    const files = [[project, node('/wall', 'IfcWall')], [{ path: '/wall', attributes: { 'ifclite::deleted': true } }]].map((data) => JSON.parse(new TextDecoder().decode(buffer(data))));
    assert.deepEqual(readExportScene(files).issues.filter(({ message }) => message.includes('left out')), []);
    assert.deepEqual(readExportScene(files).elements, []);
    assert.deepEqual(readExportScene([files[0]]).issues.filter(({ path }) => path === '/wall').length > 0, true);
  });
});

it('the path index follows names below a path with a slash, also when its prepared part is full (#14937)', () => {
  const children = Object.fromEntries(Array.from({ length: 70_000 }, (_, i) => [`c${i}`, `n${i}`]));
  for (const wall of ['/wall', 'site/wall', '/m0//wall']) for (const full of [false, true]) {
    const stack = createLayerStack();
    stack.addLayer({ data: [...(full ? [{ path: 'big', children }] : []), { path: wall, children: { Window: 'win' } }, { path: 'win', children: { Frame: 'frame' } }, { path: 'frame' },
      ...(full ? Object.values(children).map((path) => ({ path })) : [])] } as never, new ArrayBuffer(0), 'l', { type: 'file', filename: 'l' });
    const { pathIndex } = composeFederated(stack);
    assert.equal(pathIndex.getStats().hierarchicalTruncated ?? false, full);
    assert.equal(pathIndex.resolvePath(`${wall}/Window`), 'win', wall);
    assert.equal(pathIndex.resolvePath(`${wall}/Window/Frame`), 'frame', wall);
    assert.equal(pathIndex.resolvePath(`${wall}/Door`), null, wall);
  }
});
