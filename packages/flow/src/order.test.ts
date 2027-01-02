/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { FLOW_VERSION, type FlowDocument } from './document.js';
import { FlowCycleError, topologicalOrder } from './order.js';

// #7038: the blocked table has no outgoing edge, so it cannot belong to the loop.
it('excludes a downstream table from the reported cycle', () => {
  const doc: FlowDocument = {
    flowVersion: FLOW_VERSION, id: 'cycle', name: 'Blocked table',
    capabilities: ['viewer.colorize', 'model.read'], inputs: [], outputs: [],
    nodes: [
      { id: 'table', type: 'table.fromEntities' },
      { id: 'blue', type: 'viewer.colorize' },
      { id: 'red', type: 'viewer.colorize' },
    ],
    edges: [
      { from: ['blue', 'entities'], to: ['table', 'entities'] },
      { from: ['blue', 'entities'], to: ['red', 'entities'] },
      { from: ['red', 'entities'], to: ['blue', 'entities'] },
    ],
  };

  try {
    topologicalOrder(doc);
  } catch (error) {
    if (!(error instanceof FlowCycleError)) throw error;
    expect([...error.nodeIds].sort()).toEqual(['blue', 'red']);
    expect(error.message).not.toContain('table');
    return;
  }
  throw new Error('Expected the two color nodes to form a cycle');
});

// #7038: a backwards walk through a three-node loop has the right members
// but none of its directed edges. The first node in the report may vary.
it('reports a directed cycle in forward edge order including the closing edge', () => {
  const doc: FlowDocument = {
    flowVersion: FLOW_VERSION, id: 'directed', name: 'Directed cycle',
    capabilities: ['viewer.colorize', 'model.read'], inputs: [], outputs: [],
    nodes: [
      { id: 'table', type: 'table.fromEntities' },
      { id: 'a', type: 'viewer.colorize' },
      { id: 'b', type: 'viewer.colorize' },
      { id: 'c', type: 'viewer.colorize' },
    ],
    edges: [
      { from: ['a', 'entities'], to: ['b', 'entities'] },
      { from: ['b', 'entities'], to: ['c', 'entities'] },
      { from: ['c', 'entities'], to: ['a', 'entities'] },
      { from: ['c', 'entities'], to: ['table', 'entities'] },
    ],
  };

  try {
    topologicalOrder(doc);
  } catch (error) {
    if (!(error instanceof FlowCycleError)) throw error;
    const ids = error.nodeIds;
    expect(ids).toHaveLength(3);
    expect(new Set(ids)).toEqual(new Set(['a', 'b', 'c']));
    expect(error.message).not.toContain('table');
    ids.forEach((from, i) => {
      const to = ids[(i + 1) % ids.length];
      expect(doc.edges.some(edge => edge.from[0] === from && edge.to[0] === to),
        `Missing directed edge ${from} → ${to}`).toBe(true);
    });
    return;
  }
  throw new Error('Expected a directed cycle');
});

it('retains a FlowCycleError for duplicate node IDs without a remaining edge', () => {
  const node = { id: 'table', type: 'table.fromEntities' };
  const doc: FlowDocument = {
    flowVersion: FLOW_VERSION, id: 'duplicate', name: 'Duplicate nodes',
    capabilities: [], inputs: [], outputs: [],
    nodes: [{ id: 'blue', type: 'viewer.colorize' }, node, node],
    edges: [{ from: ['blue', 'entities'], to: ['table', 'entities'] }],
  };
  expect(() => topologicalOrder(doc)).toThrow(FlowCycleError);
});
