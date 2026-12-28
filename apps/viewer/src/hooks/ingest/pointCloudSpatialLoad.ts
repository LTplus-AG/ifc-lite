/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as translate } from '@/i18n/registry';
import type { ModelSpatialReference } from '@ifc-lite/geometry';
import {
  extractWktSpatialMetadata,
  inspectE57SpatialMetadata,
  type PointSourceSpatialMetadata,
} from '@ifc-lite/pointcloud';
import { toast } from '@/components/ui/toast';
import { classifyLoadError } from '@/lib/load-errors';
import { formatLoadError } from '@/lib/load-error-message';
import {
  computePointCloudAlignment,
  type PointCloudAlignmentTransform,
  type PointCloudSourceUnit,
} from './pointCloudAlignment';
import { findReferenceSpatialModel } from './federationAlign';
import { canonicalRendererPlacement } from './federationCanonicalReference';
import type { PointCloudFormat } from './pointCloudIngest';
import { hasUsableLasWktFrame, spatialReferenceFromLasBlob, spatialReferenceFromSourceMetadata } from './sourceSpatialReference';
import { fileOpeningText, loadPhase } from '@/lib/file-opening-text';

export function pointCloudSpatialReferenceFromMetadata(
  format: PointCloudFormat,
  metadata: PointSourceSpatialMetadata | undefined,
): ModelSpatialReference | undefined {
  if ((format !== 'las' && format !== 'laz' && format !== 'e57')
    || !metadata?.horizontalId || !metadata.verticalId) return undefined;
  const nativeFrame = metadata.wkt ? extractWktSpatialMetadata(metadata.wkt) : {};
  const source = {
    format: format === 'e57' ? 'e57' : format === 'laz' ? 'laz' : 'las',
    horizontalId: metadata.horizontalId,
    verticalId: metadata.verticalId,
    ...(nativeFrame.axes ? { axes: nativeFrame.axes } : {}),
    ...(nativeFrame.horizontalUnitToMetres
      ? { horizontalUnitToMetres: nativeFrame.horizontalUnitToMetres }
      : {}),
    ...(nativeFrame.verticalUnitToMetres
      ? { verticalUnitToMetres: nativeFrame.verticalUnitToMetres }
      : {}),
    ...(metadata.wkt ? { wkt: metadata.wkt } : {}),
    provenance: metadata.provenance,
  } as const;
  return hasUsableLasWktFrame(source) ? spatialReferenceFromSourceMetadata(source) : undefined;
}

export async function preparePointCloudSpatialLoad(
  file: Blob,
  format: PointCloudFormat,
  sourceUnit: PointCloudSourceUnit,
  isCurrent: () => boolean = () => true,
): Promise<{ sourceSpatialReference?: ModelSpatialReference; alignment?: PointCloudAlignmentTransform }> {
  const sourceSpatialReference = format === 'las' || format === 'laz'
    ? await spatialReferenceFromLasBlob(file, format)
    : format === 'e57'
      ? pointCloudSpatialReferenceFromMetadata(format, await inspectE57SpatialMetadata(file))
      : undefined;
  // Metadata inspection can outlive a cancelled/superseded load. Do not read
  // the current federation or publish a refusal toast for that old request.
  if (!isCurrent()) return {};
  const reference = findReferenceSpatialModel();
  const sameFrame = sourceSpatialReference && reference
    && sourceSpatialReference.horizontal?.id === reference.placement.spatialReference.horizontal?.id
    && sourceSpatialReference.vertical?.id === reference.placement.spatialReference.vertical?.id;
  const alignment = sameFrame && reference
    ? computePointCloudAlignment(reference.placement, sourceUnit, sourceSpatialReference) ?? undefined
    // A LAS/LAZ scan can itself be the first (including primary) spatial
    // asset. Its decoder emits its declared native axis/unit tuple, while the
    // renderer is always East/Up/South metres; do that conversion immediately
    // instead of waiting for a later IFC anchor to happen to arrive. The raw
    // source reference remains the registry provenance for future anchors.
    : !reference && sourceSpatialReference && (format === 'las' || format === 'laz')
      ? computePointCloudAlignment(
        canonicalRendererPlacement({ spatialReference: sourceSpatialReference }),
        sourceUnit,
        sourceSpatialReference,
      ) ?? undefined
      : undefined;
  if (isCurrent() && reference && !sameFrame && (format === 'las' || format === 'laz' || format === 'e57')) {
    toast.info(translate('notices.scan.crsRefused', { format: format.toUpperCase() }));
  }
  return { sourceSpatialReference, alignment };
}

export interface PointCloudLoadFailureOptions {
  format: PointCloudFormat;
  fileName?: string;
  modelId: string;
  stage: 'preflight' | 'ingest';
  isStale: () => boolean;
  onStale?: () => void;
  onSettled?: () => void;
  onCancelled: () => void;
  updateModelError: (loadError: string) => void;
  showLoadError: (message: string, code: string) => void;
  settleLoadUi: (progress: { phase: string; percent: number } | null) => void;
  handleId?: number;
}

/** Settle a point-cloud preflight or ingest error locally without escaping to the outer IFC catch. */
export function settlePointCloudLoadFailure(err: unknown, opts: PointCloudLoadFailureOptions): void {
  if (opts.isStale()) {
    const suffix = opts.handleId !== undefined ? ` (handle=${opts.handleId})` : '';
    console.warn(`[useIfc] pointcloud ${opts.stage} rejected on stale session${suffix}:`, err);
    opts.onStale?.();
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  const isAbort = err instanceof DOMException && err.name === 'AbortError';
  if (isAbort) {
    const suffix = opts.handleId !== undefined ? `, handle=${opts.handleId}` : '';
    opts.onCancelled();
    console.log(`[useIfc] pointcloud ${opts.stage} cancelled (model=${opts.modelId}${suffix})`);
    opts.updateModelError('cancelled');
  } else {
    console.error(`[useIfc] pointcloud ${opts.stage} failed (format=${opts.format}, model=${opts.modelId}):`, err);
    opts.updateModelError(message);
    const kind = classifyLoadError(err, 'ifc_model_load');
    opts.showLoadError(
      kind === 'invalid_input' || kind === 'file_unreadable'
        ? formatLoadError(err, opts.fileName, 'ifc_model_load')
        : fileOpeningText('error.parsing', { format: opts.format.toUpperCase(), reason: message }),
      kind === 'file_unreadable' ? 'file_unreadable' : `${opts.format}_parse_failed`,
    );
  }
  opts.onSettled?.();
  opts.settleLoadUi(isAbort ? { ...loadPhase('cancelled'), percent: 0 } : null);
}
