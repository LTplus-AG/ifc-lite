/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import {
  buildCSR,
  RelationshipGraphBuilder,
  relationshipGraphFromColumns,
  relationshipGraphToColumns,
} from './relationship-graph.js';
import { RelationshipType } from './relationship-type.js';

describe('relationship CSR row construction', () => {
  // #8450: counting and scattering compact rows should not rewrite the two
  // published maps per edge. Count only writes to those maps, never elapsed time.
  it('publishes each compact row once in each map, including near the u32 limit', () => {
    const high = 0xffff_ffff;
    const low = high - 7;
    const keys = Uint32Array.of(0, high, low, high, low, low, 0).subarray(1);
    const shadowed = new Map([[0, [90, 91]], [3, [92]], [4, []], [5, [93]]]);
    const set = vi.spyOn(Map.prototype, 'set');
    let edges: ReturnType<typeof buildCSR>;
    let writes: number;
    try {
      // Process only the active prefix of a view with spare capacity.
      edges = buildCSR(5, keys, [8, 4, 7, 3, 6], [1, 2, 3, 4, 5], [80, 81, 82, 83, 84], shadowed);
      const { counts, offsets } = edges;
      writes = set.mock.contexts.filter((map) => map === counts || map === offsets).length;
    } finally {
      set.mockRestore();
    }
    expect([...edges.counts]).toEqual([[low, 3], [high, 2]]);
    expect([...edges.offsets]).toEqual([[low, 0], [high, 3]]);
    expect(writes).toBe(4);
    expect([...edges.edgeTargets]).toEqual([4, 3, 6, 8, 7]);
    expect([...edges.edgeTypes]).toEqual([2, 4, 5, 1, 3]);
    expect([...edges.edgeRelIds]).toEqual([81, 83, 84, 80, 82]);
    expect(edges.shadowedEdgeIndex).toEqual(Uint32Array.of(1, 3));
    expect(edges.shadowedGroupOffsets).toEqual(Uint32Array.of(0, 1, 3));
    expect(edges.shadowedRelIds).toEqual(Uint32Array.of(92, 90, 91));
    expect(edges.hasAnyEdges(low + 1)).toBe(false);
    expect(edges.getTargets(high)).toEqual([8, 7]);
    expect([...keys]).toEqual([high, low, high, low, low, 0]);
  });

  it.each([
    { label: 'zero and holes', keys: [3, 0, 3, 2, 0, 3] },
    { label: 'single row', keys: [42, 42, 42] },
    { label: 'full-width sparse ids', keys: [0xffff_ffff, 0, 17, 0, 0xffff_ffff] },
    { label: 'uncoerced numeric keys', keys: [2, -1, 0.5, 2, 0, -1] },
  ])('matches a stable sort of the input for $label', ({ keys }) => {
    const positions = keys.map((_, i) => i);
    const types = Uint16Array.from(positions, (i) => 1 + i % 3);
    const ids = Uint32Array.from(positions, (i) => 1000 + i);
    const edges = buildCSR(keys.length, keys, positions, types, ids, new Map());
    const sorted = positions.slice().sort((a, b) => keys[a] - keys[b]);
    const rows = [...new Set(sorted.map((i) => keys[i]))];
    expect([...edges.offsets]).toEqual(rows.map((key) => [key, sorted.findIndex((i) => keys[i] === key)]));
    expect([...edges.counts.keys()]).toEqual(rows);
    expect([...edges.edgeTargets]).toEqual(sorted);
    expect([...edges.edgeTypes]).toEqual(sorted.map((i) => types[i]));
    expect([...edges.edgeRelIds]).toEqual(sorted.map((i) => ids[i]));
    expect(edges.shadowedEdgeIndex).toBeUndefined();
    for (const key of rows) {
      const targets = positions.filter((i) => keys[i] === key);
      expect(edges.counts.get(key)).toBe(targets.length);
      expect(edges.getTargets(key)).toEqual(targets);
    }
  });

  it('preserves counts and positions above 65535 for a high-degree row', () => {
    const degree = 65_537;
    const keys = new Uint32Array(degree + 1).fill(10);
    keys[0] = 11;
    const values = new Uint32Array(keys.length);
    values[0] = 100;
    values[degree] = 200;
    const edges = buildCSR(keys.length, keys, values, new Uint16Array(keys.length), values, new Map());
    expect([...edges.counts]).toEqual([[10, degree], [11, 1]]);
    expect(edges.offsets.get(11)).toBe(degree);
    expect(edges.edgeTargets[degree - 1]).toBe(200);
    expect(edges.getTargets(11)).toEqual([100]);
  });

  it('keeps both directions and shadowed ids through packed transport (#3782)', () => {
    const builder = new RelationshipGraphBuilder();
    const type = RelationshipType.Aggregates;
    builder.addEdge(12, 23, type, 101);
    builder.addEdge(10, 23, type, 102);
    builder.addEdge(12, 20, type, 103);
    builder.addEdge(10, 23, type, 104);
    builder.addEdge(12, 23, type, 105);
    const packed = relationshipGraphToColumns(builder.build(), true);
    expect(packed.forward.rows).toEqual({ ids: Uint32Array.of(10, 12), starts: Uint32Array.of(0, 1, 3) });
    expect(packed.inverse.rows).toEqual({ ids: Uint32Array.of(20, 23), starts: Uint32Array.of(0, 1, 3) });
    const graph = relationshipGraphFromColumns(structuredClone(packed));
    expect(graph.forward.getEdges(12)).toEqual([
      { target: 23, type, relationshipId: 101, shadowedRelationshipIds: [105] },
      { target: 20, type, relationshipId: 103 },
    ]);
    expect(graph.inverse.getEdges(23)).toEqual([
      { target: 12, type, relationshipId: 101, shadowedRelationshipIds: [105] },
      { target: 10, type, relationshipId: 102, shadowedRelationshipIds: [104] },
    ]);
  });
});
