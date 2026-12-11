/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextAttribution } from '../attribution.js';
import type { ContextSourceFrame, ContextUsePolicy } from '../snapshot-types.js';
import type { SiteContextLayerKind } from '../types.js';

/** WGS84 degrees, west/south/east/north. Split antimeridian AOIs explicitly. */
export type ContextBounds = [number, number, number, number];
export interface ContextDatasetDescriptor {
  providerId: string;
  datasetId: string;
  adapterId: string;
  adapterRevision: string;
  sourceRevision: string;
  /** Null explicitly denotes a mutable service; never an immutable version pin. */
  release: string | null;
  layers: SiteContextLayerKind[];
  coverage: { bounds: ContextBounds[]; confidence: 'verified' | 'hint' | 'unknown' | 'no-data' };
  status: 'supported' | 'experimental' | 'degraded' | 'retired';
  /** Operational health is independent of coverage. */
  health: 'available' | 'unknown' | 'unavailable';
  requiredCapabilities: string[];
  frame: ContextSourceFrame;
  attribution: SiteContextAttribution[];
  policyId: string;
  rights: ContextUsePolicy;
  endpoint: { urls: string[]; hosts: string[]; credentialScope: string | null };
  quality: { geometry: string; placement: 'verified' | 'declared' | 'unknown'; acquiredOn: string | null };
  priority: number;
  expectedWork: number;
}
export interface ContextCatalog {
  schemaVersion: 1;
  revision: string;
  datasets: ContextDatasetDescriptor[];
}
