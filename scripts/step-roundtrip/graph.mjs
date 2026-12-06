// SPDX-License-Identifier: MPL-2.0

import { createHash } from 'node:crypto';
import { recordTokens } from './records.mjs';

const hash = (value) => createHash('sha256').update(value).digest('base64url');

function graph(model) {
  const nodes = new Map();
  for (const [id, span] of model.records) {
    const tokens = recordTokens(model, span);
    const edges = [];
    const shape = tokens.map((token, position) => {
      if (!token.startsWith('#')) return token;
      edges.push([position, Number(token.slice(1))]);
      return '#';
    });
    // The first parameter of IfcRoot is its compressed GlobalId. Treat
    // strings of that shape as candidate anchors. The full value and type
    // remain in the shape, including for non-roots and duplicate GlobalIds.
    const guid = /^['][0-3][a-zA-Z0-9_$]{21}'$/.test(tokens[2]) ? tokens[2] : '';
    nodes.set(id, { tokens, edges, shape: hash(JSON.stringify([guid, shape])), incoming: [] });
  }
  for (const [id, node] of nodes) {
    for (const [position, target] of node.edges) {
      if (!nodes.has(target)) return null;
      nodes.get(target).incoming.push([position, id]);
    }
  }
  return nodes;
}

function refine(nodes, colors) {
  return new Map([...nodes].map(([id, { edges, incoming }]) => [
    id,
    hash(JSON.stringify([
      colors.get(id),
      edges.map(([pos, target]) => [pos, colors.get(target)]),
      incoming.map(([pos, source]) => `${pos}:${colors.get(source)}`).sort(),
    ])),
  ]));
}

function buckets(colors) {
  const groups = new Map();
  for (const [id, color] of colors) {
    if (!groups.has(color)) groups.set(color, []);
    groups.get(color).push(id);
  }
  return groups;
}

// A matching hash is only a candidate. A pass requires exact token equality
// and a complete bijection preserving every edge, even in symmetric cycles.
function verifies(a, b, mapping) {
  for (const [id, { tokens }] of a) {
    const other = b.get(mapping.get(id)).tokens;
    if (tokens.length !== other.length || tokens.some((token, i) => (
      token.startsWith('#') ? `#${mapping.get(Number(token.slice(1)))}` : token
    ) !== other[i])) return false;
  }
  return true;
}

export function compareRenumbered(left, right) {
  // The ordinary stable-ID comparison has no limit. Bound the memory and
  // work of guessing a correspondence after a writer has renumbered a file.
  if (left.records.size > 100_000) return { status: 'inconclusive', cause: 'renumbered graph exceeds audit budget' };
  const a = graph(left);
  const b = graph(right);
  if (!a || !b) return { status: 'inconclusive', cause: 'dangling reference in renumbered graph' };

  let ac = new Map([...a].map(([id, node]) => [id, node.shape]));
  let bc = new Map([...b].map(([id, node]) => [id, node.shape]));
  let previousSize = 0;
  for (let round = 0; round < 16; round++) {
    const ag = buckets(ac);
    const bg = buckets(bc);
    if (ag.size !== bg.size || [...ag].some(([color, ids]) => bg.get(color)?.length !== ids.length)) {
      return { status: 'fail', cause: 'different record or reference structure' };
    }
    const mapping = new Map();
    for (const [color, ids] of ag) {
      const targets = bg.get(color);
      for (let i = 0; i < ids.length; i++) mapping.set(ids[i], targets[i]);
    }
    if (verifies(a, b, mapping)) return { status: 'pass', correspondence: 'renumbered' };
    if (ag.size === previousSize) break;
    previousSize = ag.size;
    ac = refine(a, ac);
    bc = refine(b, bc);
  }
  return { status: 'inconclusive', cause: 'ambiguous graph correspondence' };
}
