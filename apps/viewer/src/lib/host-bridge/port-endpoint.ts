/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer's version 2 endpoint (`@ifc-lite/host-protocol`): one
 * connection over a `MessagePort` after a hello. The caller checks where the
 * hello came from (exact origin, the right window); this judges what it says.
 *
 * - A hello of another major or a malformed one is refused on its own port,
 *   which is then closed; the open connection is kept.
 * - Any other hello replaces the open connection (its port gets `bye` and is
 *   closed). The caller verified the window and origin, the same trust v1
 *   requests get, and a host page that reloaded must reach the viewer again:
 *   not every browser fires a port's `close` event, so a dead connection is
 *   otherwise never noticed. Only a retry of the hello that opened the current
 *   connection (the same `connectionId`) is refused as `already-connected`.
 * - Requests on the port are read like window requests (`readRequest`): one
 *   this viewer does not offer, or a malformed one, gets an error reply.
 * - Events go to an open connection for the capabilities the host wants;
 *   any other event still goes out as a version 1 window message, so a host
 *   that wants only some capabilities over the port loses none. Events sent
 *   before the first connection (at most 32, the oldest goes first) are
 *   handed to it right after its hello; they also went out as window
 *   messages, so a host listening to both sees them twice. After a
 *   connection ends, events go only to the window until the next one opens.
 * - The connection ends on the host's `bye`, when its port closes, or when the
 *   viewer stops (which says `bye` first).
 * - Resume (`connection.resume`, #12106): a hello with `resume` gets the
 *   endpoint's `stream` and numbered events (`seq`); the endpoint keeps the
 *   last events it posted on a port, and a hello that names a point of this
 *   stream gets those after it again, each once, with its own number, if the
 *   new connection wants them. So an event posted to the dead port of a host
 *   page that reloaded (in browsers that never report the port closing) reaches
 *   the reloaded page. A hello without `resume` sees neither member.
 */

import {
  capabilityOf, createEventLog, judgeHello, PROTOCOL_VERSION, readRequest,
  type Capability, type ClashRunDelivery, type EventPayloads, type EventType, type PortLike, type RequestType,
} from '@ifc-lite/host-protocol';

const MAX_BACKLOG = 32;

export interface PortEndpoint {
  /** A hello that arrived with a port; the caller has checked its origin and window. */
  hello(message: unknown, port: PortLike): void;
  /**
   * Send an event; true when an open connection that wants it took it (the host then reads it from
   * the port, not the window). False otherwise, including when posting on the port threw, so it
   * still goes out as a window message.
   */
  send<T extends EventType>(type: T, payload: EventPayloads[T]): boolean;
  stop(): void;
}

interface Connection { port: PortLike; wants: Capability[] | null; connectionId: string | null; numbered: boolean }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** True when the port took the message; a port that throws (detached, or a payload it cannot clone) gives false. */
function post(port: PortLike, data: unknown): boolean {
  try { port.postMessage(data); return true; } catch (error) { console.error('[host bridge] could not post on the port', error); return false; }
}

export function createPortEndpoint(options: {
  capabilities: readonly Capability[];
  clashRuns: ClashRunDelivery;
  run(type: RequestType, payload: unknown): unknown;
}): PortEndpoint {
  const { capabilities, clashRuns, run } = options;
  let open: Connection | null = null;
  /** Events from before the first connection; null once one has opened. */
  let backlog: Array<{ type: EventType; payload: unknown }> | null = [];
  /** Every event posted on a port, numbered in this endpoint's stream, for a host page that resumes. */
  const events = createEventLog();
  const resumable = capabilities.includes('connection.resume');
  const wants = (connection: Connection, type: EventType) => !connection.wants || connection.wants.includes(capabilityOf(type));

  const end = (connection: Connection, sayBye: boolean) => {
    if (open !== connection) return;
    open = null;
    if (sayBye) post(connection.port, { type: 'bye' });
    connection.port.onmessage = null;
    connection.port.close();
  };

  const deliver = (connection: Connection, type: EventType, payload: unknown): boolean => {
    if (!wants(connection, type)) return false;
    // Only a message the port took counts as delivered; otherwise the caller still sends it to the window. One the
    // port took is kept (whether or not this connection numbers its events: the page replacing it may resume); one it
    // refused takes no number and is not kept.
    // One snapshot, read once, posted and kept, so a resend is exactly what was posted. A payload that cannot be
    // snapshotted is refused like a failed post: no number, not kept, and the caller falls back to the window.
    let snapshot: unknown;
    try { snapshot = structuredClone(payload); } catch (error) { console.error('[host bridge] could not copy the event', error); return false; }
    const seq = events.head + 1;
    if (!post(connection.port, connection.numbered ? { type, payload: snapshot, seq } : { type, payload: snapshot })) return false;
    events.record(type, snapshot);
    return true;
  };

  const receive = (connection: Connection, data: unknown) => {
    if (open !== connection) return;
    if (isRecord(data) && data.type === 'bye') { end(connection, false); return; }
    // Only the connection that asked hears the reply; after it ended, nothing is sent.
    const reply = (id: unknown, body: { ok: true; result: unknown } | { ok: false; error: string }) => {
      if (open === connection) post(connection.port, { type: 'reply', id, ...body });
    };
    if (!isRecord(data)) { reply(null, { ok: false, error: 'a message must be an object' }); return; }
    const request = readRequest(data, (type) => capabilities.includes(capabilityOf(type)));
    if (!request.ok) { reply(request.id, { ok: false, error: request.error }); return; }
    void Promise.resolve().then(() => run(request.type, request.payload)).then(
      (result) => reply(request.id, { ok: true, result }),
      (error: unknown) => reply(request.id, { ok: false, error: message(error) }),
    );
  };

  return {
    hello(data, port) {
      const verdict = judgeHello(data, open);
      if (!verdict.ok) {
        post(port, { type: 'hello-refused', reason: verdict.reason, protocol: { ...PROTOCOL_VERSION } });
        port.close();
        return;
      }
      if (open) end(open, true);
      const numbered = resumable && (verdict.resume ?? null) !== null;
      const connection: Connection = { port, wants: verdict.wants, connectionId: verdict.connectionId, numbered };
      open = connection;
      port.onmessage = (event) => receive(connection, event.data);
      port.addEventListener?.('close', () => end(connection, false));
      post(port, { type: 'hello', protocol: { ...PROTOCOL_VERSION }, capabilities: [...capabilities], clashRuns, ...(numbered ? { stream: events.stream, seq: events.head } : {}) });
      // The events the host's previous page missed (posted to its dead port), each once, with its own number.
      if (numbered && verdict.resume !== true && verdict.resume != null) {
        for (const event of events.after(verdict.resume)) {
          if (wants(connection, event.type as EventType)) post(port, { type: event.type, payload: event.payload, seq: event.seq });
        }
      }
      const early = backlog ?? [];
      backlog = null;
      for (const event of early) deliver(connection, event.type, event.payload);
    },
    send(type, payload) {
      if (open) return deliver(open, type, payload);
      if (backlog) {
        backlog.push({ type, payload });
        if (backlog.length > MAX_BACKLOG) backlog.shift();
      }
      return false;
    },
    stop() {
      if (open) end(open, true);
      backlog = null;
    },
  };
}
