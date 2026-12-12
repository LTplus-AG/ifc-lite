/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** One residual edge after cancelling opposite edges within an input. */
interface Edge {
  key: string;
  input: number;
  direction: number;
}

interface Endpoint {
  at: number;
  start: boolean;
  edge: Edge;
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a < 0n ? -a : a;
}

// Vertex keys round-trip finite f32 coordinates. Use the primitive integer
// direction and the moment p × direction to identify a supporting line
// exactly. Orient by the first varying coordinate, not string order (9, 10).
function segment(key: string) {
  const [a, b] = key.split('|').map(v => v.split(',').map(Number));
  const axis = a.findIndex((x, i) => x !== b[i]);
  const sign = a[axis] < b[axis] ? 1 : -1;
  const p = a.map(x => BigInt(x * 2 ** 149));
  const delta = b.map((x, i) => BigInt(x * 2 ** 149) - p[i]);
  const divisor = gcd(gcd(delta[0], delta[1]), delta[2]) * BigInt(sign);
  const [x, y, z] = delta.map(d => d / divisor);
  const moment = [p[1] * z - p[2] * y, p[2] * x - p[0] * z, p[0] * y - p[1] * x];
  const line = `${x},${y},${z}|${moment.join(',')}`;
  return { line, sign, lo: Math.min(a[axis], b[axis]), hi: Math.max(a[axis], b[axis]) };
}

// Commit a run only if every positive-length span has two opposite unit
// incidences. Ends precede starts at ties: runs touching only at a point
// stay independent, while a spanning edge keeps a subdivision connected.
function sweep(events: Endpoint[], pair: (a: Edge, b: Edge) => void, open: Uint8Array): void {
  events.sort((a, b) => a.at - b.at || Number(a.start) - Number(b.start));
  const active = new Set<Edge>();
  const run: Edge[] = [];
  const pairs: [Edge, Edge][] = [];
  let valid = true;
  for (let i = 0; i < events.length; i++) {
    const { edge, start, at } = events[i];
    if (start) {
      run.push(edge);
      active.add(edge);
    } else {
      active.delete(edge);
    }
    if (!active.size) {
      if (valid) {
        for (const [a, b] of pairs) pair(a, b);
      } else {
        for (const e of run) open[e.input] = 1;
      }
      run.length = pairs.length = 0;
      valid = true;
    } else if (valid && at !== events[i + 1].at) {
      if (active.size !== 2) {
        valid = false;
        continue;
      }
      const [a, b] = active;
      valid = Math.abs(a.direction) === 1 && a.direction === -b.direction;
      if (valid) pairs.push([a, b]);
    }
  }
}

/**
 * Direct matches take linear work. When a residual edge lacks a partner,
 * sweep all residuals, including exact pairs a third edge could overlap.
 * O(R log R) time and O(R) space for R residuals. No mesh is retessellated.
 */
export function matchSeams(boundaries: Map<string, number>[]) {
  const owners = new Map<string, Edge[]>();
  for (const [input, boundary] of boundaries.entries()) {
    for (const [key, direction] of boundary) {
      const edge = { key, input, direction };
      const list = owners.get(key);
      if (list) list.push(edge);
      else owners.set(key, [edge]);
    }
  }

  const adjacent = boundaries.map(() => new Set<number>());
  const open = new Uint8Array(boundaries.length);
  const subdivisions = new Map<string, string[]>();
  function link(a: Edge, b: Edge) {
    if (a.input !== b.input) adjacent[a.input].add(b.input);
    if (a.key !== b.key) {
      const peers = subdivisions.get(a.key);
      if (peers) peers.push(b.key);
      else subdivisions.set(a.key, [b.key]);
    }
  }
  function pair(a: Edge, b: Edge) {
    link(a, b);
    link(b, a);
  }

  const lines = new Map<string, Endpoint[]>();
  const needsSweep = Array.from(owners.values()).some(edges => edges.length !== 2 ||
    Math.abs(edges[0].direction) !== 1 || edges[0].direction !== -edges[1].direction);
  for (const [key, edges] of owners) {
    if (!needsSweep) {
      pair(edges[0], edges[1]);
      continue;
    }
    const { line, sign, lo, hi } = segment(key);
    let events = lines.get(line);
    if (!events) {
      events = [];
      lines.set(line, events);
    }
    for (const edge of edges) {
      edge.direction *= sign;
      events.push({ at: lo, start: true, edge }, { at: hi, start: false, edge });
    }
  }
  for (const events of lines.values()) sweep(events, pair, open);
  return { adjacent, open, subdivisions };
}
