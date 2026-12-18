/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  decodeContextSnapshotGlb, decodeSiteContextGlb, encodeContextSnapshotGlb, encodeSiteContextGlb,
  SiteContextFormatError, type ContextSnapshot, type SiteContextLayer,
} from '@ifc-lite/site-context';
import type { ModelSpatialReference } from '@ifc-lite/geometry';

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
    if (denied.length) return `Source ${source.id} denies ${denied.join(', ')}. Load a snapshot whose sources permit shared scene use, or ask the supplier for an unrestricted version.`;
  }
  if (snapshot.sources.some((source) => source.operation.kind === 'assumed' || source.operation.kind === 'unknown')) {
    return 'The snapshot contains an assumed or unknown source operation. Use offline inspection to review its declarations; viewer placement requires a declared identity or converted operation.';
  }
  if (!anchor) return null;
  if (!snapshot.frame.crs || !anchor.horizontal) return 'The snapshot and anchor need declared horizontal CRSs before they can be placed together.';
  if (!snapshot.frame.verticalCrs || !anchor.vertical) return 'The snapshot and anchor need declared vertical CRSs. No height system is assumed for revision-2 snapshots.';
  if (snapshot.frame.verticalCrs !== anchor.vertical.id) return `Snapshot heights are ${snapshot.frame.verticalCrs}; the anchor declares ${anchor.vertical.id}. No vertical conversion was performed.`;
  return null;
}
