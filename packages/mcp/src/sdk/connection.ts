/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Everything one domain server serves on the wire: its transport connection,
 * on whichever protocol era each message claims, and (HTTP only) the
 * sessionless 2026-07-28 requests routed to the same server.
 *
 * A 2025-era client gets one `ProtocolSession` that opens with initialize.
 * 2026-07-28 requests on the same connection (stdio, in-process) share a
 * second, handshake-free one, so `notifications/cancelled` finds them by id.
 * Over HTTP each 2026-07-28 request gets a session of its own: request ids
 * from unrelated clients may collide, and closing the response stream is the
 * cancel.
 */

import type { JsonRpcMessage, JsonRpcResponse } from '../protocol/index.js';
import { isJsonRpcNotification, isJsonRpcRequest } from '../protocol/jsonrpc.js';
import { classifyEra } from './era.js';
import type { LoopbackSink } from './loopback-transport.js';
import { ProtocolSession, type ProtocolDomain } from './protocol-session.js';

/** The request id an envelope-less `notifications/cancelled` names, if it is one. */
function cancelledId(message: JsonRpcMessage): string | number | undefined {
  if (!isJsonRpcNotification(message) || message.method !== 'notifications/cancelled') return undefined;
  const id = (message.params as { requestId?: unknown } | undefined)?.requestId;
  return typeof id === 'string' || typeof id === 'number' ? id : undefined;
}

export class ProtocolConnection {
  /** 2025 era; unsolicited notifications (list_changed, resources/updated, log lines) go only here. */
  private readonly legacy: ProtocolSession;
  private modern: ProtocolSession | null = null;
  /** `deliverStateless` requests in flight. */
  private readonly exchanges = new Set<ProtocolSession>();

  constructor(private readonly domain: ProtocolDomain, private readonly sink: () => LoopbackSink | null) {
    this.legacy = new ProtocolSession(domain, sink);
  }

  /** Whether a 2025-era client completed initialize. */
  isInitialized(): boolean {
    return this.legacy.isInitialized();
  }

  /** One inbound message; resolves with the response, or null for notifications. */
  deliver(message: JsonRpcMessage): Promise<JsonRpcResponse | null> {
    const route = classifyEra(message);
    if (route.era === 'rejected') return Promise.resolve(isJsonRpcRequest(message) ? route.response : null);
    if (route.era === 'modern') {
      this.modern ??= new ProtocolSession(this.domain, this.sink, 'modern');
      return this.modern.deliver(message);
    }
    // A cancel without an envelope is a 2025 client's, unless only a
    // 2026-07-28 request on this connection has the id it names.
    const id = cancelledId(message);
    const modern = id !== undefined && !this.legacy.isWaiting(id) && this.modern?.isWaiting(id) ? this.modern : undefined;
    return (modern ?? this.legacy).deliver(message);
  }

  /**
   * One 2026-07-28 request that belongs to no connection, already classified
   * by the caller. Its progress goes to `sink`; aborting `signal` cancels it.
   */
  async deliverStateless(message: JsonRpcMessage, sink: LoopbackSink | null, signal: AbortSignal): Promise<JsonRpcResponse | null> {
    // The client already left: serve nothing (a closed session would leave it unanswered).
    if (signal.aborted) return null;
    const exchange = new ProtocolSession(this.domain, () => sink, 'modern');
    this.exchanges.add(exchange);
    const cancel = () => exchange.close();
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
    try {
      return await exchange.deliver(message);
    } finally {
      signal.removeEventListener('abort', cancel);
      this.exchanges.delete(exchange);
      exchange.close();
    }
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.legacy.notify(method, params);
  }

  resourceUpdated(uri: string): void {
    this.legacy.resourceUpdated(uri);
  }

  /** Ends every session: requests in flight are aborted and answered with -32603. */
  close(): void {
    this.legacy.close();
    this.modern?.close();
    for (const exchange of this.exchanges) exchange.close();
    this.exchanges.clear();
  }
}
