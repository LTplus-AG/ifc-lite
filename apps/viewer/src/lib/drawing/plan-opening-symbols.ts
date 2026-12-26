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
  type EntityKey,
  type SectionConfig,
  type SectionPlaneConfig,
} from '@ifc-lite/drawing-2d';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { PlacementComposeCache } from '@/lib/compare/worldPlacement';
import { getLegacySourceMutationView } from '@/sdk/adapters/model-compat';
import { drawingEntityOf } from './drawing-geometry-context';
import { elevationOpeningSymbols } from './elevation-opening-symbols';
import { hi, lo, updateMax, updateMin, type Extremum, type Vec3Tuple } from './elevation-opening-summary';
import { openingInfoKey, openingInfos, resolvePlacementLocalToWorld, type PlanOpeningSymbols } from './opening-infos';

export type { AuthoredSymbols, PlanOpeningSymbols } from './opening-infos';

const OPENING_TYPES = /^ifc(door|window)(standardcase)?$/i;
const DOOR_TYPES = /^ifcdoor(standardcase)?$/i;
const MIN_AXES_SINE = 1e-3;

interface PlanAxesInfo {
  ux: number; uy: number; uz: number;
  vx: number; vy: number; vz: number;
  ax: number; ay: number;
  bx: number; by: number;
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


export function planOpeningSymbols(config: SectionConfig): PlanOpeningSymbols {
  if (config.plane.customPlane) {
    return { tee: (source) => source, attach: (drawing) => drawing, hasOpenings: () => false, metadataKey: () => '' };
  }
  if (config.plane.axis !== 'y') return elevationOpeningSymbols(config);
  const summaries = new Map<EntityKey, OpeningSummary>();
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
                  const legacy = ref?.modelId === 'legacy';
                  const store = legacy ? state.ifcDataStore : ref && state.models.get(ref.modelId)?.ifcDataStore;
                  const view = ref ? (legacy ? getLegacySourceMutationView(state) : state.mutationViews.get(ref.modelId)) : undefined;
                  if (ref && store) localToWorld = resolvePlacementLocalToWorld(store, ref.expressId, placementCaches, view, ref.modelId);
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
      for (const [key, info] of infos) parts.push(openingInfoKey(key, info));
      return parts.join('|');
    },
  };
}
