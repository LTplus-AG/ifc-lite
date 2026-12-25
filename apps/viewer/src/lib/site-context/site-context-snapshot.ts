/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { APPROXIMATE_HEIGHTS } from './site-context-model';
import {
  decodeContextSnapshotGlb, decodeSiteContextGlb, encodeContextSnapshotGlb, encodeSiteContextGlb,
  SiteContextFormatError, type ContextSnapshot, type SiteContextIssue, type SiteContextLayer,
} from '@ifc-lite/site-context';
import type { ModelSpatialReference } from '@ifc-lite/geometry';

/** Issue emitted when 3D footprint placement is suppressed because terrain ground elevation is unavailable. */
export const FOOTPRINT_GROUND_UNAVAILABLE = 'footprint-terrain-ground-unavailable';
/** Issue emitted when one or more footprint features lack a valid ground elevation sample and are omitted from 3D. */
export const FOOTPRINT_PREVIEW_UNPLACED = 'footprint-preview-unplaced';
/** Recorded inline when source-heights mode omits 0/N footprints without triggering a global model failure. */
export const FOOTPRINT_SOURCE_HEIGHTS_EMPTY = 'footprint-source-heights-empty';
/** Issue emitted when Overture lists no buildings in the requested area. */
export const OVERTURE_BUILDINGS_EMPTY = 'overture-buildings-empty';
/** Issue emitted when every Overture building in the requested area is underground and omitted. */
export const OVERTURE_BUILDINGS_UNDERGROUND_ONLY = 'overture-buildings-underground-only';

export type FootprintGroundStatus = 'grounded' | 'partial-unplaced' | 'ground-unavailable' | 'planar-only' | 'empty';

export interface FootprintGroundState {
  status: FootprintGroundStatus;
  placedCount: number;
  unplacedCount: number;
  totalCount: number;
  approximatePreview: boolean;
  groundIssue: SiteContextIssue | null;
}

/** True only when the layer explicitly declares approximate backdrop heights (never measured survey data). */
export function isApproximateContextLayer(layer: Pick<SiteContextLayer, 'issues'>): boolean {
  return layer.issues.some((issue) => issue.code === APPROXIMATE_HEIGHTS);
}

/** True only when every layer in a non-empty snapshot explicitly declares approximate backdrop heights. */
export function isApproximateContextSnapshot(snapshot: Pick<ContextSnapshot, 'layers'>): boolean {
  return snapshot.layers.length > 0 && snapshot.layers.every(isApproximateContextLayer);
}

/** Inspect ground validity and placement status of a footprint layer; valid measured 0 m is never treated as missing. */
export function inspectFootprintGroundState(layer: SiteContextLayer): FootprintGroundState {
  const approximatePreview = isApproximateContextLayer(layer);
  const unavailableIssue = layer.issues.find((issue) => issue.code === FOOTPRINT_GROUND_UNAVAILABLE) ?? null;
  const unplacedIssue = layer.issues.find((issue) => issue.code === FOOTPRINT_PREVIEW_UNPLACED) ?? null;
  const planarIssue = layer.issues.find((issue) => issue.code === 'footprint-visualization-plane-only') ?? null;
  const totalCount = layer.features.length;
  let placedCount = 0;
  let groundedCount = 0;
  for (const feature of layer.features) {
    if (feature.mesh !== null && feature.mesh.indices.length > 0) {
      placedCount++;
      const preview = feature.attributes.FootprintPreview;
      const attrs = preview && typeof preview === 'object' && !Array.isArray(preview) ? preview.Attributes : null;
      const ground = attrs && typeof attrs === 'object' && !Array.isArray(attrs) ? attrs.ground_elevation_m : null;
      if (typeof ground === 'number' && Number.isFinite(ground)) groundedCount++;
    }
  }
  const unplacedCount = totalCount - placedCount;
  if (unavailableIssue) {
    return { status: 'ground-unavailable', placedCount, unplacedCount, totalCount, approximatePreview, groundIssue: unavailableIssue };
  }
  if (totalCount === 0) {
    const emptyIssue = layer.issues.find(
      (issue) => issue.code === OVERTURE_BUILDINGS_EMPTY || issue.code === OVERTURE_BUILDINGS_UNDERGROUND_ONLY,
    ) ?? null;
    return { status: 'empty', placedCount: 0, unplacedCount: 0, totalCount: 0, approximatePreview, groundIssue: emptyIssue };
  }
  if (unplacedIssue || (groundedCount > 0 && unplacedCount > 0)) {
    return { status: 'partial-unplaced', placedCount, unplacedCount, totalCount, approximatePreview, groundIssue: unplacedIssue };
  }
  if (groundedCount > 0 && groundedCount === placedCount) {
    return { status: 'grounded', placedCount, unplacedCount, totalCount, approximatePreview, groundIssue: null };
  }
  if (planarIssue && placedCount > 0) {
    return { status: 'planar-only', placedCount, unplacedCount, totalCount, approximatePreview, groundIssue: planarIssue };
  }
  return { status: 'ground-unavailable', placedCount, unplacedCount, totalCount, approximatePreview, groundIssue: unavailableIssue ?? unplacedIssue };
}

/** The ingest frame, without narrowing a generic declaration to the Swiss literals. */
export interface ViewerContextFrame {
  crs: string | null;
  verticalCrs: string | null;
  origin: [number, number, number];
}
export interface ViewerContextDocument extends ViewerContextFrame {
  layers: SiteContextLayer[];
  /** Present only for a validated revision-2 document. Legacy behavior remains separate. */
  snapshot?: ContextSnapshot;
}

/** Inspect only the revision; the selected codec validates the complete GLB. */
export async function readViewerContext(bytes: Uint8Array): Promise<ViewerContextDocument> {
  if (bytes.byteLength > 128 * 1024 * 1024) throw new SiteContextFormatError('snapshot exceeds the 128 MiB encoded limit');
  if (bytes.byteLength < 20) throw new SiteContextFormatError('truncated site-context GLB');
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true);
  if (size > bytes.byteLength - 20) throw new SiteContextFormatError('truncated site-context JSON');
  const json: { asset?: { extras?: { ifcLiteSiteContext?: { formatVersion?: unknown } } } } = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, 20 + size)),
  );
  if (json.asset?.extras?.ifcLiteSiteContext?.formatVersion === 1) return decodeSiteContextGlb(bytes);
  const snapshot = await decodeContextSnapshotGlb(bytes);
  return { ...snapshot.frame, layers: snapshot.layers, snapshot };
}

/** A split retains the full source declarations and the selected layer's coverage. */
export async function encodeViewerCategory(doc: ViewerContextDocument, layer: SiteContextLayer): Promise<Uint8Array> {
  if (doc.snapshot) {
    const selected = doc.snapshot.layers.find((candidate) => candidate === layer);
    if (!selected) throw new SiteContextFormatError('category does not belong to snapshot');
    return encodeContextSnapshotGlb({ ...doc.snapshot, layers: [selected] });
  }
  // The legacy codec validates its exact Swiss frame again, without a type assertion.
  if (doc.crs !== 'EPSG:2056' || doc.verticalCrs !== 'EPSG:5728') throw new SiteContextFormatError('invalid legacy frame');
  return encodeSiteContextGlb({ crs: doc.crs, verticalCrs: doc.verticalCrs, origin: doc.origin, layers: [layer] });
}

/**
 * Revision 2 has no Swiss height assumption. Until individual downstream uses can
 * enforce source restrictions, refuse any explicit denial before admitting geometry.
 * Unknown declarations are retained and shown; they never become an authorization.
 */
export function snapshotAdmissionRefusal(snapshot: ContextSnapshot, anchor?: ModelSpatialReference | null): string | null {
  for (const source of snapshot.sources) {
    const denied = Object.entries(source.rights).filter(([, permission]) => permission === 'deny').map(([use]) => use);
    if (denied.length) return `Source ${source.id} denies ${denied.join(', ')}. This viewer cannot enforce restricted uses after loading, so the snapshot was not loaded.`;
  }
  if (snapshot.sources.some((source) => source.operation.kind === 'assumed' || source.operation.kind === 'unknown')) {
    return 'The snapshot contains an assumed or unknown source operation. Use offline inspection to review its declarations; viewer placement requires a declared identity or converted operation.';
  }
  if (!anchor) return null;
  if (!snapshot.frame.crs || !anchor.horizontal) return 'The snapshot and anchor need declared horizontal CRSs before they can be placed together.';
  // Worldwide context is a backdrop, already marked as approximate: an undeclared or national
  // project datum shifts it by about a metre, which is a warning rather than a reason to show nothing.
  // Measured snapshots without `context-heights-approximate` keep strict declared vertical CRS matching.
  if (isApproximateContextSnapshot(snapshot)) return null;
  if (!snapshot.frame.verticalCrs || !anchor.vertical) return 'The snapshot and anchor need declared vertical CRSs. No height system is assumed for revision-2 snapshots.';
  if (snapshot.frame.verticalCrs !== anchor.vertical.id) return `Snapshot heights are ${snapshot.frame.verticalCrs}; the anchor declares ${anchor.vertical.id}. No vertical conversion was performed.`;
  return null;
}
