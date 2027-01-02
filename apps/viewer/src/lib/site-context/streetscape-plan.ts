/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextLayer, StreetscapeCreditProvider } from '@ifc-lite/site-context';

export type StreetscapeBounds = [number, number, number, number];
export type PlanPoint = [number, number];
export type PlanKind = 'building' | 'road' | 'water' | 'bridge' | 'tree' | 'vegetation' | 'rail';

export type PlanGeometry =
  | { type: 'Point'; coordinates: PlanPoint }
  | { type: 'LineString'; coordinates: PlanPoint[] }
  | { type: 'MultiLineString'; coordinates: PlanPoint[][] }
  | { type: 'Polygon'; coordinates: PlanPoint[][] }
  | { type: 'MultiPolygon'; coordinates: PlanPoint[][][] };

export interface StreetscapeFeature {
  id: string;
  geometry: PlanGeometry;
  /** What to draw of the border of an area that its source cut off. */
  outline?: PlanPoint[][];
  /** False on a bridge or in a tunnel. Absent where the source does not say. */
  onGround?: boolean;
}

export interface StreetscapeLayer {
  /** Set when the source covers less than the selected radius. */
  limitedRadius?: number;
  kind: PlanKind;
  features: StreetscapeFeature[];
  status: 'received' | 'partial' | 'unknown';
  reasons: string[];
  attribution: SiteContextLayer['attribution'];
}

export interface StreetscapePlan {
  /** Display coordinates are always EPSG:4326 east-north (longitude, latitude). */
  bounds: StreetscapeBounds;
  layers: StreetscapeLayer[];
  /** Roads for the terrain in 3D, where the source of the plan's own ones does not say which lie on the ground. */
  groundRoads?: StreetscapeLayer;
}

/** The layer the roads in 3D come from. */
export function groundRoadLayer(plan: StreetscapePlan): StreetscapeLayer | undefined {
  return plan.groundRoads ?? plan.layers.find(layer => layer.kind === 'road');
}

export interface StreetscapeOwner {
  modelId: string;
  declaration: string;
  /** Swiss terrain and plan must have been loaded around the same site and placement. */
  swissArea?: string;
}

export interface OwnedStreetscapePlan extends StreetscapePlan, StreetscapeOwner {
  radius: number;
}

/** A plan that could not be loaded, for the project it was asked for. */
export interface StreetscapeFailure extends StreetscapeOwner {
  message: string;
}

/** A box a provider is asked for. `limitedRadius` is set where it does not reach the selected radius. */
export interface StreetscapeArea {
  bounds: StreetscapeBounds;
  limitedRadius?: number;
}

export interface StreetscapeQuery extends StreetscapeArea {
  provider: Exclude<StreetscapeCreditProvider, 'osm'>;
}

/** Metre grid of the services that do not answer in WGS84. */
export const PLAN_SOURCE_EPSG: Partial<Record<StreetscapeQuery['provider'], number>> = { bag: 28992, bgt: 28992, helsinki: 3879, france: 2154 };

export interface StreetscapeWorkerRequest {
  bounds: StreetscapeBounds;
  sources: StreetscapeQuery[];
  /** Where OpenFreeMap is asked for what the services leave out. */
  fallback: StreetscapeArea;
}

export type StreetscapeWorkerReply = { ok: true; plan: StreetscapePlan } | { ok: false; error: string };

export function withQueryLimit(layer: StreetscapeLayer, limitedRadius?: number): StreetscapeLayer {
  if (limitedRadius === undefined) return layer;
  return { ...layer, limitedRadius, status: layer.status === 'received' ? 'partial' : layer.status };
}

/** One source per layer. Prefer usable data, then coverage, then provider order
 * (local municipal data before broader catalogue hints). */
export function selectStreetLayers(rows: StreetscapeLayer[]): StreetscapeLayer[] {
  const selected = new Map<PlanKind, StreetscapeLayer>();
  // With no features keep the local provider's result. An empty response
  // from a broader coverage hint cannot disprove a local outage.
  const score = (row: StreetscapeLayer) =>
    row.features.length ? ({ received: 3, partial: 2, unknown: 1 })[row.status] : 0;
  for (const row of rows) {
    const previous = selected.get(row.kind);
    if (!previous) selected.set(row.kind, row);
    else if (score(row) > score(previous)) {
      selected.set(row.kind, { ...row, reasons: [...new Set([...row.reasons, ...previous.reasons])] });
    }
  }
  return [...selected.values()];
}
