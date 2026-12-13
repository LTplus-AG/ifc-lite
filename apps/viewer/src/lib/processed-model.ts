/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Request state shared by the viewer bootstrap and the page's processed-model URL.
 * The autoload hook takes each request and starts the canonical model-load lifecycle.
 */

import { assertProcessedModelHash, normalizeProcessedModelHash, processedModelSize, type ProcessedModelRef } from '@ifc-lite/server-client/processed-model';
import { getProcessingServerUrl, normalizeProcessingServerUrl, setProcessingServerUrl } from './processing-server';
import type { ProcessedFederationStart, ViewerRuntimeConfig } from './features/runtime-config';
import type { HostSavedView } from './host-view/host-view';
import { reportStartView } from './host-view/host-view-bridge';

export { getProcessingServerUrl, setProcessingServerUrl, serverUploadsEnabled } from './processing-server';

/** A stored result to open: the reference (`bytes` 0 when unknown) and the name to show. */
export interface ProcessedModelRequest extends ProcessedModelRef {
  /** Display name, e.g. the source file's name. */
  readonly name: string;
}

export interface OpenProcessedModelOptions {
  /** Processing server for this request and its Retry only. Omitted: the global server when the load runs. */
  serverUrl?: string;
}

/** A stored result and, when a request picked one, the processing server to ask for it (also on Retry). */
export type ProcessedModelSource = ProcessedModelRef & { readonly serverUrl?: string };

/** The normalized reference stored on a loaded model. Zero means the source size is unknown. */
export type ProcessedModelRecord = ProcessedModelSource & { readonly bytes: number };
export type FiledProcessedModelRequest = ProcessedModelRequest & Pick<ProcessedModelSource, 'serverUrl'>;
/** A federation of stored results to open together; its first slot is the primary model. */
export interface ProcessedFederationRequest extends ProcessedFederationStart { readonly kind: 'federation' }
/** What the viewer's loader takes: one model, or a federation. */
export type FiledProcessedRequest = FiledProcessedModelRequest | ProcessedFederationRequest;
export const isFederationRequest = (request: FiledProcessedRequest): request is ProcessedFederationRequest => 'kind' in request && request.kind === 'federation';
let pending: FiledProcessedRequest | null = null;
/** The configuration's `open.view`, bound to the request it came with (never copied into the model record). */
const startViews = new WeakMap<FiledProcessedRequest, HostSavedView>();
const listeners = new Set<() => void>();
const pendingListeners = new Set<() => void>();
/** A host asked for a model (`openProcessedModel`, or the configuration's start model); a model named in the page URL then yields. */
let hostRequested = false;
let pageRequestFiled = false;
type PageUrlParameter = 'processed' | 'model' | 'room';
const ignoredLogged = new Set<PageUrlParameter>();
const hostRequestListeners = new Set<() => void>();

/**
 * Open a model the processing server has already processed. Replaces the
 * model in the viewer, like any primary load. Throws on a hash that is not a
 * SHA-256, before anything is asked of the server.
 */
export function openProcessedModel(model: ProcessedModelRequest, options?: OpenProcessedModelOptions, view?: HostSavedView): void {
  const override = options?.serverUrl;
  const request = override == null ? normalizedRequest(model) : { ...normalizedRequest(model), serverUrl: normalizeProcessingServerUrl(override) };
  if (view) startViews.set(request, view);
  hostRequested = true;
  // A callback can unsubscribe or register a listener during notification.
  for (const listener of Array.from(hostRequestListeners)) listener();
  fileRequest(request);
}

/**
 * Open several stored results as one federation, replacing the model in the
 * viewer like any primary load. Throws on a slot hash that is not a SHA-256,
 * before anything is asked of the server.
 */
export function openProcessedFederation(federation: ProcessedFederationStart, view?: HostSavedView): void {
  const slots = federation.slots.map(slot => ({ ...slot, ...normalizedRequest(slot) }));
  hostRequested = true;
  for (const listener of Array.from(hostRequestListeners)) listener();
  const request: ProcessedFederationRequest = { kind: 'federation', id: federation.id, slots };
  if (view) startViews.set(request, view);
  fileRequest(request);
}

/** The saved view a taken request should open at once its models loaded, if the configuration named one. */
export function startViewOf(request: FiledProcessedRequest): HostSavedView | undefined {
  return startViews.get(request);
}

/**
 * Give a host request precedence over the processed URL, including a malformed link.
 * A model from the URL does not count as a host request.
 */
export function openProcessedModelFromUrl(result: ProcessedModelRequest | 'malformed'): 'malformed' | undefined {
  if (!pageUrlModelAllowed('processed')) return undefined;
  if (result === 'malformed') return result;
  const request = normalizedRequest(result);
  pageRequestFiled = true;
  fileRequest(request);
  return undefined;
}

/**
 * Whether a model named in the page URL (`?processed=`, `?model=`, or the
 * collaboration room of `?room=`) may load.
 * Not once a host has asked for one: the host's model wins, also when it was
 * asked for before the viewer mounted and is still waiting. The rule holds for
 * the page; each ignored parameter is logged once.
 */
export function pageUrlModelAllowed(parameter: PageUrlParameter): boolean {
  if (!hostRequested) return true;
  if (!ignoredLogged.has(parameter)) {
    ignoredLogged.add(parameter);
    console.info(`[viewer] ?${parameter}= in the page URL is ignored: the host asked for its own model`);
  }
  return false;
}

/** Tests only: forget host requests, the waiting request and the ignored-parameter log. */
export function resetProcessedModelRequestsForTests(): void {
  hostRequested = false;
  pageRequestFiled = false;
  ignoredLogged.clear();
  pending = null;
}

function normalizedRequest(model: ProcessedModelRequest): ProcessedModelRequest {
  const sha256 = assertProcessedModelHash(model.sha256);
  return { sha256, bytes: processedModelSize(model.bytes), name: (typeof model.name === 'string' && model.name.trim()) || 'model.ifc' };
}

/** Whether a server-meshed model is waiting for the viewer to take it. */
export function processedModelRequested(): boolean {
  if (pending) return true;
  if (hostRequested || pageRequestFiled || typeof window === 'undefined') return false;
  // A valid URL request is already waiting while trace setup or WebGPU delays autoload.
  return normalizeProcessedModelHash(new URLSearchParams(window.location?.search).get('processed')) !== null;
}

/** Observe the handoff from the request queue to the viewer's loader. */
export function onPendingProcessedModelChange(listener: () => void): () => void {
  pendingListeners.add(listener);
  return () => { pendingListeners.delete(listener); };
}

function fileRequest(request: FiledProcessedRequest): void {
  // Every request is filed here, so this is the one place a request still waiting to be taken is replaced:
  // its configured view ends now, as superseded ('dropped'), and never goes unanswered.
  if (pending && pending !== request && startViews.has(pending)) reportStartView({ state: 'dropped' });
  pending = request;
  for (const listener of pendingListeners) listener();
  for (const listener of Array.from(listeners)) listener();
}

/** Apply the host's startup settings and provide the mounted viewer's controls. */
export function applyProcessingConfig(
  config: Pick<ViewerRuntimeConfig, 'server' | 'open'> | undefined,
  initialModel?: FiledProcessedModelRequest,
) {
  if (config?.server) setProcessingServerUrl(config.server.url);
  // A configured view in a shape this viewer cannot read: the models still open, the host hears why.
  if (config?.open?.viewError && !initialModel) reportStartView({ state: 'refused', reason: 'invalid-view', error: config.open.viewError });
  // An explicit start model (`mountViewer({ processedModel })`) replaces the configured one, so its view ends here, as superseded.
  if (initialModel && (config?.open?.view || config?.open?.viewError)) reportStartView({ state: 'dropped' });
  const federation = effectiveFederation(config, initialModel);
  if (federation) {
    if (!getProcessingServerUrl()) console.error('[viewer config] open.federation requires server.url or VITE_IFC_SERVER_URL.');
    openProcessedFederation(federation, config?.open?.view);
    return { openProcessedModel: (m: ProcessedModelRequest, o?: OpenProcessedModelOptions) => openProcessedModel(m, o), setProcessingServerUrl };
  }
  const model = initialModel ?? config?.open?.processedModel;
  if (model) {
    if (!(initialModel?.serverUrl ?? getProcessingServerUrl())) {
      console.error('[viewer config] open.processedModel requires server.url or VITE_IFC_SERVER_URL.');
    }
    // The configured view belongs to the configured model, not to a start model the entry passed instead.
    openProcessedModel(model, { serverUrl: initialModel?.serverUrl }, initialModel ? undefined : config?.open?.view);
  }
  return { openProcessedModel: (m: ProcessedModelRequest, o?: OpenProcessedModelOptions) => openProcessedModel(m, o), setProcessingServerUrl };
}

/** The mounted viewer's side: take the waiting request, once. */
export function takeProcessedModelRequest(): FiledProcessedRequest | null {
  const request = pending;
  pending = null;
  if (request) for (const listener of pendingListeners) listener();
  return request;
}

/** Called when a request is filed; returns the unsubscribe. */
export function onProcessedModelRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}


/** Called for a valid host request before the viewer can consume it. */
export function onHostProcessedModelRequest(listener: () => void): () => void {
  hostRequestListeners.add(listener);
  return () => { hostRequestListeners.delete(listener); };
}

/**
 * Whether the open models are exactly what `request` opened: its primary is
 * open, and nothing else is (a file the user opened, replacing or joining).
 * A federation owns its slot ids; a single model owns only models of its hash.
 * The configuration's `open.view` applies only while this holds.
 */
export function requestStillShown(
  request: FiledProcessedRequest,
  models: Iterable<{ id: string; processedModel?: { sha256: string } }>,
): boolean {
  const list = [...models];
  if (isFederationRequest(request)) {
    // Identity is slot id AND hash, never hash alone: two slots may hold the same stored result.
    const slots = new Map(request.slots.map(slot => [slot.slot, slot.sha256]));
    const own = (model: { id: string; processedModel?: { sha256: string } }) => slots.has(model.id) && model.processedModel?.sha256 === slots.get(model.id);
    const primary = request.slots[0];
    return !!primary && list.some(model => model.id === primary.slot && own(model)) && list.every(own);
  }
  const id = processedModelId(request.sha256);
  return list.length > 0 && list.every(model => model.id === id && model.processedModel?.sha256 === request.sha256);
}

/**
 * What a start view would apply to: `none` when the open models are not the
 * request's (`requestStillShown`), `partial` with the slot ids that failed or
 * never started, else `complete`.
 */
export type StartViewScope = { state: 'complete' | 'none' } | { state: 'partial'; missingSlots: string[] };

export function startViewScope(
  request: FiledProcessedRequest,
  models: Iterable<{ id: string; processedModel?: { sha256: string }; loadState?: string }>,
): StartViewScope {
  let list = [...models];
  if (isFederationRequest(request)) {
    // A slot that failed before its stored result was read carries no hash to prove it is the request's.
    // It holds nothing a view could apply to, so it is left out here and listed among the missing slots.
    const slots = new Set(request.slots.map(slot => slot.slot));
    list = list.filter(model => !(model.loadState === 'error' && !model.processedModel && slots.has(model.id)));
  }
  if (!requestStillShown(request, list)) return { state: 'none' };
  // A single model whose load failed gets no view: the autoload reports it as failed.
  if (!isFederationRequest(request)) return list.some(model => model.loadState === 'error') ? { state: 'none' } : { state: 'complete' };
  const loaded = new Set(list.filter(model => model.loadState !== 'error').map(model => model.id));
  const missingSlots = request.slots.map(slot => slot.slot).filter(slot => !loaded.has(slot));
  return missingSlots.length ? { state: 'partial', missingSlots } : { state: 'complete' };
}

/** The model id a single processed model opens under: stable per stored result, so saved views find it again. */
export const processedModelId = (sha256: string): string => `processed:${sha256}`;

/**
 * The federation the viewer actually opens: the configured one, unless an
 * explicit start model (`mountViewer({ processedModel })`) overrides it. An
 * explicit start model wins over the configuration's; a federation over its
 * single-model fallback.
 */
export function effectiveFederation(
  config: Pick<ViewerRuntimeConfig, 'open'> | undefined,
  initialModel?: FiledProcessedModelRequest,
): ProcessedFederationStart | undefined {
  return initialModel ? undefined : config?.open?.federation;
}
