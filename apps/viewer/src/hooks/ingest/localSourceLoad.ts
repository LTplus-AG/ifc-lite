/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `loadFile` for a local file once it is admitted: unbounded streaming, the
 * OPFS fast reopen, preflight and Gaussian admission, LandXML, the source read
 * and identity, and the per-format branches. A STEP/IFC source continues in
 * `wasmModelLoad.ts`. Moved out of `useIfcLoader.ts` (module-size budget).
 */

import { computeSourceFingerprint, computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import type { TessellationQuality } from '@ifc-lite/geometry';
import { attachCapturedLoad } from '@/lib/error-reports/correlation';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { detectFormat, unwrapIfcZipWithResources } from '@ifc-lite/parser';
import { startLoadSourceIdentity } from '@/lib/model-placement/loaded-source-identity';
import { type ViewerState, useViewerStore } from '@/store';
import type { ModelDataWriters } from './modelDataWriters.js';
import { modelAppearanceAssets } from '../../lib/appearance/model-assets.js';
import { posthog } from '../../lib/analytics.js';
import { importOptionalChunk } from '../../lib/chunk-version-skew.js';
import { classifyLoadError, errorCaptureProps } from '../../lib/load-errors.js';
import { formatLoadError } from '../../lib/load-error-message.js';
import { serverUploadsEnabled } from '../../lib/processing-server.js';
import { isMeshOnlyCacheEnabled } from '../../store/constants.js';
import { acquireFileBuffer, type AcquiredBuffer } from '../../utils/acquireFileBuffer.js';
import { CACHE_MAX_SOURCE_SIZE, CACHE_MESH_ONLY_MAX_SIZE } from '../../utils/ifcConfig.js';
import type { TextureBitmapStore } from '../../utils/textureResources.js';
import { LOAD_COMPLETE, watchLoadSupersession, type createModelLoadActivity } from '../modelLoadCanceller.js';
import type { ModelLoadOptions } from '../modelLoadOptions.js';
import { getOpfsFastReopen, isOpfsCacheEnabled } from '../opfsReopenBridge.js';
import type { ServedCacheHit } from './cacheRevalidation.js';
import type { createLocalIfcLoadAdmission } from './confirmLocalIfcAdmission.js';
import type { beginEarlyGeometryScout } from './earlyScoutSlot.js';
import type { GeometryKernelLoad } from './geometryEventSource.js';
import type { GeometryProcessorDisposer } from './geometryHandleDisposal.js';
import type { FirstPaintMarks, StreamFacts } from './geometryStreamState.js';
import type { createResourceRetry } from './geometryStreamLoop.js';
import { mayBeGaussianCapture } from './gaussianCandidate.js';
import { contextModelFormat } from './contextJson';
import { publishLandXmlRefusalPrompts } from './landXmlRefusalPrompts.js';
import { announceOrShowFailure, type LoadFailureReporter } from './loadFailureReport.js';
import type { FinalizeModel, LiveLoadFacts, LoadBranchContext, ModelFinalizerContext } from './modelFinalize.js';
import type { createModelLoadCompletion } from './modelLoadCompletion.js';
import type { LoadSessionState } from './modelInitialize.js';
import { joinLocalFrame } from './localLoadFrame.js';
import { waitForPrimaryIds } from './pendingPrimarySession.js';
import { detectPointCloudFormat } from './pointCloudFormat.js';
import type { LoadSourceIdentity } from './serverLoadComplete.js';
import { FORMAT_HEAD_BYTES, headIsZip, NO_ARCHIVE_IMAGES, sourceArrayBuffer } from './sourceBuffers.js';
import { canStreamFileOutOfCore, createStreamingFileOocSession, type StreamingFileOocSession } from './streamingFileOoc.js';
import type { localStreamingMode } from './unboundedEligibility.js';
import { loadWasmModel } from './wasmModelLoad.js';
import type { LoadTarget } from '../useIfcLoader.js';
import type { useIfcCache } from '../useIfcCache.js';
import { fileOpeningText } from '@/lib/file-opening-text';

export type LoadFormat = ReturnType<typeof detectFormat> | NonNullable<ReturnType<typeof detectPointCloudFormat>> | 'landxml' | 'cityjson' | 'citygml';
export type LoadStage = 'read-file' | 'cache-lookup' | 'server-fetch' | 'engine-init' | 'parse' | 'geometry-stream' | 'finalize';

/** The hook's per-load bindings, read and written by the code that moved here; the hook's catch, finally and finalizer read them too. */
export interface LoadBindings {
  format: LoadFormat;
  loadedBufferByteLength: number;
  loadStage: LoadStage;
  attemptedTessellationTier: TessellationQuality | null | undefined;
  oocSession: StreamingFileOocSession;
  appearanceLoad: ReturnType<typeof modelAppearanceAssets.begin> | undefined;
  geometryHandle: GeometryProcessorDisposer | undefined;
  abortGeometry: (() => void) | null;
  cancelOwnedStream: (() => void) | null;
  modelCompletion: ReturnType<typeof createModelLoadCompletion> | undefined;
  readonly serverAttempted: boolean;
}

export interface LocalLoadContext extends ModelDataWriters {
  file: File;
  modelId: string;
  target: LoadTarget;
  options: ModelLoadOptions | undefined;
  fileSizeMB: number;
  totalStartTime: number;
  wasHidden(): boolean;
  trace: LoadTrace;
  isStale(): boolean;
  isCurrent(): boolean;
  refusedBesideStreamed: ModelFinalizerContext['refusedBesideStreamed'];
  describeSession(): string;
  isResourceRetryLoad: boolean;
  metadataAbort: AbortController;
  activity: ReturnType<typeof createModelLoadActivity>;
  b: LoadBindings;
  identity: LoadSourceIdentity;
  session: LoadSessionState;
  firstPaint: FirstPaintMarks;
  facts: StreamFacts;
  live: LiveLoadFacts;
  streamingMode: ReturnType<typeof localStreamingMode>;
  federatedHead: ArrayBuffer | undefined;
  earlyScout: ReturnType<typeof beginEarlyGeometryScout>;
  geometryKernel: GeometryKernelLoad;
  localAdmission: ReturnType<typeof createLocalIfcLoadAdmission>;
  loadFileRef: { current: ((file: File, target?: LoadTarget, options?: ModelLoadOptions) => Promise<void>) | null };
  /** The row and the finalizer take a context model's prepared file as their source. */
  adoptPreparedSource(prepared: File): void;
  initializeModel(mode?: 'unbounded'): void;
  beginLoad(skipPickStart?: boolean): void;
  tryServer(source: Pick<ArrayBuffer, 'byteLength'>): Promise<boolean>;
  tryResourceRetry: ReturnType<typeof createResourceRetry>;
  finalizeModel: FinalizeModel;
  primaryRemoved(): void;
  /** Set for a primary (`pendingPrimarySession`). */
  announceFrame?(rtcOffset?: { x: number; y: number; z: number }): void;
  showLoadError: LoadFailureReporter;
  settleLoadUi(progress?: typeof LOAD_COMPLETE | null): void;
  revalidateServedCacheHit(hit: ServedCacheHit): Promise<void>;
  loadFromCache: ReturnType<typeof useIfcCache>['loadFromCache'];
  loadFederatedFromCache: ReturnType<typeof useIfcCache>['loadFederatedFromCache'];
  saveToCache: ReturnType<typeof useIfcCache>['saveToCache'];
  setProgress: ViewerState['setProgress'];
  setError: ViewerState['setError'];
  updateModel: ViewerState['updateModel'];
  setGeometryStreamingActive: ViewerState['setGeometryStreamingActive'];
  appendGeometryBatch: ViewerState['appendGeometryBatch'];
}

export async function loadLocalSource(ctx: LocalLoadContext): Promise<void> {
  const {
    file, modelId, target, options, fileSizeMB, totalStartTime, wasHidden, trace, isStale, isCurrent, describeSession, isResourceRetryLoad, metadataAbort, activity,
    b, identity, firstPaint, streamingMode, federatedHead, earlyScout, geometryKernel, localAdmission, loadFileRef, adoptPreparedSource, initializeModel, beginLoad, finalizeModel,
    showLoadError, settleLoadUi, revalidateServedCacheHit, setProgress, setError, setGeometryResult, setIfcDataStore, updateModel,
  } = ctx;
  const prepareContextSource = (prepared: File, bytes: Uint8Array): void => {
    if (isStale()) return;
    identity.modelSourceIdentity = `${prepared.name}:${computeSourceFingerprint(bytes).hex}`;
    adoptPreparedSource(prepared); b.loadedBufferByteLength = prepared.size;
    updateModel(modelId, { sourceFile: prepared, sourceFingerprint: identity.modelSourceIdentity });
    identity.placementIdentity = startLoadSourceIdentity(modelId, prepared, () => isStale(), bytes);
  };
  if (streamingMode !== 'off') {
    const head = await file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer();
    if (isStale()) return;
    if (!headIsZip(head) && detectFormat(head) === 'ifc') {
      const { loadUnboundedIfc } = await import('./unboundedIfcLoad.js');
      if (isStale()) return;
      const outcome = await loadUnboundedIfc({
        file, modelId, signal: metadataAbort.signal, isCurrent, onError: showLoadError, settle: () => settleLoadUi(),
        fallbackAllowed: streamingMode === 'optional', begin: () => initializeModel('unbounded'),
        publish: () => {
          activity.published = true;
          activity.streamedModel = useViewerStore.getState().models.get(modelId);
          trace.finish({ loadPath: 'wasm' });
          settleLoadUi(LOAD_COMPLETE);
        },
      });
      if (outcome === 'handled') return;
    }
  }
  // Try OPFS first. Replacing an open model shares the ordinary fallback's preflight decision.
  let keepOpfsCopy = false;
  const opfsSizeEligible = (bytes: number) => bytes >= 4096 && bytes <= (isMeshOnlyCacheEnabled() ? CACHE_MESH_ONLY_MAX_SIZE : CACHE_MAX_SOURCE_SIZE);
  if (isOpfsCacheEnabled() && geometryKernel.kind === 'exact' && target.kind === 'primary' && !options?.ifcxOverlays && opfsSizeEligible(file.size)
    && typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function' && typeof Worker === 'function') {
    let opfsBeginThrew = false, opfsBeginErr: unknown;
    try {
      const fastReopen = getOpfsFastReopen() ?? (await importOptionalChunk(() => import('../opfsReopen.js'), error => console.warn('[OPFS Cache] Reopen chunk unavailable:', error)))?.tryOpfsFastReopen;
      const opfsOutcome = await fastReopen?.({
        file, target, modelId, fileSizeMB, options, totalStartTime, wasHidden, isResourceRetryLoad, isStale, trace,
        preflightReplacement: async () => (await localAdmission.preflight()) !== null,
        keepStoredCopy: () => { keepOpfsCopy = true; },
        beginLoad: (skip = false) => { try { beginLoad(skip); } catch (e) { opfsBeginThrew = true; opfsBeginErr = e; throw e; } },
        setProgress, setGeometryResult, updateModel, finalizeModel, settleLoadUi, revalidateServedCacheHit, watchLoadSupersession,
      });
      if (opfsOutcome === 'served') { initializeModel(); return; } // already initialized: this releases the adds that waited for its ids
      if (opfsOutcome === 'stale') { if (!isStale()) { activity.cancelled = true; settleLoadUi(); } return; }
    } catch (err) { if (opfsBeginThrew) throw opfsBeginErr; console.warn('[OPFS Cache] fast reopen unavailable; falling back to cold parse:', err); }
    if (opfsBeginThrew) throw opfsBeginErr;
  }
  // A refused snapshot uses normal admission and pick starters. initializeModel is idempotent if adoption already began.
  const preflightHead = target.kind === 'federated' ? federatedHead : await localAdmission.preflight();
  if (preflightHead === null || isStale()) return;
  const headBuf = preflightHead ?? await file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer(); if (isStale()) return;
  const headFormat = detectFormat(headBuf);
  // Loaded on demand, both at once: if they cannot be, the load ends here, before it has replaced anything.
  const gaussian = headFormat !== 'ifc' && mayBeGaussianCapture(file, headBuf)
    ? await Promise.all([import('./gaussianAdmission.js'), import('./gaussianLoad.js')]) : null; if (isStale()) return;
  const gaussianAdmission = gaussian && await gaussian[0].inspectGaussianAdmission(file, headBuf); if (isStale()) return;
  if (gaussian && gaussianAdmission && gaussianAdmission.kind !== 'ordinary') { // #8565: every entry reaches this one admission decision
    const outcome = await gaussian[1].loadGaussianCapture({ file, admission: gaussianAdmission, target, modelId, options,
      signal: metadataAbort.signal, isCurrent, begin: beginLoad, showLoadError, settleLoadUi, finalize: finalizeModel });
    options?.onGaussianLoadSettled?.(isCurrent() ? outcome : 'cancelled'); return;
  }
  const contextFormat = await contextModelFormat(file, headBuf); if (isStale()) return;
  if (contextFormat && (!await localAdmission.admit(file.size) || isStale())) return;
  const pointCloudFormat = detectPointCloudFormat(file.name, headBuf), landXmlCandidate = b.format === 'landxml';
  const mergeLayersAtLoad = useViewerStore.getState().mergeLayers;
  b.oocSession = createStreamingFileOocSession(!landXmlCandidate && canStreamFileOutOfCore({
    fileSize: file.size, headBuf, pointCloudFormat, mergeLayers: mergeLayersAtLoad, kernel: geometryKernel, primary: target.kind === 'primary', serverFirst: !b.serverAttempted && serverUploadsEnabled() && geometryKernel.serverEnabled, allowStreaming: true,
  }), metadataAbort.signal);
  const streamingFileOoc = b.oocSession.active;
  let fileReadStart = performance.now();
  const earlyReadPromise = !contextFormat && !pointCloudFormat && !landXmlCandidate && !headIsZip(headBuf) && !streamingFileOoc ? acquireFileBuffer(file, headFormat !== 'ifcx') : null;
  earlyReadPromise?.catch(() => { /* swallow-ok: re-awaited or dropped if superseded */ });
  beginLoad();
  // Reserve the IFCX add before awaiting the file read. A later STEP
  // must not start meshing instances in a different frame (#16156).
  const noOffset = contextFormat || pointCloudFormat || headFormat === 'glb' || headFormat === '3dm';
  if (noOffset && target.kind === 'primary' && isCurrent()) {
    if (!useViewerStore.getState().models.has(modelId)) { ctx.primaryRemoved(); return; }
    ctx.announceFrame?.();
  }
  const ifcxFrame = !noOffset && !landXmlCandidate && headFormat === 'ifcx' ? await joinLocalFrame(ctx) : undefined;
  if (ifcxFrame === null || isStale()) return;

  if (landXmlCandidate && !pointCloudFormat) {
    // A .xml file is handed to the authoritative LandXML parser, which
    // validates its root/namespace while streaming. This keeps legal
    // long XML prologs from forcing a whole-file detection read.
    const [landXml, sourceKeyFingerprint] = await Promise.all([
      import('./landXmlLoad.js'), computeSourceFingerprintFromBlob(file),
    ]);
    if (isStale()) return;
    identity.modelSourceIdentity = `${file.name}:${sourceKeyFingerprint.hex}`;
    identity.placementIdentity = startLoadSourceIdentity(modelId, file, () => isStale());
    if (target.kind === 'primary') updateModel(modelId, { sourceFingerprint: identity.modelSourceIdentity });
    // Asked before each step: an add stops as soon as a streamed model is there, with what it drew taken back (#14695).
    const mayGoOn = () => isCurrent() && !ctx.refusedBesideStreamed();
    // A federated LandXML fixes its id range and frame before it streams, not at finalize.
    if (target.kind === 'federated' && (!await waitForPrimaryIds(metadataAbort.signal) || !mayGoOn())) return;
    await landXml.loadLandXmlModel({ file, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace,
      assumedLinearUnit: options?.assumedLinearUnit, landXmlAssumptions: options?.landXmlAssumptions ?? useViewerStore.getState().landXmlGeorefAssumptionSettings,
      isCurrent: mayGoOn, setProgress, settleLoadUi,
      openProvisional: target.kind === 'primary' ? (preflight) => landXml.openPrimaryLandXmlProvisional(modelId, preflight) : undefined,
      openFederatedStreamingPlan: target.kind === 'federated'
        ? (preflight, sourceCoordinateInfo, spatialReference, declaredCrs, assumptions) => landXml.openFederatedLandXmlStreamingPlan(modelId, preflight, sourceCoordinateInfo, spatialReference, declaredCrs, mayGoOn, assumptions)
        : undefined,
      onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel,
      onError: (message, error) => {
        updateModel(modelId, { loadState: 'error', loadError: message });
        showLoadError(fileOpeningText('error.parsing', { format: 'LandXML', reason: message }), 'landxml_parse_failed');
        // A units (#5175) or georef-assumption prompt, only for the failure its choice can fix.
        publishLandXmlRefusalPrompts(message, error, file.name, (retry) => { void loadFileRef.current?.(file, target, { ...options, replacedScene: undefined, supersessionExempt: undefined, freedBefore: undefined, ...retry }); }); // the user's choice starts a fresh load, as Retry does
      },
    });
    return;
  }

  if (contextFormat) {
    b.format = contextFormat === 'context-source' ? 'glb' : contextFormat;
    await (await import('./cityModelLoad.js')).runContextModelBranch({ file, contentKind: contextFormat, onSourcePrepared: prepareContextSource, onIdentity: (id, pi) => { identity.modelSourceIdentity = id; identity.placementIdentity = pi; if (target.kind === 'primary') updateModel(modelId, { sourceFingerprint: id }); }, signal: metadataAbort.signal, modelId, fileName: file.name, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace, isStale, setProgress, settleLoadUi, onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel, loadSibling: (sibling, name) => { void loadFileRef.current?.(sibling, { kind: 'federated', modelId: crypto.randomUUID(), name, loadedAt: Date.now() }); }, onHandledEmpty: () => activity.completeWithoutModel(), onError: (code, message) => { updateModel(modelId, { loadState: 'error', loadError: message }); showLoadError(message, `city_model_${code.replace(/-/g, '_')}`); }, ...(options?.siteContextArrival ? { arrival: options.siteContextArrival } : {}) }); return;
  }

  if (!pointCloudFormat && (headFormat === 'ifc' || headIsZip(headBuf))) {
    b.format = 'ifc';
    if (headFormat === 'ifc') earlyScout?.attach({ modelId, fileName: file.name, trace, isCurrent, onFirstAppend: (ms) => { firstPaint.appendMs ??= ms; }, onFirstVisible: (ms) => { firstPaint.visibleMs ??= ms; } });
    else { if (!await localAdmission.admit(file.size)) return; earlyScout?.cancel(); }
  } else { earlyScout?.cancel(); }
  const acquired: AcquiredBuffer = pointCloudFormat
    ? { buffer: headBuf, view: new Uint8Array(headBuf), isShared: false }
    : streamingFileOoc
      ? { buffer: new ArrayBuffer(0), view: new Uint8Array(0), isShared: false }
      : await (earlyReadPromise ?? (fileReadStart = performance.now(), acquireFileBuffer(file, headFormat !== 'ifcx'))); // IFCX is JSON: never a SAB (#647)
  // The one source buffer; ArrayBuffer-only APIs copy at their call site (ingest/sourceBuffers.ts).
  let buffer: ArrayBuffer | SharedArrayBuffer = acquired.buffer;
  const fileReadMs = performance.now() - fileReadStart;
  trace.record('file.read', fileReadStart, fileReadStart + fileReadMs);
  const oocIdentity = b.oocSession.bindPlacementIdentity((identity) => {
    if (useViewerStore.getState().models.get(modelId)?.sourceFile === file) updateModel(modelId, { sourceContentHash: identity });
  }, isStale);
  if (oocIdentity) {
    identity.placementIdentity = oocIdentity.finally(() => trace.milestone('placement.identityReady'));
  } else if (!pointCloudFormat) {
    identity.placementIdentity = startLoadSourceIdentity(modelId, file, () => isStale(), acquired.view)
      .finally(() => trace.milestone('placement.identityReady'));
  }
  console.log(
    `[useIfc] File: ${file.name}, size: ${fileSizeMB.toFixed(2)}MB` +
      (pointCloudFormat
        ? ` — point cloud, streaming from Blob (no whole-file read)`
        : streamingFileOoc
          ? ` — streaming out-of-core from File (no contiguous SAB)`
          : `, read in ${fileReadMs.toFixed(0)}ms${acquired.isShared ? ' (streamed→SAB)' : ''}`),
  );

  let textureBitmaps: TextureBitmapStore | null = null;
  if (!pointCloudFormat && !streamingFileOoc) {
    // Only an archive pays the ArrayBuffer copy; the magic check reads `headBuf`.
    const zipContents = headIsZip(headBuf) ? await trace.span('source.unwrap', () => unwrapIfcZipWithResources(sourceArrayBuffer(buffer, 'source.zipInput'), localAdmission.archiveModelLimit())) : null;
    if (zipContents) buffer = zipContents.model;
    b.appearanceLoad = modelAppearanceAssets.begin(modelId);
    textureBitmaps = await b.appearanceLoad.decode(zipContents ?? NO_ARCHIVE_IMAGES);
  }

  b.loadedBufferByteLength = streamingFileOoc ? file.size : buffer.byteLength;
  const sourceKeyFingerprint = streamingFileOoc
    ? await trace.span('source.fingerprint', () => computeSourceFingerprintFromBlob(file))
    : trace.span('source.fingerprint', () => computeSourceFingerprint(new Uint8Array(buffer)));
  if (isStale()) return;
  identity.modelSourceIdentity = `${file.name}:${sourceKeyFingerprint.hex}`;
  if (target.kind === 'primary' && !options?.ifcxOverlays) updateModel(modelId, { sourceFingerprint: identity.modelSourceIdentity });
  b.format = pointCloudFormat ?? (streamingFileOoc ? 'ifc' : detectFormat(buffer instanceof ArrayBuffer ? buffer : headBuf));

  if (!serverUploadsEnabled() && b.format === 'ifc' && !await localAdmission.admit(b.loadedBufferByteLength)) return;
  if (geometryKernel.refuseSource(b.format, b.loadedBufferByteLength, { modelId, activity, onLoadError: options?.onLoadError })) { settleLoadUi(); return; }

  // The branches below share one context (`LoadBranchContext`, ingest/modelFinalize.ts).
  const branch: LoadBranchContext = { file, modelId, targetKind: target.kind, fileSizeMB, totalStartTime, wasHidden, trace, isStale, isCurrent,
    showLoadError, settleLoadUi, setProgress, updateModel, setGeometryResult, setIfcDataStore, finalize: finalizeModel };
  // LAS / LAZ point clouds: stream chunks straight to the renderer (ingest/pointCloudModelLoad.ts).
  if (b.format === 'las' || b.format === 'laz' || b.format === 'ply' || b.format === 'pcd' || b.format === 'e57' || b.format === 'pts' || b.format === 'xyz') {
    const { loadPointCloudModel } = await import('./pointCloudModelLoad.js'); if (isStale()) return; // lazy, like the IFCX and GLB branches: keeps their ingest code off the boot path
    await loadPointCloudModel({ ...branch, format: b.format, activity, setError, ownStreamCanceller: (cancel) => { b.cancelOwnedStream = cancel; } });
    return;
  }

  // IFCX files must be parsed client-side (server only supports IFC4 STEP)
  if (b.format === 'ifcx') {
    const { loadIfcxModel } = await import('./ifcxModelLoad.js'); if (isStale()) return;
    // An archive can reveal its IFCX format only after unwrapping.
    const frame = ifcxFrame ?? await joinLocalFrame(ctx);
    if (frame === null || isStale()) return;
    await loadIfcxModel({ ...branch, buffer, frame,
      overlays: options?.ifcxOverlays, holdLayerStack: options?.holdLayerStack, describeSession });
    return;
  }

  if (b.format === 'glb' && (await import('../../lib/site-context/site-context-glb.js')).isSiteContextGlbHead(headBuf)) { await (await import('./siteContextLoad.js')).loadSiteContextModel({ buffer, onSourcePrepared: prepareContextSource, modelId, fileName: file.name, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace, isStale, setProgress, settleLoadUi, onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel, loadSibling: (sibling, name) => { void loadFileRef.current?.(sibling, { kind: 'federated', modelId: crypto.randomUUID(), name, loadedAt: Date.now() }); }, ...(options?.siteContextArrival ? { arrival: options.siteContextArrival } : {}), onHandledEmpty: () => activity.completeWithoutModel(), onError: (code, message) => { updateModel(modelId, { loadState: 'error', loadError: message }); showLoadError(message, `site_context_${code.replace(/-/g, '_')}`); } }); return; } // before the generic GLB branch: a site-context GLB carries its own frame and semantics
  // GLB files: parse directly to MeshData (no data model, geometry only)
  if (b.format === 'glb') {
    const { loadGlbModel } = await import('./glbModelLoad.js');
    if (isStale()) return;
    await loadGlbModel({ ...branch, buffer, appearanceLoad: b.appearanceLoad });
    return;
  }
  if (b.format === '3dm') { await (await import('./rhinoLoad.js')).loadRhino3dmModel({ buffer, modelId, fileName: file.name, fileSizeMB, targetKind: target.kind, totalStartTime, wasHidden: wasHidden(), trace, signal: metadataAbort.signal, isStale, setProgress, settleLoadUi, onPrimary: (r) => { setGeometryResult(r.geometryResult); setIfcDataStore(r.dataStore); }, finalize: finalizeModel, onError: (code, message) => { updateModel(modelId, { loadState: 'error', loadError: message }); showLoadError(message, `rhino3dm_${code.replace(/-/g, '_')}`); } }); return; }  // awaited, never returned as a promise: the `finally` in `loadFile` aborts `metadataAbort`, which would cancel the read mid-flight.

  await loadWasmModel({
    ...ctx, headBuf, mergeLayersAtLoad, streamingFileOoc, textureBitmaps, sourceKeyFingerprint, fileReadMs, branch,
    opfsSizeEligible: (bytes) => !keepOpfsCopy && opfsSizeEligible(bytes),
    source: { get buffer() { return buffer; }, set buffer(next) { buffer = next; } },
  });
}

export interface LoadFailureContext {
  file: File | undefined;
  fileName: string;
  target: LoadTarget;
  modelId: string;
  options: ModelLoadOptions | undefined;
  /** Whether the load committed (a primary that failed before its reset left the open model alone). */
  initialized: boolean;
  loadStage: LoadStage;
  isStale(): boolean;
  activity: ReturnType<typeof createModelLoadActivity>;
  tryResourceRetry: ReturnType<typeof createResourceRetry>;
  updateModel: ViewerState['updateModel'];
  showLoadError: LoadFailureReporter;
  settleLoadUi(): void;
}

/** How `loadFile` ends when it throws outside the geometry stream (whose own catch settles in geometryStreamLoop.ts). */
export async function settleLoadFailure(ctx: LoadFailureContext, err: unknown): Promise<void> {
  const { file, fileName, target, modelId, options, initialized, loadStage, isStale, activity, tryResourceRetry, updateModel, showLoadError, settleLoadUi } = ctx;
  if (isStale()) return;
  const kind = classifyLoadError(err, 'ifc_model_load');

  // Resource-limit recovery — see tryResourceRetry. A failure that reaches
  // `loadFile`'s outer catch (not the streaming loop's inner one) still
  // qualifies, e.g. an allocation failure outside the stream.
  if (await tryResourceRetry(err, kind, 'ifc_model_load')) return;

  const friendly = formatLoadError(err, fileName, 'ifc_model_load');
  activity.error = friendly;
  if (target.kind === 'federated' || initialized) updateModel(modelId, { // a primary that failed before its reset left the open model alone
    loadState: 'error',
    loadError: friendly,
  });
  if (!await announceOrShowFailure(err, options?.ifcxOverlays ? undefined : file, isStale, () => showLoadError(friendly, kind))) return;
  // Flat, and enough to identify the failure WITHOUT a stack: a fetch
  // rejection ("Load failed" / "Failed to fetch") carries no frames of
  // ours, so `load_stage` + `error_type` + `online` are all the triage
  // signal there is. See errorCaptureProps in ../../lib/load-errors.ts.
  const capture = posthog.captureException(err, {
    context: 'ifc_model_load',
    ...errorCaptureProps(err, 'ifc_model_load'),
    load_stage: loadStage,
    is_retry: options?.isResourceRetry === true,
  });
  if (file) attachCapturedLoad(file, capture);
  settleLoadUi();
}
