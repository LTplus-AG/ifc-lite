/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Opening lines of doors and windows in an elevation or section (#13064): a dashed triangle on each
 * swinging or hinged leaf, its apex in the middle of the hinge side, and an arrow on a sliding leaf.
 *
 * The leaves are laid out in the element's own frame (`MeshData.localToWorld`, Y-up, row-major): local X
 * along the opening, IFC local Z up. Local -X is the "left" of IfcDoorTypeOperationEnum (hinges "on the
 * left side as viewed in the direction of the positive y-axis"). Points are mapped to the sheet by
 * projecting that frame, so a view from the other side and a mirrored placement flip the hinge side on
 * the sheet, as they do in the plan symbol. Dashes are cut into the lines themselves, so every exporter
 * draws them without knowing about dashes.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { ArchitecturalSymbol, Drawing2D, Line2D, Point2D, SectionConfig } from '../types.js';
import { makeEntityKey, type EntityKey } from '../types.js';
import { point2DCross, projectTo2D, vec3 } from '../math.js';
import { signedAxisDepth } from '../projection-depth.js';
import { groupByEntity } from './entity-groups.js';
import { parseDoorOperation, parseWindowPartitioning, type DoorOperationType, type WindowPartitioningType } from '../openings/operation-types.js';
import type { PlanOpeningInfo, PlanSymbol } from './opening-symbols.js';

/** An element seen more obliquely than this (degrees between its face normal and the view direction) gets no lines. */
const FACE_TOLERANCE_DEG = 20;
/** A door or window leaning more than this (degrees) from upright (a roof window) gets no lines. */
const UPRIGHT_TOLERANCE_DEG = 15;
/** Slack, in metres, for an element touching the view plane. */
const PLANE_SLACK = 0.01;
/** Dash and gap on paper, in millimetres. */
const DASH_MM = 2;
const GAP_MM = 1;

const DOOR_TYPES = new Set(['ifcdoor', 'ifcdoorstandardcase']);
const WINDOW_TYPES = new Set(['ifcwindow', 'ifcwindowstandardcase']);

type Hinge = 'left' | 'right' | 'top' | 'bottom';
/** A part of the element in fractions of its extent: `[u0, u1, v0, v1]`, u from local -X, v from the bottom. */
type Rect = readonly [number, number, number, number];
type Leaf = { rect: Rect; hinges: readonly Hinge[] } | { rect: Rect; slide: -1 | 1 };

const FULL: Rect = [0, 1, 0, 1];

/** Door leaves per operation. `FOLDING_*`, `REVOLVING`, `ROLLINGUP` and user-defined doors state no figure to draw. */
function doorLeaves(operation: DoorOperationType): Leaf[] {
  switch (operation) {
    case 'SINGLE_SWING_LEFT': case 'DOUBLE_SWING_LEFT':
      return [{ rect: FULL, hinges: ['left'] }];
    case 'SINGLE_SWING_RIGHT': case 'DOUBLE_SWING_RIGHT':
      return [{ rect: FULL, hinges: ['right'] }];
    case 'DOUBLE_DOOR_SINGLE_SWING': case 'DOUBLE_DOOR_DOUBLE_SWING':
    case 'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT': case 'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_RIGHT':
      return [{ rect: [0, 0.5, 0, 1], hinges: ['left'] }, { rect: [0.5, 1, 0, 1], hinges: ['right'] }];
    // The leaf is the half of the door on its named hinge side; the fixed panel beside it opens nowhere.
    case 'SWING_FIXED_LEFT':
      return [{ rect: [0, 0.5, 0, 1], hinges: ['left'] }];
    case 'SWING_FIXED_RIGHT':
      return [{ rect: [0.5, 1, 0, 1], hinges: ['right'] }];
    case 'SLIDING_TO_LEFT':
      return [{ rect: FULL, slide: -1 }];
    case 'SLIDING_TO_RIGHT':
      return [{ rect: FULL, slide: 1 }];
    case 'DOUBLE_DOOR_SLIDING':
      return [{ rect: [0, 0.5, 0, 1], slide: -1 }, { rect: [0.5, 1, 0, 1], slide: 1 }];
    default:
      return [];
  }
}

/** The panels of a window partitioning, in the order its panel operations are listed: left to right, bottom to top. */
function windowPanels(partitioning: WindowPartitioningType): Rect[] | null {
  switch (partitioning) {
    case 'SINGLE_PANEL': return [FULL];
    case 'DOUBLE_PANEL_VERTICAL': return [[0, 0.5, 0, 1], [0.5, 1, 0, 1]];
    case 'DOUBLE_PANEL_HORIZONTAL': return [[0, 1, 0, 0.5], [0, 1, 0.5, 1]];
    case 'TRIPLE_PANEL_VERTICAL': return [[0, 1 / 3, 0, 1], [1 / 3, 2 / 3, 0, 1], [2 / 3, 1, 0, 1]];
    case 'TRIPLE_PANEL_HORIZONTAL': return [[0, 1, 0, 1 / 3], [0, 1, 1 / 3, 2 / 3], [0, 1, 2 / 3, 1]];
    // One panel across the bottom (top) with a pair side by side above (below) it.
    case 'TRIPLE_PANEL_BOTTOM': return [[0, 1, 0, 0.5], [0, 0.5, 0.5, 1], [0.5, 1, 0.5, 1]];
    case 'TRIPLE_PANEL_TOP': return [[0, 0.5, 0, 0.5], [0.5, 1, 0, 0.5], [0, 1, 0.5, 1]];
    // One tall panel beside two stacked ones.
    case 'TRIPLE_PANEL_LEFT': return [[0, 0.5, 0, 1], [0.5, 1, 0, 0.5], [0.5, 1, 0.5, 1]];
    case 'TRIPLE_PANEL_RIGHT': return [[0, 0.5, 0, 0.5], [0, 0.5, 0.5, 1], [0.5, 1, 0, 1]];
    default: return null; // USERDEFINED states no layout
  }
}

/** The hinges of an `IfcWindowPanelOperationEnum` value; none for fixed, sliding, pivot and unstated panels. */
function panelHinges(operation: string | undefined): Hinge[] {
  switch (operation?.replace(/\./g, '').trim().toUpperCase()) {
    case 'SIDEHUNGLEFTHAND': return ['left'];
    case 'SIDEHUNGRIGHTHAND': return ['right'];
    case 'TILTANDTURNLEFTHAND': return ['left', 'bottom'];
    case 'TILTANDTURNRIGHTHAND': return ['right', 'bottom'];
    case 'TOPHUNG': return ['top'];
    case 'BOTTOMHUNG': return ['bottom'];
    default: return [];
  }
}

function windowLeaves(info: PlanOpeningInfo | undefined): Leaf[] {
  const operations = info?.panelOperations;
  if (!operations || operations.length === 0) return [];
  const panels = windowPanels(parseWindowPartitioning(info?.partitioningType) ?? 'SINGLE_PANEL');
  if (!panels || panels.length !== operations.length) return [];
  const leaves: Leaf[] = [];
  panels.forEach((rect, i) => {
    const hinges = panelHinges(operations[i]);
    if (hinges.length > 0) leaves.push({ rect, hinges });
  });
  return leaves;
}

export interface Frame {
  /** Unit local X, IFC local Z (up) and the face normal (IFC local +Y), in world space. */
  x: readonly [number, number, number];
  y: readonly [number, number, number];
  z: readonly [number, number, number];
}

/** The placement's axes, or null without a placement or when it is skewed. */
export function frameOf(m: readonly number[] | undefined): Frame | null {
  if (!m || m.length !== 16) return null;
  const norm = (a: number, b: number, c: number): [number, number, number] | null => {
    const l = Math.hypot(a, b, c);
    return Number.isFinite(l) && l > 1e-9 ? [a / l, b / l, c / l] : null;
  };
  const x = norm(m[0], m[4], m[8]);
  const y = norm(-m[2], -m[6], -m[10]);
  const z = norm(m[1], m[5], m[9]);
  if (!x || !y || !z) return null;
  const dot = (p: readonly number[], q: readonly number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  return Math.abs(dot(x, y)) < 1e-3 && Math.abs(dot(x, z)) < 1e-3 && Math.abs(dot(y, z)) < 1e-3 ? { x, y, z } : null;
}

const AXIS_INDEX = { x: 0, y: 1, z: 2 } as const;

/**
 * Cut `line` into dashes of about `dash` with gaps of `gap`, starting and ending on a dash. A line too short
 * to keep every dash at least `gap` long (`length >= (2 * n - 1) * gap`) drops its dash count down to one
 * whole segment instead of turning into endpoint dots.
 */
function dashed(line: Line2D, dash: number, gap: number): Line2D[] {
  const length = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
  if (!(length > 0)) return [];
  const n = Math.max(1, Math.min(Math.round((length + gap) / (dash + gap)), Math.floor((length + gap) / (2 * gap))));
  if (n === 1) return [line];
  const on = (length - (n - 1) * gap) / n;
  const at = (s: number): Point2D => ({ x: line.start.x + ((line.end.x - line.start.x) * s) / length, y: line.start.y + ((line.end.y - line.start.y) * s) / length });
  const out: Line2D[] = [];
  for (let i = 0; i < n; i++) out.push({ start: at(i * (on + gap)), end: at(i * (on + gap) + on) });
  return out;
}

/**
 * Opening lines for the doors and windows of an elevation or section drawn from a cardinal vertical plane.
 * An element gets lines when it lies wholly on the visible side of the plane within the projection depth,
 * faces the view within {@link FACE_TOLERANCE_DEG}, and has some visible linework in `drawing` (so one hidden
 * behind another element gets none). Its leaves come from the stated operation; a door or window with no
 * stated operation gets none.
 */
export function buildElevationOpeningLines(
  meshes: readonly MeshData[],
  config: SectionConfig,
  drawing: Drawing2D,
  openings?: ReadonlyMap<EntityKey, PlanOpeningInfo>,
): PlanSymbol[] {
  const { plane } = config;
  if (plane.axis === 'y' || plane.customPlane || !Number.isFinite(plane.position)) return [];
  const isOpening = (mesh: MeshData) => {
    const type = (mesh.ifcType ?? '').toLowerCase();
    return DOOR_TYPES.has(type) || WINDOW_TYPES.has(type);
  };
  const seen = new Set<EntityKey>();
  for (const { visibility, modelIndex, entityId } of drawing.lines) if (visibility !== 'hidden') seen.add(makeEntityKey(modelIndex, entityId));
  const depthLimit = config.projectionBelowDepth ?? config.projectionDepth;
  const axis = AXIS_INDEX[plane.axis];
  const symbols: PlanSymbol[] = [];
  for (const [key, group] of groupByEntity(meshes, isOpening)) {
    if (!seen.has(key)) continue;
    const first = group[0];
    const isDoor = DOOR_TYPES.has((first.ifcType ?? '').toLowerCase());
    const info = openings?.get(key);
    const leaves = isDoor ? doorLeaves(parseDoorOperation(info?.operationType) ?? 'NOTDEFINED' as DoorOperationType) : windowLeaves(info);
    if (leaves.length === 0) continue;
    const frame = frameOf(first.localToWorld);
    if (!frame) continue;
    if (Math.abs(frame.y[axis]) < Math.cos((FACE_TOLERANCE_DEG * Math.PI) / 180)) continue;
    if (frame.z[1] < Math.cos((UPRIGHT_TOLERANCE_DEG * Math.PI) / 180)) continue;

    // Extent in the element's frame, and its depth from the view plane.
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    let nearest = Infinity;
    let farthest = -Infinity;
    for (const mesh of group) {
      const o = mesh.origin ?? [0, 0, 0];
      const p = mesh.positions;
      for (let i = 0; i + 2 < p.length; i += 3) {
        const w = [p[i] + o[0], p[i + 1] + o[1], p[i + 2] + o[2]];
        [frame.x, frame.y, frame.z].forEach((a, k) => {
          const d = w[0] * a[0] + w[1] * a[1] + w[2] * a[2];
          if (d < lo[k]) lo[k] = d;
          if (d > hi[k]) hi[k] = d;
        });
        const depth = signedAxisDepth(w[axis], plane.position, plane.flipped);
        if (depth < nearest) nearest = depth;
        if (depth > farthest) farthest = depth;
      }
    }
    if (!Number.isFinite(lo[0]) || farthest > PLANE_SLACK || -nearest > depthLimit) continue;
    const width = hi[0] - lo[0];
    const height = hi[2] - lo[2];
    if (!(width > 0 && height > 0)) continue;

    // The sheet: local X and Z projected, from the extent's centre.
    const mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const centre = vec3(
      mid[0] * frame.x[0] + mid[1] * frame.y[0] + mid[2] * frame.z[0],
      mid[0] * frame.x[1] + mid[1] * frame.y[1] + mid[2] * frame.z[1],
      mid[0] * frame.x[2] + mid[1] * frame.y[2] + mid[2] * frame.z[2],
    );
    const origin = projectTo2D(centre, plane.axis, plane.flipped);
    const zero = projectTo2D(vec3(0, 0, 0), plane.axis, plane.flipped);
    const dir = (a: Frame['x']): Point2D => {
      const q = projectTo2D(vec3(a[0], a[1], a[2]), plane.axis, plane.flipped);
      return { x: q.x - zero.x, y: q.y - zero.y };
    };
    const A = dir(frame.x);
    const B = dir(frame.z);
    if (Math.abs(point2DCross(A, B)) < 0.5) continue;
    const at = (fu: number, fv: number): Point2D => {
      const u = (fu - 0.5) * width;
      const v = (fv - 0.5) * height;
      return { x: origin.x + A.x * u + B.x * v, y: origin.y + A.y * u + B.y * v };
    };

    const paper = config.scale > 0 ? config.scale / 1000 : 0.1;
    const lines: Line2D[] = [];
    const add = (start: Point2D, end: Point2D): void => {
      const length = Math.hypot(end.x - start.x, end.y - start.y);
      lines.push(...dashed({ start, end }, Math.min(DASH_MM * paper, length / 7), GAP_MM * paper));
    };
    for (const leaf of leaves) {
      const [u0, u1, v0, v1] = leaf.rect;
      const um = (u0 + u1) / 2;
      const vm = (v0 + v1) / 2;
      if ('slide' in leaf) {
        // An arrow across the middle of the leaf, its head in the slide direction.
        const [from, to] = [um - leaf.slide * (u1 - u0) * 0.3, um + leaf.slide * (u1 - u0) * 0.3];
        const head = (u1 - u0) * 0.1;
        const back = to - leaf.slide * head;
        const tip = at(to, vm);
        add(at(from, vm), tip);
        add(at(back, vm + (head * width) / height / 2), tip);
        add(at(back, vm - (head * width) / height / 2), tip);
        continue;
      }
      for (const hinge of leaf.hinges) {
        const apex = hinge === 'left' ? at(u0, vm) : hinge === 'right' ? at(u1, vm) : hinge === 'top' ? at(um, v1) : at(um, v0);
        const corners: [Point2D, Point2D] = hinge === 'left' ? [at(u1, v0), at(u1, v1)]
          : hinge === 'right' ? [at(u0, v0), at(u0, v1)]
          : hinge === 'top' ? [at(u0, v0), at(u1, v0)]
          : [at(u0, v1), at(u1, v1)];
        for (const corner of corners) add(corner, apex);
      }
    }
    if (lines.length === 0) continue;
    const symbol: ArchitecturalSymbol = {
      type: isDoor ? 'door-swing' : 'window-frame',
      position: origin,
      rotation: 0,
      scale: 1,
      parameters: { view: 'elevation', leaves: leaves.length },
      entityId: first.expressId,
      modelIndex: first.modelIndex ?? 0,
    };
    symbols.push({
      kind: 'opening-lines',
      entityId: first.expressId,
      ifcType: first.ifcType ?? (isDoor ? 'IfcDoor' : 'IfcWindow'),
      modelIndex: first.modelIndex ?? 0,
      lines,
      symbol,
    });
  }
  return symbols;
}
