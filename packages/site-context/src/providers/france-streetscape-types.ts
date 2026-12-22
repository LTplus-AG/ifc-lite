/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextAttribution } from '../attribution.js';
import type { ContextBounds } from '../catalog/types.js';
import type { ContextSnapshotLayer, ContextSourceFrame, ContextUsePolicy } from '../snapshot-types.js';
import type { JsonValue } from '../types.js';

export type FranceStreetKind = 'road' | 'water' | 'tree';
export type FranceStreetPosition = [number, number] | [number, number, number];
type Ring = FranceStreetPosition[];

export type FranceStreetGeometry =
  | { type: 'Point'; coordinates: [number, number] }
  | { type: 'MultiLineString'; coordinates: Ring[] }
  | { type: 'MultiPolygon'; coordinates: Ring[][] };

export interface FranceStreetFeature {
  id: string;
  sourceId: string;
  sourceObjectId: string;
  kind: FranceStreetKind;
  geometry: FranceStreetGeometry;
  meshRole: 'road' | 'water' | 'canopy';
  verticalCrs: 'EPSG:5720' | null;
  /** Relative height as recorded in the source inventory, if usable. */
  heightMetres: number | null;
  heightMethod: 'inventory-mensuration' | null;
  /** No feature-level base elevation is declared by these sources. */
  baseElevationMetres: null;
  locationMethod: 'source-projected' | 'position-reprojected';
  castsShadow: false;
  properties: Record<string, JsonValue>;
}

export interface FranceStreetSource {
  id: string;
  datasetId: string;
  providerId: string;
  endpoint: string;
  publication: string;
  release: null;
  sourceFrame: ContextSourceFrame;
  attribution: SiteContextAttribution[];
  rights: ContextUsePolicy;
}

export interface FranceStreetLayer {
  kind: FranceStreetKind;
  source: FranceStreetSource;
  features: FranceStreetFeature[];
  coverage: ContextSnapshotLayer['coverage'];
  /** Layer fallback can replace an empty source. Partial municipal features retain precedence. */
  fallback: 'retain-primary' | 'missing-layer';
  transport: { requests: number; bytes: number };
  /** Reported rows before clipping buffered source points to the requested area. */
  received: number;
  matched: number | null;
  cacheHit: boolean;
  invalid: number;
  responseTimestamps: string[];
}

export interface FranceStreetscapeResult {
  frame: { crs: 'EPSG:2154'; verticalCrs: 'EPSG:5720' };
  layers: FranceStreetLayer[];
}

export interface FranceStreetscapeOptions {
  /** West/south/east/north in Lambert-93 metres. Each side is 4–2000 m. */
  bounds: ContextBounds;
  layers?: readonly FranceStreetKind[];
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
  cache?: 'session' | 'bypass';
}
