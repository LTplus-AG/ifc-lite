/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextAttribution } from './attribution.js';
import type { JsonValue, SiteContextFeature, SiteContextIssue, SiteContextLayerKind, SiteContextOriginHeight } from './types.js';

/** A declaration to preserve, not proof that the source grants this use. */
export type ContextUsePermission = 'allow' | 'deny' | 'unknown';
export type ContextUsePolicy = Record<'display' | 'analysis' | 'export' | 'offline' | 'cache', ContextUsePermission>;

export interface ContextSourceFrame {
  /** Canonical EPSG identifier, or null when the source did not declare one. */
  crs: string | null;
  verticalCrs: string | null;
  /** Null means the original units/axes were not declared; no default is inferred. */
  horizontalUnitToMetres: number | null;
  verticalUnitToMetres: number | null;
  axes: ['east', 'north', 'up'] | ['east', 'up', 'south'] | null;
}

export interface ContextSnapshotSource {
  id: string;
  providerId: string;
  datasetId: string;
  release: string | null;
  frame: ContextSourceFrame;
  operation: {
    kind: 'identity' | 'converted' | 'assumed' | 'unknown';
    description: string;
    /** Declared operation accuracy only; source measurement accuracy is separate. */
    accuracyMetres: number | null;
  };
  rights: ContextUsePolicy;
  provenance: { [key: string]: JsonValue };
}

export interface ContextSnapshotFeature extends SiteContextFeature {
  sourceId: string;
  sourceObjectId: string;
  /** Direct parents in the same source; requires the source-hierarchy capability. */
  parentSourceObjectIds?: string[];
}

export interface ContextSnapshotLayer {
  kind: SiteContextLayerKind;
  features: ContextSnapshotFeature[];
  attribution: SiteContextAttribution[];
  issues: SiteContextIssue[];
  complete: boolean;
  provenance?: { [key: string]: JsonValue };
  /** Source query coverage, never a claim that every real-world object was mapped. */
  coverage: {
    status: 'complete' | 'partial' | 'unknown';
    requestedExtent: [number, number, number, number] | null;
    receivedExtent: [number, number, number, number] | null;
    reasons: string[];
  };
}

/** Version-2 snapshot. Mesh offsets and origins use the declared ENU metre frame. */
export interface ContextSnapshot {
  frame: {
    /** Projected CRS resolvable offline by @ifc-lite/geo, or null for an unlocated local frame. */
    crs: string | null;
    verticalCrs: string | null;
    origin: [number, number, number];
    axes: 'east-north-up';
    unit: 'metre';
  };
  originHeight?: SiteContextOriginHeight;
  requiredCapabilities: string[];
  sources: ContextSnapshotSource[];
  layers: ContextSnapshotLayer[];
}
