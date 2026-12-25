/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Running a graph inside the viewer.
 *
 * - External capabilities require independent host approval for this run.
 * - Every write lands in the viewer change set inside ONE undo batch
 *   (`bim.mutate.batchAsync`), so Ctrl+Z reverts the whole run.
 * - Tracked element sets live in `BrowserTrackingStore`, pinned to the
 *   active model's content hash.
 * - The memo cache survives between runs; `invalidateForExternalChange`
 *   drops it when the model changed under the graph (a user edit, a model
 *   load) — the graph's own writes are covered by the cache's write
 *   generation and must not clear it.
 */

import { showExportWarnings } from '@/sdk/adapters/export-warnings-notice';
import { prepareSandboxStepExport } from '@/sdk/sdk-step-writer';
import { parseCapabilities, type Capability } from '@ifc-lite/extensions';
import { runFlow, checkAvailability, type FlowData, type HostFeatures, type FlowDocument, type MemoCache, type RunLogEntry, type RunResult } from '@ifc-lite/flow';
import { BROWSER_FEATURES, AUTOMATION_FEATURES, createStandardRegistry, isExactExternalCapability, isExternalCapability, missingExternalGrants, invalidateGlobalIdIndex, referencedSecrets, type FlowHost } from '@ifc-lite/flow-nodes';
import { NativeReviewCaptures, readPortableReview } from '@ifc-lite/sdk/review';
import { liveReviewModels } from '../review/collect.js';
import { useViewerStore } from '@/store/index.js';
import type { BimContext } from '@ifc-lite/sdk';
import { RefusalError } from '../refusal.js';
import { rememberRunRefusal } from './run-refusals';
import { publishFlowParamDefs } from './param-kinds.js';
import { BrowserTrackingStore } from './persistence.js';
import { createViewerBcfWriteGateway } from '../bcf-publication/flow-gateway.js';
import { detailedFlowRefusal, flowError, flowRefusal, flowRefusalFrom, unavailableNodes } from './flow-refusals';

/** BCF write nodes share the viewer's durable publication outbox (#6896). */
const bcfWrites = createViewerBcfWriteGateway();

let registry: ReturnType<typeof createStandardRegistry> | undefined;

/** The standard registry, built once per page. */
export function flowRegistry(): ReturnType<typeof createStandardRegistry> {
  if (!registry) {
    const created = createStandardRegistry();
    registry = created;
    publishFlowParamDefs(type => created.get(type)?.params);
  }
  return registry;
}

let aiNodesLoaded: Promise<void> | undefined;

/**
 * The AI nodes (`@ifc-lite/flow-nodes/ai`) load with the Flow panel or the
 * first graph that uses them, not with the page: register them before a
 * palette, preflight or run needs their definitions.
 */
export function ensureFlowAiNodes(): Promise<void> {
  aiNodesLoaded ??= import('@ifc-lite/flow-nodes/ai').then(({ aiNodes }) => {
    const registry = flowRegistry();
    for (const def of aiNodes) if (!registry.has(def.type)) registry.register(def);
  }).catch((error: unknown) => {
    aiNodesLoaded = undefined;
    throw error;
  });
  return aiNodesLoaded;
}

export interface ViewerRunInput {
  readonly doc: FlowDocument;
  /** Exact hosts approved by the viewer for this invocation only. */
  readonly networkGrants?: readonly Capability[];
  readonly bim: BimContext;
  /** Model content hash the tracked sets are pinned to (`sourceContentHash`), or the model id. */
  readonly pin: string;
  readonly cache: MemoCache;
  readonly inputs?: Readonly<Record<string, unknown>>;
  readonly signal?: AbortSignal;
  /** Entity-table access for `table.joinByKey`'s tag/property strategies — see `viewer-tables.ts`. */
  readonly tables?: FlowHost['tables'];
  /** Loads a model for `model.openFromSource` through `addModel` — see `open-model.ts`. */
  readonly openModel?: FlowHost['openModel'];
  readonly automation?: FlowHost['automation'];
  /** The Assistant's model as the run's AI service (`lib/flow/ai-host.ts`); AI nodes are unavailable without it. */
  readonly ai?: FlowHost['ai'];
  /** Resume after a review: the outputs restored from the approved checkpoint (`RunOptions.resume`). */
  readonly resume?: ReadonlyMap<string, ReadonlyMap<string, FlowData>>;
}

export class FlowCapabilityError extends RefusalError {
  constructor(readonly problems: readonly string[]) {
    super(flowRefusal('capabilities', { details: problems.join('; ') }));
    this.name = 'FlowCapabilityError';
  }
}

/**
 * The browser has no `process.env` and must never persist a secret, so
 * `HostFeatures.secrets` is always empty here (`BROWSER_FEATURES`). A graph
 * that references `{{secret:NAME}}` anywhere would otherwise interpolate
 * nothing (or fail deep inside a node, after other nodes already ran) — this
 * is the viewer's own pre-flight check, thrown BEFORE `runFlow` starts, so
 * the failure is reported up front like `FlowCapabilityError` rather than
 * mid-run (#5167 phase 3.5). The CLI/MCP entry points never hit this class:
 * their `HostFeatures.secrets` reflects the real environment, and their own
 * `validateSecretReferences` runs the equivalent check against it.
 */
export class FlowSecretUnavailableError extends RefusalError {
  constructor(readonly names: readonly string[]) {
    super(flowRefusal('secrets', { names: names.join(', ') }));
    this.name = 'FlowSecretUnavailableError';
  }
}

function rejectViewerSecrets(doc: FlowDocument): void {
  const names = [...new Set(referencedSecrets(doc).map((r) => r.name))];
  if (names.length > 0) throw new FlowSecretUnavailableError(names);
}

export type ConfirmFlowHost = (hostname: string, signal: AbortSignal) => Promise<boolean>;

/** Called on the cloned run document before claiming a review checkpoint (#13715). */
export async function approveFlowHosts(doc: FlowDocument, signal: AbortSignal, confirm?: ConfirmFlowHost): Promise<Capability[]> {
  const parsed = parseCapabilities(doc.capabilities);
  if (!parsed.ok) throw new FlowCapabilityError(parsed.errors.map((e) => e.message));
  const requests = parsed.value.filter(isExternalCapability);
  if (requests.length) rejectViewerSecrets(doc);
  if (requests.some(cap => cap.scope !== 'network' || !isExactExternalCapability(cap))) {
    throw flowError('exactHosts');
  }
  const approved = new Map<string, Capability>();
  for (const cap of requests) {
    const host = cap.target?.raw.toLowerCase();
    if (!host || !confirm) throw flowError('networkApproval');
    if (approved.has(host)) continue;
    signal.throwIfAborted();
    if (!await confirm(host, signal)) throw flowError('networkDenied', { host });
    signal.throwIfAborted();
    approved.set(host, cap);
  }
  return [...approved.values()];
}

export async function runFlowInViewer(input: ViewerRunInput): Promise<RunResult> {
  const parsed = parseCapabilities(input.doc.capabilities);
  if (!parsed.ok) throw new FlowCapabilityError(parsed.errors.map((e) => e.message));
  rejectViewerSecrets(input.doc);
  const approved = (input.networkGrants ?? []).filter(cap => cap.scope === 'network' && isExactExternalCapability(cap));
  const missing = missingExternalGrants(parsed.value, approved);
  if (missing.length) throw new RefusalError(detailedFlowRefusal(`Flow capability denied: ${missing.map(cap => cap.raw).join(', ')}`, 'capabilityDenied', { capability: missing.map(cap => cap.raw).join(', ') }));

  const captures = new NativeReviewCaptures();
  const host: FlowHost = {
    bim: input.bim,
    grants: parsed.value,
    // External requests are approved above. Keep network.ai for the separate AI service.
    networkGrants: parsed.value,
    onExportWarnings: showExportWarnings,
    defaultModelId: input.bim.model.activeId() ?? undefined,
    bcfWrites,
    review: { snapshot(request) {
      if (request.savedAnalysisRuns === undefined && request.savedValidationReports === undefined) {
        throw flowError('reviewSnapshot');
      }
      return readPortableReview(captures, liveReviewModels, request, id => !!useViewerStore.getState().models.get(id)?.ifcDataStore);
    } },
    ...(input.tables ? { tables: input.tables } : {}),
    ...(input.openModel ? { openModel: input.openModel } : {}),
    ...(input.automation ? { automation: input.automation } : {}),
    ...(input.ai ? { ai: input.ai } : {}),
  };
  if (input.doc.nodes.some((n) => n.type.startsWith('ai.'))) await ensureFlowAiNodes();
  const features = viewerFlowFeatures(!!input.automation, !!input.ai);
  // Restored nodes do not run again, so a replayed AI proposal needs no AI service.
  const unavailable = checkAvailability(input.doc, flowRegistry(), features, { inputs: input.inputs, restored: new Set(input.resume?.keys()) })
    .filter((n) => !input.resume?.has(n.nodeId) && (n.status === 'unknown' || n.status === 'unavailable'));
  if (unavailable.length) throw unavailableNodes(unavailable);
  // Flow script nodes use the synchronous SDK inside their QuickJS VM.
  if (parsed.value.some(({ scope, action }) => scope === 'export' && action === 'create') &&
    input.doc.nodes.some(({ type, id }) => (type === 'script.run' || type === 'script.list') && !input.resume?.has(id))) {
    await prepareSandboxStepExport();
    input.signal?.throwIfAborted();
  }
  const tracking = new BrowserTrackingStore(input.doc.id, input.pin);
  const result = await input.bim.mutate.batchAsync(`flow:${input.doc.name}`, () =>
    runFlow(input.doc, {
      host,
      registry: flowRegistry(),
      features,
      cache: input.cache,
      tracking,
      inputs: input.inputs,
      signal: input.signal,
      resume: input.resume,
      onError: (entry, error) => {
        const refused = flowRefusalFrom(error);
        if (refused.message) rememberRunRefusal(entry, refused);
      },
    }),
  );
  // The model was written but the sets were not saved: the next run would
  // not know these elements exist. That is a failed run, not a green one.
  if (tracking.persistError === undefined) return result;
  const refused = flowRefusal('trackingNotSaved', { reason: tracking.persistError });
  const entry: RunLogEntry = { nodeId: TRACKING_NODE_ID, laneKey: null, level: 'error', message: refused.reason };
  rememberRunRefusal(entry, refused);
  return { ...result, ok: false, log: [...result.log, entry] };
}

export function viewerFlowFeatures(automation: boolean, ai = false): HostFeatures {
  return { ...BROWSER_FEATURES, backend: new Set([...BROWSER_FEATURES.backend, 'review', ...(automation ? AUTOMATION_FEATURES : []), ...(ai ? ['ai'] : [])]) };
}

/** Log entries about the tracking store itself carry this in place of a node id. */
export const TRACKING_NODE_ID = '(tracking)';

/** The model changed under the graph: drop memos and the GlobalId index. */
export function invalidateForExternalChange(bim: BimContext, cache: MemoCache): void {
  cache.invalidate();
  invalidateGlobalIdIndex(bim);
}
