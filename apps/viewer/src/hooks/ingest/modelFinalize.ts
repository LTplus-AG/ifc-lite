/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one finalizer `loadFile` hands every format: it owns publication and
 * georeference alignment for every load, primary and federated. Moved out of
 * `useIfcLoader.ts` (module-size budget); the hook builds one per load with
 * `createModelFinalizer` and passes it to each format branch.
 */

import { resolve as translate } from '@/i18n/registry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeometryDiagnostics, GeometryResult, ModelSpatialReference } from '@ifc-lite/geometry';
import { type FederatedModel, type ViewerState, useViewerStore } from '@/store';
import type { ModelDataWriters } from './modelDataWriters.js';
import { completeInstancedShardSupply, enqueueInstancedShards, type instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { enqueueGpuParametricBlobs } from '@/store/gpuParametricQueue';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { takeEditsWhileLoading } from '@/lib/remesh/edited-while-loading';
import { whenSceneSettled } from '@/lib/scene-settled';
import type { ProcessedModelRecord } from '@/lib/processed-model';
import { buildModelLoadReportPatch, type ModelLoadReportFields } from '../../lib/loadReport';
import { mixedProjectUnitMessages, mixedProjectUnitsOf } from '../../lib/units/mixed-project-units.js';
import { toast } from '../../components/ui/toast.js';
import type { LoadTarget } from '../useIfcLoader.js';
import type { ModelLoadOptions } from '../modelLoadOptions.js';
import type { createModelLoadActivity, settleOwnedLoadUi } from '../modelLoadCanceller.js';
import type { LoadFailureReporter } from './loadFailureReport.js';
import type { createModelLoadCompletion } from './modelLoadCompletion.js';
import { getMaxExpressId } from './viewerModelIngest.js';
import { applyFederationOffsetToMesh, offsetInstanceKeys } from './federationOffset.js';
import type { FederatedLandXmlStreamingFinalization } from './federatedLandXmlStreaming.js';
import { extractModelSpatialPlacement } from './federationAlign.js';
import { realignLateModel } from './realignLoadedFederation.js';
import { sameFrame, standingReference } from './realignReference.js';
import { finalizeFederatedSpatialPlacement } from './federatedSpatialFinalize.js';
import { computePointCloudAlignment, hasRegisteredPointCloudAlignment } from './pointCloudAlignment.js';
import { realignPointCloudsToAnchor } from './pointCloudAlignmentRealign.js';
import type { GaussianSplatModel } from './gaussianIngest.js';
import type { LandXmlSchema, LandXmlTinDocument } from './landXmlSemantics.js';
import type { LandXmlGeorefAssumptions } from './landXmlGeorefAssumptions.js';

/** #3927: per-call-site, as `buildModelLoadReportPatch`'s doc explains. */
export type FinalizePatch = {
  loadState?: 'pending' | 'streaming-geometry' | 'hydrating-metadata' | 'complete' | 'error';
  cacheState?: 'none' | 'hit' | 'miss' | 'writing';
  loadError?: string | null;
  pointCloudHandleId?: number;
  gaussianSplat?: GaussianSplatModel;
  landXmlDocument?: LandXmlTinDocument;
  sourceSchema?: LandXmlSchema;
  spatialReference?: ModelSpatialReference;
  postAlignmentReframe?: boolean;
  federatedLandXmlStreamingPlan?: FederatedLandXmlStreamingFinalization;
  landXmlAssumptions?: LandXmlGeorefAssumptions;
  /** Primary loads: asked right before the model takes its ids; false leaves it without ids and unpublished. */
  publishIf?: () => boolean;
  /** Primary loads: runs the registry publication, with whatever the caller publishes in the same store flush around it. */
  publishWith?: (publish: () => void) => void;
  /** Primary loads: the stored `getMaxExpressId` of a snapshot, so registering it need not build its per-occurrence maps. */
  maxExpressId?: number;
} & Pick<ModelLoadReportFields, 'loadPath' | 'tessellationTier' | 'skipSmallCuts'>;

export type FinalizeModel = (
  dataStore: IfcDataStore | null,
  geometryResult: GeometryResult | null,
  schemaVersion: 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5',
  patch?: FinalizePatch,
  // Explicit shard/IFGP arguments keep non-WASM finalizes independent of the streaming locals.
  instancedShards?: ArrayBuffer[],
  gpuParametricBlobs?: ArrayBuffer[],
) => Promise<void>;

/** The finalizer before `finalizeInIdOrder`, which needs to know that `publishIf` said no: that model has no ids yet. */
export type RefusableFinalizeModel = (...args: Parameters<FinalizeModel>) => Promise<void | 'refused'>;

/**
 * What `loadFile` hands a format branch it has moved out of `useIfcLoader.ts`:
 * the load's identity, its staleness checks, its terminal-UI and error
 * reporters, and this one `finalizeModel` every format publishes through.
 */
export interface LoadBranchContext {
  file: File;
  modelId: string;
  targetKind: 'primary' | 'federated';
  fileSizeMB: number;
  totalStartTime: number;
  /** Whether the tab was hidden at any point of the load, read when the load completes. */
  wasHidden(): boolean;
  trace: LoadTrace;
  isStale(): boolean;
  isCurrent(): boolean;
  showLoadError: LoadFailureReporter;
  /** Ends this load's share of the shared load UI, with its terminal progress. */
  settleLoadUi(progress?: Parameters<typeof settleOwnedLoadUi>[1]): void;
  setProgress: ViewerState['setProgress'];
  updateModel: ViewerState['updateModel'];
  setGeometryResult: ModelDataWriters['setGeometryResult'];
  setIfcDataStore: ModelDataWriters['setIfcDataStore'];
  finalize: FinalizeModel;
}

/**
 * What the load has learned by the time a finalize runs. Getters over the
 * load's own bindings: read at each use, never snapshotted, exactly as the
 * finalizer read them when it was a closure inside the hook.
 */
export interface LiveLoadFacts {
  readonly placementIdentity: Promise<string | undefined>;
  readonly modelSourceIdentity: string;
  readonly loadedBufferByteLength: number;
  readonly loadDiagnostics: GeometryDiagnostics | null;
  readonly format: string;
  readonly omittedTypeRecords: number | undefined;
  readonly shardGeneration: ReturnType<typeof instancedShardSupplyToken>;
  readonly gpuParamGen: number;
  readonly gpuParamModelGen: number;
  readonly modelCompletion: ReturnType<typeof createModelLoadCompletion> | undefined;
}

export interface ModelFinalizerContext {
  modelId: string;
  fileName: string;
  target: LoadTarget;
  file: File | undefined;
  processedModel: ProcessedModelRecord | undefined;
  options: ModelLoadOptions | undefined;
  trace: LoadTrace;
  activity: ReturnType<typeof createModelLoadActivity>;
  isStale(): boolean;
  isCurrent(): boolean;
  /** Ends an add with a message once the scene holds a streamed model, which may show only while the add loads. */
  refusedBesideStreamed(): boolean;
  setProgress: ViewerState['setProgress'];
  registerModelOffset: ViewerState['registerModelOffset'];
  updateModel: ViewerState['updateModel'];
  live: LiveLoadFacts;
  /** Test seam for lazy-loading `remesh-service` when streaming-time edits settle. */
  loadRemesh?: () => Promise<Pick<typeof import('@/lib/remesh/remesh-service'), 'requestRemesh'>>;
}

export function createModelFinalizer(ctx: ModelFinalizerContext): RefusableFinalizeModel {
  const { modelId, fileName, target, processedModel, options, trace, activity, isStale, isCurrent, refusedBesideStreamed, setProgress, registerModelOffset, updateModel, live } = ctx;
  return async (dataStore, geometryResult, schemaVersion, patch, instancedShards = [], gpuParametricBlobs = []) => {
    // A complete model carries its identity (#7022); the pass ran beside the load.
    const sourceContentHash = await trace.span('finalize.identityWait', () => live.placementIdentity);
    if (isStale()) return;
    // #14566: here because every parsed load passes, a cached or reopened one too.
    const mixedUnits = mixedProjectUnitsOf(dataStore);
    const reportMixedUnits = () => mixedProjectUnitMessages(translate, fileName, mixedUnits).forEach((message) => toast.error(message));
    // Ordering notice (issue #1804): alignment is baked into a scan at
    // ITS load time (an f64 decode-time offset — it cannot be applied
    // retroactively to already-quantised f32 GPU positions). If this
    // IFC model brings a usable IfcMapConversion while scans are
    // already loaded WITHOUT any alignment, tell the user the fix is
    // to reload the scan — silently leaving it misplaced looks like
    // the feature doesn't work. Skipped for point-cloud finalizes
    // (patch.pointCloudHandleId) — those never carry a georef.
    if (patch?.pointCloudHandleId === undefined && dataStore && geometryResult) {
      const st = useViewerStore.getState();
      if (st.pointCloudAssetCount > 0 && !hasRegisteredPointCloudAlignment()) {
        const ownPlacement = extractModelSpatialPlacement(
          dataStore,
          geometryResult.coordinateInfo,
          st.georefMutations.get(modelId),
        );
        if (ownPlacement && computePointCloudAlignment(ownPlacement)) {
          toast.info(translate('notices.scan.reloadToAlign'));
        }
      }
    }
    if (target.kind === 'federated') {
      if (!dataStore || !geometryResult) {
        throw new Error('Federated model is missing its data store or geometry');
      }
      const spatialFinalize = await finalizeFederatedSpatialPlacement({
        dataStore, geometry: geometryResult, instancedShards, modelId, fileName,
        spatialReference: patch?.spatialReference, landXmlDocument: patch?.landXmlDocument,
        postAlignmentReframe: patch?.postAlignmentReframe, landXmlAssumptions: patch?.landXmlAssumptions,
        federatedLandXmlStreamingPlan: patch?.federatedLandXmlStreamingPlan,
        isCurrent: () => isCurrent(), setProgress,
      });
      if (!spatialFinalize) return;
      const { preAlignment, federationAlignmentStatus, alignmentReference, alignmentSource, instanceAlignment, landXmlAssumptionsApplied, ifcSharedVerticalDatumAssumed } = spatialFinalize;

      const late = spatialFinalize.alignedTo !== undefined && !sameFrame(spatialFinalize.alignedTo, standingReference());
      if (refusedBesideStreamed()) return; // no await from here to `addModel`, so nothing can start streaming in between
      // Federation registry: transform expressIds to globally-unique ids.
      const maxExpressId = getMaxExpressId(dataStore, geometryResult.meshes, geometryResult.pointClouds, geometryResult.instancedGeometryAabbs);
      const idOffset = registerModelOffset(modelId, maxExpressId);
      if (idOffset > 0) {
        // Every express id the mesh carries — the element, its texture ref
        // (#1781) and its source representation item (#2985) — moves to the
        // global space together. See `applyFederationOffsetToMesh` for why a
        // partly-shifted mesh resolves to a WRONG entity rather than to none.
        for (const mesh of geometryResult.meshes) {
          applyFederationOffsetToMesh(mesh, idOffset);
        }
        for (const mesh of geometryResult.displayOnlyMeshes ?? []) applyFederationOffsetToMesh(mesh, idOffset);
        for (const mesh of patch?.landXmlDocument?.rendering.meshProvenance ?? []) mesh.meshExpressId += idOffset;
        for (const asset of geometryResult.pointClouds ?? []) asset.expressId = asset.expressId + idOffset;
        // #924/#1912: instanced-ONLY entities (no flat mesh, so the loop
        // above never touches them) carry the same RAW ids the worker
        // parsed with — re-home them too, or compare's
        // `buildEntityFingerprints` (which subtracts idOffset from every
        // key expecting it to already be global) would derive the wrong
        // localId for every one of them.
        if (geometryResult.instancedGeometryHashes) {
          geometryResult.instancedGeometryHashes = offsetInstanceKeys(geometryResult.instancedGeometryHashes, idOffset);
        }
        if (geometryResult.instancedGeometryAabbs) {
          geometryResult.instancedGeometryAabbs = offsetInstanceKeys(geometryResult.instancedGeometryAabbs, idOffset);
        }
        // Restoring the source frame changes coordinates, never the owning model.
        if (preAlignment?.instancedGeometryAabbs) {
          preAlignment.instancedGeometryAabbs = offsetInstanceKeys(preAlignment.instancedGeometryAabbs, idOffset);
        }
        if (geometryResult.instancedGeometryVolumes) {
          geometryResult.instancedGeometryVolumes = offsetInstanceKeys(geometryResult.instancedGeometryVolumes, idOffset);
        }
      }
      const federatedModel: FederatedModel = {
        id: modelId,
        name: target.name ?? fileName,
        // A composition's source and identity are its whole stack, not the base file (`modelInitialize.ts`).
        ...(options?.ifcxOverlays ? {} : { sourceFingerprint: live.modelSourceIdentity, sourceContentHash }),
        ifcDataStore: dataStore,
        landXmlDocument: patch?.landXmlDocument,
        sourceSchema: patch?.sourceSchema,
        geometryResult,
        visible: target.visible ?? true,
        collapsed: target.collapsed ?? (useViewerStore.getState().models.size > 0),
        schemaVersion,
        loadedAt: target.loadedAt ?? Date.now(),
        fileSize: live.loadedBufferByteLength,
        ...(processedModel ? { processedModel } : options?.ifcxOverlays ? {} : { sourceFile: ctx.file }),
        sourceHandle: options?.sourceHandle,
        idOffset,
        maxExpressId,
        pointCloudHandleId: patch?.pointCloudHandleId, gaussianSplat: patch?.gaussianSplat,
        ...(patch?.spatialReference ? { spatialReference: patch.spatialReference } : {}),
        preAlignment, ...(alignmentReference ? { alignmentReference, alignmentSource } : {}), ...(instanceAlignment ? { instanceAlignment } : {}),
        federationAlignmentStatus, ifcSharedVerticalDatumAssumed, ...(landXmlAssumptionsApplied ? { landXmlAssumptionsApplied } : {}),
        ...buildModelLoadReportPatch(live.loadDiagnostics, live.format, patch, live.omittedTypeRecords, mixedUnits),
      };
      trace.span('finalize.publish', () => useViewerStore.getState().addModel(federatedModel));
      activity.published = true;
      reportMixedUnits();
      options?.onModelRegistered?.();
      // The registry also holds scans that arrived before any compatible
      // anchor. Once this model is visible to `findReferenceSpatialModel`,
      // recompute all scan matrices atomically against the live anchor.
      // A renderer failure is contained to the scan operation: its registry
      // transaction restores every prior GPU transform, while this valid
      // IFC model remains loaded and the user gets an actionable warning.
      try {
        realignPointCloudsToAnchor(getGlobalRenderer(), standingReference());
        useViewerStore.getState().setPointCloudAlignmentAvailable(hasRegisteredPointCloudAlignment());
      } catch (error) {
        console.error('[useIfc] point-cloud anchor realignment failed:', error);
        toast.error(translate('notices.scan.realignFailed'));
      }
      // GPU-instancing (#1912): forward this model's shards now — NOT during
      // streaming — because the renderer drain re-homes each occurrence's raw
      // entity id by `idOffset`, only known now (registerModelOffset ran above).
      // AFTER addModel: the drain runs in a later task, once React committed it,
      // so Viewport.tsx's `modelIdToIndex` / `modelIdToOffset` see this model.
      if (instancedShards.length > 0) enqueueInstancedShards(modelId, instancedShards, live.shardGeneration);
      if (gpuParametricBlobs.length > 0) enqueueGpuParametricBlobs(modelId, gpuParametricBlobs, live.gpuParamGen, live.gpuParamModelGen);
      completeInstancedShardSupply(modelId, instancedShards.length, live.shardGeneration); // the whole set, zero included
      if (late) realignLateModel(modelId); // a streamed LandXML keeps the reference it began with (#14950)
      return;
    }

    // PRIMARY. From here to the publication nothing waits, so one answer covers both.
    if (patch?.publishIf && !patch.publishIf()) return 'refused';
    // Registration needs only `geometryResult`, not `dataStore` (a primary GLB keeps `dataStore: null`).
    let idOffset = 0;
    let maxExpressId = 0;
    if (geometryResult) {
      maxExpressId = patch?.maxExpressId ?? getMaxExpressId(dataStore, geometryResult.meshes, geometryResult.pointClouds, geometryResult.instancedGeometryAabbs);
      idOffset = registerModelOffset(modelId, maxExpressId);
    }

    const publish = () => {
      trace.span('finalize.publish', () => updateModel(modelId, {
        ifcDataStore: dataStore,
        landXmlDocument: patch?.landXmlDocument,
        sourceSchema: patch?.sourceSchema,
        geometryResult,
        schemaVersion,
        idOffset,
        maxExpressId,
        loadState: patch?.loadState ?? 'complete', geometryLoadState: 'complete', // #14111: readiness gates (triangle counts) read this before loadState
        cacheState: patch?.cacheState ?? 'none',
        loadError: patch?.loadError ?? null,
        pointCloudHandleId: patch?.pointCloudHandleId, gaussianSplat: patch?.gaussianSplat,
        ...(patch?.spatialReference ? { spatialReference: patch.spatialReference } : {}),
        ...buildModelLoadReportPatch(live.loadDiagnostics, live.format, patch, live.omittedTypeRecords, mixedUnits),
      }));
      activity.published = true;
      reportMixedUnits();
      const edits = takeEditsWhileLoading(useViewerStore.getState(), modelId);
      // The last parts may still be on their way to the scene, and they show the file as it was opened (#14913).
      // One request per edited element so one colour-merged/deleted/superseded element cannot drop the rest.
      if (edits.length > 0) void whenSceneSettled(isCurrent, Number.POSITIVE_INFINITY).then(async (settled) => {
        if (!settled || !isCurrent() || useViewerStore.getState().models.get(modelId)?.ifcDataStore !== dataStore) return;
        const { requestRemesh } = await (ctx.loadRemesh ? ctx.loadRemesh() : import('@/lib/remesh/remesh-service'));
        if (!isCurrent() || useViewerStore.getState().models.get(modelId)?.ifcDataStore !== dataStore) return;
        for (const id of edits) void requestRemesh(useViewerStore.getState, modelId, [id], 'hostsChanged');
      }).catch((error) => {
        if (!isCurrent() || useViewerStore.getState().models.get(modelId)?.ifcDataStore !== dataStore) return;
        const message = error instanceof Error ? error.message : String(error);
        console.error('[remesh] failed:', error);
        toast.error(translate('remesh.failed', { message }));
      });
      live.modelCompletion?.settleModel();
    };
    if (patch?.publishWith) patch.publishWith(publish); else publish();
  };
}
