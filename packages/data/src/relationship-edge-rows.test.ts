/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  RelationshipGraphBuilder,
  relationshipEdgesFromColumns,
  relationshipGraphFromColumns,
  relationshipGraphToColumns,
} from './relationship-graph.js';
import { flattenRelationshipEdges } from './relationship-graph-helpers.js';
import { RelationshipType } from './relationship-type.js';

function graph() {
  const builder = new RelationshipGraphBuilder();
  builder.addEdge(300, 7, RelationshipType.Aggregates, 1);
  builder.addEdge(5, 8, RelationshipType.ContainsElements, 2);
  builder.addEdge(300, 9, RelationshipType.ContainsElements, 3);
  builder.addEdge(300, 9, RelationshipType.ContainsElements, 4); // shadowed
  builder.addEdge(0xffff_ffff, 5, RelationshipType.Aggregates, 5);
  return builder.build();
}

describe('relationship rows on the worker transport', () => {
  it('sends typed rows instead of maps, and the receiver answers the same', () => {
    const source = graph();
    const columns = relationshipGraphToColumns(source, true);
    expect(columns.forward.offsets.size + columns.forward.counts.size).toBe(0);
    expect(columns.forward.rows?.ids).toEqual(Uint32Array.from([5, 300, 0xffff_ffff]));

    const received = relationshipGraphFromColumns(structuredClone(columns));
    for (const half of ['forward', 'inverse'] as const) {
      for (const id of [0, 5, 7, 8, 9, 300, 301, 0xffff_ffff, -1]) {
        expect(received[half].getEdges(id)).toEqual(source[half].getEdges(id));
        expect(received[half].getTargets(id, RelationshipType.Aggregates)).toEqual(source[half].getTargets(id, RelationshipType.Aggregates));
        expect(received[half].hasAnyEdges(id)).toBe(source[half].hasAnyEdges(id));
      }
      expect([...received[half].offsets]).toEqual([...source[half].offsets]);
      expect([...received[half].counts]).toEqual([...source[half].counts]);
      expect(flattenRelationshipEdges(received[half])).toEqual(flattenRelationshipEdges(source[half]));
    }
  });

  it('keeps the maps by default, and for a half that is not in canonical row order', () => {
    expect(relationshipGraphToColumns(graph()).forward.rows).toBeUndefined();
    const edges = {
      edgeTargets: Uint32Array.from([1, 2]), edgeTypes: Uint16Array.from([0, 0]), edgeRelIds: Uint32Array.from([3, 4]),
    };
    const unordered = relationshipEdgesFromColumns({ ...edges, offsets: new Map([[9, 0], [-1, 1]]), counts: new Map([[9, 1], [-1, 1]]) });
    const columns = relationshipGraphToColumns({ ...graph(), forward: unordered }, true);
    expect(columns.forward.rows).toBeUndefined();
    expect(relationshipGraphFromColumns(structuredClone(columns)).forward.getTargets(-1)).toEqual([2]);
  });

  it('rejects rows that do not cover the edge columns', () => {
    const { forward } = relationshipGraphToColumns(graph(), true);
    expect(() => relationshipEdgesFromColumns({ ...forward, edgeTargets: forward.edgeTargets.subarray(1) }))
      .toThrow('Invalid relationship edge rows');
  });
});
