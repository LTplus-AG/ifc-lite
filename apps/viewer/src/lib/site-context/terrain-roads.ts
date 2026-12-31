/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The roads of a site plan as lines on the loaded terrain. Nothing is requested for them beyond the projection's own definition. */

import { yieldForPaint } from '@ifc-lite/data';
import { projectedToLocalViewer } from '@ifc-lite/geometry';
import proj4 from 'proj4';
import { canonicalRendererPlacement } from '@/hooks/ingest/federationCanonicalReference';
import type { ModelSpatialPlacement } from '@/hooks/ingest/federationAlign';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { resolveProjectionId } from '@/lib/geo/reproject';
import { roadOutline } from './road-outline';
import { groundRoadLayer, type PlanPoint, type StreetscapeBounds, type StreetscapeFeature, type StreetscapePlan } from './streetscape-plan';
import { drapeLines, type DrapedLines, type DrapeMesh, type DrapeOptions, type DrapePoint } from './terrain-line-drape';

/** Longest stretch of work before the page gets a turn. */
const SLICE_MS = 12;

export interface TerrainRoads extends DrapedLines {
  /** Bridges, and roads on bridges or in tunnels: their height is not the terrain's. */
  offGround: number;
  /** Roads whose source does not say whether they lie on the ground. */
  unstated: number;
}

/** The part of a line inside the plan, which is what the plan draws of it too. */
function insidePlan([ax, ay]: PlanPoint, [bx, by]: PlanPoint, [west, south, east, north]: StreetscapeBounds): [PlanPoint, PlanPoint] | null {
  const dx = bx - ax, dy = by - ay;
  let from = 0, to = 1;
  for (const [towards, room] of [[-dx, ax - west], [dx, east - ax], [-dy, ay - south], [dy, north - ay]]) {
    if (towards < 0) from = Math.max(from, room / towards);
    else if (towards > 0) to = Math.min(to, room / towards);
    else if (room < 0) return null;
  }
  return from < to ? [[ax + from * dx, ay + from * dy], [ax + to * dx, ay + to * dy]] : null;
}

/** The roads that lie on the ground, and how many do not or may not. */
function onGround(plan: StreetscapePlan): { roads: StreetscapeFeature[]; offGround: number; unstated: number } {
  const roads: StreetscapeFeature[] = [];
  let offGround = plan.layers.find(layer => layer.kind === 'bridge')?.features.length ?? 0, unstated = 0;
  for (const feature of groundRoadLayer(plan)?.features ?? []) {
    if (feature.onGround) roads.push(feature);
    else if (feature.onGround === undefined) unstated++;
    else offGround++;
  }
  return { roads, offGround, unstated };
}

/** Map the plan to the terrain's unrotated renderer frame in metres. Never use a source height. */
export async function terrainProjection(frame: ModelSpatialPlacement, signal: AbortSignal) {
  signal.throwIfAborted();
  const { spatialReference, coordinateInfo } = canonicalRendererPlacement(frame);
  const crs = spatialReference.horizontal?.id;
  const projection = crs ? await resolveProjectionId(crs) : null;
  if (!projection) throw new Error(`The coordinate system ${crs ?? ''} could not be resolved.`);
  const project = proj4('EPSG:4326', projection), offset = totalYupOffset(coordinateInfo);
  const toViewer = (point: PlanPoint): DrapePoint => {
    const [east, north] = project.forward([point[0], point[1]]);
    const local = projectedToLocalViewer(spatialReference, [east, north, 0], offset);
    if (!local) throw new Error(`The plan could not be placed in ${crs}.`);
    return [local[0], local[2]];
  };
  let sliceEnds = performance.now() + SLICE_MS;
  const pause = async () => {
    signal.throwIfAborted();
    if (performance.now() < sliceEnds) return;
    await yieldForPaint();
    signal.throwIfAborted();
    sliceEnds = performance.now() + SLICE_MS;
  };
  return { toViewer, pause };
}

export type TerrainProjection = Awaited<ReturnType<typeof terrainProjection>>;

/**
 * Lays the plan's roads on `terrain`, whose meshes are in the renderer's frame. `frame` says where that frame is on the map.
 * Heights come from the terrain alone, so its height system does not matter.
 */
export async function layRoadsOnTerrain(plan: StreetscapePlan, terrain: readonly DrapeMesh[], frame: ModelSpatialPlacement,
  signal: AbortSignal, options: Pick<DrapeOptions, 'maxPieces'> & { projection?: TerrainProjection } = {}): Promise<TerrainRoads> {
  const { roads, offGround, unstated } = onGround(plan);
  const { toViewer, pause } = options.projection ?? await terrainProjection(frame, signal);
  const placed: [DrapePoint, DrapePoint][] = [];
  for (const [i, line] of (await roadOutline(roads, plan.bounds, pause)).entries()) {
    if (i % 512 === 0) await pause();
    const part = insidePlan(...line, plan.bounds);
    if (part) placed.push([toViewer(part[0]), toViewer(part[1])]);
  }
  const [west, south, east, north] = plan.bounds;
  const centre = toViewer([(west + east) / 2, (south + north) / 2]);
  return { ...await drapeLines(terrain, placed, centre, { maxPieces: options.maxPieces, pause }), offGround, unstated };
}
