/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which outlines the solar worker can build. Repeats the arithmetic of rust/solar/src/buildings.rs
 * (`encloses`) and buildings/paths.rs (`Projection::ring`, `member_paths`) at the same site, so a
 * stored extract is refused exactly when the worker would refuse its geometry.
 */
export type NodePoint = { lat: number; lon: number };
export type Member = { type: string; ref: number; role?: string; geometry?: (NodePoint | null)[] };
type Point = [number, number];
type Ring = Point[];

const MAX_PATH = 2049;
const METRES = 111_319.490_793_273_58;
const same = (a: NodePoint, b: NodePoint) => a.lat === b.lat && a.lon === b.lon;
const closed = (path: NodePoint[]) => same(path[0], path[path.length - 1]);
const cross = (a: Point, b: Point, p: Point) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const edges = (ring: Ring) => ring.map((point, i): [Point, Point] => [point, ring[(i + 1) % ring.length]]);

/** A path with usable coordinates and without repeated points, or null. */
export function cleanPath(nodes?: (NodePoint | null)[]): NodePoint[] | null {
  if (!nodes || nodes.length < 2 || nodes.length > MAX_PATH) return null;
  const path: NodePoint[] = [];
  for (const node of nodes) {
    if (!node || Math.abs(node.lat) > 90 || Math.abs(node.lon) > 180) return null;
    const point = { lat: node.lat, lon: node.lon === -180 ? 180 : node.lon };
    if (!path.length || !same(path[path.length - 1], point)) path.push(point);
  }
  return path.length < 2 ? null : path;
}

/** The projected outline without its closing point, or null when it is open, empty or wraps a pole. */
export function toRing(path: NodePoint[] | null | undefined, site: NodePoint): Ring | null {
  if (!path || path.length < 4 || path.length > MAX_PATH || !closed(path)) return null;
  const east = METRES * Math.cos(site.lat * Math.PI / 180);
  let turns = 0;
  const lons = path.map(({ lon }, i) => {
    const step = i ? lon - path[i - 1].lon : 0;
    if (step > 180) turns--;
    else if (step < -180) turns++;
    return lon + turns * 360;
  });
  if (turns) return null;
  const middle = 0.5 * (lons.reduce((a, b) => Math.min(a, b)) + lons.reduce((a, b) => Math.max(a, b)));
  const shift = Math.round((site.lon - middle) / 360) * 360;
  const ring = path.map(({ lat }, i): Point => [((lons[i] + shift) - site.lon) * east, (lat - site.lat) * METRES])
    .filter((point, i, all) => !i || point[0] !== all[i - 1][0] || point[1] !== all[i - 1][1]);
  if (ring.length < 4) return null;
  ring.pop();
  const area = edges(ring).reduce((sum, [a, b]) => sum + cross(ring[0], a, b), 0) * 0.5;
  return Math.abs(area) < 1e-6 ? null : ring;
}

/** The rings that members of one role join into, or null when one of them cannot be built. */
export function joinRings(members: Member[], ways: Map<number, NodePoint[] | null>, inner: boolean, site: NodePoint): Ring[] | null {
  const paths: { path: NodePoint[]; id: number }[] = [];
  for (const { role = '', geometry, ref } of members) {
    if (inner ? role !== 'inner' : role !== '' && role !== 'outer') continue;
    const path = cleanPath(geometry) ?? ways.get(ref);
    if (!path) return null;
    paths.push({ path: [...path], id: ref });
  }
  const rings: Ring[] = [];
  for (let last = paths.pop(); last; last = paths.pop()) {
    let { path } = last;
    let ids = [last.id];
    let junctions: number[] = [];
    while (!closed(path)) {
      const end = path[path.length - 1];
      const index = paths.findIndex(({ path: other }) => !closed(other) && (same(other[0], end) || same(other[other.length - 1], end)));
      if (index < 0) break;
      const next = paths[index];
      const tail = paths.pop()!;
      if (index < paths.length) paths[index] = tail;
      if (!same(next.path[0], end)) next.path.reverse();
      junctions.push(path.length - 1);
      path = path.concat(next.path.slice(1));
      ids.push(next.id);
      // Returning to an earlier join closes a ring that touches this one at a point.
      const back = junctions.findIndex(at => same(path[at], path[path.length - 1]));
      if (back < 0) continue;
      const ring = toRing(path.slice(junctions[back]), site);
      if (!ring) return null;
      rings.push(ring);
      path = path.slice(0, junctions[back] + 1);
      ids = ids.slice(0, back + 1);
      junctions = junctions.slice(0, back);
    }
    const ring = toRing(path, site) ?? (ids.length === 1 ? toRing(ways.get(ids[0]), site) : null);
    if (!ring) return null;
    rings.push(ring);
  }
  return rings;
}

function covers(outer: [Point, Point][], p: Point): boolean {
  let inside = false;
  for (const [a, b] of outer) {
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside || outer.some(([a, b]) => Math.abs(cross(a, b, p)) <= 1e-8 * Math.hypot(b[0] - a[0], b[1] - a[1]) &&
    [0, 1].every(i => p[i] >= Math.min(a[i], b[i]) - 1e-8 && p[i] <= Math.max(a[i], b[i]) + 1e-8));
}

/** Whether a courtyard lies inside an outer ring; it may touch the boundary. */
export function encloses(outerRing: Ring, holeRing: Ring, site: NodePoint): boolean {
  const middle = (ring: Ring) => 0.5 * (ring.reduce((m, p) => Math.min(m, p[0]), Infinity) + ring.reduce((m, p) => Math.max(m, p[0]), -Infinity));
  const turn = 360 * METRES * Math.cos(site.lat * Math.PI / 180);
  const shift = Math.round((middle(outerRing) - middle(holeRing)) / turn) * turn;
  const outer = edges(outerRing);
  return edges(shift ? holeRing.map(([x, y]): Point => [x + shift, y]) : holeRing).every(([a, b]) => {
    if (!covers(outer, a)) return false;
    if (a[0] === b[0] && a[1] === b[1]) return true;
    // Between two crossings an edge is wholly inside or wholly outside, so its midpoint decides.
    const cuts = [0, 1];
    const axis = Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]) ? 1 : 0;
    for (const [c, d] of outer) {
      const u = cross(c, d, a), v = cross(c, d, b), atC = cross(a, b, c), atD = cross(a, b, d);
      const t = atC === 0 ? (c[axis] - a[axis]) / (b[axis] - a[axis])
        : (atC > 0) !== (atD > 0 || Object.is(atD, 0)) && u !== v ? u / (u - v) : -1;
      if (t > 0 && t < 1) cuts.push(t);
    }
    cuts.sort((x, y) => x - y);
    return cuts.every((t, i) => {
      if (!i || t === cuts[i - 1]) return true;
      const at = (cuts[i - 1] + t) * 0.5;
      return covers(outer, [a[0] + at * (b[0] - a[0]), a[1] + at * (b[1] - a[1])]);
    });
  });
}
