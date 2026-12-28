/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as translate } from '@/i18n/registry';
import type { UnknownVerticalPolicy } from './federationSpatialTransform.js';
import { conflictingVerticalDeclarations, ifcUnknownVerticalPolicy, ifcSharedVerticalDatumApplied, ifcVerticalAssumptionHint, type IfcVerticalAssumptionApplied } from './ifcGeorefAssumptions.js';
import type { IfcDataStore } from '@ifc-lite/parser';
import { type GeometryResult, type ModelSpatialReference } from '@ifc-lite/geometry';
import { sharedRenderFrame } from '@/lib/render-frame/sharedRenderFrame';
import type { FederatedModel, PreAlignmentSnapshot } from '@/store';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import type { LandXmlTinDocument } from './landXmlSemantics';
import { alignGeometryToReference, alignmentReferenceRecord, extractModelSpatialPlacement, type ModelSpatialPlacement } from './federationAlign';
import { capturePreAlignment, restorePreAlignment } from './federationRealign';
import { sameFrame, standingReference } from './realignReference';
import { InstanceAlignmentPass, type ModelInstanceAlignment } from '@/lib/geo/instance-alignment';
import { applyLandXmlRenderedLineUpdates, buildLandXmlRenderedLineUpdates } from './landXmlSpatialLines';
import type { FederatedLandXmlStreamingFinalization } from './federatedLandXmlStreaming';
import { unknownVerticalPolicy, type LandXmlGeorefAssumption, type LandXmlGeorefAssumptions } from './landXmlGeorefAssumptions';
import { landXmlAssumptionsApplied } from './sourceSpatialReference';
import { loadPhase } from '@/lib/file-opening-text';

export interface FederatedSpatialFinalizeResult {
  preAlignment?: PreAlignmentSnapshot;
  ifcSharedVerticalDatumAssumed?: IfcVerticalAssumptionApplied;
  federationAlignmentStatus: FederatedModel['federationAlignmentStatus'];
  /** The anchor placement the geometry was re-baked into; see `FederatedModel.alignmentReference`. */
  alignmentReference?: ModelSpatialPlacement;
  /** The model's own georeference it was re-baked with; see `FederatedModel.alignmentSource`. */
  alignmentSource?: ModelSpatialReference;
  /** For a georeferenced model: the reference it was aligned to, or null when there was none. */
  alignedTo?: ModelSpatialPlacement | null;
  /** Where that placement puts the model's instanced parts; see `FederatedModel.instanceAlignment`. */
  instanceAlignment?: ModelInstanceAlignment;
  /** LandXML only, and only when non-empty: the assumptions the placement actually rests on. */
  landXmlAssumptionsApplied?: readonly LandXmlGeorefAssumption[];
}

/** The model-record patch for the assumptions a placement used; empty when none were needed. */
function appliedPatch(applied: readonly LandXmlGeorefAssumption[] | undefined): Pick<FederatedSpatialFinalizeResult, 'landXmlAssumptionsApplied'> {
  return applied && applied.length > 0 ? { landXmlAssumptionsApplied: applied } : {};
}

/** What a `same-crs` or `reprojected` alignment re-baked the geometry from (#14950) and into (#9229). */
function alignmentRecordPatch(
  status: FederatedModel['federationAlignmentStatus'], source: ModelSpatialPlacement | null | undefined, reference: ModelSpatialPlacement | null | undefined,
): Pick<FederatedSpatialFinalizeResult, 'alignmentReference' | 'alignmentSource'> {
  return source && reference && (status === 'same-crs' || status === 'reprojected')
    ? { alignmentReference: alignmentReferenceRecord(reference), alignmentSource: source.spatialReference } : {};
}

/** Keep the index-aligned restore baseline in lock-step with reframe clipping. */
function retainSnapshotMeshes(
  snapshot: PreAlignmentSnapshot | undefined,
  beforeReframe: GeometryResult['meshes'],
  retained: GeometryResult['meshes'],
): PreAlignmentSnapshot | undefined {
  if (!snapshot || beforeReframe.length === retained.length) return snapshot;
  const live = new Set(retained);
  const keep = (_: unknown, index: number) => index >= beforeReframe.length || live.has(beforeReframe[index]);
  return {
    ...snapshot,
    positions: snapshot.positions.filter(keep),
    normals: snapshot.normals.filter(keep),
    origins: snapshot.origins.filter(keep),
    geometryAabbs: snapshot.geometryAabbs.filter(keep),
  };
}

/** Adopt only the destination render-frame metadata. Identity alignment leaves
 * this model's vertices and bounds untouched, so anchor bounds are unrelated. */
function adoptIdentityFrame(geometry: GeometryResult, destination: GeometryResult['coordinateInfo']): void {
  const info = structuredClone(geometry.coordinateInfo);
  info.originShift = structuredClone(destination.originShift);
  info.hasLargeCoordinates = destination.hasLargeCoordinates;
  for (const key of ['wasmRtcOffset', 'wasmRtcFrame', 'buildingRotation'] as const) {
    const value = destination[key];
    if (value === undefined) delete info[key];
    else Object.assign(info, { [key]: structuredClone(value) });
  }
  geometry.coordinateInfo = info;
}

function hasLandXmlSpatialRecords(document: LandXmlTinDocument | undefined): boolean {
  if (!document) return false;
  if (document.alignments.length > 0) return true;
  if (document.surfaces.some((surface) => (
    surface.boundaries.length + surface.breaklines.length + surface.contours.length > 0
  ))) return true;
  const plan = document.plan;
  return Boolean(plan && (plan.cogoPoints.some((point) => point.point)
    || plan.resolvedMonuments.some((monument) => monument.point)
    || plan.resolvedGeometry.length > 0));
}

/** Keep the streamed and aggregate federation warnings word-for-word alike. */
function reportFederationAlignmentOutcome(
  status: FederatedModel['federationAlignmentStatus'],
  fileName: string,
  source: ModelSpatialPlacement,
  reference: ModelSpatialPlacement,
  unknownVertical: UnknownVerticalPolicy,
  heightHint = '',
): void {
  const sourceCrs = source.spatialReference.horizontal?.id ?? translate('notices.federation.unknownCrs');
  const targetCrs = reference.spatialReference.horizontal?.id ?? translate('notices.federation.unknownCrs');
  if (status === 'reprojected') {
    toast.info(translate('notices.federation.reprojected', { file: fileName, source: sourceCrs, target: targetCrs }));
  } else if (status === 'failed') {
    // Equal CRSs or a height refusal mean nothing was reprojected: the placement itself was refused.
    const across = { source: sourceCrs, target: targetCrs };
    const sameCrs = sourceCrs === targetCrs;
    const missingVertical = !source.spatialReference.vertical || !reference.spatialReference.vertical;
    const reason = conflictingVerticalDeclarations(source.spatialReference, reference.spatialReference)
      ? sameCrs
        ? translate('notices.federation.reason.heights', { crs: sourceCrs })
        : translate('notices.federation.reason.heightsAcross', across)
      : sameCrs
        ? translate('notices.federation.reason.unresolved', { crs: sourceCrs })
        : missingVertical && unknownVertical !== 'assume-compatible'
          ? translate('notices.federation.reason.unresolvedAcross', across)
          : translate('notices.federation.reason.reprojection', across);
    toast.error(translate('notices.federation.notAligned', { file: fileName, reason }) + heightHint);
  }
}

/** Apply the one source-neutral placement path before IDs become globally visible. */
export async function finalizeFederatedSpatialPlacement(options: {
  dataStore: IfcDataStore;
  geometry: GeometryResult;
  /** The model's GPU-instancing shards, read and never changed: they are also what the cache stores. */
  instancedShards?: readonly ArrayBuffer[];
  modelId: string;
  fileName: string;
  spatialReference?: ModelSpatialReference;
  landXmlDocument?: LandXmlTinDocument;
  postAlignmentReframe?: boolean;
  federatedLandXmlStreamingPlan?: FederatedLandXmlStreamingFinalization;
  /** The user's LandXML georeferencing assumptions for this load; absent means none. */
  landXmlAssumptions?: Partial<LandXmlGeorefAssumptions>;
  isCurrent(): boolean;
  setProgress(progress: { phase: string; percent: number }): void;
}): Promise<FederatedSpatialFinalizeResult | null> {
  // #5050 has already aligned, clipped, and transaction-published every
  // component under a frozen main-thread plan. Re-running the historic
  // aggregate finalizer would both move it twice and race a second GPU upload.
  // Keep this verification here so every federated format still crosses the
  // one canonical finalization seam.
  if (options.federatedLandXmlStreamingPlan) {
    options.federatedLandXmlStreamingPlan.verify(options.geometry);
    // Geometry was aligned and installed one component at a time before this
    // common seam. Source-derived line overlays have no GPU transaction of
    // their own, so they must still cross the canonical finalizer once the
    // complete semantic document is available.
    const source = options.federatedLandXmlStreamingPlan.sourcePlacement;
    const reference = options.federatedLandXmlStreamingPlan.referencePlacement;
    const applied = options.federatedLandXmlStreamingPlan.landXmlAssumptionsApplied;
    if (options.landXmlDocument && source && reference) {
      const renderedLines = await buildLandXmlRenderedLineUpdates(
        options.landXmlDocument,
        source.spatialReference,
        reference.spatialReference,
        reference.coordinateInfo,
        applied?.includes('sharedVerticalDatum') ? 'assume-compatible' : 'refuse',
      );
      if (!options.isCurrent()) return null;
      applyLandXmlRenderedLineUpdates(renderedLines);
    }
    if (source && reference) {
      reportFederationAlignmentOutcome(
        options.federatedLandXmlStreamingPlan.federationAlignmentStatus,
        options.fileName,
        source,
        reference,
        unknownVerticalPolicy(options.landXmlAssumptions),
      );
    }
    const status = options.federatedLandXmlStreamingPlan.federationAlignmentStatus;
    return {
      preAlignment: options.federatedLandXmlStreamingPlan.preAlignment,
      federationAlignmentStatus: status, ...(source ? { alignedTo: reference } : {}),
      ...alignmentRecordPatch(status, source, reference),
      ...appliedPatch(applied),
    };
  }
  const assumeIfcSharedVertical = useViewerStore.getState().ifcSharedVerticalDatum;
  // Loaded first, so that nothing below waits once the reference is known to stand.
  const { reframeLandXmlGeometry } = options.postAlignmentReframe && options.landXmlDocument
    ? await import('./landXmlLoad.js') : { reframeLandXmlGeometry: null };
  let captured: PreAlignmentSnapshot | undefined;
  /** Align the geometry as it was loaded to `reference`. Null when the load was superseded meanwhile. */
  const alignTo = async (reference: ModelSpatialPlacement | null) => {
    const mutation = useViewerStore.getState().georefMutations.get(options.modelId);
    const parsed = options.spatialReference
      ? { spatialReference: options.spatialReference, coordinateInfo: options.geometry.coordinateInfo }
      : extractModelSpatialPlacement(options.dataStore, options.geometry.coordinateInfo, mutation);
    const unknownVertical = options.landXmlDocument ? unknownVerticalPolicy(options.landXmlAssumptions)
      : parsed && reference ? ifcUnknownVerticalPolicy(parsed.spatialReference, reference.spatialReference, assumeIfcSharedVertical) : 'refuse';
    if (!reference || !parsed) return { reference, parsed, unknownVertical, status: parsed ? 'anchor' as const : 'none' as const };
    options.setProgress({ ...loadPhase('aligning'), percent: 90 });
    // Before anything is moved. A reference that changes during the load is noticed below, like one that changes during a download.
    const { measureShardBytes } = await import('@/lib/geo/instance-measure');
    captured ??= capturePreAlignment(options.geometry);
    const { instancedShards = [] } = options;
    const instances = new InstanceAlignmentPass((map) => measureShardBytes(instancedShards, map));
    const status = await alignGeometryToReference(options.geometry, parsed, reference, {
      allowEmptyGeometry: hasLandXmlSpatialRecords(options.landXmlDocument),
      unknownVertical,
      instances,
    });
    if (!options.isCurrent()) return null;
    const renderedLines = options.landXmlDocument && (status === 'same-crs' || status === 'reprojected' || status === 'identity')
      ? await buildLandXmlRenderedLineUpdates(
        options.landXmlDocument,
        parsed.spatialReference, reference.spatialReference, reference.coordinateInfo, unknownVertical,
      ) : undefined;
    return options.isCurrent() ? { reference, parsed, unknownVertical, status, renderedLines, instanceAlignment: instances.record(status) } : null;
  };
  let aligned = await alignTo(standingReference());
  // The other models may have been aligned to another reference while this one waited for a map projection (#14950).
  while (aligned && !sameFrame(aligned.reference, standingReference())) {
    if (captured) restorePreAlignment(options.geometry, captured);
    aligned = await alignTo(standingReference());
  }
  if (!aligned) return null;
  const { reference, parsed, unknownVertical, status: federationAlignmentStatus, renderedLines, instanceAlignment } = aligned;
  let preAlignment = reference && parsed ? captured : undefined;
  if (reference && parsed) {
    // An identity spatial transform leaves vertices untouched, but the model
    // has nevertheless entered the reference frame. Commit that frame before
    // the LandXML render-frame pass below: reframing from the old source RTC
    // would translate an already destination-relative mesh a second time.
    if (federationAlignmentStatus === 'identity' && reference.coordinateInfo) {
      adoptIdentityFrame(options.geometry, reference.coordinateInfo);
    }
    if (renderedLines) applyLandXmlRenderedLineUpdates(renderedLines);
    reportFederationAlignmentOutcome(federationAlignmentStatus, options.fileName, parsed, reference, unknownVertical,
      federationAlignmentStatus === 'failed' && !options.landXmlDocument
        ? ifcVerticalAssumptionHint(parsed.spatialReference, reference.spatialReference, assumeIfcSharedVertical) : '');
  }
  if (reframeLandXmlGeometry && options.landXmlDocument) {
    // Unknown-CRS sources cannot participate in geographic alignment, but an
    // already-published render frame still has to be shared so absolute survey
    // coordinates retain their separation without exceeding the GPU frame.
    // This is a render-origin operation only: it never claims CRS equivalence.
    const renderFrame = reference?.coordinateInfo
      ?? sharedRenderFrame(useViewerStore.getState().models.values());
    if (renderFrame) {
      const meshesBeforeReframe = options.geometry.meshes.slice();
      const warnings = reframeLandXmlGeometry(options.geometry, options.landXmlDocument, renderFrame, {
        anchor: reference?.spatialReference ?? null,
        aligned: federationAlignmentStatus === 'same-crs' || federationAlignmentStatus === 'reprojected' || federationAlignmentStatus === 'identity',
        assumptions: options.landXmlAssumptions,
      });
      // `reframeLandXmlGeometry` may clip components. The baseline captured
      // before spatial alignment is index-addressed, so retain exactly the
      // slots for surviving mesh objects; otherwise the next anchor switch
      // restores mesh N from dropped mesh N-1.
      preAlignment = retainSnapshotMeshes(preAlignment, meshesBeforeReframe, options.geometry.meshes);
      for (const warning of warnings) toast.info(warning);
    }
  }
  const applied = options.landXmlDocument
    ? landXmlAssumptionsApplied(options.spatialReference, reference?.spatialReference, federationAlignmentStatus) : undefined;
  const ifcSharedVerticalDatumAssumed = parsed && reference && !options.landXmlDocument
    ? ifcSharedVerticalDatumApplied(parsed.spatialReference, reference.spatialReference, federationAlignmentStatus, assumeIfcSharedVertical)
    : undefined;
  return { preAlignment, federationAlignmentStatus, ifcSharedVerticalDatumAssumed, ...(parsed ? { alignedTo: reference } : {}),
    ...alignmentRecordPatch(federationAlignmentStatus, parsed, reference), ...(instanceAlignment ? { instanceAlignment } : {}), ...appliedPatch(applied) };
}
