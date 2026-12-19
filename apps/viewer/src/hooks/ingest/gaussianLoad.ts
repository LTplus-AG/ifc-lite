/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { GeometryResult } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { GaussianReadiness, Renderer } from '@ifc-lite/renderer';
import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { useViewerStore, type FederatedModel } from '@/store';
import { identifyLoadedPlacementSource } from '@/lib/model-placement/loaded-source-identity';
import { frameModels } from '@/lib/model-placement/scene';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import type { CaptureFailureCode } from '@/lib/analytics-capture-events';
import type { GaussianAdmission } from './gaussianAdmission.js';
import type { GaussianLoadOutcome, ModelLoadOptions } from '../modelLoadOptions.js';
import { gaussianAdmissionEnabled, showcaseGaussianPlacement } from './gaussianAdmissionPolicy.js';
import { declaredGaussianUpAxis } from './gaussianCaptureFrame.js';
import { adoptGaussianAsset, forgetPendingGaussianAsset, uploadInGaussianFrame } from './gaussianAssets.js';
import {
  gaussianModelShell, inMemoryGaussianCapture, prepareGaussianCapture, uploadGaussianCapture, type GaussianSplatModel, type GaussianUploadCapture,
} from './gaussianIngest.js';
import { captureLoadFailure, captureRefusal, type CaptureRefusal } from './gaussianRefusals.js';
import { reserveSceneSplats } from './gaussianSceneBudget.js';
import { reportCaptureLoad } from './gaussianTelemetry.js';
import { openGaussianCaptureRows, type decodeGaussianInWorker } from './gaussianWorker.js';
import { LOAD_COMPLETE } from '../modelLoadCanceller.js';
import { RENDERER_START_MS, webGPUUnavailable } from '../useWebGPU.js';

const FORMAT_LABEL: Readonly<Record<GaussianSplatModel['format'], string>> = { splat: '.splat', 'gaussian-ply': 'Gaussian PLY', 'gltf-splat': 'glTF Gaussian' };

export interface GaussianLoadContext {
  file: File;
  admission: Exclude<GaussianAdmission, { kind: 'ordinary' }>;
  target: { kind: 'primary' | 'federated'; visible?: boolean };
  modelId: string;
  /** Caller/user placement and credit; admission itself is the build's (`gaussianAdmissionEnabled`). */
  options?: Pick<ModelLoadOptions, 'gaussianPlacement' | 'gaussianUpAxis' | 'gaussianAttribution' | 'gaussianReplacingModelId' | 'onGaussianBudgetReserved'>;
  /** The load's own cancellation: it terminates the decoder worker and the upload. */
  signal: AbortSignal;
  isCurrent(): boolean;
  /** Called once the capture passes every refusal; a primary resets the viewer here, not before. */
  begin(): void;
  showLoadError(message: string, code: string): void;
  /** Ends this load's share of the shared load UI, with its terminal progress (L2). */
  settleLoadUi(progress?: { phase: string; percent: number } | null): void;
  finalize(dataStore: IfcDataStore, geometryResult: GeometryResult, schemaVersion: 'IFC4',
    patch: { gaussianSplat: GaussianSplatModel; loadPath: 'gaussian' }): Promise<void>;
  /** In-process decoder seam for tests; production streams rows from the dedicated worker (#9018). */
  decode?: typeof decodeGaussianInWorker;
}

/**
 * Gaussian PLY/.splat/glTF (KHR_gaussian_splatting) through the canonical loader (#8565/#8568): admission
 * and launch limits -> renderer readiness -> scene budget -> worker decode ->
 * normalized upload -> store publication. Every exit before adoption leaves no
 * worker, renderer asset, budget hold or model-index reservation; a superseded
 * load writes no UI or store state. Each settled load reports content-free
 * diagnostics (outcome, code, format, size and splat buckets).
 */
export async function loadGaussianCapture(ctx: GaussianLoadContext): Promise<GaussianLoadOutcome> {
  let failure: { code: CaptureFailureCode; refused: boolean } | undefined;
  let outcome: GaussianLoadOutcome = 'failed';
  try {
    outcome = await runGaussianCapture(ctx, (code, refused) => { failure = { code, refused }; });
    return outcome;
  } finally {
    reportCaptureLoad({
      outcome: outcome === 'failed' ? (failure?.refused ? 'refused' : 'failed') : outcome,
      code: failure?.code ?? 'gaussian_load_failed',
      format: ctx.admission.format ?? 'gaussian-ply', bytes: ctx.file.size,
      count: ctx.admission.kind === 'capture' ? ctx.admission.count
        : ctx.admission.breach?.limit === 'capture-splats' ? ctx.admission.breach.count : undefined,
    });
  }
}

async function runGaussianCapture(ctx: GaussianLoadContext, noteFailure: (code: CaptureFailureCode, refused: boolean) => void): Promise<GaussianLoadOutcome> {
  const store = useViewerStore.getState();
  let begun = false;
  const fail = (message: string, code: CaptureFailureCode, refused = false): GaussianLoadOutcome => {
    noteFailure(code, refused);
    ctx.showLoadError(message, code);
    if (begun && ctx.target.kind === 'primary') store.updateModel(ctx.modelId, { loadState: 'error', loadError: message });
    ctx.settleLoadUi();
    return 'failed';
  };
  const refuse = ({ message, code }: CaptureRefusal) => fail(message, code, true);
  // The kill switch refuses every capture, well formed or not, before decoding.
  if (!gaussianAdmissionEnabled()) return refuse(captureRefusal({ kind: 'disabled' }));
  if (ctx.admission.kind === 'invalid') {
    return refuse(ctx.admission.breach ? captureRefusal({ kind: 'limit', breach: ctx.admission.breach })
      : { message: ctx.admission.reason, code: 'gaussian_invalid_input' });
  }
  const deadline = performance.now() + RENDERER_START_MS; // one limit for the mount and the start
  const renderer = getGlobalRenderer() ?? await mountedRenderer(ctx, deadline);
  if (cancelled(ctx)) return 'cancelled';
  // The viewer has a renderer only on a WebGPU device; captures need nothing less.
  if (!renderer) return refuse(captureRefusal(webGPUUnavailable() ? { kind: 'webgpu' } : { kind: 'renderer', state: 'initializing' }));
  const readiness = await settledReadiness(ctx, renderer, deadline);
  if (cancelled(ctx)) return 'cancelled';
  if (readiness.state !== 'blocked' || readiness.upstream === 'missing') {
    return refuse(captureRefusal({ kind: 'renderer', state: readiness.state }));
  }
  // A primary replaces every open model, so its budget counts an empty scene (plus other loads' holds).
  const scene = ctx.target.kind === 'primary' ? new Map<string, FederatedModel>() : useViewerStore.getState().models;
  const budget = reserveSceneSplats(ctx.admission.count, scene, ctx.options?.gaussianReplacingModelId, ctx.modelId);
  if (!budget.ok) return refuse(captureRefusal({ kind: 'scene', total: budget.total, limit: budget.limit }));
  let transferred = false;
  try {
    ctx.begin();
    begun = true;
    if (ctx.options?.gaussianReplacingModelId && ctx.options.onGaussianBudgetReserved) {
      ctx.options.onGaussianBudgetReserved(budget.release);
      transferred = true;
    }
    // Reload owns its logical scene share through the swap, including the
    // fingerprint await after publication. Ordinary loads release on adoption.
    return await decodeAndPublish(ctx, ctx.admission.format, renderer, readiness.generation,
      () => { if (!transferred) budget.release(); }, fail);
  } finally {
    if (!transferred) budget.release();
  }
}

/** After every refusal: decode, upload, publish. `releaseBudget` once the store counts the capture. */
async function decodeAndPublish(
  ctx: GaussianLoadContext, format: GaussianSplatModel['format'], renderer: Renderer, generation: number,
  releaseBudget: () => void, fail: (message: string, code: CaptureFailureCode) => GaussianLoadOutcome,
): Promise<GaussianLoadOutcome> {
  const store = useViewerStore.getState();
  const splats = renderer.gaussianSplats;
  store.setProgress({ phase: `Decoding ${FORMAT_LABEL[format]} capture`, percent: 10 });
  let upload: Awaited<ReturnType<typeof uploadGaussianCapture>>;
  let closeCapture = () => {};
  try {
    // The decoded capture stays in the worker; the renderer pulls placed slices of it (#9018).
    let capture: GaussianUploadCapture;
    if (ctx.decode) capture = inMemoryGaussianCapture(prepareGaussianCapture(await ctx.decode(ctx.file, ctx.signal)));
    else {
      const opened = await openGaussianCaptureRows(ctx.file, ctx.signal);
      closeCapture = opened.close;
      capture = opened;
    }
    if (!ctx.isCurrent()) return 'cancelled';
    store.setProgress({ phase: 'Uploading Gaussian capture', percent: 70 });
    upload = await uploadInGaussianFrame(splats, frame => uploadGaussianCapture({
      modelId: ctx.modelId, format, capture, splats, generation,
      currentGeneration: () => blockedGeneration(renderer), models: () => useViewerStore.getState().models,
      visible: ctx.target.visible ?? true, signal: ctx.signal, isCurrent: ctx.isCurrent,
      upAxis: ctx.options?.gaussianUpAxis ?? declaredGaussianUpAxis(format),
      frame,
      placement: ctx.options?.gaussianPlacement ?? showcaseGaussianPlacement(), attribution: ctx.options?.gaussianAttribution,
    }));
  } catch (error) {
    // A superseded or cancelled load: its canceller or successor owns the UI.
    if (!ctx.isCurrent()) return 'cancelled';
    return fail(captureLoadFailure(error instanceof Error ? error.message : String(error)), 'gaussian_load_failed');
  } finally {
    closeCapture(); // a decode the renderer never read ends here
  }
  if (!upload) return ctx.isCurrent() ? 'failed' : 'cancelled';
  const shell = gaussianModelShell(ctx.file.size);
  try {
    await ctx.finalize(shell.dataStore, shell.geometryResult, 'IFC4', { gaussianSplat: upload.record, loadPath: 'gaussian' });
  } catch (error) {
    forgetPendingGaussianAsset(splats, upload.record.handle);
    upload.rollback();
    throw error;
  }
  if (useViewerStore.getState().models.get(ctx.modelId)?.gaussianSplat?.handle !== upload.record.handle) {
    forgetPendingGaussianAsset(splats, upload.record.handle);
    upload.rollback(); // Finalization declined: superseded before publication.
    return ctx.isCurrent() ? 'failed' : 'cancelled';
  }
  adoptGaussianAsset(ctx.modelId, upload.record.handle, splats, upload.rows);
  upload.commit();
  releaseBudget(); // The store now counts this capture's splats.
  if (!ctx.isCurrent()) return 'cancelled';
  const fingerprint = await computeSourceFingerprintFromBlob(ctx.file);
  if (!ctx.isCurrent()) return 'cancelled';
  if (useViewerStore.getState().models.has(ctx.modelId)) {
    store.updateModel(ctx.modelId, { sourceFingerprint: `${ctx.file.name}:${fingerprint.hex}`, loadFormat: format });
    void identifyLoadedPlacementSource(ctx.modelId, ctx.file);
  }
  // A primary capture, or one opened into an empty scene, has no other framing.
  if (ctx.target.kind === 'primary' || useViewerStore.getState().models.size === 1) {
    try { frameModels([ctx.modelId]); } catch { /* swallow-ok: bounds pending; user can fit later */ }
  }
  ctx.settleLoadUi(LOAD_COMPLETE);
  return ctx.isCurrent() ? 'completed' : 'cancelled';
}

const cancelled = (ctx: GaussianLoadContext) => !ctx.isCurrent() || ctx.signal.aborted;

/**
 * The load mounts the viewport, so on a cold viewer the renderer registers only after the load starts
 * (#14218). This waits for that registration; `settledReadiness` then judges the renderer's own state.
 */
async function mountedRenderer(ctx: GaussianLoadContext, deadline: number): Promise<Renderer | null> {
  if (webGPUUnavailable()) return null; // nothing to wait for, so nothing to fetch
  // Lazy, as everywhere else: the snapshot loader stays out of the startup bundle.
  const { waitRendererReady } = await import('../sceneSnapshotLoad.js');
  await waitRendererReady(() => cancelled(ctx) || webGPUUnavailable() || getGlobalRenderer() !== null, deadline - performance.now());
  return getGlobalRenderer();
}

/**
 * Wait out initialization only; loss and disposal are reported, not awaited. A hung start ends with the
 * load or at `deadline` (#14242), still reported as initializing.
 */
async function settledReadiness(ctx: GaussianLoadContext, renderer: Renderer, deadline: number): Promise<GaussianReadiness> {
  if (renderer.getGaussianReadiness().state === 'initializing') {
    let settled = false;
    const finish = () => { settled = true; }; // a failure is reported by getGaussianReadiness() below
    const start = renderer.whenReady().then(finish, finish);
    // Polled: a load can stop being current without its signal aborting.
    while (!settled && !cancelled(ctx) && performance.now() < deadline) {
      await Promise.race([start, new Promise<void>(resolve => { setTimeout(resolve, 50); })]);
    }
  }
  return renderer.getGaussianReadiness();
}

function blockedGeneration(renderer: Renderer): number | undefined {
  const readiness = renderer.getGaussianReadiness();
  return readiness.state === 'blocked' ? readiness.generation : undefined;
}
