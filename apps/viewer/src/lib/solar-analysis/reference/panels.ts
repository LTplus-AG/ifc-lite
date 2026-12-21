/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { makeFootprint, workBudget, type Bounds } from './panel-footprint.js';
import type { ModulePlacement, PanelSpec, Surface } from '../types.js';

type Position = Omit<ModulePlacement, 'energy'>;
type Spend = ReturnType<typeof workBudget>;

const REFERENCE_WATTS = 430;
const MAX_CANDIDATES = 100_000;
// Tolerate floating-point summation/division roundoff (e.g. (3 * 100.1) / 3)
// when confirming a single-panel placement reaches the roof's peak yield.
const PEAK_TOLERANCE = 1e-12;

const reachesPeak = (energy: number, peak: number): boolean =>
  Number.isFinite(peak) && energy >= peak * (1 - PEAK_TOLERANCE);

function validateSpec(spec: PanelSpec) {
  if (![spec.width, spec.height, spec.watts].every((n) => Number.isFinite(n) && n > 0)
    || ![spec.margin, spec.gap].every((n) => Number.isFinite(n) && n >= 0)
    || !Number.isSafeInteger(spec.count) || spec.count < 0
    || !Number.isFinite(Math.max(spec.width, spec.height) + spec.gap)
    || !Number.isFinite(spec.width * spec.height) || spec.width * spec.height === 0) {
    throw new Error('Invalid solar panel specification');
  }
}

function bounds(panel: Position): Bounds {
  return { left: panel.x, bottom: panel.y, right: panel.x + panel.width, top: panel.y + panel.height };
}

function candidateFace(face: Surface, spend: Spend) {
  if (![face.width, face.height].every((n) => Number.isFinite(n) && n > 0)
    || ![face.nx, face.ny].every((n) => Number.isSafeInteger(n) && n > 0)
    || !Number.isSafeInteger(face.nx * face.ny)
    // Apply the producer's own rule, so a rounded quotient such as
    // 0.30000000000000004 / 0.1 keeps its extra column.
    || (face.cellSize !== undefined && (!Number.isFinite(face.cellSize) || face.cellSize <= 0
      || Math.ceil(face.width / face.cellSize) !== face.nx
      || Math.ceil(face.height / face.cellSize) !== face.ny))) {
    throw new Error(`Invalid grid for solar face ${face.key}`);
  }
  const contains = makeFootprint(face, spend);
  const dx = face.cellSize ?? face.width / face.nx;
  const dy = face.cellSize ?? face.height / face.ny;
  return {
    contains,
    energy(box: Bounds, spec: PanelSpec): number | undefined {
      const ac = face.values.ac;
      if (!ac) return undefined;
      let weighted = 0;
      for (let y = Math.max(0, Math.floor(box.bottom / dy)); y < Math.min(face.ny, Math.ceil(box.top / dy)); y++) {
        const overlapY = Math.min(box.top, (y + 1) * dy) - Math.max(box.bottom, y * dy);
        for (let x = Math.max(0, Math.floor(box.left / dx)); x < Math.min(face.nx, Math.ceil(box.right / dx)); x++) {
          spend();
          const overlapX = Math.min(box.right, (x + 1) * dx) - Math.max(box.left, x * dx);
          // A panel edge computed by addition can round past a cell boundary.
          if (overlapX <= 8 * Number.EPSILON * Math.abs(box.right)
            || overlapY <= 8 * Number.EPSILON * Math.abs(box.top)) continue;
          const value = ac[y * face.nx + x];
          if (!Number.isFinite(value) || value < 0) return undefined;
          // The footprint is wholly inside the face, including in clipped boundary cells.
          weighted += overlapX * overlapY * value;
        }
      }
      return weighted / ((box.right - box.left) * (box.top - box.bottom)) * (spec.watts / REFERENCE_WATTS);
    },
  };
}

function occupancy(spec: PanelSpec, spend: Spend) {
  const size = Math.max(spec.width, spec.height) + spec.gap;
  const faces = new Map<string, Map<string, Position[]>>();
  return (p: Position) => {
    let cells = faces.get(p.key);
    if (!cells) {
      cells = new Map();
      faces.set(p.key, cells);
    }
    const x = Math.floor(p.x / size);
    const y = Math.floor(p.y / size);
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)
      || Math.abs(x) >= Number.MAX_SAFE_INTEGER || Math.abs(y) >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Solar panel coordinates exceed layout limits');
    }
    const tolerance = Math.min(size * 1e-8, 16 * Number.EPSILON * Math.max(size, Math.abs(p.x), Math.abs(p.y)));
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const q of cells.get(`${x + dx},${y + dy}`) ?? []) {
          spend();
          if (p.x + p.width + spec.gap > q.x + tolerance
            && q.x + q.width + spec.gap > p.x + tolerance
            && p.y + p.height + spec.gap > q.y + tolerance
            && q.y + q.height + spec.gap > p.y + tolerance) return false;
        }
      }
    }
    const key = `${x},${y}`;
    const cell = cells.get(key);
    if (cell) cell.push(p);
    else cells.set(key, [p]);
    return true;
  };
}

function fixedPlacements(
  faces: Map<string, Surface>, spec: PanelSpec, positions: Position[], spend: Spend,
  getFace: (face: Surface) => ReturnType<typeof candidateFace>,
): ModulePlacement[] {
  const insert = occupancy(spec, spend);
  return positions.map((position) => {
    spend();
    const { key, x, y, width, height } = position;
    const face = faces.get(key);
    if (!face) throw new Error(`Solar panel face ${key} is unavailable`);
    const matches = (width === spec.width && height === spec.height)
      || (width === spec.height && height === spec.width);
    const analysed = getFace(face);
    const box = bounds(position);
    if (!matches || !Number.isFinite(x) || !Number.isFinite(y) || !analysed.contains(box, spec.margin)) {
      throw new Error(`Fixed solar panel footprint is invalid on face ${key}`);
    }
    if (!insert(position)) throw new Error(`Fixed solar panels overlap or violate the gap on face ${key}`);
    const energy = analysed.energy(box, spec);
    if (energy === undefined || !Number.isFinite(energy)) {
      throw new Error(`Fixed solar panel has no usable AC data on face ${key}`);
    }
    return { ...position, energy };
  });
}

function footprintCache(spend: Spend) {
  const cache = new Map<Surface, ReturnType<typeof candidateFace>>();
  return (face: Surface) => {
    const existing = cache.get(face);
    if (existing) return existing;
    const analysed = candidateFace(face, spend);
    cache.set(face, analysed);
    return analysed;
  };
}

/** Re-score the original positions in input order using the scenario's AC map. */
export function evaluateLayout(faces: Surface[], spec: PanelSpec, placements: ModulePlacement[]): ModulePlacement[] {
  validateSpec(spec);
  const spend = workBudget();
  return fixedPlacements(new Map(faces.map((face) => [face.key, face])), spec, placements, spend, footprintCache(spend));
}

function axisGrid(span: number, length: number, { margin, gap }: PanelSpec) {
  const stride = length + gap;
  const available = span - 2 * margin - length;
  const tolerance = Math.min(stride * 1e-8, 16 * Number.EPSILON * span);
  if (available < -tolerance) return { count: 0, stride, starts: [] };
  const count = Math.floor((available + tolerance) / stride) + 1;
  const slack = Math.max(0, available - (count - 1) * stride);
  return { count, stride, starts: slack <= tolerance ? [margin] : [margin + slack / 2, margin, margin + slack] };
}

/** The highest AC a single module can average on a roof, at the requested rating. */
function peakYield(ac: number[], spec: PanelSpec, spend: Spend) {
  spend(ac.length);
  let peak = 0;
  for (const value of ac) if (Number.isFinite(value) && value > peak) peak = value;
  return peak * (spec.watts / REFERENCE_WATTS);
}

// Concave roofs may fit a module only where a full-width strip begins.
// Try both sides of each vertex in addition to the regular grid.
// Returns null on per-axis candidate overflow while letting work-budget errors throw.
function offsets(grid: ReturnType<typeof axisGrid>, face: Surface, axis: 0 | 1,
  length: number, { margin, gap, count }: PanelSpec, fixed: ModulePlacement[], spend: Spend): Set<number> | null {
  const positions = new Set<number>();
  for (const start of grid.starts) {
    for (let i = 0; i < grid.count; i++) {
      positions.add(start + i * grid.stride);
      if (positions.size > MAX_CANDIDATES) return null;
    }
  }
  const end = (axis === 0 ? face.width : face.height) - margin - length;
  for (let i = axis; i < face.triangles.length; i += 2) {
    spend();
    for (const offset of [face.triangles[i] + margin, face.triangles[i] - margin - length]) {
      if (offset >= margin && offset <= end) positions.add(offset);
    }
    if (positions.size > MAX_CANDIDATES) return null;
  }
  // A pin can shift an entire row off the roof-aligned grid. Pack away
  // from either edge using the actual pin dimensions, including rotated pins.
  for (const pin of fixed) {
    spend();
    if (pin.key !== face.key) continue;
    const start = axis === 0 ? pin.x : pin.y;
    const far = start + (axis === 0 ? pin.width : pin.height);
    for (let i = 0; i < Math.min(grid.count, count - fixed.length); i++) {
      spend();
      const before = start - (i + 1) * grid.stride;
      const after = far + gap + i * grid.stride;
      if (before < margin && after > end) break;
      if (before >= margin) positions.add(before);
      if (after <= end) positions.add(after);
      if (positions.size > MAX_CANDIDATES) return null;
    }
  }
  return positions;
}

/** Rank flush modules from centred and edge-aligned grids in both orientations. */
export function optimise(
  faces: Surface[], spec: PanelSpec, excluded: string[] = [], pinned: ModulePlacement[] = [],
): ModulePlacement[] {
  validateSpec(spec);
  const spend = workBudget();
  const exclusions = new Set(excluded);
  const eligible = new Map(faces.filter((face) => !exclusions.has(face.key)).map((face) => [face.key, face]));
  const getFace = footprintCache(spend);
  if (pinned.length > spec.count) throw new Error('Pinned solar panels exceed the requested module count');
  const fixed = fixedPlacements(eligible, spec, pinned, spend, getFace);
  if (fixed.length === spec.count) return fixed;

  const candidates: ModulePlacement[] = [];
  let generated = 0;
  const orientations = spec.width === spec.height
    ? [[spec.width, spec.height]] : [[spec.width, spec.height], [spec.height, spec.width]];
  faces: for (const face of eligible.values()) {
    spend();
    const ac = face.values.ac;
    if (!ac || ac.length !== face.nx * face.ny || !face.areas.some(area => area > 0) ||
        face.areas.some((area, i) => area > 0 && (!Number.isFinite(ac[i]) || ac[i] < 0))) {
      throw new Error('Solar face has no usable AC data');
    }
    const peak = spec.count === 1 && !fixed.length ? peakYield(ac, spec, spend) : Infinity;
    const analysed = getFace(face);
    let exceeded = false;
    for (const [width, height] of orientations) {
      const x = axisGrid(face.width, width, spec);
      const y = axisGrid(face.height, height, spec);
      if (!x.count || !y.count) continue;
      const place = (left: number, bottom: number): ModulePlacement | undefined => {
        const position = { key: face.key, x: left, y: bottom, width, height };
        const box = bounds(position);
        if (!analysed.contains(box, spec.margin)) return undefined;
        const energy = analysed.energy(box, spec);
        return energy !== undefined && Number.isFinite(energy) ? { ...position, energy } : undefined;
      };
      const probeOrigins = (): boolean => {
        // One unpinned module that reaches this roof's peak cannot be
        // beaten here, so probe only the grid origins (at most nine).
        if (spec.count === 1 && !fixed.length) {
          for (const left of x.starts) {
            for (const bottom of y.starts) {
              generated++;
              if (generated > MAX_CANDIDATES) throw new Error('Solar panel layout exceeds its candidate budget');
              const panel = place(left, bottom);
              if (panel && reachesPeak(panel.energy, peak)) {
                candidates.push(panel);
                return true;
              }
            }
          }
        }
        return false;
      };
      if (!(x.count * y.count <= MAX_CANDIDATES - generated)) {
        if (probeOrigins()) continue faces;
        exceeded = true;
        continue;
      }
      const xs = offsets(x, face, 0, width, spec, fixed, spend);
      const ys = xs ? offsets(y, face, 1, height, spec, fixed, spend) : null;
      const expansion = xs && ys ? xs.size * ys.size : Infinity;
      if (!(expansion <= MAX_CANDIDATES - generated)) {
        if (probeOrigins()) continue faces;
        exceeded = true;
        continue;
      }
      generated += expansion;
      for (const bottom of ys!) {
        for (const left of xs!) {
          const panel = place(left, bottom);
          if (panel) {
            candidates.push(panel);
            if (reachesPeak(panel.energy, peak)) continue faces;
          }
        }
      }
    }
    if (exceeded) throw new Error('Solar panel layout exceeds its candidate budget');
  }
  candidates.sort((a, b) => b.energy - a.energy);

  // A high-scoring mixed grid can block two lower-scoring modules. Also try
  // starting with each orientation so the quantity target takes precedence.
  let best = fixed;
  let bestEnergy = -Infinity;
  for (const preferredWidth of [undefined, ...orientations.map(([width]) => width)]) {
    const insert = occupancy(spec, spend);
    const selected = [...fixed];
    for (const panel of fixed) insert(panel);
    let energy = 0;
    for (const preferred of preferredWidth === undefined ? [false] : [true, false]) {
      for (const panel of candidates) {
        if (selected.length === spec.count) break;
        spend();
        if (preferred !== (panel.width === preferredWidth) || !insert(panel)) continue;
        selected.push(panel);
        energy += panel.energy;
      }
    }
    if (selected.length > best.length || (selected.length === best.length && energy > bestEnergy)) {
      best = selected;
      bestEnergy = energy;
    }
  }
  // An energy peak can split an otherwise packable row. Sweep from the
  // edges in each orientation, fill leftover strips with rotated modules,
  // then rank the non-overlapping slots by AC.
  if (best.length < spec.count) {
    for (const [width] of orientations) {
      for (const axis of ['x', 'y'] as const) {
        const other = axis === 'x' ? 'y' : 'x';
        const ordered = candidates.filter(p => p.width === width)
          .sort((a, b) => a[axis] - b[axis] || a[other] - b[other]);
        for (const order of [ordered, [...ordered].reverse()]) {
          const insert = occupancy(spec, spend);
          for (const panel of fixed) insert(panel);
          const slots = order.filter(panel => {
            spend();
            return insert(panel);
          });
          if (slots.length + fixed.length < spec.count) {
            for (const panel of candidates) {
              spend();
              if (panel.width !== width && insert(panel)) slots.push(panel);
            }
          }
          const ranked = slots.sort((a, b) => b.energy - a.energy).slice(0, spec.count - fixed.length);
          const count = fixed.length + ranked.length;
          const energy = ranked.reduce((sum, panel) => sum + panel.energy, 0);
          if (count > best.length || (count === best.length && energy > bestEnergy)) {
            best = [...fixed, ...ranked];
            bestEnergy = energy;
          }
        }
      }
    }
  }
  return best;
}
