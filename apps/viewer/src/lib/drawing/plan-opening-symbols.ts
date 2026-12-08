/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Door swings and window frames on the viewer's plan cut (#12672). The headless
 * `generateFloorPlan` draws them behind `openingSymbols`; the viewer cuts through
 * `Drawing2DGenerator.generateFromSource`, which never did, so the on-screen plan
 * and its SVG/DXF export showed doors as cut bodies.
 *
 * One bounded-memory pass: the cut's own geometry pass hands door and window
 * meshes to this module on the way through, accumulating only compact per-entity
 * witness extrema (and one cut triangle for windows) before releasing each mesh.
 * Once the drawing is done, each crossed opening is symbolized with the operation
 * the model states (occurrence, else type through the mutation overlay). Instanced
 * openings without `MeshData.localToWorld` resolve their authored `IfcLocalPlacement`
 * from the IFC store in Y-up convention so they swing to their own side.
 */

import {
  buildOpeningSymbols,
  boundsExtendLine,
  makeEntityKey,
  projectTo2D,
  SectionCutter,
  type Drawing2D,
  type DrawingMeshSource,
  type EntityKey,
  type PlanOpeningInfo,
  type SectionConfig,
  type SectionPlaneConfig,
} from '@ifc-lite/drawing-2d';
import { RelationshipType } from '@ifc-lite/data';
import type { MeshData } from '@ifc-lite/geometry';
import { effectiveMetadataRecord, type EffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { composeWorldPlacement, type PlacementComposeCache } from '@/lib/compare/worldPlacement';
import { effectiveMutationRelationships } from '@/sdk/adapters/query-overlay-relations';
import { drawingEntityOf } from './drawing-geometry-context';

const OPENING_TYPES = /^ifc(door|window)(standardcase)?$/i;
const DOOR_TYPES = /^ifcdoor(standardcase)?$/i;
const MIN_AXES_SINE = 1e-3;

type MetadataView = Parameters<typeof effectiveMetadataRecord>[2];
type Vec3Tuple = [number, number, number];

interface PlanAxesInfo {
  ux: number; uy: number; uz: number;
  vx: number; vy: number; vz: number;
  ax: number; ay: number;
  bx: number; by: number;
}

interface Extremum {
  value: number;
  point: Vec3Tuple | null;
}

interface OpeningSummary {
  expressId: number;
  ifcType: string;
  modelIndex: number;
  localToWorld?: number[];
  singular: boolean;
  axes: PlanAxesInfo | null;
  origin: Vec3Tuple | null;
  minY: Extremum;
  maxY: Extremum;
  /** Extrema along (u, v, along, across) when `axes` is set, else world (x, z). */
  extrema: Extremum[];
  cutTri: [Vec3Tuple, Vec3Tuple, Vec3Tuple] | null;
}

const hi = (): Extremum => ({ value: -Infinity, point: null });
const lo = (): Extremum => ({ value: Infinity, point: null });

function updateMin(slot: Extremum, metric: number, x: number, y: number, z: number): void {
  if (metric < slot.value) { slot.value = metric; slot.point = [x, y, z]; }
}

function updateMax(slot: Extremum, metric: number, x: number, y: number, z: number): void {
  if (metric > slot.value) { slot.value = metric; slot.point = [x, y, z]; }
}

/** Conjugate row-major IFC Z-up placement `M` into WebGL Y-up (`S · M · S^T`, S: `(x,y,z)->(x,z,-y)`). */
function conjugateZupToYup(m: readonly number[], unitScale: number): number[] {
  return [
    m[0], m[2], -m[1], m[3] * unitScale,
    m[8], m[10], -m[9], m[11] * unitScale,
    -m[4], -m[6], m[5], -m[7] * unitScale,
    0, 0, 0, 1,
  ];
}

export function planPlacementAxes(m: readonly number[], plane: SectionPlaneConfig): PlanAxesInfo | null {
  const ux = m[0], uy = m[4], uz = m[8];
  const vx = m[2], vy = m[6], vz = m[10];
  if (
    !Number.isFinite(ux) || !Number.isFinite(uy) || !Number.isFinite(uz) ||
    !Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)
  ) return null;
  const a2 = projectTo2D({ x: ux, y: uy, z: uz }, plane.axis, plane.flipped);
  const b2 = projectTo2D({ x: -vx, y: -vy, z: -vz }, plane.axis, plane.flipped);
  const alen = Math.hypot(a2.x, a2.y);
  const blen = Math.hypot(b2.x, b2.y);
  if (!Number.isFinite(alen) || !(alen > 1e-9) || !Number.isFinite(blen) || !(blen > 1e-9)) return null;
  const ax = a2.x / alen, ay = a2.y / alen;
  const bx = b2.x / blen, by = b2.y / blen;
  const sine = Math.abs(ax * by - ay * bx);
  if (!Number.isFinite(sine) || !(sine > MIN_AXES_SINE)) return null;
  return { ux, uy, uz, vx, vy, vz, ax, ay, bx, by };
}

function resolvePlacementLocalToWorld(
  store: IfcDataStore,
  expressId: number,
  caches: Map<IfcDataStore, PlacementComposeCache>,
): number[] | undefined {
  let cache = caches.get(store);
  if (!cache) { cache = new Map(); caches.set(store, cache); }
  const placed = composeWorldPlacement(store, expressId, cache);
  return placed ? conjugateZupToYup(placed, store.lengthUnitScale ?? 1) : undefined;
}

/** Find one mesh triangle that produces a section segment at `cutY` in the compact rebased frame (`compactOrigin`). */
function findCrossingTriangle(
  mesh: MeshData,
  cutY: number,
  cutter: SectionCutter,
  compactOrigin: Vec3Tuple,
): [Vec3Tuple, Vec3Tuple, Vec3Tuple] | null {
  const p = mesh.positions;
  const idx = mesh.indices;
  const o = mesh.origin ?? [0, 0, 0];
  const [cox, coy, coz] = compactOrigin;
  const triPos = new Float32Array(9);
  const triIdx = new Uint32Array([0, 1, 2]);
  const triNormals = new Float32Array(9);
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    if (a + 2 >= p.length || b + 2 >= p.length || c + 2 >= p.length) continue;
    const ay = p[a + 1] + o[1], by = p[b + 1] + o[1], cy = p[c + 1] + o[1];
    const minY = Math.min(ay, by, cy), maxY = Math.max(ay, by, cy);
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) continue;
    if (minY > cutY || maxY < cutY || minY === maxY) continue;
    const tri: [Vec3Tuple, Vec3Tuple, Vec3Tuple] = [
      [p[a] + o[0], ay, p[a + 2] + o[2]],
      [p[b] + o[0], by, p[b + 2] + o[2]],
      [p[c] + o[0], cy, p[c + 2] + o[2]],
    ];
    if (!tri.every((vertex) => vertex.every(Number.isFinite))) continue;
    triPos[0] = tri[0][0] - cox; triPos[1] = tri[0][1] - coy; triPos[2] = tri[0][2] - coz;
    triPos[3] = tri[1][0] - cox; triPos[4] = tri[1][1] - coy; triPos[5] = tri[1][2] - coz;
    triPos[6] = tri[2][0] - cox; triPos[7] = tri[2][1] - coy; triPos[8] = tri[2][2] - coz;
    if (cutter.cutSingleMesh({ ...mesh, positions: triPos, normals: triNormals, indices: triIdx, origin: compactOrigin }).segments.length > 0) {
      return tri;
    }
  }
  return null;
}

function addMeshToSummary(summary: OpeningSummary, mesh: MeshData, plane: SectionPlaneConfig, cutter: SectionCutter): void {
  if (summary.singular) return;
  const p = mesh.positions;
  const o = mesh.origin ?? [0, 0, 0];
  let pieceMinY = Infinity, pieceMaxY = -Infinity;
  const axes = summary.axes;
  const ex = summary.extrema;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const wx = p[i] + o[0], wy = p[i + 1] + o[1], wz = p[i + 2] + o[2];
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) continue;
    if (!summary.origin) summary.origin = [wx, wy, wz];
    if (wy < pieceMinY) pieceMinY = wy;
    if (wy > pieceMaxY) pieceMaxY = wy;
    updateMin(summary.minY, wy, wx, wy, wz);
    updateMax(summary.maxY, wy, wx, wy, wz);
    if (axes) {
      const u = wx * axes.ux + wy * axes.uy + wz * axes.uz;
      const v = wx * axes.vx + wy * axes.vy + wz * axes.vz;
      const q = projectTo2D({ x: wx, y: wy, z: wz }, plane.axis, plane.flipped);
      const s = q.x * axes.ax + q.y * axes.ay;
      const t = q.x * axes.bx + q.y * axes.by;
      updateMin(ex[0], u, wx, wy, wz); updateMax(ex[1], u, wx, wy, wz);
      updateMin(ex[2], v, wx, wy, wz); updateMax(ex[3], v, wx, wy, wz);
      updateMin(ex[4], s, wx, wy, wz); updateMax(ex[5], s, wx, wy, wz);
      updateMin(ex[6], t, wx, wy, wz); updateMax(ex[7], t, wx, wy, wz);
    } else {
      updateMin(ex[0], wx, wx, wy, wz); updateMax(ex[1], wx, wx, wy, wz);
      updateMin(ex[2], wz, wx, wy, wz); updateMax(ex[3], wz, wx, wy, wz);
    }
  }
  if (!DOOR_TYPES.test(summary.ifcType) && !summary.cutTri && summary.origin && pieceMinY < plane.position && pieceMaxY > plane.position) {
    summary.cutTri = findCrossingTriangle(mesh, plane.position, cutter, summary.origin);
  }
}

function summaryToMesh(summary: OpeningSummary): MeshData | null {
  if (!summary.origin) return null;
  const [ox, oy, oz] = summary.origin;
  const pts: Vec3Tuple[] = [];
  if (summary.minY.point) pts.push(summary.minY.point);
  if (summary.maxY.point) pts.push(summary.maxY.point);
  for (const slot of summary.extrema) if (slot.point) pts.push(slot.point);
  const triStart = pts.length;
  if (summary.cutTri) pts.push(...summary.cutTri);
  if (pts.length === 0) return null;
  const positions = new Float32Array(pts.length * 3);
  for (let i = 0; i < pts.length; i++) {
    positions[i * 3] = pts[i][0] - ox;
    positions[i * 3 + 1] = pts[i][1] - oy;
    positions[i * 3 + 2] = pts[i][2] - oz;
  }
  const indices = summary.cutTri ? new Uint32Array([triStart, triStart + 1, triStart + 2]) : new Uint32Array(0);
  return {
    expressId: summary.expressId,
    ifcType: summary.ifcType,
    modelIndex: summary.modelIndex,
    positions,
    normals: new Float32Array(positions.length),
    indices,
    color: [0.5, 0.5, 0.5, 1],
    origin: [ox, oy, oz],
    ...(summary.localToWorld ? { localToWorld: summary.localToWorld } : {}),
  };
}

/** Resolve the current `IfcRelDefinesByType` target through the mutation overlay. */
function resolveCurrentTypeId(
  store: IfcDataStore,
  view: MetadataView,
  overlay: EffectiveRelationshipOverlay | null,
  id: number,
): number | undefined {
  if (view?.isDeleted(id)) return undefined;
  if (overlay && view) {
    for (const rel of overlay.relationships) {
      if (rel.relationshipType !== 'IfcRelDefinesByType' || !rel.related.includes(id)) continue;
      const typeId = rel.relating.find((t) => !view.isDeleted(t));
      if (typeId !== undefined) return typeId;
    }
    const edges = store.relationships?.inverse?.getEdges(id, RelationshipType.DefinesByType) ?? [];
    for (const edge of edges) {
      if (!overlay.supersededSourceIds.has(edge.relationshipId) && !view.isDeleted(edge.relationshipId) && !view.isDeleted(edge.target)) {
        return edge.target;
      }
    }
    return undefined;
  }
  return store.relationships?.getRelated(id, RelationshipType.DefinesByType, 'inverse')[0];
}

/** `OperationType` / `PartitioningType` of the occurrence, else of its current type (IfcRelDefinesByType). */
function openingInfo(store: IfcDataStore, view: MetadataView, overlay: EffectiveRelationshipOverlay | null, id: number): PlanOpeningInfo {
  const typeId = resolveCurrentTypeId(store, view, overlay, id);
  const records = [effectiveMetadataRecord(store, id, view), typeId === undefined ? undefined : effectiveMetadataRecord(store, typeId, view)];
  // null/undefined/`$` and NOTDEFINED are not statements.
  const stated = (name: string) => records.map((r) => r?.attributes[r.names.indexOf(name)])
    .find((v): v is string => typeof v === 'string' && v.trim() !== '' && v.replace(/\./g, '').toUpperCase() !== 'NOTDEFINED');
  return { operationType: stated('OperationType'), partitioningType: stated('PartitioningType') };
}

/** The model's own plan symbols, by the local ids of the one store they were read from (compared by identity). */
export interface AuthoredSymbols {
  store: object | null;
  entities: ReadonlySet<number>;
}

/**
 * What the model states for each opening. One with an authored plan symbol
 * keeps that; `buildOpeningSymbols` decides the rest as it does headless (a
 * door stating no operation keeps its body, #12633; a window defaults to one panel).
 */
function openingInfos(summaries: ReadonlyMap<EntityKey, OpeningSummary>, authored: AuthoredSymbols): Map<EntityKey, PlanOpeningInfo> {
  const state = useViewerStore.getState();
  const infos = new Map<EntityKey, PlanOpeningInfo>();
  const overlays = new Map<string, EffectiveRelationshipOverlay | null>();
  for (const [key, summary] of summaries) {
    const ref = drawingEntityOf(state, summary.expressId);
    const legacy = ref?.modelId === 'legacy';
    const store = legacy ? state.ifcDataStore : ref && state.models.get(ref.modelId)?.ifcDataStore;
    // Authored ids are local to their store; a federated mesh id is global.
    if (!ref || !store || (store === authored.store && authored.entities.has(ref.expressId))) continue;
    const viewKey = legacy ? '__legacy__' : ref.modelId;
    const view = state.mutationViews.get(viewKey);
    let overlay = overlays.get(viewKey);
    if (overlay === undefined) {
      overlay = view ? effectiveMutationRelationships(store, view) : null;
      overlays.set(viewKey, overlay);
    }
    infos.set(key, openingInfo(store, view, overlay, ref.expressId));
  }
  return infos;
}

export interface PlanOpeningSymbols {
  /** The cut's source; its geometry pass also accumulates compact opening summaries. */
  tee: (source: DrawingMeshSource) => DrawingMeshSource;
  /**
   * The finished drawing with a symbol for each crossed opening that states its
   * operation and has no authored symbol. The bodies stay, for tags, snapping
   * and section caps; renderers draw the symbol instead (`withoutSymbolizedBodies`).
   */
  attach: (drawing: Drawing2D, authored: AuthoredSymbols) => Drawing2D;
  /** True when the cut pass saw at least one door or window opening. */
  hasOpenings: () => boolean;
  /** Fingerprint of effective opening metadata (`OperationType` / `PartitioningType`) for re-attaching on edits. */
  metadataKey: (authored: AuthoredSymbols) => string;
}

export function planOpeningSymbols(config: SectionConfig): PlanOpeningSymbols {
  const summaries = new Map<EntityKey, OpeningSummary>();
  if (config.plane.axis !== 'y' || config.plane.customPlane) {
    return { tee: (source) => source, attach: (drawing) => drawing, hasOpenings: () => false, metadataKey: () => '' };
  }
  const cutter = new SectionCutter(config.plane);
  return {
    tee: (source) => ({
      async *pass(kind) {
        if (kind === 'geometry') summaries.clear();
        const placementCaches = kind === 'geometry' ? new Map<IfcDataStore, PlacementComposeCache>() : null;
        for await (const batch of source.pass(kind)) {
          if (kind === 'geometry') {
            const state = useViewerStore.getState();
            for (const mesh of batch) {
              if (!OPENING_TYPES.test(mesh.ifcType ?? '')) continue;
              const modelIndex = mesh.modelIndex ?? 0;
              const key = makeEntityKey(modelIndex, mesh.expressId);
              let summary = summaries.get(key);
              if (!summary) {
                let localToWorld = mesh.localToWorld?.length === 16 ? mesh.localToWorld : undefined;
                if (!localToWorld && placementCaches) {
                  const ref = drawingEntityOf(state, mesh.expressId);
                  const store = ref?.modelId === 'legacy' ? state.ifcDataStore : ref && state.models.get(ref.modelId)?.ifcDataStore;
                  if (ref && store) localToWorld = resolvePlacementLocalToWorld(store, ref.expressId, placementCaches);
                }
                const axes = localToWorld ? planPlacementAxes(localToWorld, config.plane) : null;
                const singular = localToWorld !== undefined && axes === null;
                summary = {
                  expressId: mesh.expressId,
                  ifcType: mesh.ifcType ?? 'IfcDoor',
                  modelIndex,
                  localToWorld,
                  singular,
                  axes,
                  origin: null,
                  minY: lo(),
                  maxY: hi(),
                  extrema: axes ? [lo(), hi(), lo(), hi(), lo(), hi(), lo(), hi()] : [lo(), hi(), lo(), hi()],
                  cutTri: null,
                };
                summaries.set(key, summary);
              }
              addMeshToSummary(summary, mesh, config.plane, cutter);
            }
          }
          yield batch;
        }
      },
    }),
    attach: (drawing, authored) => {
      const infos = openingInfos(summaries, authored);
      const compactMeshes: MeshData[] = [];
      for (const [key, summary] of summaries) {
        if (!infos.has(key)) continue;
        const compact = summaryToMesh(summary);
        if (compact) compactMeshes.push(compact);
      }
      const symbols = buildOpeningSymbols(compactMeshes, config.plane, infos);
      if (symbols.length === 0) return drawing;
      let bounds = drawing.bounds;
      for (const symbol of symbols) for (const line of symbol.lines) bounds = boundsExtendLine(bounds, line);
      const existing = drawing.planSymbols;
      const planSymbols = existing?.length ? [...existing, ...symbols] : symbols;
      return { ...drawing, planSymbols, bounds };
    },
    hasOpenings: () => summaries.size > 0,
    metadataKey: (authored) => {
      const infos = openingInfos(summaries, authored);
      if (infos.size === 0) return '';
      const parts: string[] = [];
      for (const [key, info] of infos) parts.push(`${key}:${info.operationType ?? ''}:${info.partitioningType ?? ''}`);
      return parts.join('|');
    },
  };
}
