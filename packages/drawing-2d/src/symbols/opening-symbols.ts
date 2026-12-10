/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Door swings and window frames for a plan, derived from the element meshes.
 *
 * The frame comes from the element's own placement (`MeshData.localToWorld`, Y-up,
 * row-major): local X runs along the wall and IFC local +Y, the side a door
 * swings to (IfcDoorTypeOperationEnum), is object-space -Z. Extents and centre are
 * measured on the world vertices along those axes.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { ArchitecturalSymbol, Bounds2D, DoorOperationType, Drawing2D, Line2D, OpeningInfo, Point2D, SectionConfig, SectionPlaneConfig, Vec3 } from '../types.js';
import { makeEntityKey, type EntityKey } from '../types.js';
import { boundsExtendLine, point2DCross, projectTo2D, vec3 } from '../math.js';
import { SectionCutter } from '../section-cutter.js';
import { DoorSymbolGenerator } from './door-symbol.js';
import { unit } from './door-arc.js';
import { WindowSymbolGenerator } from './window-symbol.js';
import { buildStairArrowSymbols, isStairArrowPlane, type DrawnBox } from './stair-arrow-symbols.js';
import { groupByEntity } from './entity-groups.js';
import { buildElevationOpeningLines } from './elevation-opening-lines.js';
import { parseDoorOperation, parseWindowPartitioning } from '../openings/operation-types.js';

/**
 * Symbolic linework: a door or window standing in for its body in a plan, a stair flight's walking-line arrow,
 * or the dashed opening lines drawn over a door or window in an elevation or section (`opening-lines`, #13064;
 * the body stays drawn).
 */
export interface PlanSymbol {
  kind: 'door' | 'window' | 'stair-arrow' | 'opening-lines';
  entityId: number;
  ifcType: string;
  modelIndex: number;
  lines: Line2D[];
  /** The parametric symbol behind `lines`. */
  symbol: ArchitecturalSymbol;
}

/** What the model states about a door or window, beyond its mesh. */
export interface PlanOpeningInfo {
  /** `IfcDoor.OperationType`, else its type's, as authored (`.SINGLE_SWING_LEFT.` or bare). */
  operationType?: string;
  /** `IfcWindow.PartitioningType`, else its type's, as authored. */
  partitioningType?: string;
  /**
   * `IfcWindowPanelProperties.OperationType` of each window panel, as authored, in the order of the partitioning's
   * panels (left to right, bottom to top; see `PlanOpeningInfo.partitioningType`). Elevations draw opening lines
   * from it; a window stating none gets none.
   */
  panelOperations?: readonly (string | undefined)[];
  /** `OverallWidth` in metres. Falls back to the mesh extent along the element's local X. */
  width?: number;
  /** Host wall thickness in metres, for the window frame. Falls back to the window's own depth. */
  wallThickness?: number;
}

export interface PlanSymbolOptions {
  /** Replace door and window linework with plan symbols. Default false. */
  openingSymbols?: boolean;
  /**
   * Draw a walking-line UP arrow on each drawn `IfcStairFlight` or `IfcStair` that rises along one straight run
   * below the cut; an `IfcStair` covering a drawn flight adds none of its own (#12694). Default false.
   */
  stairArrows?: boolean;
  /** Operation type, width and host thickness per door/window, keyed by `makeEntityKey(modelIndex, expressId)`. */
  openings?: ReadonlyMap<EntityKey, PlanOpeningInfo>;
}

/**
 * Door operations `DoorSymbolGenerator` draws; a door stating another operation
 * keeps its body. SWING_FIXED_LEFT/RIGHT are left out: the generator has no
 * fixed-panel symbol and would swing a leaf across the whole width.
 */
const SYMBOLIZED_DOOR_OPERATIONS: ReadonlySet<DoorOperationType> = new Set<DoorOperationType>([
  'SINGLE_SWING_LEFT', 'SINGLE_SWING_RIGHT', 'DOUBLE_SWING_LEFT', 'DOUBLE_SWING_RIGHT',
  'DOUBLE_DOOR_SINGLE_SWING', 'DOUBLE_DOOR_DOUBLE_SWING',
  'SLIDING_TO_LEFT', 'SLIDING_TO_RIGHT', 'DOUBLE_DOOR_SLIDING',
  'FOLDING_TO_LEFT', 'FOLDING_TO_RIGHT', 'REVOLVING',
]);

const DOOR_TYPES = new Set(['ifcdoor', 'ifcdoorstandardcase']);
const WINDOW_TYPES = new Set(['ifcwindow', 'ifcwindowstandardcase']);

/** Whether a mesh of this IFC type is drawn as a door or window symbol in a plan. */
function isOpeningFillingType(ifcType: string | undefined): boolean {
  const type = (ifcType ?? '').toLowerCase();
  return DOOR_TYPES.has(type) || WINDOW_TYPES.has(type);
}

interface PlanAxes {
  along: Point2D;
  across: Point2D;
}

interface Footprint extends PlanAxes {
  center: Point2D;
  width: number;
  depth: number;
  minY: number;
  maxY: number;
  hasCutPiece: boolean;
}

/** Below this sine between the projected placement axes the element is not drawn as a symbol. */
const MIN_AXES_SINE = 1e-3;

/** Plan symbols at a cardinal cut, using the door height or the window pieces. */
export function buildOpeningSymbols(
  meshes: readonly MeshData[],
  plane: SectionPlaneConfig,
  openings?: ReadonlyMap<EntityKey, PlanOpeningInfo>,
): PlanSymbol[] {
  if (plane.axis !== 'y' || plane.customPlane || !Number.isFinite(plane.position)) return [];
  const groups = groupByEntity(meshes, (mesh) => isOpeningFillingType(mesh.ifcType));

  const doorGenerator = new DoorSymbolGenerator();
  const windowGenerator = new WindowSymbolGenerator();
  const cutter = new SectionCutter(plane);
  const symbols: PlanSymbol[] = [];
  for (const [key, group] of groups) {
    const first = group[0];
    const footprint = measureFootprint(group, plane);
    if (!footprint || footprint.minY >= plane.position || footprint.maxY <= plane.position) continue;

    const info = openings?.get(key);
    const isDoor = DOOR_TYPES.has((first.ifcType ?? '').toLowerCase());
    // The doorway uses its full span. A window needs a real section segment,
    // even when disconnected components share one mesh and one bounding box.
    if (!isDoor && (!footprint.hasCutPiece || !group.some(mesh => cutter.cutSingleMesh(mesh).segments.length > 0))) continue;
    // A door stating no operation (NOTDEFINED, `$`, absent) has "a lining, but no panels" (IFC4.3),
    // so there is no hinge or swing to draw and it keeps its body (#12633).
    const operation = isDoor ? parseDoorOperation(info?.operationType) : undefined;
    if (isDoor && !(operation && SYMBOLIZED_DOOR_OPERATIONS.has(operation))) continue;
    const width = positiveOr(info?.width, footprint.width);
    const opening: OpeningInfo = {
      type: isDoor ? 'door' : 'window',
      openingId: first.expressId,
      hostElementId: 0,
      fillingElementId: first.expressId,
      fillingType: first.ifcType,
      width,
      height: footprint.maxY - footprint.minY,
      bounds3D: { min: vec3(0, footprint.minY, 0), max: vec3(0, footprint.maxY, 0) },
      modelIndex: first.modelIndex ?? 0,
    };
    const base = { entityId: first.expressId, ifcType: first.ifcType ?? (isDoor ? 'IfcDoor' : 'IfcWindow'), modelIndex: opening.modelIndex };
    if (operation) {
      opening.doorOperation = operation;
      const at = { min: footprint.center, max: footprint.center };
      const result = doorGenerator.generateFromOpening(opening, at, footprint.along, { x: footprint.along, y: footprint.across });
      symbols.push({ kind: 'door', ...base, lines: result.lines, symbol: { ...result.symbol, entityId: base.entityId } });
    } else {
      const partitioning = parseWindowPartitioning(info?.partitioningType) ?? 'SINGLE_PANEL';
      const thickness = positiveOr(info?.wallThickness, Math.max(footprint.depth, 1e-3));
      const result = windowGenerator.generateSymbol(footprint.center, width, thickness, footprint.along, footprint.across, partitioning);
      symbols.push({ kind: 'window', ...base, lines: result.lines, symbol: { ...result.symbol, entityId: base.entityId } });
    }
  }
  return symbols;
}

/**
 * Replace each symbolized opening's linework and include its symbol in the
 * drawing bounds. A doorway uses the extent of the whole element, including
 * a gap between its pieces. A window requires a section segment. Stair arrows
 * are drawn over their flight, after generation, over the part the plan draws.
 */
export async function generateWithPlanSymbols(
  meshes: MeshData[],
  config: SectionConfig,
  options: PlanSymbolOptions | undefined,
  generate: (meshes: MeshData[]) => Promise<Drawing2D>,
): Promise<Drawing2D> {
  const planned = config.plane.axis === 'y' && !config.plane.customPlane;
  const wantOpenings = planned && options?.openingSymbols === true;
  const wantArrows = isStairArrowPlane(config.plane) && options?.stairArrows === true;
  const wantElevation = !planned && options?.openingSymbols === true;
  if (!wantOpenings && !wantArrows && !wantElevation) return generate(meshes);
  const openingSymbols = wantOpenings ? buildOpeningSymbols(meshes, config.plane, options?.openings) : [];
  // Door and window symbols replace their element's body; a stair arrow is drawn over it.
  const symbolized = new Set(openingSymbols.map((s) => makeEntityKey(s.modelIndex, s.entityId)));
  const drawing = await generate(symbolized.size === 0 ? meshes : meshes.filter((m) => !symbolized.has(makeEntityKey(m.modelIndex ?? 0, m.expressId))));
  const arrows = wantArrows ? buildStairArrowSymbols(meshes, config.plane, drawnBoxes(drawing)) : [];
  const elevationLines = wantElevation ? buildElevationOpeningLines(meshes, config, drawing, options?.openings) : [];
  if (!planned && elevationLines.length === 0) return drawing; // a vertical view with none keeps its drawing as generated
  const planSymbols = [...openingSymbols, ...arrows, ...elevationLines];
  let bounds = drawing.bounds;
  for (const symbol of planSymbols) for (const line of symbol.lines) bounds = boundsExtendLine(bounds, line);
  return { ...drawing, planSymbols, bounds };
}

/**
 * The plan box of each element's visible linework and cut polygons. A stair arrow spans only
 * this part of its flight: not under a slab, past the projection depth, or below the cut
 * without projection.
 */
function drawnBoxes(drawing: Drawing2D): DrawnBox {
  const boxes = new Map<number, Map<number, Bounds2D>>(); // modelIndex -> entity id -> box
  const add = (modelIndex: number, entityId: number, p: Point2D) => {
    let byId = boxes.get(modelIndex);
    if (!byId) boxes.set(modelIndex, byId = new Map());
    const b = byId.get(entityId);
    if (!b) { byId.set(entityId, { min: { x: p.x, y: p.y }, max: { x: p.x, y: p.y } }); return; }
    b.min.x = Math.min(b.min.x, p.x); b.min.y = Math.min(b.min.y, p.y);
    b.max.x = Math.max(b.max.x, p.x); b.max.y = Math.max(b.max.y, p.y);
  };
  for (const { line, visibility, modelIndex, entityId } of drawing.lines) {
    if (visibility === 'hidden') continue;
    add(modelIndex, entityId, line.start);
    add(modelIndex, entityId, line.end);
  }
  for (const { polygon, modelIndex, entityId } of drawing.cutPolygons) for (const p of polygon.outer) add(modelIndex, entityId, p);
  return (modelIndex, entityId) => boxes.get(modelIndex)?.get(entityId);
}

/** The placement's axes in the plan, or `null` when they are singular there. */
function placementAxes(m: readonly number[], plane: SectionPlaneConfig): PlanAxes | null {
  const along = unit(projectTo2D(vec3(m[0], m[4], m[8]), plane.axis, plane.flipped));
  const across = unit(projectTo2D(vec3(-m[2], -m[6], -m[10]), plane.axis, plane.flipped));
  return along && across && Math.abs(point2DCross(along, across)) > MIN_AXES_SINE ? { along, across } : null;
}

function measureFootprint(group: readonly MeshData[], plane: SectionPlaneConfig): Footprint | null {
  const m = group[0].localToWorld;
  const placed = m?.length === 16 ? placementAxes(m, plane) : undefined;
  if (placed === null) return null;
  // With a placement, width and depth are measured along its own 3D axes, so a
  // tilted element's height does not leak into them through the projection.
  const local = placed && m ? [localExtent(m[0], m[4], m[8]), localExtent(m[2], m[6], m[10])] : null;
  const points: Point2D[] = [];
  let minY = Infinity;
  let maxY = -Infinity;
  let hasCutPiece = false;
  for (const mesh of group) {
    let pieceMinY = Infinity, pieceMaxY = -Infinity;
    const o = mesh.origin ?? [0, 0, 0];
    const p = mesh.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const world = vec3(p[i] + o[0], p[i + 1] + o[1], p[i + 2] + o[2]);
      if (world.y < pieceMinY) pieceMinY = world.y;
      if (world.y > pieceMaxY) pieceMaxY = world.y;
      if (local) for (const extent of local) extent.add(world);
      points.push(projectTo2D(world, plane.axis, plane.flipped));
    }
    minY = Math.min(minY, pieceMinY);
    maxY = Math.max(maxY, pieceMaxY);
    hasCutPiece ||= pieceMinY < plane.position && pieceMaxY > plane.position;
  }
  if (points.length === 0) return null;
  const axes = placed ?? principalAxes(points, plane.flipped);
  let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
  for (const q of points) {
    const s = q.x * axes.along.x + q.y * axes.along.y;
    const t = q.x * axes.across.x + q.y * axes.across.y;
    if (s < s0) s0 = s;
    if (s > s1) s1 = s;
    if (t < t0) t0 = t;
    if (t > t1) t1 = t;
  }
  const sm = (s0 + s1) / 2;
  const tm = (t0 + t1) / 2;
  const det = point2DCross(axes.along, axes.across);
  return {
    center: { x: (sm * axes.across.y - tm * axes.along.y) / det, y: (tm * axes.along.x - sm * axes.across.x) / det },
    along: axes.along,
    across: axes.across,
    width: local ? local[0].size() : s1 - s0,
    depth: local ? local[1].size() : t1 - t0,
    minY,
    maxY,
    hasCutPiece,
  };
}

/** `value` when it is a finite positive length, else `fallback`. */
function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Running extent of points along the unit direction of `(x, y, z)`. */
function localExtent(x: number, y: number, z: number) {
  const len = Math.hypot(x, y, z) || 1;
  let lo = Infinity;
  let hi = -Infinity;
  return {
    add(p: Vec3): void {
      const d = (p.x * x + p.y * y + p.z * z) / len;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    },
    size: (): number => hi - lo,
  };
}

/** Axis-aligned fallback without a placement: the longer plan extent runs along the wall, mirrored with a flipped view. */
function principalAxes(points: readonly Point2D[], flipped: boolean): PlanAxes {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of points) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  const axes = x1 - x0 >= y1 - y0
    ? { along: { x: 1, y: 0 }, across: { x: 0, y: 1 } }
    : { along: { x: 0, y: 1 }, across: { x: -1, y: 0 } };
  const mirror = (p: Point2D): Point2D => ({ x: flipped ? -p.x : p.x, y: p.y });
  return { along: mirror(axes.along), across: mirror(axes.across) };
}
