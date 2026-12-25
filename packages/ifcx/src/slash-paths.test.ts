/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #14937: a node whose path contains a slash was left out, without a message, when its file was read as a layer.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RelationshipType } from '@ifc-lite/data';
import { leftOutOf } from './child-names.js';
import { composeFederated, type ComposeOptions } from './federated-composition.js';
import { addIfcxOverlay, createLayerStack, createPathIndex, parseFederatedIfcx, parseIfcx } from './index.js';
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

  /** The composed paths, where each child edge leads, and which entries are left out. */
  async function composition(layers: IfcxNode[][], options: ComposeOptions = {}) {
    const files = layers.map((data) => JSON.parse(new TextDecoder().decode(buffer(data))));
    const stack = createLayerStack();
    files.forEach((file, i) => stack.addLayer(file, buffer(layers[i]), `layer-${i}`, { type: 'file', filename: `layer-${i}`, size: 0 }));
    const { composed } = composeFederated(stack, options);
    return {
      paths: [...composed.keys()].sort(),
      edges: [...composed.values()].flatMap((from) => [...from.children].map(([name, to]) => `${from.path} ${name} ${to.path}`)).sort(),
      leftOut: [...leftOutOf(composed)].sort(),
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

  /** Composed in every order of the entries, alone and spread over two layers, always with the same result. */
  async function always(source: IfcxNode[], entries: IfcxNode[], options?: ComposeOptions) {
    const orders = entries.length < 2 ? [entries] : entries.flatMap((entry, i) => {
      const others = entries.filter((_, j) => j !== i);
      return [[entry, ...others], [entry, ...[...others].reverse()]];
    });
    const results = await Promise.all(orders.flatMap((order) => [[[...source, ...order]], [[...order, ...source]], [source, order], [order, source]]).map((layers) => composition(layers, options)));
    for (const result of results) assert.deepEqual(result, results[0]);
    return results[0];
  }

  it('names that lead in a circle are left out, in any order', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const circle = [node('a', 'IfcWall', { X: 'b/Y' }), node('b', 'IfcWall', { Y: 'a/X' })];
    assert.deepEqual(await always(circle, [...edit('a/X'), ...edit('b/Y')]), { paths: ['a', 'b'], edges: [], leftOut: ['a/X', 'b/Y'] });
    // Two circles that share a node.
    const { paths, leftOut } = await always(
      [node('a', 'IfcWall', { X: 'b/Y' }), node('b', 'IfcWall', { Y: 'a/X/Z' }), node('c', 'IfcWall', { K: 'a/X/Z' })],
      [{ path: 'a/X/Z' }, { path: 'b/Y', children: { Z: 'c/K' } }, { path: 'c/K' }],
    );
    assert.deepEqual([paths, leftOut], [['a', 'b', 'c'], ['a/X/Z', 'b/Y', 'c/K']]);
  });

  it('a child from a type counts, at any depth limit', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const chain = [1, 2, 3].map((i): IfcxNode => ({ path: `type${i}`, inherits: { type: `type${i + 1}` } }));
    const nodes = [project, { ...node('wall', 'IfcWall'), inherits: { type: 'type1' } }, ...chain, node('type4', 'IfcWallType', { Window: 'win' }), win, node('holder', 'IfcWall', { Window: 'wall/Window' })];
    for (let maxInheritDepth = 0; maxInheritDepth < 5; maxInheritDepth++) {
      const expected = await composition([nodes], { maxInheritDepth });
      assert.deepEqual(await always(nodes, edit('wall/Window'), { maxInheritDepth }), { ...expected, leftOut: ['wall/Window'] });
    }
  });

  for (const wall of ['/wall', 'site/wall', '/m0//wall', 'wall/']) {
    it(`the node the names start at has a slash in its own path: ${wall}`, async (t) => {
      const warn = t.mock.method(console, 'warn', () => {});
      const source = [node(wall, 'IfcWall', { Window: 'win' }), { ...win, children: { Frame: 'frame' } }, node('frame', 'IfcMember'), node('holder', 'IfcWall', { Window: `${wall}/Window`, Frame: `${wall}/Window/Frame` })];
      const expected = await composition([source]);
      assert.deepEqual(expected.edges, ['holder Frame frame', 'holder Window win', 'win Frame frame', `${wall} Window win`].sort());
      assert.deepEqual(expected.leftOut, []);
      assert.equal(warn.mock.callCount(), 0);
      assert.deepEqual(await always(source, edit(`${wall}/Window`)), { ...expected, leftOut: [`${wall}/Window`] });
      assert.ok(warn.mock.calls.some(({ arguments: [text] }) => String(text).includes(`for example ${wall}/Window.`)));
    });
  }

  it('shapes that hold each other by their full paths are nodes without a class', async () => {
    const shapes: IfcxNode[] = [
      { path: '/World', children: { Wall: '/World/Wall' } },
      { path: '/World/Wall', children: { Body: '/World/Wall/Body' } },
      { path: '/World/Wall/Body', attributes: { 'usd::usdgeom::mesh': mesh } },
    ];
    assert.deepEqual(await always([], shapes), {
      paths: ['/World', '/World/Wall', '/World/Wall/Body'], edges: ['/World Wall /World/Wall', '/World/Wall Body /World/Wall/Body'], leftOut: [],
    });
  });

  it('a class in any layer makes a node, also where a stronger layer takes it away', async () => {
    const source = [node('wall', 'IfcWall', { Window: 'win' }), win];
    const layers = [source, [node('wall/Window', 'IfcWindow')], [{ path: 'wall/Window', attributes: { 'bsi::ifc::class': null } }]];
    const { paths, leftOut } = await composition(layers as IfcxNode[][]);
    assert.deepEqual([paths, leftOut], [['wall', 'wall/Window', 'win'], []]);
  });

  it('a child that a layer removes still has the name', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const { paths, leftOut } = await always([node('wall', 'IfcWall', { Window: null })], edit('wall/Window'));
    assert.deepEqual([paths, leftOut], [['wall'], ['wall/Window']]);
  });

  it('a path below a node that has no such child is a node', async () => {
    const { paths, leftOut } = await always([{ ...node('wall', 'IfcWall', { Window: 'win' }), inherits: { type: 'type', missing: 'nowhere' } }, win, node('type', 'IfcWallType')], edit('wall/Body'));
    assert.deepEqual([paths, leftOut], [['type', 'wall', 'wall/Body', 'win'], []]);
  });

  it('an entry goes where a template is named by child names, since that is not followed', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const roots = Array.from({ length: 9 }, (_, i): IfcxNode => (i ? { path: `r${i}`, inherits: { type: `r${i - 1}/X` } } : { path: 'r0', children: { X: 't0' } }));
    const targets = Array.from({ length: 9 }, (_, i): IfcxNode => ({ path: `t${i}`, children: i < 8 ? { X: `t${i + 1}` } : {} }));
    const expected = await composition([[...roots, ...targets]]);
    const entries = roots.flatMap(({ path }) => edit(`${path}/X`));
    assert.deepEqual(await always([...roots, ...targets], entries), { ...expected, leftOut: entries.map(({ path }) => path) });
  });

  it('what is below an entry that is left out goes with it, also where the entry holds it', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const source = [{ ...node('wall', 'IfcWall'), inherits: { type: 'type' } }, node('type', 'IfcWallType', { Window: 'win' }), win];
    const { paths, leftOut } = await always(source, [{ path: 'wall/Window', children: { Part: 'wall/Window/Part' } }, { path: 'wall/Window/Part' }]);
    assert.deepEqual([paths, leftOut], [['type', 'wall', 'win'], ['wall/Window', 'wall/Window/Part']]);
  });

  it('a child that another one replaced below such a node stays', async () => {
    const { paths } = await composition([
      [node('/wall', 'IfcWall', { Window: 'win' }), win, node('holder', 'IfcWall', { Window: '/wall/Window' }), node('other', 'IfcWindow')],
      [{ path: '/wall', children: { Window: null } }, { path: 'holder', children: { Window: 'other' } }],
    ]);
    assert.deepEqual(paths, ['/wall', 'holder', 'other', 'win']);
  });

  it('an entry that is left out cannot stop the file from being read', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const roles = Object.fromEntries(Array.from({ length: 65_537 }, (_, i) => [`r${i}`, 'empty']));
    const data: IfcxNode[] = [{ path: 'wall', children: { Window: 'win' } }, { path: 'win' }, { path: 'wide', inherits: roles }, { path: 'empty' }, { path: 'wall/Window', inherits: { type: 'wide/missing' } }];
    const stack = createLayerStack();
    stack.addLayer({ data } as never, new ArrayBuffer(0), 'l', { type: 'file', filename: 'l', size: 0 });
    assert.deepEqual([...composeFederated(stack).composed.keys()].sort(), ['empty', 'wall', 'wide', 'win']);
    assert.match(String(warn.mock.calls[0].arguments[0]), /1 node\(s\) .*wall\/Window/);
  });

  it('entries that would take too long to follow are left out, and the file is read', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const roles = Object.fromEntries(Array.from({ length: 3_000 }, (_, i) => [`r${i}`, `role${i}`]));
    const entries = Array.from({ length: 5_000 }, (_, i): IfcxNode => ({ path: `root/part${i}` }));
    // Nodes end where this path has a slash, but none of them is a part of it.
    const deep = 'a/'.repeat(200_000);
    const data: IfcxNode[] = [{ path: 'root', inherits: roles }, ...Object.values(roles).map((path) => ({ path })), ...entries,
      ...Array.from({ length: 500 }, (_, i) => ({ path: 'b'.repeat(2 * i + 1) })), { path: deep }];
    const started = performance.now();
    const stack = createLayerStack();
    stack.addLayer({ data } as never, new ArrayBuffer(0), 'l', { type: 'file', filename: 'l', size: 0 });
    const { composed } = composeFederated(stack);
    assert.ok(composed.has('root/part0'));
    assert.deepEqual([composed.has(`root/part${entries.length - 1}`), composed.has(deep)], [false, false]);
    assert.ok(performance.now() - started < 5_000);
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
    stack.addLayer({ data: [{ path: 'root', inherits: roles }, { path: 'empty' }, ...shapes] } as never, new ArrayBuffer(0), 'l', { type: 'file', filename: 'l', size: 0 });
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
      ...(full ? Object.values(children).map((path) => ({ path })) : [])] } as never, new ArrayBuffer(0), 'l', { type: 'file', filename: 'l', size: 0 });
    const { pathIndex } = composeFederated(stack);
    assert.equal(pathIndex.getStats().hierarchicalTruncated ?? false, full);
    assert.equal(pathIndex.resolvePath(`${wall}/Window`), 'win', wall);
    assert.equal(pathIndex.resolvePath(`${wall}/Window/Frame`), 'frame', wall);
    assert.equal(pathIndex.resolvePath(`${wall}/Door`), null, wall);
  }
});

it('an exact node comes first in the path index, whatever the order and the size of its prepared part (#14937)', () => {
  const children = Object.fromEntries(Array.from({ length: 70_000 }, (_, i) => [`c${i}`, `n${i}`]));
  const classed = { 'bsi::ifc::class': { code: 'IfcWall', uri: '' } };
  const nodesAt = (a: string): IfcxNode[] => [{ path: a, children: { B: 'b' } }, { path: 'b', children: { C: 'c', D: 'd' } }, { path: 'c' }, { path: 'd' }, { path: `${a}/B`, attributes: classed, children: { C: 'd' } }];
  for (const a of ['a', '/a', '/m//a']) for (const order of [nodesAt(a), nodesAt(a).reverse()]) for (const full of [false, true]) {
    const stack = createLayerStack();
    stack.addLayer({ data: [...(full ? [{ path: 'big', children }] : []), ...order, ...(full ? Object.values(children).map((path) => ({ path })) : [])] } as never, new ArrayBuffer(0), 'l', { type: 'file', filename: 'l', size: 0 });
    const { pathIndex } = composeFederated(stack);
    assert.equal(pathIndex.getStats().hierarchicalTruncated ?? false, full);
    assert.deepEqual(['B', 'B/C', 'B/D', 'B/E'].map((path) => pathIndex.resolvePath(`${a}/${path}`)), [`${a}/B`, 'd', 'd', null], a);
  }
});

it('the path index looks up a very long path quickly (#14937)', () => {
  const n = 600;
  const stack = createLayerStack();
  const data = Array.from({ length: n }, (_, i) => ({ path: '/a'.repeat(i + 1), attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' } } }));
  stack.addLayer({ data } as never, new ArrayBuffer(0), 'l', { type: 'file', filename: 'l', size: 0 });
  const { pathIndex } = composeFederated(stack);
  const started = performance.now();
  assert.equal(pathIndex.resolvePath('/a'.repeat(n * n) + '/missing'), null);
  assert.ok(performance.now() - started < 1_000);
});

it('a path index built from the layers alone leaves out the same entries (#14937)', () => {
  const stack = createLayerStack();
  stack.addLayer({ data: [{ path: '/wall', children: { Window: 'win' } }, { path: 'win' }, { path: '/wall/Window' }] } as never, new ArrayBuffer(0), 'l', { type: 'file', filename: 'l', size: 0 });
  const index = createPathIndex();
  index.buildIndex(stack.getEnabledLayers());
  assert.deepEqual(index.getAllUuids(), ['/wall', 'win']);
  assert.equal(index.resolvePath('/wall/Window'), 'win');
});

for (const a of ['a', '/a', '/m/a']) {
  const [b, longer, longest] = [`${a}/B`, `${a}/B/D/E`, `${a}/B/D/E/F`];
  // `win` is reached from `a` only: the nodes at the longer paths have no such child.
  const source = (holder: Record<string, string | null>): IfcxNode[] => [
    node('project', 'IfcProject', { a, longer, longest, storey: 'storey' }), node('storey', 'IfcBuildingStorey', holder), node(a, 'IfcSite', { B: 'b' }), node('b', 'IfcBuilding', { D: 'd' }), node('d', 'IfcSpace', { E: 'e' }), node('e', 'IfcSpace', { F: 'f' }),
    node('f', 'IfcSpace', { G: 'win' }), node('win', 'IfcWindow'), node(b, 'IfcWall'), node(longer, 'IfcWall'), node(longest, 'IfcWall'),
  ];

  it(`a reference goes on from a shorter node where the longer ones have no such child: ${a} (#14937)`, async () => {
    for (const [way, found] of await load(source({ w: `${longest}/G` }))) assert.ok(found.includes('win IfcWindow "" in f and storey'), `${way}: ${found}`);
  });

  it(`a child that such a reference named stays when the reference is replaced: ${a} (#14937)`, async () => {
    // The reference is replaced, and the only other edge to the window is removed.
    for (const [way, found] of await load(source({ w: `${longest}/G` }), [{ path: 'storey', children: { w: 'd' } }, { path: 'f', children: { G: null } }])) assert.ok(found.some((line) => line.startsWith('win ')), `${way}: ${found}`);
  });
}
