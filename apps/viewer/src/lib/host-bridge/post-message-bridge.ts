/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The window-message bridge for a host that embeds a stock build (the hosted
 * entry keeps no `ViewerHandle` a host page could call). Lazy: loaded only
 * when the configuration names `host.origin`.
 *
 * Everything goes to the embedding window (the parent frame, else the opener)
 * at exactly `host.origin`, never `*`, and only messages from that window and
 * origin are read. Messages out: `{ source: 'ifc-lite-viewer', version: 1, type, payload }`
 * with type `ready`, `start-view`, `view-saved`, `clash-run`, `clash-decision` or `reply`.
 * Messages in: `{ target: 'ifc-lite-viewer', id, type, payload }` with type
 * `apply-view`, `capture-view` or `apply-clash-decisions`; each is answered
 * with a `reply` carrying the same `id`.
 */

import type { ProcessedFederationStart, ViewerHostBridgeConfig } from '../features/runtime-config';
import type { HostSavedView } from '../host-view/host-view';
import { onStartView, type HostViewApplyReport, type HostViewSavedListener } from '../host-view/host-view-bridge';
import type { ClashRunCompleteListener, ClashRunListenerOptions } from '../clash/host-run-listeners';
import type { ClashDecisionInput, ClashDecisionListener } from '../clash/host-decisions';

/** The handle calls the bridge uses (a `ViewerHandle` has them all). */
export interface BridgedHandle {
  applyView(view: HostSavedView): Promise<HostViewApplyReport>;
  captureView(): Promise<HostSavedView>;
  onViewSaved(listener: HostViewSavedListener): () => void;
  onClashRunComplete(listener: ClashRunCompleteListener, options?: ClashRunListenerOptions): () => void;
  onClashDecision(listener: ClashDecisionListener, options?: ClashRunListenerOptions): () => void;
  applyClashDecisions(decisions: readonly ClashDecisionInput[]): number;
}

export interface BridgeEnvironment {
  /** The embedding window; null when the viewer is not embedded. */
  target: { postMessage(message: unknown, targetOrigin: string): void } | null;
  listen(listener: (event: { origin: string; source: unknown; data: unknown }) => void): () => void;
}

export const BRIDGE_SOURCE = 'ifc-lite-viewer';

function defaultEnvironment(): BridgeEnvironment {
  const target = window.parent !== window ? window.parent : (window.opener as Window | null);
  return {
    target,
    listen: (listener) => {
      const handler = (event: MessageEvent) => listener(event);
      window.addEventListener('message', handler);
      return () => window.removeEventListener('message', handler);
    },
  };
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

type RequestType = 'apply-view' | 'capture-view' | 'apply-clash-decisions';

/**
 * Every request the viewer answers: the payload shape it takes (checked
 * before anything runs; a mismatch is an error reply, never a default) and
 * what it does. Each result says what was applied and what was skipped, and why.
 */
const REQUESTS: Record<RequestType, { check: (payload: unknown) => string | null; run: (handle: BridgedHandle, payload: unknown) => unknown }> = {
  'apply-view': {
    check: (payload) => (isRecord(payload) ? null : 'payload must be a saved view object'),
    // The view itself is checked by applyView (a HostViewError names the member); the result is its report.
    run: (handle, payload) => handle.applyView(payload as HostSavedView),
  },
  'capture-view': {
    check: (payload) => (payload === undefined ? null : 'takes no payload'),
    run: (handle) => handle.captureView(),
  },
  'apply-clash-decisions': {
    check: (payload) => (Array.isArray(payload) ? null : 'payload must be a list of decisions'),
    // All or nothing: a malformed entry refuses the whole list, naming each one.
    run: (handle, payload) => ({ written: handle.applyClashDecisions(payload as ClashDecisionInput[]) }),
  },
};

/** Start the bridge; returns its stop. A viewer that is not embedded starts none. */
export function startHostBridge(
  host: ViewerHostBridgeConfig,
  handle: BridgedHandle,
  federation: ProcessedFederationStart | undefined,
  /** The stored-result hash of an open model, to pin a slot only when id and hash both match. */
  hashOf: (modelId: string) => string | null,
  env: BridgeEnvironment = defaultEnvironment(),
): () => void {
  const { target } = env;
  if (!target) {
    console.warn('[host bridge] host.origin is set but the viewer is not embedded; no bridge started');
    return () => {};
  }
  const post = (type: string, payload: unknown) => {
    try {
      target.postMessage({ source: BRIDGE_SOURCE, version: 1, type, payload }, host.origin);
    } catch (error) {
      console.error(`[host bridge] could not post ${type}`, error);
    }
  };
  // A federation's slots pin their sha256: each run document then names the slot and the exact model version.
  const slots = new Map((federation?.slots ?? []).map((slot) => [slot.slot, slot]));
  const options: ClashRunListenerOptions = {
    delivery: host.clashRuns ?? 'on-submit',
    resolveSlot: (model) => {
      // Slot id AND hash: a model under a slot id that holds another result is not that slot's version.
      const slot = slots.get(model.id);
      return slot && hashOf(model.id) === slot.sha256 ? { slot: slot.slot, sha256: slot.sha256, label: slot.label } : null;
    },
  };
  const stops = [
    handle.onViewSaved((event) => post('view-saved', event.ok ? { ok: true, view: event.view, unnamedElements: event.unnamedElements } : { ok: false, error: event.error.message })),
    (onStartView((outcome) => post('start-view', outcome)), () => onStartView(null)),
    // missingSlots: configured slots the run did not cover (failed, not started), so a partial run never reads as complete.
    handle.onClashRunComplete((event) => post('clash-run', event.ok
      ? { ok: true, document: event.documentV2 ?? event.document, missingSlots: [...slots.keys()].filter((id) => !event.document.manifest.slots.some((s) => s.slot === id)) }
      : { ok: false, error: event.error.message }), options),
    handle.onClashDecision((event) => post('clash-decision', event), options),
    env.listen((event) => {
      if (event.source !== target || event.origin !== host.origin) return;
      const data = event.data;
      // Only messages addressed to the viewer are answered; everything else on the window is someone else's.
      if (!isRecord(data) || data.target !== BRIDGE_SOURCE) return;
      const validId = (typeof data.id === 'string' && data.id.length > 0 && data.id.length <= 128) || (typeof data.id === 'number' && Number.isFinite(data.id));
      const id = validId ? data.id : null;
      const refuse = (error: string) => post('reply', { id, ok: false, error });
      if (!validId) return refuse('id must be a non-empty string (at most 128 characters) or a finite number');
      const request = typeof data.type === 'string' && Object.hasOwn(REQUESTS, data.type) ? REQUESTS[data.type as RequestType] : null;
      // typeof for anything but a string: JSON.stringify throws on a BigInt, and every request must get its reply.
      if (!request) return refuse(`unknown message type ${typeof data.type === 'string' ? JSON.stringify(data.type) : typeof data.type}`);
      const shapeError = request.check(data.payload);
      if (shapeError) return refuse(`${String(data.type)}: ${shapeError}`);
      void Promise.resolve().then(() => request.run(handle, data.payload)).then(
        (result) => post('reply', { id, ok: true, result }),
        (error: unknown) => refuse(message(error)),
      );
    }),
  ];
  post('ready', { clashRuns: options.delivery });
  return () => { for (const stop of stops) stop(); };
}
