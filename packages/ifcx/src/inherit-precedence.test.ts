/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pins the precedence rule for multiple simultaneous `inherits` keys on
 * one node, and asserts composeIfcx (single-file) and composeFederated
 * (multi-layer) agree on it for the same input.
 *
 * Rule: when a node inherits from more than one path and both inherited
 * paths define the same attribute, the LAST-listed inherit wins. This
 * matches the buildingSMART reference composer (AddDataFromPreComposition
 * in IFC5-development/src/ifcx-core/composition/compose.ts), which
 * resolves `Object.values(input.inherits).forEach(...)` with `Map.set`
 * overwrites -- later entries win. composition.ts's composeNode already
 * implemented this; federated-composition.ts's resolveInheritance
 * previously implemented first-wins instead, so the two composers
 * disagreed on identical input (composeIfcx -> "B", composeFederated ->
 * "A"). Own (occurrence-level) attributes must still always beat any
 * inherited value, from either composer.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import type { IfcxFile, IfcxNode } from './types.js';
import { composeIfcx } from './composition.js';
import { composeFederated } from './federated-composition.js';
import { parseIfcx, parseFederatedIfcx } from './index.js';
import { createLayerStack } from './layer-stack.js';

function makeFile(data: IfcxNode[], id = 'test'): IfcxFile {
  return {
    header: {
      id,
      ifcxVersion: 'ifcx-alpha',
      dataVersion: '1',
      author: 'test',
      timestamp: '2026-06-09T00:00:00Z',
    },
    imports: [],
    schemas: {},
    data,
  };
}

// Two base nodes with a conflicting attribute, and a child that inherits
// from both, in an order where naive first-wins and correct last-wins
// produce two DIFFERENT, observable results ("A" vs "B").
const conflictingInheritsNodes: IfcxNode[] = [
  { path: 'base-a', attributes: { 'test::value': 'A' } },
  { path: 'base-b', attributes: { 'test::value': 'B' } },
  {
    path: 'child',
    inherits: { first: 'base-a', second: 'base-b' },
  },
];

function composeWithFederated(nodes: IfcxNode[]) {
  const file = makeFile(nodes);
  const stack = createLayerStack();
  stack.addLayer(file, new ArrayBuffer(0), 'layer-1');
  return composeFederated(stack).composed;
}

describe('inherits precedence agrees across composers', () => {
  it('composeIfcx resolves multiple inherits with last-listed wins', () => {
    const composed = composeIfcx(makeFile(conflictingInheritsNodes));
    assert.strictEqual(composed.get('child')?.attributes.get('test::value'), 'B');
  });

  it('composeFederated resolves multiple inherits with last-listed wins', () => {
    const composed = composeWithFederated(conflictingInheritsNodes);
    assert.strictEqual(composed.get('child')?.attributes.get('test::value'), 'B');
  });

  it('composeIfcx and composeFederated agree on the same input', () => {
    const single = composeIfcx(makeFile(conflictingInheritsNodes));
    const federated = composeWithFederated(conflictingInheritsNodes);

    assert.strictEqual(
      single.get('child')?.attributes.get('test::value'),
      federated.get('child')?.attributes.get('test::value')
    );
  });

  it("own attributes still beat any inherited value, in both composers", () => {
    const nodesWithOwnOverride: IfcxNode[] = [
      ...conflictingInheritsNodes.slice(0, 2),
      {
        path: 'child',
        inherits: { first: 'base-a', second: 'base-b' },
        attributes: { 'test::value': 'own' },
      },
    ];

    const single = composeIfcx(makeFile(nodesWithOwnOverride));
    const federated = composeWithFederated(nodesWithOwnOverride);

    assert.strictEqual(single.get('child')?.attributes.get('test::value'), 'own');
    assert.strictEqual(federated.get('child')?.attributes.get('test::value'), 'own');
  });
});

it('#13344 a later template child mask differs from no opinion for both direct and hierarchical reads', () => {
  for (const mode of ['absent', 'removed', 'restored']) {
    const nodes: IfcxNode[] = [
      { path: 'lookup', children: { result: 'group/Body' } },
      { path: 'group', inherits: { first: 'A', second: 'B' },
        children: mode === 'restored' ? { Body: 'own' } : {} },
      { path: 'A', children: { Body: 'mesh' } },
      { path: 'B', inherits: { nested: 'template' } },
      { path: 'template', children: mode === 'absent' ? {} : { Body: null } },
      { path: 'mesh' }, { path: 'own' },
    ];
    const expected = mode === 'removed' ? undefined : mode === 'restored' ? 'own' : 'mesh';
    for (const composed of [composeIfcx(makeFile(nodes)), composeWithFederated(nodes)]) {
      assert.strictEqual(composed.get('group')!.children.get('Body')?.path, expected, mode);
      assert.strictEqual(composed.get('lookup')!.children.get('result')?.path, expected, mode);
    }
  }
});

it('#13344 a cyclic template reference cannot erase a valid sibling child', () => {
  for (const cyclicFirst of [true, false]) {
    const nodes: IfcxNode[] = [
      { path: 'lookup', children: { result: 'root/t' } },
      { path: 'root', inherits: cyclicFirst ? { first: 'bad/x', last: 'good' } : { first: 'good', last: 'bad/x' } },
      { path: 'bad', children: { x: 'bad/x' } },
      { path: 'good', children: { t: 'type' } },
      { path: 'type' },
    ];
    for (const composed of [composeIfcx(makeFile(nodes)), composeWithFederated(nodes)]) {
      assert.strictEqual(composed.get('root')!.children.get('t')?.path, 'type');
      assert.strictEqual(composed.get('lookup')!.children.get('result')?.path, 'type');
    }
  }
});

it('#13344 the returned path index follows inherited children, local overrides and layer removals', () => {
  const stack = createLayerStack();
  const base = stack.addLayer(makeFile([
    { path: 'template', children: { Body: 'mesh' } },
    { path: 'group', inherits: { template: 'template' } },
    { path: 'root', children: { product: 'group' } },
    { path: 'mesh' }, { path: 'own' },
  ]), new ArrayBuffer(0), 'base');
  for (const expected of ['mesh', 'own', null]) {
    if (expected !== 'mesh') stack.addLayer(makeFile([
      { path: 'group', children: { Body: expected } },
    ], expected ?? 'mask'), new ArrayBuffer(0), expected ?? 'mask');
    const { composed, pathIndex } = composeFederated(stack);
    assert.equal(composed.get('group')?.children.get('Body')?.path ?? null, expected);
    assert.equal(pathIndex.resolvePath('group/Body'), expected);
    assert.equal(pathIndex.resolvePath('root/product/Body'), expected);
    assert.equal(pathIndex.getChildren('group')?.get('Body') ?? null, expected);
    assert.equal(pathIndex.getEntry('mesh')?.hierarchicalPaths.includes('group/Body'), expected === 'mesh');
    assert.equal(pathIndex.getEntry('mesh')?.primaryLayer, base);
  }
});

it('#13344 bounds inherited alias enumeration but still resolves uncached paths', () => {
  const nodes: IfcxNode[] = [];
  for (let i = 0; i < 15; i++) {
    nodes.push({ path: 'n' + i, inherits: { template: 't' + i } },
      { path: 't' + i, children: { a: 'n' + (i + 1), b: 'n' + (i + 1) } });
  }
  nodes.push({ path: 'n15' });
  const stack = createLayerStack();
  stack.addLayer(makeFile(nodes), new ArrayBuffer(0), 'aliases');
  const { pathIndex } = composeFederated(stack);
  const stats = pathIndex.getStats();
  assert.ok(stats.hierarchicalCount <= 65_536);
  assert.equal(stats.hierarchicalTruncated, true);
  for (const name of ['a', 'b']) {
    assert.equal(pathIndex.resolvePath('n0' + ('/' + name).repeat(15)), 'n15');
  }
  assert.equal(pathIndex.resolvePath('n0/b/missing'), null);
  // Every level has two roots (the node and its template), each doubling
  // the number of paths to the leaf. The public list must include them all.
  const aliases = pathIndex.getEntry('n15')!.hierarchicalPaths;
  assert.equal(new Set(aliases).size, 2 * (2 ** 16 - 2));
  assert.ok(aliases.includes('n0' + '/b'.repeat(15)));
  pathIndex.clear();
  assert.equal(pathIndex.getStats().hierarchicalTruncated, undefined);
});

it('#13344 long names exhaust the path text budget before the edge limit', () => {
  const stack = createLayerStack();
  const name = 'x'.repeat(4096);
  const nodes = Array.from({ length: 50 }, (_, i) => ({
    path: 'p' + i, children: { [name]: 'p' + (i + 1) },
  }));
  stack.addLayer(makeFile([...nodes, { path: 'p50' }]), new ArrayBuffer(0), 'long names');
  const { pathIndex } = composeFederated(stack);
  assert.equal(pathIndex.getStats().hierarchicalTruncated, true);
  assert.ok(pathIndex.getStats().hierarchicalCount < 50);
  assert.equal(pathIndex.resolvePath('p0' + ('/' + name).repeat(50)), 'p50');
});

it('#13344 repeated inherited steps resolve without repeated template expansion', () => {
  const input = makeFile([{ path: 'item', children: { Body: 'loop' + '/next'.repeat(65_537) } },
    { path: 'loop', inherits: { source: 'template' } },
    { path: 'template', children: { next: 'loop' } }]);
  const stack = createLayerStack();
  stack.addLayer(input, new ArrayBuffer(0), 'limit');
  for (const scene of [composeIfcx(input), composeFederated(stack).composed]) {
    assert.equal(scene.get('item')?.children.get('Body')?.path, 'loop');
  }
});

it('#13344 aliases and the path index follow the composed root in both template orders', () => {
  const root = { path: 'root', inherits: { first: 'intermediate' } };
  const intermediate = { path: 'intermediate', inherits: { second: 'source' } };
  const source = { path: 'source', children: { Body: 'mesh' } };
  for (const rootFirst of [true, false]) {
    const stack = createLayerStack();
    stack.addLayer(makeFile([
      ...(rootFirst ? [root, intermediate, source] : [intermediate, source, root]),
      { path: 'mesh' },
      { path: 'lookup', children: { result: 'root/Body' } },
    ]), new ArrayBuffer(0), 'depth');
    for (const maxInheritDepth of [0, 1]) {
      const { composed, pathIndex } = composeFederated(stack, { maxInheritDepth });
      // The depth limit bounds recursive work. An already resolved intermediate
      // can supply its child even when no more recursive descent is permitted.
      const body = composed.get('root')?.children.get('Body')?.path;
      assert.equal(body, rootFirst && maxInheritDepth === 0 ? undefined : 'mesh');
      assert.equal(pathIndex.resolvePath('root/Body'), body ?? null);
      assert.equal(composed.get('lookup')?.children.get('result')?.path, body);
    }
  }
});

it('#13344 excessive template fan-out still reports the path work limit', () => {
  const inherits: Record<string, string> = {};
  for (let i = 0; i <= 65_536; i++) inherits['branch' + i] = 'template';
  const input = makeFile([
    { path: 'item', inherits: { type: 'root/t' } },
    { path: 'root', inherits },
    { path: 'template', children: { t: 'type' } },
    { path: 'type' },
  ]);
  const stack = createLayerStack();
  stack.addLayer(input, new ArrayBuffer(0), 'fan-out');
  assert.throws(() => composeIfcx(input), /IFCX path resolution work limit/);
  assert.throws(() => composeFederated(stack), /IFCX path resolution work limit/);
});

it('#13344 oversized public alias lists fail explicitly without disabling direct lookup', () => {
  const nodes: IfcxNode[] = [];
  for (let i = 0; i < 24; i++) {
    nodes.push({ path: 'n' + i, children: { a: 'n' + (i + 1), b: 'n' + (i + 1) } });
  }
  nodes.push({ path: 'n24' }, { path: 'tail', children: { single: 'leaf' } }, { path: 'leaf' });
  const stack = createLayerStack();
  stack.addLayer(makeFile(nodes), new ArrayBuffer(0), 'large');
  const { pathIndex } = composeFederated(stack);
  assert.deepEqual(pathIndex.getEntry('leaf')?.hierarchicalPaths, ['tail/single']);
  assert.throws(() => pathIndex.getEntry('n24')?.hierarchicalPaths, /IFCX alias enumeration limit/);
  assert.equal(pathIndex.resolvePath('n0' + '/b'.repeat(24)), 'n24');
});

it('#13344 inherited type aliases agree with the final path index in both template orders', () => {
  const root = { path: 'root', inherits: { first: 'intermediate' } };
  const intermediate = { path: 'intermediate', inherits: { second: 'source' } };
  const source = { path: 'source', children: { T: 'type' } };
  for (const rootFirst of [true, false]) {
    const stack = createLayerStack();
    stack.addLayer(makeFile([
      ...(rootFirst ? [root, intermediate, source] : [intermediate, source, root]),
      { path: 'type', attributes: { 'test::value': 42 } },
      { path: 'item', inherits: { blockType: 'root/T' } },
      { path: 'consumer', inherits: { via: 'item' } },
    ]), new ArrayBuffer(0), 'type alias');
    for (const maxInheritDepth of [0, 1]) {
      const { composed, pathIndex } = composeFederated(stack, { maxInheritDepth });
      const target = pathIndex.resolvePath('root/T');
      assert.equal(target, rootFirst && maxInheritDepth === 0 ? null : 'type');
      const item = composed.get('item')!;
      assert.equal(item.inherits?.blockType, target ?? 'root/T');
      assert.equal(item.attributes.get('test::value'), target ? 42 : undefined);
      assert.equal(composed.get('consumer')?.attributes.get('test::value'), target ? 42 : undefined);
    }
  }
});

function aliasChain(last: string) {
  return makeFile([
    { path: 'root', inherits: { base: 'base', alias: 'root/T' } },
    { path: 'base', children: { T: 'a' } },
    { path: 'a', children: { T: 'b' }, attributes: { obsolete: true } },
    { path: 'b', children: { T: last }, attributes: { current: true } },
    { path: 'item', inherits: { blockType: 'root/T' }, children: { linked: 'root/T' } },
  ]);
}

it('#13344 both readers reject oscillating inheritance aliases with the same diagnostic', async () => {
  const input = aliasChain('a');
  const stack = createLayerStack();
  const buffer = new TextEncoder().encode(JSON.stringify(input)).buffer;
  stack.addLayer(input, buffer, 'oscillating');
  const error = { name: 'RangeError', message: 'IFCX inheritance alias reconciliation limit exceeded' };
  assert.throws(() => composeFederated(stack), error);
  assert.throws(() => composeIfcx(input), error);
  await assert.rejects(parseIfcx(buffer), error);
  await assert.rejects(parseFederatedIfcx([{ name: 'loop.ifcx', buffer }]), error);
});

it('#13344 a stable alias chain supplies the final type and child in both readers', () => {
  const input = aliasChain('b');
  for (const scene of [composeIfcx(input), composeWithFederated(input.data)]) {
    assert.equal(scene.get('root')?.children.get('T')?.path, 'b');
    const item = scene.get('item')!;
    assert.equal(item.inherits?.blockType, 'b');
    assert.equal(item.children.get('linked')?.path, 'b');
    assert.equal(item.attributes.get('current'), true);
    assert.equal(item.attributes.has('obsolete'), false);
  }
});

it('#13344 rechecking an alias drops the superseded type and its inherited fields', () => {
  const stack = createLayerStack();
  stack.addLayer(makeFile([
    { path: 'intermediate', inherits: { source: 'source' } },
    { path: 'source', children: { T: 'strong' } },
    { path: 'root', inherits: { base: 'base', override: 'intermediate' } },
    { path: 'base', children: { T: 'weak' } },
    { path: 'weak', attributes: { obsolete: true }, children: { stale: 'detail' } },
    { path: 'detail' },
    { path: 'strong', attributes: { current: true } },
    { path: 'item', inherits: { blockType: 'root/T' } },
  ]), new ArrayBuffer(0), 'retarget');
  const { composed, pathIndex, stats } = composeFederated(stack, { maxInheritDepth: 0 });
  const item = composed.get('item')!;
  assert.equal(pathIndex.resolvePath('root/T'), 'strong');
  assert.equal(item.inherits?.blockType, 'strong');
  assert.equal(item.attributes.get('current'), true);
  assert.equal(item.attributes.has('obsolete'), false);
  assert.equal(item.attributeSources.has('obsolete'), false);
  assert.equal(item.children.has('stale'), false);
  assert.equal(stats.inheritanceResolutions, 4);
});
