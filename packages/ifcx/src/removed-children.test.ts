/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #14459: a child whose edge a later `null` removes leaves the model with its
// subtree. It used to come back as a root and was still drawn.
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { RelationshipType } from '@ifc-lite/data';
import { addIfcxOverlay, bakeLayers, composeIfcx, parseFederatedIfcx, parseIfcx } from './index.js';
import type { IfcxFile, IfcxNode, IfcxParseResult } from './index.js';

const CLASS = 'bsi::ifc::class';
const MESH = 'usd::usdgeom::mesh';
const DELETED = 'ifclite::deleted';
const triangle = { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] };

type Children = Record<string, string | null>;
/** A classed node with one triangle, so that every node still in the model is one entity and one mesh. */
const part = (path: string, children?: Children, extra: Partial<IfcxNode> = {}): IfcxNode => ({
  path, ...(children ? { children } : {}), ...extra,
  attributes: { [CLASS]: { code: 'IfcBuildingElementProxy', uri: '' }, [MESH]: triangle, ...extra.attributes },
});
const edges = (path: string, children: Children): IfcxNode => ({ path, children });

const file = (data: IfcxNode[]): IfcxFile => ({
  header: { id: 'removed-child', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: '', timestamp: '2026-12-22T00:00:00Z' },
  imports: [], schemas: {}, data,
});
const buffer = (data: IfcxNode[]) => new TextEncoder().encode(JSON.stringify(file(data))).buffer;
const layer = (data: IfcxNode[], index: number) => ({ name: `layer-${index}.ifcx`, buffer: buffer(data) });

const drawn = (model: IfcxParseResult) => [...new Set(model.meshes.map(mesh => model.idToPath.get(mesh.expressId)))].sort();
const entities = (model: IfcxParseResult) => [...model.pathToId.keys()].sort();

/** The layers, weakest first, through every way to load them: merged in one file, federated, and as overlays. */
async function load(...layers: IfcxNode[][]): Promise<[string, IfcxParseResult][]> {
  let overlaid = await parseFederatedIfcx([layer(layers[0], 0)]);
  for (let i = 1; i < layers.length; i++) overlaid = await addIfcxOverlay(overlaid, buffer(layers[i]), `layer-${i}.ifcx`);
  return [
    ['one file', await parseIfcx(buffer(layers.flat()))],
    ['one federated file', await parseFederatedIfcx([layer(layers.flat(), 0)])],
    ['federated layers', await parseFederatedIfcx(layers.map(layer))],
    ['overlays', overlaid],
  ];
}

/** `paths` are the entities in the model, and the ones drawn. */
async function expectModel(paths: string[], ...layers: IfcxNode[][]) {
  for (const [how, model] of await load(...layers)) {
    assert.deepEqual(entities(model), paths, `entities, ${how}`);
    assert.deepEqual(drawn(model), paths, `meshes, ${how}`);
  }
}

describe('#14459 a child removed with a null edge', () => {
  it('leaves the model instead of becoming a root', async () => {
    await expectModel(['p'], [part('p', { c: 'c' }), part('c')], [edges('p', { c: null })]);
  });

  it('takes its subtree with it, except the parts held elsewhere', async () => {
    await expectModel(['keep', 'p', 'shared', 'shared-child'],
      [
        part('p', { c: 'c', keep: 'keep' }), part('c', { own: 'own', shared: 'shared' }),
        part('own', { deep: 'deep' }), part('deep'),
        part('keep', { shared: 'shared' }), part('shared', { x: 'shared-child' }), part('shared-child'),
      ],
      [edges('p', { c: null })]);
  });

  it('is gone from the relationships, the spatial tree, the path index and a bake', async () => {
    const base = [
      part('project', { Storey: 'storey' }, { attributes: { [CLASS]: { code: 'IfcProject', uri: '' } } }),
      part('storey', { Wall: 'wall', Door: 'door' }, { attributes: { [CLASS]: { code: 'IfcBuildingStorey', uri: '' } } }),
      part('wall', { Opening: 'opening' }), part('opening'), part('door'),
    ];
    const removal = [edges('storey', { Wall: null })];
    for (const [how, model] of await load(base, removal)) {
      const storey = model.pathToId.get('storey')!;
      const door = model.pathToId.get('door')!;
      assert.deepEqual(model.relationships.getRelated(storey, RelationshipType.ContainsElements, 'forward'), [door], how);
      assert.deepEqual(model.spatialHierarchy.byStorey.get(storey), [door], how);
      if ('pathIndex' in model) {
        const { pathIndex, pathToLayers } = model as Awaited<ReturnType<typeof parseFederatedIfcx>>;
        assert.equal(pathIndex.resolvePath('storey/Wall'), null, how);
        assert.equal(pathIndex.resolvePath('wall'), null, how);
        assert.equal(pathToLayers.has('opening'), false, how);
      }
    }
    // A baked file states no edge to remove, so what stayed in it would be a root for good.
    assert.deepEqual(bakeLayers([file(base), file(removal)]).data.map(node => node.path), ['door', 'project', 'storey']);
  });

  it('stays when the edge is set again, whichever layer does it', async () => {
    const base = [part('p', { c: 'c' }), part('c', { d: 'd' }), part('d')];
    await expectModel(['c', 'd', 'p'], base, [edges('p', { c: null })], [edges('p', { c: 'c' })]);
    await expectModel(['c', 'd', 'p'], base, [edges('p', { c: null })], [edges('p', { again: 'c' })]);
    await expectModel(['p'], base, [edges('p', { c: null })], [edges('p', { c: 'c' })], [edges('p', { c: null })]);
    // A weaker removal has nothing to remove.
    await expectModel(['c', 'd', 'p'], [edges('p', { c: null })], base);
  });

  it('stays when it is still held elsewhere or moved', async () => {
    await expectModel(['c', 'p', 'q'], [part('p', { c: 'c' }), part('q', { c: 'c' }), part('c')], [edges('p', { c: null })]);
    const base = [part('p', { c: 'c' }), part('q'), part('c')];
    await expectModel(['c', 'p', 'q'], base, [edges('p', { c: null }), edges('q', { c: 'c' })]);
    await expectModel(['c', 'p', 'q'], base, [edges('q', { c: 'c' })], [edges('p', { c: null })]);
    await expectModel(['c', 'p', 'q'], base, [edges('p', { c: null })], [edges('q', { c: 'c' })]);
    // Both edges removed: nothing holds it any more.
    await expectModel(['p', 'q'], base, [edges('q', { c: 'c' }), edges('p', { c: null })], [edges('q', { c: null })]);
  });

  it('is only what an explicit null removes: a child whose edge points elsewhere now stays a root', async () => {
    const base = [part('p', { c: 'c' }), part('c'), part('d')];
    await expectModel(['c', 'd', 'p'], base, [edges('p', { c: 'd' })]);
    // The null came first, so `c` was removed before the name was used again.
    await expectModel(['d', 'p'], base, [edges('p', { c: null })], [edges('p', { c: 'd' })]);
    // The null takes the child the edge had by then, not the one it had before.
    await expectModel(['c', 'p'], base, [edges('p', { c: 'd' })], [edges('p', { c: null })]);
    // `q` removed `c`, but `p` never did.
    const two = [...base, part('q', { c: 'c' })];
    await expectModel(['c', 'd', 'p', 'q'], two, [edges('p', { c: 'd' }), edges('q', { c: null })]);
    await expectModel(['c', 'd', 'p', 'q'], two, [edges('q', { c: null }), edges('p', { c: 'd' })]);
    // Nor when both edges are of one parent.
    await expectModel(['c', 'd', 'p'], base, [edges('p', { again: 'c' })], [edges('p', { c: 'd', again: null })]);
    // What counts is how the edge was lost in the end: `c` was set again, then removed.
    await expectModel(['d', 'p'], base, [edges('p', { c: 'd' })], [edges('p', { c: 'c' })], [edges('p', { c: null })]);
    // `p` holds `c` by another name, so it did not lose it, and takes it along.
    await expectModel(['d', 'r'], [part('r', { p: 'p' }), ...base], [edges('p', { c: 'd', again: 'c' })], [edges('p', { c: null }), edges('r', { p: null, d: 'd' })]);
  });

  it('stays when an unrelated file used its edge name and only another parent removes it', async () => {
    const a = [
      part('proj', { Storey: 's1', Zone: 'zone' }), part('zone', { Storey: 's1' }), part('s1', { Wall: 'w1' }), part('w1'),
    ];
    const b = [part('proj', { Storey: 's2' }), part('s2', { Wall: 'w2' }), part('w2')];
    const overlay = [edges('zone', { Storey: null })];
    await expectModel(['proj', 's1', 'w1', 'zone'], a, overlay);
    await expectModel(['proj', 's1', 's2', 'w1', 'w2', 'zone'], a, b, overlay);
    await expectModel(['proj', 's1', 's2', 'w1', 'w2', 'zone'], b, a, overlay);
    // The same when the overlay removes the other parent whole.
    const whole = [edges('proj', { Zone: null })];
    await expectModel(['proj', 's1', 'w1'], a, whole);
    await expectModel(['proj', 's1', 's2', 'w1', 'w2'], a, b, whole);
  });

  it('does not remove a node it changed places with when an unrelated file used its edge name', async () => {
    // `x` changed places with `c`. `p` lost one of its two edges to `c` to another target, so it removed neither.
    const base = [part('p', { c: 'c', again: 'c' }), part('c', { x: 'x' }), part('x'), part('d')];
    const swap = [edges('c', { x: null }), edges('x', { c: 'c' }), edges('p', { again: null })];
    await expectModel(['c', 'd', 'p', 'x'], base, swap);
    await expectModel(['c', 'd', 'p', 'x'], base, [edges('p', { c: 'd' })], swap);
  });

  it('keeps both of two separate exports with one root path and one project name', async () => {
    // Every file of our exporter has this root, with the project below it by name.
    const exported = (id: string) => [
      edges('00000000-0000-4000-8000-000000000000', { Project: `project-${id}` }),
      part(`project-${id}`, { Storey: `storey-${id}` }), part(`storey-${id}`, { Wall: `wall-${id}` }), part(`wall-${id}`),
    ];
    await expectModel(['project-a', 'project-b', 'storey-a', 'storey-b', 'wall-a', 'wall-b'], exported('a'), exported('b'));
    // The same one level down: one project, two storeys of one name.
    await expectModel(['project', 's1', 's2', 'w1', 'w2'],
      [part('project', { Storey: 's1' }), part('s1', { Wall: 'w1' }), part('w1')],
      [part('project', { Storey: 's2' }), part('s2', { Wall: 'w2' }), part('w2')]);
  });

  it('keeps a node that never had a parent', async () => {
    await expectModel(['c', 'p', 'root'], [part('p'), part('c'), part('root')], [edges('p', { c: null, root: null })]);
  });

  it('stays as the new root when it changes places with its parent', async () => {
    const swap = [edges('p', { c: null }), edges('c', { p: 'p' })];
    await expectModel(['c', 'p'], [part('p', { c: 'c' }), part('c')], swap);
    await expectModel(['c', 'm', 'p'], [part('p', { m: 'm' }), part('m', { c: 'c' }), part('c')], [edges('m', { c: null }), edges('c', { p: 'p' })]);
    // Taking one of two former parents along is not enough: `q` removed `c` as well.
    await expectModel(['q'], [part('p', { c: 'c' }), part('q', { c: 'c' }), part('c')], [...swap, edges('q', { c: null })]);
  });

  it('goes with that parent when a node outside removed it', async () => {
    const swap = [edges('p', { c: null }), edges('c', { p: 'p' })];
    const base = [part('r', { p: 'p' }), part('p', { c: 'c' }), part('c')];
    await expectModel(['r'], base, [...swap, edges('r', { p: null })]);
    // `r` did not remove its edge, so it holds `p` beside `c`.
    await expectModel(['c', 'p', 'r'], base, swap);
    await expectModel(['c', 'p', 'r'], base, [...swap, edges('r', { p: null, c: 'c' })]);
    await expectModel(['c', 'p', 'r'], base, [edges('r', { p: null })], [...swap, edges('r', { again: 'p' })]);
    // The same through a node in between.
    const chain = [part('r', { q: 'q' }), part('q', { p: 'p' }), part('p', { c: 'c' }), part('c')];
    await expectModel(['r'], chain, [edges('p', { c: null }), edges('c', { q: 'q' }), edges('r', { q: null })]);
    await expectModel(['c', 'p', 'q', 'r'], chain, [edges('p', { c: null }), edges('c', { q: 'q' })]);
    // And when the node outside is deleted.
    await expectModel([], base, [...swap, edges('r', { p: null }), { path: 'r', attributes: { [DELETED]: true } }]);
  });

  it('goes with a holder that is itself removed', async () => {
    // `c` loses its first parent and moves under `gone`, which a later layer removes.
    await expectModel(['p'],
      [part('p', { c: 'c', gone: 'gone' }), part('gone'), part('c')],
      [edges('p', { c: null }), edges('gone', { c: 'c' })],
      [edges('p', { gone: null })]);
  });
});

describe('#14459 cycles', () => {
  it('removes nodes that only hold each other', async () => {
    await expectModel(['p'], [part('p', { a: 'a' }), part('a', { b: 'b' }), part('b', { a: 'a', x: 'x' }), part('x')], [edges('p', { a: null })]);
    await expectModel(['p'], [part('p', { a: 'a' }), part('a', { a: 'a' })], [edges('p', { a: null })]);
    // Held once from outside by a node that is gone altogether.
    await expectModel(['p'],
      [part('p', { q: 'q' }), part('q', { a: 'a' }), part('a', { b: 'b' }), part('b', { a: 'a' })],
      [edges('q', { a: null }), edges('p', { q: null })]);
    // The same, with a holder that is deleted.
    await expectModel(['p'],
      [part('p'), part('q', { a: 'a' }), part('a', { b: 'b' }), part('b', { a: 'a' })],
      [edges('q', { a: null }), { path: 'q', attributes: { [DELETED]: true } }]);
  });

  it('keeps a cycle that is still held, or that nothing outside ever held', async () => {
    const cycle = [part('a', { b: 'b' }), part('b', { a: 'a' })];
    await expectModel(['a', 'b', 'p', 'q'], [part('p', { a: 'a' }), part('q', { b: 'b' }), ...cycle], [edges('p', { a: null })]);
    // The removal elsewhere makes the reader look; the loose cycle is still not its business.
    await expectModel(['a', 'b', 'p'], [part('p', { c: 'c' }), part('c'), ...cycle], [edges('p', { c: null })]);
    // A second edge inside the cycle: `a` is still held by `b`.
    await expectModel(['a', 'b'], [part('a', { b: 'b' }), part('b', { a: 'a', again: 'a' })], [edges('b', { again: null })]);
    // An edge to itself never placed a node under anything.
    await expectModel(['a'], [part('a', { self: 'a' })], [edges('a', { self: null })]);
    // Two loose cycles that once held each other: every node is still held, and nothing else ever held them.
    await expectModel(['a', 'b', 'c', 'd'],
      [part('a', { b: 'b', c: 'c' }), part('b', { a: 'a' }), part('c', { d: 'd', a: 'a' }), part('d', { c: 'c' })],
      [edges('a', { c: null }), edges('c', { a: null })]);
    // The former holder sits below the cycle, so the cycle was never under it.
    await expectModel(['a', 'b', 'low'], [...cycle, part('b', { low: 'low' }), part('low', { a: 'a' })], [edges('low', { a: null })]);
  });

  it('keeps the node a cycle is cut at', async () => {
    const cycle = [part('a', { b: 'b' }), part('b', { a: 'a' })];
    await expectModel(['a', 'b'], cycle, [edges('b', { a: null })]);
    await expectModel(['p'], [part('p', { a: 'a' }), ...cycle], [edges('p', { a: null }), edges('b', { a: null })]);
    // Cut twice, neither is above the other.
    await expectModel([], cycle, [edges('b', { a: null }), edges('a', { b: null })]);
  });

  const paths = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);
  const all = (names: string[], child?: null): Children => Object.fromEntries(names.map(name => [name, child === null ? null : name]));
  /** The composed node count and the warnings that are not about a cut cycle. */
  function composeQuietly(data: IfcxNode[]): [number, string[]] {
    const warn = mock.method(console, 'warn', () => {});
    try {
      const { size } = composeIfcx(file(data));
      return [size, warn.mock.calls.map(call => String(call.arguments[0])).filter(text => !text.includes('Circular'))];
    } finally {
      warn.mock.restore();
    }
  }

  it('turns a large group around without a limit in the way', () => {
    const members = paths('m', 20_000);
    assert.deepEqual(composeQuietly([
      edges('sys', all(members)), edges('sys', all(members, null)), ...members.map(path => edges(path, { sys: 'sys' })),
    ]), [20_001, []]);
  });

  it('keeps the nodes and warns where that search would take too long', () => {
    // Every top shares all the leaves, and every leaf once held a top.
    const [tops, leaves] = [paths('top', 1200), paths('leaf', 1200)];
    const [size, warnings] = composeQuietly([
      edges('hub', { ...all(tops), ...all(leaves) }), edges('hub', all(tops, null)),
      ...tops.map(path => edges(path, { hub: 'hub' })),
      ...leaves.flatMap(path => [edges(path, { top: 'top0' }), edges(path, { top: null })]),
    ]);
    assert.equal(size, 2401);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^\[ifcx\] Too many nodes changed places/);
  });

  it('composes a very large loose cycle beside a removal', () => {
    // A star, so that composition does not recurse deeply: 150,000 nodes that lead to each other.
    const members = paths('m', 150_000);
    assert.deepEqual(composeQuietly([
      edges('hub', all(members)), ...members.map(path => edges(path, { hub: 'hub' })),
      edges('p', { c: 'c' }), edges('c', {}), edges('p', { c: null }),
    ]), [150_002, []]);
  });

  it('handles a long chain without recursion of its own', () => {
    // Composition recurses over depth today, so the chain stays below that and the width carries the size.
    const data: IfcxNode[] = [edges('p', { c: 'n0' })];
    for (let i = 0; i < 400; i++) data.push(edges(`n${i}`, { next: `n${i + 1}`, back: 'n0' }));
    data.push(edges('n400', {}), edges('p', { c: null }));
    assert.deepEqual([...composeIfcx(file(data)).keys()], ['p']);
  });
});

describe('#14459 inherits is not a parent edge', () => {
  const wall = (path: string, extra: Partial<IfcxNode>) => part(path, undefined, extra);

  it('keeps a type that was listed as a child while an occurrence uses it', async () => {
    const window = { [CLASS]: { code: 'IfcWindow', uri: '' } };
    const base = [
      part('p', { Type: 'type', A: 'a' }),
      part('type', { Frame: 'frame' }, { attributes: window }), part('frame'),
      part('a', undefined, { inherits: { windowType: 'type' }, attributes: window }),
    ];
    for (const [how, model] of await load(base, [edges('p', { Type: null })])) {
      assert.deepEqual(entities(model), ['a', 'frame', 'p', 'type'], how);
      assert.equal(model.entities.getTypeName(model.pathToId.get('type')!), 'IfcWindowType', how);
      // A type shows no geometry of its own; its frame is drawn at the occurrence.
      assert.deepEqual(drawn(model), ['a', 'frame', 'p'], how);
    }
    // Without an occurrence it is a removed child like any other.
    for (const [how, model] of await load(base, [edges('p', { Type: null, A: null })])) {
      assert.deepEqual(entities(model), ['p'], how);
    }
  });

  it('does not keep an element that only a removed occurrence used as its type', async () => {
    const window = { [CLASS]: { code: 'IfcWindow', uri: '' } };
    await expectModel(['b', 'p'],
      [
        part('p', { Type: 'type', A: 'a', B: 'b' }), part('type', undefined, { attributes: window }),
        part('a', undefined, { inherits: { windowType: 'type' }, attributes: window }),
        part('b', undefined, { inherits: { base: 'type' }, attributes: window }),
      ],
      [edges('p', { Type: null, A: null })]);
  });

  it('keeps a material that was listed as a child while an element uses it', async () => {
    const base = [
      part('p', { M: 'm', W: 'w' }),
      { path: 'm', attributes: { 'bsi::ifc::material': { code: 'CONCRETE', uri: '' } } },
      wall('w', { inherits: { material: 'm' } }),
    ];
    for (const [how, model] of await load(base, [edges('p', { M: null })])) {
      assert.equal(model.entities.getName(model.pathToId.get('m')!), 'CONCRETE', how);
    }
  });

  it('keeps a material with a class, and a type of a type class under any edge', async () => {
    const material = { 'bsi::ifc::material': { code: 'CONCRETE', uri: '' }, [CLASS]: { code: 'IfcMaterial', uri: '' } };
    const ofClass = (code: string) => ({ attributes: { [CLASS]: { code, uri: '' } } });
    const base = [
      part('p', { M: 'm', T: 't', U: 'u', W: 'w', X: 'x' }),
      { path: 'm', attributes: material }, part('t', undefined, ofClass('IfcWallType')), part('u', undefined, ofClass('IfcWindowType')),
      part('w', undefined, { inherits: { material: 'm', wallType: 't' }, ...ofClass('IfcWallStandardCase') }),
      part('x', undefined, { inherits: { type: 'u' }, ...ofClass('IfcWindow') }),
    ];
    for (const [how, model] of await load(base, [edges('p', { M: null, T: null, U: null })])) {
      assert.deepEqual(entities(model), ['m', 'p', 't', 'u', 'w', 'x'], how);
      assert.deepEqual(drawn(model), ['p', 'w', 'x'], how);
      const ids = (path: string) => model.pathToId.get(path)!;
      assert.deepEqual(model.relationships.getRelated(ids('m'), RelationshipType.AssociatesMaterial, 'forward'), [ids('w')], how);
    }
    for (const [how, model] of await load(base, [edges('p', { M: null, T: null, U: null, W: null, X: null })])) {
      assert.deepEqual(entities(model), ['p'], how);
    }
  });

  it('removes an element others inherit from, and leaves their values', async () => {
    const base = [
      part('p', { C: 'c', D: 'd' }), part('c', undefined, { attributes: { 'bsi::ifc::prop::Name': 'From c' } }),
      { path: 'd', inherits: { base: 'c' } },
    ];
    const layers = [base, [edges('p', { C: null })]];
    await expectModel(['d', 'p'], ...layers);
    for (const [how, model] of await load(...layers)) assert.equal(model.entities.getName(model.pathToId.get('d')!), 'From c', how);
  });

  it('keeps a child that one occurrence masks but the type still holds', async () => {
    const base = [part('type', { o: 'o' }), part('o'), { path: 'w', inherits: { base: 'type' } }];
    await expectModel(['o', 'type', 'w'], base, [edges('w', { o: null })]);
    await expectModel(['type', 'w'], base, [edges('type', { o: null })]);
  });
});

describe('#14459 child paths with a slash', () => {
  it('follows an alias to the node it names', async () => {
    const base = [part('p', { alias: 'q/c' }), part('q', { c: 'c' }), part('c')];
    await expectModel(['c', 'p', 'q'], base, [edges('p', { alias: null })]);
    // The alias resolves through `q`, so it goes with that edge.
    await expectModel(['p', 'q'], base, [edges('q', { c: null })]);
  });

  it('stays when the alias that named it points elsewhere now', async () => {
    const base = [part('p', { alias: 'q/c' }), part('q', { c: 'c' }), part('c', { e: 'e' }), part('e'), part('d')];
    const moved = [edges('p', { alias: 'd' })];
    await expectModel(['c', 'd', 'e', 'p', 'q'], base, moved, [edges('q', { c: null })]);
    await expectModel(['c', 'd', 'e', 'p', 'q'], base, [edges('q', { c: null })], moved);
    // The same when the node the alias goes through is removed.
    await expectModel(['c', 'd', 'e', 'p', 'r'], [part('r', { q: 'q' }), ...base], moved, [edges('r', { q: null })]);
    // `p` holds it by another name, so it did not lose it.
    await expectModel(['d', 'r'], [part('r', { p: 'p', q: 'q', d: 'd' }), ...base],
      [edges('p', { alias: 'd', direct: 'c' })], [edges('r', { p: null, q: null })]);
  });

  it('follows such an alias through every edge there ever was', async () => {
    const moved = [edges('p', { alias: 'd' })];
    // Through another alias, and through one that names something else by now.
    const nested = [part('p', { alias: 'x/m/c' }), part('x', { m: 'a/t' }), part('a', { t: 't' }), part('t', { c: 'c' }), part('c'), part('d'), part('u')];
    await expectModel(['a', 'c', 'd', 'p', 't', 'u', 'x'], nested, moved, [edges('t', { c: null })]);
    await expectModel(['a', 'c', 'd', 'p', 't', 'u', 'x'], nested, moved, [edges('a', { t: 'u' }), edges('t', { c: null })]);
    // Through a template, and through one that is not inherited any more.
    const template = [part('p', { alias: 'q/c' }), part('q', undefined, { inherits: { base: 't' } }), part('t', { c: 'c' }), part('c'), part('d')];
    await expectModel(['c', 'd', 'p', 'q', 't'], template, moved, [edges('t', { c: null })]);
    await expectModel(['c', 'd', 'p', 'q', 't'], template, moved, [{ path: 'q', inherits: { base: null } }, edges('t', { c: null })]);
    // Through an edge of a node to itself.
    await expectModel(['c', 'd', 'p', 'q'], [part('p', { alias: 'q/self/c' }), part('q', { self: 'q', c: 'c' }), part('c'), part('d')],
      moved, [edges('q', { self: null, c: null })]);
  });

  it('still goes when the alias was removed too', async () => {
    const base = [part('p', { alias: 'q/c' }), part('q', { c: 'c' }), part('c')];
    await expectModel(['p', 'q'], base, [edges('p', { alias: null }), edges('q', { c: null })]);
    await expectModel(['p', 'q'], base, [edges('q', { c: null })], [edges('p', { alias: null })]);
    // The alias points elsewhere for a while, comes back and is removed.
    await expectModel(['d', 'p', 'q'], [...base, part('d')], [edges('p', { alias: 'd' })], [edges('p', { alias: 'q/c' })],
      [edges('p', { alias: null }), edges('q', { c: null })]);
    // An alias to another child says nothing about this one.
    await expectModel(['d', 'o', 'p', 'q'], [part('p', { alias: 'q/o' }), part('q', { c: 'c', o: 'o' }), part('c'), part('o'), part('d')],
      [edges('p', { alias: 'd' })], [edges('q', { c: null })]);
  });

  it('is not kept by a lost alias that only leads back to itself', async () => {
    await expectModel(['d', 'p', 'q', 'x', 'y'], [
      part('p', { alias: 'x/e' }), part('x', { e: 'y/e' }), part('y', { e: 'x/e' }), part('q', { c: 'c' }), part('c'), part('d'),
    ], [edges('p', { alias: 'd' }), edges('q', { c: null })]);
  });

  describe('where a lost alias takes too long to follow', () => {
    /** Composes quietly, and returns the paths and how often it warned about a lost path. */
    function compose(data: IfcxNode[]): [string[], number] {
      const warn = mock.method(console, 'warn', () => {});
      try {
        const paths = [...composeIfcx(file(data)).keys()].sort();
        return [paths, warn.mock.calls.filter(call => /^\[ifcx\] .*lost child path/.test(String(call.arguments[0]))).length];
      } finally {
        warn.mock.restore();
      }
    }
    const removal = [edges('q', { c: 'c' }), edges('c', {}), edges('q', { c: null })];

    it('removes nothing and warns when the alias has no end', () => {
      const data = [edges('p', { alias: 'x/e' }), edges('x', { e: 'x/e/e' }), edges('p', { alias: 'd' }), edges('d', {})];
      assert.deepEqual(compose([...data, ...removal]), [['c', 'd', 'p', 'q', 'x'], 1]);
      // Without a removal there is nothing to find out.
      assert.deepEqual(compose(data), [['d', 'p', 'x'], 0]);
    });

    it('stays small when each step adds a long path', () => {
      // A few kilobytes of file: without a count per segment this takes gigabytes.
      const data = [edges('p', { alias: 'x/e' }), edges('x', { e: `x${'/e'.repeat(2000)}` }), edges('p', { alias: 'd' }), edges('d', {})];
      assert.deepEqual(compose([...data, ...removal]), [['c', 'd', 'p', 'q', 'x'], 1]);
      // One long alias that does end is followed: it names `c`.
      const long = [edges('p', { alias: `x${'/self'.repeat(2000)}/c` }), edges('x', { self: 'x', c: 'c' }), edges('p', { alias: 'd' }), edges('d', {})];
      assert.deepEqual(compose([...long, edges('c', {}), edges('x', { c: null })]), [['c', 'd', 'p', 'x'], 0]);
    });

    it('stays small when an edge name had very many targets', () => {
      const many = Array.from({ length: 4000 }, (_, i) => `m${i}`);
      const data = [
        // The last former target leads through all of them again, without end.
        edges('p', { alias: 'hub/e' }), ...[...many, 'hub/e/e', 'd'].map(target => edges('hub', { e: target })),
        ...many.map(path => edges(path, {})), edges('p', { alias: 'd' }), edges('d', {}),
      ];
      const [paths, warnings] = compose([...data, ...removal]);
      assert.equal(paths.length, 4005);
      assert.equal(warnings, 1);
    });

    it('stays small when very many holders lost an alias with very many targets', () => {
      const [holders, targets] = ['h', 't'].map(prefix => Array.from({ length: 3000 }, (_, i) => `${prefix}${i}`));
      const [paths, warnings] = compose([
        ...targets.map(path => edges('x', { e: path })), ...holders.map(path => edges(path, { alias: 'x/e' })),
        ...holders.map(path => edges(path, { alias: 'd' })), ...targets.map(path => edges(path, {})), edges('d', {}), ...removal,
      ]);
      assert.equal(paths.length, 6004);
      assert.equal(warnings, 1);
    });
  });

  it('removes a node whose own path has a slash', () => {
    // Federation reads such a path as a reference and never composes the node.
    const composed = composeIfcx(file([part('p', { c: 'a/b' }), part('a/b', { d: 'd' }), part('d'), edges('p', { c: null })]));
    assert.deepEqual([...composed.keys()], ['p']);
  });
});

describe('#14459 beside ifclite::deleted', () => {
  const base = [part('p', { c: 'c' }), part('c', { d: 'd' }), part('d')];
  const mark = (path: string, deleted: boolean): IfcxNode => ({ path, attributes: { [DELETED]: deleted } });

  it('gives the same model with either opinion or both', async () => {
    await expectModel(['p'], base, [edges('p', { c: null })]);
    await expectModel(['p'], base, [mark('c', true)]);
    await expectModel(['p'], base, [edges('p', { c: null }), mark('c', true)]);
    // The former parent is deleted too, so no edge to `c` is left to follow.
    await expectModel(['q'], [...base, part('q')], [edges('p', { c: null })], [mark('p', true)]);
  });

  it('needs the edge back, not only deleted: false', async () => {
    const removal = [edges('p', { c: null }), mark('c', true)];
    await expectModel(['p'], base, removal, [mark('c', false)]);
    await expectModel(['c', 'd', 'p'], base, removal, [mark('c', false), edges('p', { c: 'c' })]);
  });

  it('still deletes what a deleted node holds, below a removed one too', async () => {
    await expectModel(['k', 'p'],
      [part('p', { r: 'r', k: 'k' }), part('r', { t: 't' }), part('t', { s: 's' }), part('k', { s: 's' }), part('s')],
      [edges('p', { r: null }), mark('t', true)]);
  });
});
