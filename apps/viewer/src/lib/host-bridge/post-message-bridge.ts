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
 *
 * That is protocol version 1, kept unchanged while it is deprecated. The
 * types, schemas and rules are `@ifc-lite/host-protocol`'s. Version 2: a
 * `hello` from the same window and origin, with a `MessagePort`, opens a
 * connection on that port (port-endpoint.ts); events then go there instead.
 */

import type { ProcessedFederationStart, ViewerHostBridgeConfig } from '../features/runtime-config';
import type { HostSavedView } from '../host-view/host-view';
import { onStartView, type HostViewApplyReport, type HostViewSavedListener } from '../host-view/host-view-bridge';
import type { ClashRunCompleteListener, ClashRunListenerOptions } from '../clash/host-run-listeners';
import type { ClashDecisionInput, ClashDecisionListener } from '../clash/host-decisions';
import { CAPABILITY_IDS, readRequest, VIEWER_TAG, type EventPayloads, type EventType, type PortLike, type RequestType } from '@ifc-lite/host-protocol';
import { createPortEndpoint } from './port-endpoint';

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
  /** `ports`: what the message transferred (a version 2 hello carries its port). */
  listen(listener: (event: { origin: string; source: unknown; data: unknown; ports?: readonly PortLike[] }) => void): () => void;
}

export const BRIDGE_SOURCE = VIEWER_TAG;

function defaultEnvironment(): BridgeEnvironment {
  const target = window.parent !== window ? window.parent : (window.opener as Window | null);
  return {
    target,
    listen: (listener) => {
      // A DOM MessagePort is a PortLike at runtime; its handler's event type is wider than the protocol needs.
      const handler = (event: MessageEvent) => listener({ origin: event.origin, source: event.source, data: event.data, ports: event.ports as readonly unknown[] as readonly PortLike[] });
      window.addEventListener('message', handler);
      return () => window.removeEventListener('message', handler);
    },
  };
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What every request does, once `readRequest` checked its id, type and
 * payload shape (a mismatch is an error reply, never a default). Each result
 * says what was applied and what was skipped, and why.
 */
const REQUESTS: Record<RequestType, (handle: BridgedHandle, payload: unknown) => unknown> = {
  // The view itself is checked by applyView (a HostViewError names the member); the result is its report.
  'apply-view': (handle, payload) => handle.applyView(payload as HostSavedView),
  'capture-view': (handle) => handle.captureView(),
  // All or nothing: a malformed entry refuses the whole list, naming each one.
  'apply-clash-decisions': (handle, payload) => ({ written: handle.applyClashDecisions(payload as ClashDecisionInput[]) }),
};

let warnedV1 = false;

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
  const endpoint = createPortEndpoint({
    capabilities: CAPABILITY_IDS,
    clashRuns: host.clashRuns ?? 'on-submit',
    run: (type, payload) => REQUESTS[type](handle, payload),
  });
  // An event goes on the open connection, else (version 1) to the window.
  const emit = <T extends EventType>(type: T, payload: EventPayloads[T]) => { if (!endpoint.send(type, payload)) post(type, payload); };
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
    handle.onViewSaved((event) => emit('view-saved', event.ok ? { ok: true, view: event.view, unnamedElements: event.unnamedElements } : { ok: false, error: event.error.message })),
    (onStartView((outcome) => emit('start-view', outcome)), () => onStartView(null)),
    // missingSlots: configured slots the run did not cover (failed, not started), so a partial run never reads as complete.
    handle.onClashRunComplete((event) => emit('clash-run', event.ok
      ? { ok: true, document: event.documentV2 ?? event.document, missingSlots: [...slots.keys()].filter((id) => !event.document.manifest.slots.some((s) => s.slot === id)) }
      : { ok: false, error: event.error.message }), options),
    handle.onClashDecision((event) => emit('clash-decision', event), options),
    env.listen((event) => {
      if (event.source !== target || event.origin !== host.origin) return;
      const data = event.data;
      // Only messages addressed to the viewer are answered; everything else on the window is someone else's.
      if (!isRecord(data) || data.target !== BRIDGE_SOURCE) return;
      if (data.type === 'hello') {
        // Version 2: the connection runs on the port the hello transferred, checked here for origin and window.
        const port = event.ports?.[0];
        if (port) { endpoint.hello(data, port); return; }
        return post('reply', { id: null, ok: false, error: 'hello: transfer a MessagePort with it' });
      }
      const request = readRequest(data);
      if (!request.ok) return post('reply', { id: request.id, ok: false, error: request.error });
      if (!warnedV1) { warnedV1 = true; console.warn('[host bridge] protocol version 1 window requests are deprecated; connect with connectViewer() from @ifc-lite/host-protocol'); }
      void Promise.resolve().then(() => REQUESTS[request.type](handle, request.payload)).then(
        (result) => post('reply', { id: request.id, ok: true, result }),
        (error: unknown) => post('reply', { id: request.id, ok: false, error: message(error) }),
      );
    }),
    () => endpoint.stop(),
  ];
  post('ready', { clashRuns: options.delivery });
  return () => { for (const stop of stops) stop(); };
}
