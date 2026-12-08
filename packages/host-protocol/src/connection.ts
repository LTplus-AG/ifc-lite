/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One open version 2 connection to a viewer, over its port: typed requests
 * with a timeout and exactly one outcome each, typed events, and a close
 * that tells the other side.
 */

import type { ClashRunDelivery } from './clash.js';
import { EVENT_TYPES, type EventPayloads, type EventType, type RequestPayloads, type RequestResults, type RequestType } from './messages.js';
import type { PortLike } from './transport.js';
import { HostProtocolError } from './transport.js';
import type { ResumePoint } from './resume.js';
import { capabilityOf, type Capability, type ProtocolVersion } from './version.js';

/** Events kept per type while nobody listens for them yet; the oldest goes first. */
const MAX_BUFFERED_EVENTS = 32;

export interface ViewerConnection {
  /** The viewer's protocol version. Decide features by `has`, never by the minor. */
  readonly protocol: ProtocolVersion;
  readonly capabilities: readonly Capability[];
  readonly clashRuns: ClashRunDelivery;
  readonly closed: boolean;
  has(capability: Capability): boolean;
  /** Rejects with a `HostProtocolError`: `refused` (the viewer's error reply), `timeout`, `closed` or `missing-capability`. */
  request<T extends RequestType>(type: T, ...payload: RequestPayloads[T] extends undefined ? [] : [RequestPayloads[T]]): Promise<RequestResults[T]>;
  /** Events reached before the first listener of their type are handed to it (at most 32 per type). */
  on<T extends EventType>(type: T, listener: (payload: EventPayloads[T]) => void): () => void;
  onClose(listener: (reason: 'closed' | 'viewer-closed') => void): () => void;
  /**
   * With `connection.resume`: the viewer's stream and the number of the last event this connection read, or the
   * viewer's head when it connected (before the first event); null from a viewer without the capability. Keep it where a reloaded page finds it (say
   * `sessionStorage`, on `pagehide`) and pass it as `resumeFrom` to get the events this page missed.
   */
  readonly resumePoint: ResumePoint | null;
  /** Says bye and closes the port; pending requests reject with `closed`. */
  close(): void;
}

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function openConnection(
  port: PortLike,
  hello: { protocol: ProtocolVersion; capabilities: readonly Capability[]; clashRuns: ClashRunDelivery; stream?: string; seq?: number },
  requestTimeoutMs: number,
): ViewerConnection {
  let nextId = 1;
  let closed = false;
  const pending = new Map<number, Pending>();
  const listeners = new Map<EventType, Set<(payload: unknown) => void>>();
  const buffered = new Map<EventType, unknown[]>();
  const closeListeners = new Set<(reason: 'closed' | 'viewer-closed') => void>();
  const capabilities = Object.freeze([...hello.capabilities]);
  const stream = hello.stream;
  /** The number of the last event read in `stream`; a resumed connection starts where the last page left off. */
  let seq = stream === undefined ? null : hello.seq ?? 0;

  const end = (reason: 'closed' | 'viewer-closed') => {
    if (closed) return;
    closed = true;
    port.onmessage = null;
    for (const [, request] of pending) { clearTimeout(request.timer); request.reject(new HostProtocolError('closed', 'the connection to the viewer closed')); }
    pending.clear();
    try { port.close(); } catch (error) { console.warn('[host-protocol] closing the port failed', error); }
    for (const listener of [...closeListeners]) listener(reason);
  };

  port.onmessage = ({ data }) => {
    if (!isRecord(data) || typeof data.type !== 'string') return;
    if (data.type === 'reply') {
      const request = typeof data.id === 'number' ? pending.get(data.id) : undefined;
      if (!request) return;
      pending.delete(data.id as number);
      clearTimeout(request.timer);
      if (data.ok === true) request.resolve(data.result);
      else request.reject(new HostProtocolError('refused', typeof data.error === 'string' ? data.error : 'the viewer refused the request'));
      return;
    }
    if (data.type === 'bye') { end('viewer-closed'); return; }
    // Unknown types come from a newer minor: ignored, as the compatibility rules say.
    if (!(EVENT_TYPES as readonly string[]).includes(data.type)) return;
    const type = data.type as EventType;
    // Numbered (connection.resume): an event at or before the last one read was read already (resent), so it is dropped.
    // Only a whole number of 1 or more counts; any other seq (NaN, Infinity, a fraction) is ignored and moves nothing,
    // so a malformed one can neither stop the guard nor end up in resumePoint.
    if (seq !== null && Number.isSafeInteger(data.seq) && (data.seq as number) >= 1) {
      if ((data.seq as number) <= seq) return;
      seq = data.seq as number;
    }
    const set = listeners.get(type);
    if (set && set.size > 0) { for (const listener of [...set]) deliver(listener, data.payload); return; }
    // Buffered only until the first listener of the type; after its listeners left, an event is dropped.
    if (set) return;
    const queue = buffered.get(type) ?? [];
    queue.push(data.payload);
    if (queue.length > MAX_BUFFERED_EVENTS) queue.shift();
    buffered.set(type, queue);
  };
  port.addEventListener?.('close', () => end('viewer-closed'));

  return {
    protocol: Object.freeze({ ...hello.protocol }),
    capabilities,
    clashRuns: hello.clashRuns,
    get closed() { return closed; },
    get resumePoint() { return stream !== undefined && seq !== null ? { stream, seq } : null; },
    has: (capability) => capabilities.includes(capability),
    request(type, ...args) {
      if (closed) return Promise.reject(new HostProtocolError('closed', 'the connection to the viewer is closed'));
      const capability = capabilityOf(type);
      if (!capabilities.includes(capability)) return Promise.reject(new HostProtocolError('missing-capability', `the viewer does not offer ${capability}`));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new HostProtocolError('timeout', `${type} got no reply within ${requestTimeoutMs} ms`));
        }, requestTimeoutMs);
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
        try {
          port.postMessage(args.length ? { type, id, payload: args[0] } : { type, id });
        } catch (error) {
          pending.delete(id); clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    on(type, listener) {
      const set = listeners.get(type) ?? new Set();
      listeners.set(type, set);
      const wrapped = listener as (payload: unknown) => void;
      set.add(wrapped);
      const queue = buffered.get(type);
      if (queue) { buffered.delete(type); for (const payload of queue) deliver(wrapped, payload); }
      return () => { set.delete(wrapped); };
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => { closeListeners.delete(listener); };
    },
    close() {
      if (closed) return;
      try { port.postMessage({ type: 'bye' }); } catch (error) { console.warn('[host-protocol] could not say bye', error); }
      end('closed');
    },
  };
}

function deliver(listener: (payload: unknown) => void, payload: unknown): void {
  try { listener(payload); } catch (error) { console.error('[host-protocol] event listener failed', error); }
}
