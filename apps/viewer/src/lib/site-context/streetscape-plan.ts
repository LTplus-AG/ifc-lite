/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextLayer } from '@ifc-lite/site-context';

export type StreetscapeBounds = [number, number, number, number];
export type PlanPoint = [number, number];
export type PlanKind = 'building' | 'road' | 'water' | 'bridge' | 'tree' | 'vegetation';

export type PlanGeometry =
  | { type: 'Point'; coordinates: PlanPoint }
  | { type: 'LineString'; coordinates: PlanPoint[] }
  | { type: 'MultiLineString'; coordinates: PlanPoint[][] }
  | { type: 'Polygon'; coordinates: PlanPoint[][] }
  | { type: 'MultiPolygon'; coordinates: PlanPoint[][][] };

export interface StreetscapeFeature {
  id: string;
  geometry: PlanGeometry;
  grade?: 'at-grade' | 'elevated' | 'subsurface' | 'unknown';
}

export interface StreetscapeLayer {
  /** Extent in the source request coordinates, when smaller than the project area. */
  limit?: StreetscapeLimit;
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
}

export interface OwnedStreetscapePlan extends StreetscapePlan {
  modelId: string;
  declaration: string;
  radius: number;
  drapeRoads?: boolean;
  /** BAG fills gaps in this specific set of drawable buildings. */
  buildingModelId?: string;
}

interface StreetscapeLimit {
  radius: number;
  bounds: StreetscapeBounds;
  provider: StreetscapeQueryProvider | 'osm';
}

type StreetscapeQueryProvider = 'bag' | 'helsinki' | 'bgt' | 'france' | 'berlin' | 'vienna' | 'england';
export type StreetscapeQuery = { limitedRadius?: number } & ({ provider: 'bag'; bounds: StreetscapeBounds; coveredParentIds: string[] }
  | { provider: Exclude<StreetscapeQueryProvider, 'bag'>; bounds: StreetscapeBounds });

export interface StreetscapeWorkerRequest {
  bounds: StreetscapeBounds;
  sources: StreetscapeQuery[];
  fallbackBounds: StreetscapeBounds;
  fallbackLimitedRadius?: number;
}

export type StreetscapeWorkerReply = { ok: true; plan: StreetscapePlan } | { ok: false; error: string };

export function withQueryLimit(
  layer: StreetscapeLayer, provider: StreetscapeLimit['provider'], bounds: StreetscapeBounds, radius?: number,
): StreetscapeLayer {
  if (radius === undefined) return layer;
  return {
    ...layer, limit: { radius, bounds, provider },
    status: layer.status === 'received' ? 'partial' : layer.status,
  };
}

/** A plan control and its drape share one source. Prefer usable data, then coverage,
 * then provider order (local municipal data before broader catalogue hints). */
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
      selected.set(row.kind, { ...row, reasons: [...new Set([...previous.reasons, ...row.reasons])] });
    }
  }
  return [...selected.values()];
}
