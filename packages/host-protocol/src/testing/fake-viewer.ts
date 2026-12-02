/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `fakeViewer()`: a scriptable stand-in for the viewer's version 2 endpoint,
 * for host and panel contract tests. It judges hellos with the same rules
 * as the viewer (`judgeHello`; a new hello replaces the open connection), reads requests as it does (`readRequest`),
 * answers them with your handlers (one without a handler gets an error reply),
 * and sends events you emit, filtered by the host's `wants`.
 *
 *     const viewer = fakeViewer({ origin: 'https://viewer.example', handlers: { 'capture-view': () => VIEW } });
 *     const connection = await connectViewer({ viewer: viewer.window, origin: viewer.origin });
 */

import type { ClashRunDelivery } from '../clash.js';
import type { EventPayloads, EventType, RequestPayloads, RequestResults, RequestType } from '../messages.js';
import { readRequest } from '../requests.js';
import { createEventLog } from '../resume.js';
import { VIEWER_TAG } from '../v1.js';
import type { PortLike, WindowLike } from '../transport.js';
import { judgeHello, type HelloRefusal, type ViewerOffer } from '../v2.js';
import { CAPABILITY_IDS, capabilityOf, PROTOCOL_VERSION, type Capability, type ProtocolVersion } from '../version.js';

export type FakeHandlers = { [T in RequestType]?: (payload: RequestPayloads[T]) => RequestResults[T] | Promise<RequestResults[T]> };

export interface FakeViewerOptions {
  origin?: string;
  protocol?: ProtocolVersion;
  capabilities?: Capability[];
  clashRuns?: ClashRunDelivery;
  handlers?: FakeHandlers;
  /** Refuse every hello with this reason, whatever it says. */
  refuse?: HelloRefusal;
}

export interface FakeViewer {
  readonly origin: string;
  /** Pass as `viewer` to `connectViewer`. Posts to any other origin are dropped and counted in `log`. */
  readonly window: WindowLike;
  /** Everything that reached the fake, in order: hellos, requests, byes, and `{ dropped }` posts. */
  readonly log: unknown[];
  readonly connected: boolean;
  emit<T extends EventType>(type: T, payload: EventPayloads[T]): void;
  /** Make a panel offer: returns the window message to dispatch to the panel's window (it carries the port). */
  offer(): { origin: string; source: unknown; data: ViewerOffer; ports: PortLike[] };
  /** Say bye and close the connection. */
  close(): void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function fakeViewer(options: FakeViewerOptions = {}): FakeViewer {
  const origin = options.origin ?? 'https://viewer.example';
  const protocol = options.protocol ?? PROTOCOL_VERSION;
  const capabilities = options.capabilities ?? [...CAPABILITY_IDS];
  const clashRuns = options.clashRuns ?? 'on-submit';
  const handlers = options.handlers ?? {};
  const log: unknown[] = [];
  let port: PortLike | null = null;
  let connectionId: string | null = null;
  let wants: Capability[] | null = null;
  /** Events posted on a port, numbered, for a host that resumes (as the viewer: resume.ts); and whether the open connection asked for numbers. */
  const events = createEventLog();
  const resumable = capabilities.includes('connection.resume');
  let numbered = false;
  const wanted = (capability: Capability) => capabilities.includes(capability) && (!wants || wants.includes(capability));

  const end = () => { if (port) { port.onmessage = null; port.close(); port = null; } };
  const serve = (open: PortLike) => {
    port = open;
    open.onmessage = ({ data }) => {
      log.push(data);
      if (!isRecord(data)) return;
      if (data.type === 'bye') { end(); return; }
      const request = readRequest(data, (type) => capabilities.includes(capabilityOf(type)));
      const reply = (body: { ok: true; result: unknown } | { ok: false; error: string }) => { if (port === open) open.postMessage({ type: 'reply', id: request.id, ...body }); };
      if (!request.ok) return reply({ ok: false, error: request.error });
      const handler = handlers[request.type] as ((payload: unknown) => unknown) | undefined;
      if (!handler) return reply({ ok: false, error: `${request.type}: no handler in this fakeViewer` });
      void Promise.resolve().then(() => handler(request.payload)).then(
        (result) => reply({ ok: true, result }),
        (error: unknown) => reply({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
    };
    open.addEventListener?.('close', () => { if (port === open) port = null; });
  };

  const window: WindowLike = {
    postMessage(message, targetOrigin, transfer) {
      if (targetOrigin !== origin) { log.push({ dropped: message, targetOrigin }); return; }
      log.push(message);
      const offered = transfer?.[0] as PortLike | undefined;
      // As the viewer: only a hello addressed to it.
      if (!offered || !isRecord(message) || message.target !== VIEWER_TAG || message.type !== 'hello') return;
      const verdict = options.refuse ? { ok: false as const, reason: options.refuse } : judgeHello(message, port ? { connectionId } : null, protocol);
      if (!verdict.ok) {
        offered.postMessage({ type: 'hello-refused', reason: verdict.reason, protocol: { ...protocol } });
        offered.close();
        return;
      }
      // As the viewer: a new hello replaces the open connection, which hears bye.
      if (port) { port.postMessage({ type: 'bye' }); end(); }
      wants = verdict.wants;
      connectionId = verdict.connectionId;
      numbered = resumable && (verdict.resume ?? null) !== null;
      offered.postMessage({ type: 'hello', protocol: { ...protocol }, capabilities: [...capabilities], clashRuns, ...(numbered ? { stream: events.stream, seq: events.head } : {}) });
      serve(offered);
      // The events the host's previous page missed, each once, with its own number.
      if (numbered && verdict.resume !== true && verdict.resume != null) {
        for (const event of events.after(verdict.resume)) {
          if (wanted(capabilityOf(event.type as EventType))) offered.postMessage({ type: event.type, payload: event.payload, seq: event.seq });
        }
      }
    },
  };

  return {
    origin,
    window,
    log,
    get connected() { return port !== null; },
    emit(type, payload) {
      if (!port || !wanted(capabilityOf(type))) return;
      // One snapshot, posted and kept (a payload that cannot be cloned throws here, as the port would); numbered and
      // kept only once the port took it.
      const snapshot = structuredClone(payload);
      const seq = events.head + 1;
      port.postMessage(numbered ? { type, payload: snapshot, seq } : { type, payload: snapshot });
      events.record(type, snapshot);
    },
    offer() {
      const channel = new (globalThis as unknown as { MessageChannel: new () => { port1: PortLike; port2: PortLike } }).MessageChannel();
      const mine = channel.port1;
      mine.onmessage = ({ data }) => {
        log.push(data);
        const verdict = options.refuse ? { ok: false as const, reason: options.refuse } : judgeHello(data, port ? { connectionId } : null, protocol);
        if (!verdict.ok) { mine.onmessage = null; mine.close(); return; }
        if (port) { port.postMessage({ type: 'bye' }); end(); }
        wants = verdict.wants;
        connectionId = verdict.connectionId;
        // A panel connection is not resumed (the viewer makes the offer): its events are not numbered.
        numbered = false;
        serve(mine);
      };
      return { origin, source: window, data: { source: 'ifc-lite-viewer', type: 'hello', protocol: { ...protocol }, capabilities: [...capabilities], clashRuns }, ports: [channel.port2] };
    },
    close() {
      if (!port) return;
      port.postMessage({ type: 'bye' });
      end();
    },
  };
}
