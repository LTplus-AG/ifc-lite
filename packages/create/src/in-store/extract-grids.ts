/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The design-grid axes visible on a storey, in the storey's own frame
 * (metres): what a snap source needs to let walls, columns and curtain walls
 * land on grid lines and grid intersections (#6232).
 *
 * An IfcGrid is contained in a storey, or (very often) in the building or site
 * above it, so grids contained in any spatial ancestor of the storey count, and
 * so do grids contained in a sibling storey of the same building: a grid shows
 * on every storey plan (#12775).
 * Both file grids and grids authored this session (`addGridToStore`) are read
 * through the same overlay-aware entity reader the wall extractor uses, so an
 * axis edited or deleted this session reads as it now is.
 *
 * Each axis curve is read as a straight segment: a two-point IfcPolyline (the
 * form `addGridToStore` and most exporters write), an IfcIndexedPolyCurve
 * without Segments (Revit's IFC4 export, #14108), or an IfcTrimmedCurve over an
 * IfcLine trimmed by points or by parameters (ArchiCAD). Other curves
 * (arcs of a radial grid) are skipped and counted, never guessed at.
 * `IfcGridAxis.SameSense` is honoured by `readGridAxisEnds`: `.F.` means the
 * axis runs against its curve, so the ends are returned swapped and `a` is the
 * authored start. The curve's own `IfcTrimmedCurve.SenseAgreement` is not read.
 */

import { AnchorEntityReader, type AnchorOverlayView } from './resolve-anchor.js';
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import type { Vec2 } from './auto-space-detect.js';
import { elementLengthUnitScale } from './element-length-unit.js';
import { safeLengthUnitScale } from './length-unit-scale.js';
import { num, pointOf } from './host-geometry-frame.js';
import {
  AXIS_EPS,
  applyFrame,
  frameInStoreyFrame,
  numericAttr,
  readEntity,
  storeyPlacementChain,
  type OverlayWallReader,
} from './placement-frame.js';
import {
  authoredScalar,
  buildRelatingChildrenIndex,
  createOverlayLookup,
  effectiveMemberType,
} from './spatial-children.js';

export interface GridAxisSegment {
  /** The IfcGrid this axis belongs to. */
  gridId: number;
  axisId: number;
  /** The IfcGridAxis.AxisTag ('1', 'A', ...). */
  AxisTag: string;
  family: 'U' | 'V' | 'W';
  /** Axis ends in storey-local metres. */
  a: Vec2;
  b: Vec2;
}

export interface StoreyGridAxes {
  axes: GridAxisSegment[];
  /** IfcGrid entities found. */
  gridIds: number[];
  /** Axes with unreadable placement frames or unsupported curves: not offered. */
  skippedAxes: number;
}

/** Most points one axis curve may have, the cap of the 3D reader
 *  (`MAX_GRID_AXIS_POINTS` in rust/geometry/src/grid_axis.rs). */
const MAX_AXIS_POINTS = 4096;

type Reader = (id: number) => { type?: string; attributes: readonly unknown[] } | null;

const refList = (value: unknown): number[] => (Array.isArray(value)
  ? value.map((v) => numericAttr(v as never)).filter((n): n is number => n !== null)
  : []);

/**
 * A trim value: a parameter (`IFCPARAMETERVALUE(2.5)` parses to
 * `['IFCPARAMETERVALUE', 2.5]`; an authored one is `{ typed }` or `{ real }`),
 * or a reference to a cartesian point. A bare number is a reference here: the
 * parser hands references over as numbers.
 */
function readTrim(read: Reader, value: unknown): { point: Vec2 } | { parameter: number } | null {
  const items = Array.isArray(value) ? value : [value];
  for (const item of items) {
    if (Array.isArray(item)) {
      const parameter = num(item[1]);
      if (parameter !== null) return { parameter };
    }
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      const scalar = authoredScalar(item as never);
      const parameter = num(scalar);
      if (parameter !== null) return { parameter };
    }
    const id = numericAttr(item as never);
    const point = id === null ? null : pointAt(read, id);
    if (point) return { point };
  }
  return null;
}

function pointAt(read: Reader, id: number, type = 'IFCCARTESIANPOINT'): Vec2 | null {
  const p = pointOf({ entity: (entityId) => {
    const entity = read(entityId);
    return entity?.type ? { type: entity.type, attributes: entity.attributes } : null;
  } }, id, type, 2);
  return p ? [p[0], p[1]] : null;
}

/**
 * One IfcCartesianPointList row in plan. Null unless it has exactly the list's
 * `dimension` and every coordinate, Z included, fits the f32 the renderer draws
 * with: the 3D reader drops such an axis, so snapping must not offer it.
 */
function coordinateRow(row: unknown, dimension: number): Vec2 | null {
  if (!Array.isArray(row) || row.length !== dimension) return null;
  const values = row.map((value) => num(authoredScalar(value as never)));
  const [x, y] = values;
  if (x === null || y === null || values.some((v) => v === null || !Number.isFinite(Math.fround(v)))) return null;
  return [x, y];
}

/** The ends of a run of `count` points that is one straight segment, or null.
 *  Points are read one at a time, and none past {@link MAX_AXIS_POINTS}. */
function straightEnds(count: number, pointAtIndex: (index: number) => Vec2 | null): [Vec2, Vec2] | null {
  if (count < 2 || count > MAX_AXIS_POINTS) return null;
  const a = pointAtIndex(0), b = pointAtIndex(count - 1);
  if (!a || !b) return null;
  if (count > 2) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    if (length <= AXIS_EPS) return null;
    for (let i = 1; i < count - 1; i++) {
      const point = pointAtIndex(i);
      if (!point) return null;
      const px = point[0] - a[0], py = point[1] - a[1];
      const projection = px * dx + py * dy;
      // A bent or backtracking curve extending beyond the endpoints is
      // not this segment: never offer an invented diagonal snap target.
      if (Math.abs(px * dy - py * dx) > AXIS_EPS * length
        || projection < -AXIS_EPS * length
        || projection > length * length + AXIS_EPS * length) return null;
    }
  }
  return [a, b];
}

/** The two ends of a straight axis curve in the grid's own frame (raw units), or null. */
export function readAxisEnds(read: Reader, curveId: number): [Vec2, Vec2] | null {
  const curve = read(curveId);
  const type = curve?.type?.toUpperCase();
  if (!curve) return null;
  if (type === 'IFCPOLYLINE') {
    const points = curve.attributes[0];
    if (!Array.isArray(points) || points.length > MAX_AXIS_POINTS) return null;
    const ids = refList(points);
    return straightEnds(ids.length, (index) => pointAt(read, ids[index]));
  }
  if (type === 'IFCINDEXEDPOLYCURVE') {
    // Segments may hold arcs or reorder the points: only the plain point order is read.
    if (curve.attributes[1] != null) return null;
    const listId = numericAttr(curve.attributes[0] as never);
    const list = listId === null ? null : read(listId);
    const listType = list?.type?.toUpperCase();
    const dimension = listType === 'IFCCARTESIANPOINTLIST2D' ? 2 : listType === 'IFCCARTESIANPOINTLIST3D' ? 3 : null;
    const rows = list?.attributes[0];
    if (dimension === null || !Array.isArray(rows)) return null;
    return straightEnds(rows.length, (index) => coordinateRow(rows[index], dimension));
  }
  if (type !== 'IFCTRIMMEDCURVE') return null;
  const basisId = numericAttr(curve.attributes[0] as never);
  const basis = basisId === null ? null : read(basisId);
  if (basis?.type?.toUpperCase() !== 'IFCLINE') return null;
  // Point trims still require a valid IfcLine basis; unreadable required
  // attributes cannot turn an invalid curve into a straight snap target.
  const originId = numericAttr(basis.attributes[0] as never);
  const vectorId = numericAttr(basis.attributes[1] as never);
  const origin = originId === null ? null : pointAt(read, originId);
  const vector = vectorId === null ? null : read(vectorId);
  if (vector?.type?.toUpperCase() !== 'IFCVECTOR') return null;
  const dirId = numericAttr(vector.attributes[0] as never);
  const d = dirId === null ? null : pointAt(read, dirId, 'IFCDIRECTION');
  if (!origin || !d) return null;
  const magnitude = num(authoredScalar(vector.attributes[1] as never));
  const len = Math.hypot(d[0], d[1]);
  if (magnitude === null || magnitude <= 0 || !Number.isFinite(len) || len === 0) return null;
  const trims = [readTrim(read, curve.attributes[1]), readTrim(read, curve.attributes[2])];
  // Parameters use Pnt + t * normalized Orientation * Magnitude. Normalize
  // before scaling so a tiny but nonzero direction remains readable.
  const at = (t: NonNullable<(typeof trims)[number]>): Vec2 => ('point' in t
    ? t.point
    : [origin[0] + t.parameter * (d[0] / len) * magnitude, origin[1] + t.parameter * (d[1] / len) * magnitude]);
  if (!trims[0] || !trims[1]) return null;
  const ends: [Vec2, Vec2] = [at(trims[0]), at(trims[1])];
  return ends.every((point) => point.every(Number.isFinite)) ? ends : null;
}

/** True only for an explicit `.F.`; absent or unreadable reads as the default (agreeing). */
function isOpposedSense(value: unknown): boolean {
  const scalar = authoredScalar(value as never);
  return scalar === false || scalar === 'F' || scalar === '.F.';
}

/**
 * The ends of an IfcGridAxis in authored order, in the grid's own frame (raw
 * units): `SameSense = .F.` means the axis direction opposes its curve, so the
 * curve's ends are swapped. The one place that decides the order, shared by the
 * extractor and by consumers that re-read raw ends to certify its output.
 */
export function readGridAxisEnds(
  read: Reader,
  axis: { attributes: readonly unknown[] },
): [Vec2, Vec2] | null {
  const curveId = numericAttr(axis.attributes[1] as never);
  const ends = curveId === null ? null : readAxisEnds(read, curveId);
  if (!ends) return null;
  return isOpposedSense(axis.attributes[2]) ? [ends[1], ends[0]] : ends;
}

type NamedAttributeOverlay = OverlayWallReader & {
  getAttributeMutationsForEntity?: (entityId: number) => Array<{ name: string; value: string }>;
};

function asAnchorOverlay(overlay: NamedAttributeOverlay | undefined): AnchorOverlayView | undefined {
  if (!overlay || overlay.readEntity) return undefined;
  const {
    isDeleted, getNewEntity, readNewEntity, getTypeMutations,
    getEntityTypeMutation, getAttributeMutationsForEntity, getPositionalMutationsForEntity,
  } = overlay;
  if (typeof isDeleted !== 'function'
    || typeof getNewEntity !== 'function'
    || typeof getEntityTypeMutation !== 'function'
    || typeof getAttributeMutationsForEntity !== 'function'
    || typeof getPositionalMutationsForEntity !== 'function') {
    return undefined;
  }
  return {
    isDeleted: id => isDeleted.call(overlay, id),
    getNewEntities: () => Array.from(overlay.getNewEntities()),
    getNewEntity: id => getNewEntity.call(overlay, id),
    ...(typeof readNewEntity === 'function' ? { readNewEntity: id => readNewEntity.call(overlay, id) } : {}),
    ...(typeof getTypeMutations === 'function' ? { getTypeMutations: () => getTypeMutations.call(overlay) } : {}),
    getEntityTypeMutation: id => getEntityTypeMutation.call(overlay, id),
    getAttributeMutationsForEntity: id => getAttributeMutationsForEntity.call(overlay, id),
    getPositionalMutationsForEntity: id => getPositionalMutationsForEntity.call(overlay, id),
  };
}

/**
 * The grid axes that apply to `storeyId`, in storey-local metres. Empty (never
 * throwing) for a store without source bytes. An unplaced grid uses identity
 * only when the readable storey also explicitly omits ObjectPlacement;
 * otherwise its axes are counted in skippedAxes.
 */
export function extractGridAxesForStorey(
  store: IfcDataStore,
  storeyId: number,
  overlay?: OverlayWallReader,
): StoreyGridAxes {
  const out: StoreyGridAxes = { axes: [], gridIds: [], skippedAxes: 0 };
  if (!store.source) return out;
  const extractor = new EntityExtractor(store.source);
  const lookup = createOverlayLookup(overlay);
  // #7304: native grid evidence and binding share effective named/positional records.
  const nativeView = asAnchorOverlay(overlay);
  const effective = new AnchorEntityReader(store, nativeView);
  // The public structural OverlayWallReader also accepts lightweight callers
  // without named-edit methods. Preserve that existing positional-only contract.
  const readRecord: Reader = overlay && !nativeView
    ? id => readEntity(store, extractor, overlay, id)
    : id => effective.entity(id);
  // Axes may share one curve or point list: parse each record once per call.
  const records = new Map<number, ReturnType<Reader>>();
  const read: Reader = (id) => {
    let record = records.get(id);
    if (record === undefined) records.set(id, record = readRecord(id));
    return record;
  };
  // A model rebuilt from a shared room has no source bytes, but its records are in the unit of the shared file (#14903).
  const fileScale = store.sharedFile ? store.lengthUnitScale ?? 1 : store.source.byteLength > 0
    ? safeLengthUnitScale(store.source, store.entityIndex, 'extractGridAxesForStorey') ?? 1
    : 1;
  // The storey and its grids are in the unit of their own project (#14634).
  const scale = elementLengthUnitScale(store, storeyId, fileScale);
  if (scale === null) return out;

  const aggregated = buildRelatingChildrenIndex(store, extractor, lookup, 'IFCRELAGGREGATES', 4, 5);
  const contained = buildRelatingChildrenIndex(store, extractor, lookup, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', 5, 4);
  const parentOf = new Map<number, number>();
  for (const [parent, children] of aggregated) for (const child of children) parentOf.set(child, parent);

  // The storey and every spatial ancestor (building, site, project), storey first.
  const hosts: number[] = [];
  for (let id: number | undefined = storeyId; id !== undefined && !hosts.includes(id); id = parentOf.get(id)) hosts.push(id);
  // Architect convention: a grid shows on every storey plan. A grid contained
  // in a sibling storey of the same building applies here too; its frame is
  // converted through the same storey chain as any other grid.
  for (const ancestor of hosts.slice(1)) {
    for (const child of aggregated.get(ancestor) ?? []) {
      if (!hosts.includes(child) && (effectiveMemberType(store, lookup, child) ?? '').toUpperCase() === 'IFCBUILDINGSTOREY') hosts.push(child);
    }
  }
  const gridIds = new Set<number>();
  for (const host of hosts) {
    for (const member of [...(contained.get(host) ?? []), ...(aggregated.get(host) ?? [])]) {
      if ((effectiveMemberType(store, lookup, member) ?? '').toUpperCase() === 'IFCGRID') gridIds.add(member);
    }
  }
  if (gridIds.size === 0) return out;

  const storeyChain = storeyPlacementChain(store, extractor, overlay, storeyId);
  const storey = read(storeyId);
  const storeyHasNoPlacement = storey?.type?.toUpperCase() === 'IFCBUILDINGSTOREY' && storey.attributes[5] === null;
  for (const gridId of gridIds) {
    const grid = read(gridId);
    if (!grid) continue;
    out.gridIds.push(gridId);
    const placementId = numericAttr(grid.attributes[5] as never);
    // An absent product placement is identity only in an explicitly unplaced
    // storey; neither unreadable records nor placed storeys establish that.
    const frame = placementId === null
      ? (grid.attributes[5] === null && storeyHasNoPlacement
        ? { origin: [0, 0] as Vec2, axisX: [1, 0] as Vec2 } : null)
      : frameInStoreyFrame(store, extractor, overlay, placementId, storeyChain);
    const families: Array<['U' | 'V' | 'W', unknown]> = [['U', grid.attributes[7]], ['V', grid.attributes[8]], ['W', grid.attributes[9]]];
    if (!frame) {
      out.skippedAxes += families.reduce((count, [, list]) => count + refList(list).length, 0);
      continue;
    }
    for (const [family, list] of families) {
      for (const axisId of refList(list)) {
        const axis = read(axisId);
        const ends = axis ? readGridAxisEnds(read, axis) : null;
        if (!axis || !ends) {
          out.skippedAxes += 1;
          continue;
        }
        const a = applyFrame(frame, ends[0]);
        const b = applyFrame(frame, ends[1]);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= AXIS_EPS) {
          out.skippedAxes += 1;
          continue;
        }
        const tag = authoredScalar(axis.attributes[0] as never);
        out.axes.push({
          gridId, axisId, family, AxisTag: typeof tag === 'string' ? tag : String(tag ?? ''),
          a: [a[0] * scale, a[1] * scale], b: [b[0] * scale, b[1] * scale],
        });
      }
    }
  }
  return out;
}
