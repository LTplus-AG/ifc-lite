/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The vegetation layer: hedges and tree rows from VECTOR25
 * (`ch.swisstopo.vec25-heckenbaeume`) as ribbons draped on the terrain.
 *
 * VECTOR25 records each hedge or tree row as a line with a length and no
 * width, species or height, so the ribbon width is a display width
 * (`RIBBON_WIDTH`) and nothing else is inferred. The lines were extracted
 * half-automatically from the 1:25 000 map (data status 1998–2006), which
 * the layer states.
 *
 * Lines are clipped to the site box (padded by half the ribbon width) before
 * they are densified, so the work is bounded by the site; the `length`
 * attribute still describes the whole recorded line. A ribbon segment (at
 * most `DENSIFY_STEP` long) or bend join that would reach past the site box
 * is left out without an issue, so a hedge within half the ribbon width of
 * the edge is not shown. Segments and bend joins inside the box over
 * missing terrain are left out and counted as undraped. "Draped" means each
 * quad's corners and centre-line ends sit `DRAPE_OFFSET` above the terrain
 * with flat triangles between, so relief finer than half of `RIBBON_WIDTH`
 * can show through. The layer stops after a budget of densified steps that
 * allows at most `MAX_LAYER_TRIANGLES` triangles, also without terrain, and
 * says so.
 */

import { VECTOR_LAYERS, type BBox, type Feature } from '@ifc-lite/geodata-ch';
import { MAX_LAYER_TRIANGLES } from './frame.js';
import { errorMessage, failedLayer, isAbort, termsIssues } from './layer-issues.js';
import { boxCentre, DENSIFY_STEP, DRAPE_OFFSET, flatMesh, leftNormal, type Pt } from './parcel-mesh.js';
import { sampleTerrain, type TerrainGrid } from './terrain-mesh.js';
import type { SiteContextFeature, SiteContextGeodata, SiteContextIssue, SiteContextLayer, SiteContextMesh } from './types.js';

/** Display width of a hedge ribbon in metres; VECTOR25 records no width. */
const RIBBON_WIDTH = 1;
const DATA_STATUS = '1998-2006';

export interface VegetationLayerInput {
  geodata: SiteContextGeodata;
  bbox: BBox;
  grid: TerrainGrid | null;
  h0: number;
  signal?: AbortSignal;
}

/** Consecutive vertices closer than this (metres) count as one. */
const SAME_POINT = 1e-6;

/** LV95 coordinates are in the low millions of metres; anything this large is corrupt, not a far-away hedge. */
const MAX_COORDINATE = 1e7;

/**
 * The feature's lines without repeated consecutive vertices; a line left with one point is dropped. A
 * feature with a coordinate beyond `MAX_COORDINATE` (or NaN, or `1e400` read as Infinity) has no usable
 * lines, so differences between its coordinates cannot overflow.
 */
function lines(f: Feature): number[][][] {
  const g = f.geometry;
  const raw = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
  // Shapes are checked too: a malformed vertex counts the feature as unsupported instead of failing the layer.
  const usable = (v: unknown) => typeof v === 'number' && Math.abs(v) <= MAX_COORDINATE;
  const vertexOk = (p: unknown) => Array.isArray(p) && usable(p[0]) && usable(p[1]);
  const pathOk = (path: unknown) => Array.isArray(path) && path.every(vertexOk);
  if (!Array.isArray(raw) || !raw.every(pathOk)) return [];
  return raw
    .map((path) => path.reduce<number[][]>((kept, p) => {
      const q = kept[kept.length - 1];
      if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) >= SAME_POINT) kept.push(p);
      return kept;
    }, []))
    .filter((path) => path.length > 1);
}

const roundInto = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));

const inBox = (b: BBox, x: number, y: number) => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;

/**
 * The parameter range [t0, t1] of segment p→q inside `bbox` padded by `pad` (Liang–Barsky), or null when
 * the segment misses the box or only touches it at one point.
 */
function clipSegment(px: number, py: number, qx: number, qy: number, b: BBox, pad: number): [number, number] | null {
  const dx = qx - px;
  const dy = qy - py;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [[-dx, px - b.minX + pad], [dx, b.maxX + pad - px], [-dy, py - b.minY + pad], [dy, b.maxY + pad - py]]) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 >= t1) return null;
  }
  return [t0, t1];
}

/** Triangles one densified step can add: a quad split along its centre line, and a bend join. */
const TRIANGLES_PER_STEP = 6;

/** Densified steps the layer may still take; `capped` once a line wanted more. */
interface StepBudget {
  steps: number;
  capped: boolean;
  limit: number;
}

/**
 * The polyline's part inside `bbox` padded by `pad`, densified to at most
 * `DENSIFY_STEP` apart, as runs of consecutive points. Each segment is clipped
 * to the padded box first, so the work is bounded by the site, however long
 * a segment is; leaving the box ends a run. Every step is taken from `budget`
 * before its point is made, and the line stops where the budget runs out.
 * Expects a line from `lines()`: no repeated vertices, and coordinates within
 * `MAX_COORDINATE`, so the segment length cannot overflow.
 *
 * A closed line drawn to its end without a break is one `closed` run. One
 * broken by the box has its last run joined to the front of its first, so its
 * start vertex becomes an ordinary bend.
 */
export function densifyNear(line: number[][], bbox: BBox, pad: number, budget: StepBudget): Array<{ pts: Pt[]; closed: boolean }> {
  const runs: Pt[][] = [];
  // The first run starts at line[0], and the last segment was drawn to its end.
  let fromStart = false;
  let toEnd = false;
  let run: Pt[] = [];
  const flush = () => {
    if (run.length > 1) runs.push(run);
    run = [];
  };
  for (let i = 0; i + 1 < line.length; i++) {
    const [px, py] = line[i];
    const [qx, qy] = line[i + 1];
    const t = clipSegment(px, py, qx, qy, bbox, pad);
    if (!t) {
      flush();
      continue;
    }
    const at = (s: number): Pt => [px + (qx - px) * s, py + (qy - py) * s];
    if (t[0] > 0 || run.length === 0) {
      flush();
      run.push(at(t[0]));
      fromStart ||= i === 0 && t[0] === 0;
    }
    const n = Math.max(1, Math.ceil((Math.hypot(qx - px, qy - py) * (t[1] - t[0])) / DENSIFY_STEP - 1e-9));
    const take = Math.min(n, budget.steps);
    budget.steps -= take;
    for (let k = 1; k <= take; k++) run.push(at(t[0] + ((t[1] - t[0]) * k) / n));
    if (take < n) {
      budget.capped = true;
      break;
    }
    toEnd = i + 2 === line.length && t[1] === 1;
    if (t[1] < 1) flush();
  }
  flush();
  const [first, last] = [line[0], line[line.length - 1]];
  const ring = fromStart && toEnd && line.length > 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) < SAME_POINT;
  // Only a ring drawn as one unbroken run is closed; a broken one, once joined, is open.
  const closed = ring && runs.length === 1;
  if (ring && runs.length > 1) runs[0] = [...runs.pop()!, ...runs[0].slice(1)];
  return runs.map((pts) => ({ pts, closed }));
}

/** Turns sharper than this (radians) get a join; a smaller gap is under a millimetre wide. */
const MIN_JOIN_ANGLE = 1e-3;

/**
 * A ribbon along polylines, open or closed: one quad per densified segment, offset by
 * that segment's own normal and split along its centre line, and a
 * two-triangle fan on the outside of each bend between two drawn quads, out
 * to half the width along the bisector (at a hairpin, straight ahead), when
 * that tip is inside `bbox`. Both quads and the fan share the bend's centre
 * vertex, so a bend cannot crack on a slope. The inside of a bend overlaps a
 * little, but the width never changes and no triangle folds over, however
 * sharp the turn or short the segment. A closed run joins its last segment to
 * its first the same way. A segment with an edge point outside `bbox` is
 * skipped; one over missing terrain, or a join whose tip is, is left out and
 * counted as undraped. Without a grid the segments are only counted, so a
 * line is kept or dropped the same way.
 */
function buildLineRibbon(paths: number[][][], grid: TerrainGrid | null, bbox: BBox, origin: [number, number, number], budget: StepBudget) {
  const half = RIBBON_WIDTH / 2;
  const pos: number[] = [];
  const idx: number[] = [];
  let segments = 0;
  let undraped = 0;
  let undrapedJoins = 0;
  const push = ([x, y]: Pt, z: number) => pos.push(x - origin[0], y - origin[1], z + DRAPE_OFFSET - origin[2]) / 3 - 1;
  type End = { left: number; right: number; centre: number; n: Pt };
  /** The join at bend point p between the drawn segment `last` and `next`, given by its start corners and centre. */
  const join = (last: End, next: End, p: Pt) => {
    const { left: sl, right: sr, centre: sc, n } = next;
    const cross = last.n[0] * n[1] - last.n[1] * n[0];
    if (Math.atan2(Math.abs(cross), last.n[0] * n[0] + last.n[1] * n[1]) <= MIN_JOIN_ANGLE) return;
    // Outward along the difference of the two directions (d = (n.y, -n.x)): the bisector, or straight on at a hairpin.
    const [bx, by] = [last.n[1] - n[1], n[0] - last.n[0]];
    const len = Math.hypot(bx, by);
    const tip: Pt = [p[0] + (bx / len) * half, p[1] + (by / len) * half];
    if (!inBox(bbox, tip[0], tip[1])) return;
    const zt = sampleTerrain(grid!, tip[0], tip[1]);
    if (!Number.isFinite(zt)) {
      undrapedJoins++;
      return;
    }
    const mid = push(tip, zt);
    // A left turn (cross >= 0, also a hairpin) opens on the right side, a right turn on the left.
    const [from, to] = cross >= 0 ? [last.right, sr] : [sl, last.left];
    idx.push(sc, from, mid, sc, mid, to);
  };
  for (const { pts, closed } of paths.flatMap((path) => densifyNear(path, bbox, half, budget))) {
    // The previous segment, when it was drawn: its end corners, its end centre (this segment's start) and its normal.
    let prev: End | null = null;
    // The first segment's start, when it was drawn, for the join that closes a closed run.
    let head: End | null = null;
    for (let i = 0; i + 1 < pts.length; i++) {
      const n = leftNormal(pts[i], pts[i + 1]);
      const corners = [pts[i], pts[i + 1]].flatMap(([x, y]): Pt[] => [[x + n[0] * half, y + n[1] * half], [x - n[0] * half, y - n[1] * half]]);
      const last: End | null = prev;
      prev = null;
      if (!corners.every(([x, y]) => inBox(bbox, x, y))) continue;
      segments++;
      if (!grid) continue;
      // Start left, start right, end left, end right, start centre, end centre.
      const heights = [...corners, pts[i], pts[i + 1]].map(([x, y]) => sampleTerrain(grid, x, y));
      if (!heights.every(Number.isFinite)) {
        undraped++;
        continue;
      }
      const [sl, sr, el, er] = corners.map((c, k) => push(c, heights[k]));
      const sc: number = last ? last.centre : push(pts[i], heights[4]);
      // The segment that closes a run ends on the first one's start centre, so the closing bend shares it too.
      const ec: number = closed && head && i + 2 === pts.length ? head.centre : push(pts[i + 1], heights[5]);
      // Counter-clockwise seen from above: the left half, then the right.
      idx.push(sc, ec, el, sc, el, sl, sr, er, ec, sr, ec, sc);
      prev = { left: el, right: er, centre: ec, n };
      const start: End = { left: sl, right: sr, centre: sc, n };
      if (i === 0) head = start;
      if (last) join(last, start, pts[i]);
    }
    if (closed && head && prev) join(prev, head, pts[0]);
  }
  return { mesh: withPlanArea(pos, idx), segments, undraped, undrapedJoins };
}

/**
 * The mesh without the triangles that have no area seen from above once the positions are float32:
 * far from the origin a bend sliver a fraction of a millimetre wide collapses. Only exactly flat ones go:
 * a sliver rounding turns clockwise stays, so its neighbours keep their shared edges. Null when nothing is left.
 */
function withPlanArea(pos: number[], idx: number[]): SiteContextMesh | null {
  const mesh = flatMesh(pos, idx);
  const { positions: f, indices } = mesh;
  let n = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = 3 * indices[t];
    const b = 3 * indices[t + 1];
    const c = 3 * indices[t + 2];
    if ((f[b] - f[a]) * (f[c + 1] - f[a + 1]) - (f[c] - f[a]) * (f[b + 1] - f[a + 1]) === 0) continue;
    indices.copyWithin(n, t, t + 3);
    n += 3;
  }
  return n === 0 ? null : { ...mesh, indices: indices.slice(0, n) };
}

export async function vegetationLayer(input: VegetationLayerInput): Promise<SiteContextLayer> {
  const { geodata, bbox, grid, h0, signal } = input;
  const layer = VECTOR_LAYERS.hedgesAndTrees;
  if (!geodata.features) return failedLayer('vegetation', 'vegetation-unavailable', 'the geodata client given to the build has no features() lookup');
  let result;
  try {
    result = await geodata.features(layer, bbox, { signal });
  } catch (err) {
    if (isAbort(err, signal)) throw err;
    return failedLayer('vegetation', 'vegetation-fetch-failed', `hedges and trees could not be read: ${errorMessage(err)}`);
  }
  const issues: SiteContextIssue[] = [];
  let complete = true;
  if (result.truncated) {
    issues.push({ code: 'vegetation-truncated', severity: 'warning', message: `the feature query was cut short (${result.truncatedCells.length} capped cells, ${result.unqueriedCells.length} unqueried); some hedges may be missing` });
    complete = false;
  }
  const features: SiteContextFeature[] = [];
  let segments = 0;
  let undraped = 0;
  let undrapedJoins = 0;
  let unsupported = 0;
  const limit = Math.floor(MAX_LAYER_TRIANGLES / TRIANGLES_PER_STEP);
  const budget: StepBudget = { steps: limit, capped: false, limit };
  let cut = 0;
  for (const f of result.features) {
    const paths = lines(f);
    if (paths.length === 0) {
      unsupported++;
      continue;
    }
    if (budget.capped) {
      cut++;
      continue;
    }
    // The line's centre, kept inside the site: only the part inside is drawn, and float32 positions
    // relative to a centre far outside would lose their precision.
    const [cx, cy] = boxCentre(paths);
    const origin: [number, number, number] = [roundInto(cx, bbox.minX, bbox.maxX), roundInto(cy, bbox.minY, bbox.maxY), h0];
    const ribbon = buildLineRibbon(paths, grid, bbox, origin, budget);
    if (budget.capped) cut++;
    if (ribbon.segments === 0) continue;
    segments += ribbon.segments;
    undraped += ribbon.undraped;
    undrapedJoins += ribbon.undrapedJoins;
    const length = typeof f.properties.length === 'number' ? f.properties.length : null;
    features.push({
      id: `vegetation:${f.id}`,
      ifcType: 'IfcGeographicElement',
      name: `Hedge or tree row ${f.id}`,
      origin,
      mesh: ribbon.mesh,
      attributes: { sourceLayer: f.layer, featureId: f.id, length, lengthKind: 'whole line as recorded, also outside the site', ribbonWidth: RIBBON_WIDTH, ribbonWidthKind: 'display width; VECTOR25 records no width' },
      provenance: { dataset: 'vector25', sourceLayer: f.layer, dataStatus: DATA_STATUS },
    });
  }
  if (!grid && features.length > 0) {
    issues.push({ code: 'vegetation-not-draped', severity: 'warning', message: 'no terrain grid to drape on; the hedges carry their data but no geometry' });
    complete = false;
  }
  if (undraped > 0) {
    issues.push({ code: 'vegetation-undraped-segments', severity: 'warning', message: `${undraped} of ${segments} ribbon segments (at most ${DENSIFY_STEP} m long) inside the site lie over missing terrain; the ribbons break there`, count: undraped });
    complete = false;
  }
  if (undrapedJoins > 0) {
    issues.push({ code: 'vegetation-undraped-joins', severity: 'warning', message: `${undrapedJoins} bend join${undrapedJoins === 1 ? '' : 's'} inside the site left out because the outer tip lies over missing terrain; those bends show a notch`, count: undrapedJoins });
    complete = false;
  }
  if (unsupported > 0) {
    issues.push({ code: 'vegetation-unsupported-geometry', severity: 'warning', message: `${unsupported} features were not lines of non-zero length with plausible coordinates and are left out whole`, count: unsupported });
    complete = false;
  }
  if (cut > 0) {
    issues.push({ code: 'vegetation-triangle-cap', severity: 'warning', message: `the ribbons reached the layer's cap of ${budget.limit} densified steps (at most ${MAX_LAYER_TRIANGLES} triangles); ${cut} hedges were cut short or left out`, count: cut });
    complete = false;
  }
  issues.push({ code: 'vegetation-data-status', severity: 'info', message: `VECTOR25 hedges and trees were extracted from the 1:25 000 national map; data status ${DATA_STATUS}` });
  issues.push(...termsIssues(result.attribution));
  return {
    kind: 'vegetation',
    features,
    attribution: result.attribution,
    issues,
    complete,
    provenance: { source: layer, dataStatus: DATA_STATUS, requests: result.requests, networkRequests: result.networkRequests },
  };
}
