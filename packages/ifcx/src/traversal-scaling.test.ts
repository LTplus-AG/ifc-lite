/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ComposedNode, IfcxFile } from './types.js';
import { composeIfcx } from './composition.js';
import {
  collectIncomingEdgeNames,
  findTraversalSeeds,
  getFrameLineage,
  walkComposedFrames,
  type TraversalFrame,
} from './traversal.js';

function makeChain(length: number): Map<string, ComposedNode> {
  const composed = new Map<string, ComposedNode>();
  let prev: ComposedNode | null = null;
  for (let i = 0; i < length; i++) {
    const node: ComposedNode = { path: `n${i}`, attributes: new Map(), children: new Map() };
    composed.set(node.path, node);
    if (prev) prev.children.set('next', node);
    prev = node;
  }
  return composed;
}

function countSetAdds<T>(run: () => T): { result: T; addCalls: number } {
  const originalAdd = Set.prototype.add;
  let addCalls = 0;
  Set.prototype.add = function (value) {
    addCalls += 1;
    return originalAdd.call(this, value);
  };
  try {
    return { result: run(), addCalls };
  } finally {
    Set.prototype.add = originalAdd;
  }
}

describe('traversal linear scaling', () => {
  it('findTraversalSeeds marks reachability in O(N) without copying the ancestor set per edge', () => {
    const depth = 64;
    const composed = makeChain(depth);
    const { result: seeds, addCalls } = countSetAdds(() => findTraversalSeeds(composed));

    assert.deepStrictEqual(seeds.map((n) => n.path), ['n0']);
    assert.ok(addCalls <= depth * 4, `expected linear Set.add count (<= ${depth * 4}), got ${addCalls}`);
  });

  it('findTraversalSeeds preserves DFS discovery order across composeIfcx cycle stubs', () => {
    const file: IfcxFile = {
      header: {
        id: 'cycle-stub-order',
        ifcxVersion: 'ifcx_alpha',
        dataVersion: '1.0.0',
        author: 'test',
        timestamp: '2026-01-01T00:00:00Z',
      },
      imports: [],
      schemas: {},
      data: [
        { path: 'A', children: { b: 'B', x: 'X' } },
        { path: 'B', children: { a: 'A' } },
        { path: 'X', children: {} },
        { path: 'P', children: { a: 'A' } },
        { path: 'R', children: { p: 'P', b: 'B' } },
      ],
    };

    const composed = composeIfcx(file);
    assert.deepStrictEqual(
      findTraversalSeeds(composed).map((node) => node.path),
      ['R']
    );

    const xLineages: string[][] = [];
    walkComposedFrames(composed, (frame) => {
      if (frame.node.path === 'X') {
        xLineages.push(getFrameLineage(frame).map((entry) => entry.node.path));
      }
    });

    assert.deepStrictEqual(xLineages, [['R', 'P', 'A', 'X']]);
  });

  it('walkComposedFrames backtracks the active path in place in O(N) Set.add calls', () => {
    const depth = 64;
    const composed = makeChain(depth);
    const visited: string[] = [];
    const { addCalls } = countSetAdds(() => {
      walkComposedFrames(composed, (frame) => visited.push(frame.node.path));
    });

    assert.strictEqual(visited.length, depth);
    assert.strictEqual(visited[0], 'n0');
    assert.strictEqual(visited[depth - 1], `n${depth - 1}`);
    assert.ok(addCalls <= depth * 5, `expected linear Set.add count (<= ${depth * 5}), got ${addCalls}`);
  });

  it('walkComposedFrames preserves diamond re-visits and asymmetric cycle breaking', () => {
    const root: ComposedNode = { path: 'root', attributes: new Map(), children: new Map() };
    const a: ComposedNode = { path: 'a', attributes: new Map(), children: new Map() };
    const b: ComposedNode = { path: 'b', attributes: new Map(), children: new Map() };
    const shared: ComposedNode = { path: 'shared', attributes: new Map(), children: new Map() };
    root.children.set('left', a);
    root.children.set('right', b);
    a.children.set('to-shared', shared);
    b.children.set('to-shared', shared);
    shared.children.set('back-to-a', a);

    const composed = new Map<string, ComposedNode>([
      ['root', root],
      ['a', a],
      ['b', b],
      ['shared', shared],
    ]);
    const visited: Array<[string, number]> = [];
    walkComposedFrames(composed, (frame) => visited.push([frame.node.path, frame.depth]));

    assert.deepStrictEqual(visited, [
      ['root', 0],
      ['a', 1],
      ['shared', 2],
      ['b', 1],
      ['shared', 2],
      ['a', 3],
    ]);
  });

  it('walkComposedFrames keeps ancestor active when a visitor mutates child.path to an ancestor path', () => {
    const root: ComposedNode = { path: 'root', attributes: new Map(), children: new Map() };
    const first: ComposedNode = { path: 'first', attributes: new Map(), children: new Map() };
    const second: ComposedNode = { path: 'second', attributes: new Map(), children: new Map() };
    root.children.set('first', first);
    root.children.set('second', second);
    second.children.set('back-to-root', root);

    const composed = new Map<string, ComposedNode>([
      ['root', root],
      ['first', first],
      ['second', second],
    ]);
    const visited: Array<[string, number]> = [];
    walkComposedFrames(composed, (frame) => {
      visited.push([frame.node.path, frame.depth]);
      if (frame.node === first) {
        frame.node.path = root.path;
      }
    });

    assert.deepStrictEqual(visited, [
      ['root', 0],
      ['first', 1],
      ['second', 1],
    ]);
  });

  it('getFrameLineage builds root-to-leaf order without O(D^2) Array.prototype.unshift', () => {
    const depth = 64;
    let current: TraversalFrame = {
      node: { path: 'n0', attributes: new Map(), children: new Map() },
      parent: null,
      edgeName: null,
      depth: 0,
    };
    for (let i = 1; i < depth; i++) {
      current = {
        node: { path: `n${i}`, attributes: new Map(), children: new Map() },
        parent: current,
        edgeName: `e${i}`,
        depth: i,
      };
    }

    const originalUnshift = Array.prototype.unshift;
    let unshiftCalls = 0;
    Array.prototype.unshift = function (...items) {
      unshiftCalls += 1;
      return originalUnshift.apply(this, items);
    };
    let lineage: TraversalFrame[];
    try {
      lineage = getFrameLineage(current);
    } finally {
      Array.prototype.unshift = originalUnshift;
    }

    assert.strictEqual(lineage.length, depth);
    assert.strictEqual(lineage[0].node.path, 'n0');
    assert.strictEqual(lineage[depth - 1].node.path, `n${depth - 1}`);
    assert.strictEqual(unshiftCalls, 0);
  });

  it('collectIncomingEdgeNames deduplicates high-fan-in nodes without O(K^2) Array.prototype.includes', () => {
    const composed = new Map<string, ComposedNode>();
    const shared: ComposedNode = { path: 'shared', attributes: new Map(), children: new Map() };
    composed.set('shared', shared);

    const distinctCount = 128;
    for (let i = 0; i < distinctCount; i++) {
      const parent: ComposedNode = { path: `p${i}`, attributes: new Map(), children: new Map([[`edge_${i}`, shared]]) };
      composed.set(parent.path, parent);
    }
    for (let i = 0; i < 16; i++) {
      const dup: ComposedNode = { path: `dup${i}`, attributes: new Map(), children: new Map([[`edge_${i}`, shared]]) };
      composed.set(dup.path, dup);
    }

    const originalIncludes = Array.prototype.includes;
    let includesCalls = 0;
    Array.prototype.includes = function (...args) {
      includesCalls += 1;
      return originalIncludes.apply(this, args);
    };
    let incoming: Map<string, string[]>;
    try {
      incoming = collectIncomingEdgeNames(composed);
    } finally {
      Array.prototype.includes = originalIncludes;
    }

    const expected = Array.from({ length: distinctCount }, (_, i) => `edge_${i}`);
    assert.deepStrictEqual(incoming.get('shared'), expected);
    assert.strictEqual(includesCalls, 0);
  });

  it('collectIncomingEdgeNames preserves first-seen order for small and duplicate fan-in', () => {
    const shared1: ComposedNode = { path: 's1', attributes: new Map(), children: new Map() };
    const shared2: ComposedNode = { path: 's2', attributes: new Map(), children: new Map() };
    const shared3: ComposedNode = { path: 's3', attributes: new Map(), children: new Map() };
    const p1: ComposedNode = {
      path: 'p1',
      attributes: new Map(),
      children: new Map([['only', shared1], ['first', shared2], ['a', shared3]]),
    };
    const p2: ComposedNode = {
      path: 'p2',
      attributes: new Map(),
      children: new Map([['first', shared2], ['b', shared3]]),
    };
    const p3: ComposedNode = {
      path: 'p3',
      attributes: new Map(),
      children: new Map([['second', shared2], ['a', shared3], ['c', shared3]]),
    };
    const composed = new Map<string, ComposedNode>([
      ['s1', shared1], ['s2', shared2], ['s3', shared3],
      ['p1', p1], ['p2', p2], ['p3', p3],
    ]);

    const incoming = collectIncomingEdgeNames(composed);
    assert.deepStrictEqual(incoming.get('s1'), ['only']);
    assert.deepStrictEqual(incoming.get('s2'), ['first', 'second']);
    assert.deepStrictEqual(incoming.get('s3'), ['a', 'b', 'c']);
  });
});
