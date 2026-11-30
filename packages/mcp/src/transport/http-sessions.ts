/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `MCPServer`s the HTTP transport holds: 2025 sessions by
 * `Mcp-Session-Id`, and one 2026-07-28 server per principal (see
 * `http-stateless.ts`). Both kinds count against `maxSessions` and are
 * reclaimed by the same idle rule.
 */

import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { AuthScope } from '../auth/scope.js';
import { JsonRpcErrorCode, type JsonRpcId } from '../protocol/index.js';
import { errorResponse } from '../protocol/jsonrpc.js';
import { legacyOnly } from '../sdk/era.js';
import type { MCPServer, OutgoingMessageSink } from '../server.js';
import { draftCount } from '../tools/layer-store.js';
import { pickReclaimable, sameScope, sendJson, sendSessionCapacity, DEFAULT_MAX_SESSIONS, DEFAULT_SESSION_IDLE_MS, type SessionCapacityOptions } from './http-helpers.js';
import type { SessionFactory } from './http.js';

export interface Session {
  id: string;
  server: MCPServer;
  scope: AuthScope;
  sseClients: Set<ServerResponse>;
  /** Wall-clock ms of the last authorised request, SSE open or close, or request completion. */
  lastSeen: number;
  /** Requests being handled right now: a session mid-call is never idle. */
  inFlight: number;
  /** A principal's 2026-07-28 server: it has no id on the wire, and no 2025 request reaches it. */
  stateless: boolean;
}

/** Why no session was opened: the session cap (503), a factory that dropped the session id (500), shutdown (503), or a 2026-07-28 scope that names nobody (400, -32022: use initialize). */
type Refusal = 'capacity' | 'bad-factory' | 'closed' | 'unnamed';

export class SessionTable {
  private readonly sessions = new Map<string, Session>();
  /** Sessions whose factory call is in flight: not yet in `sessions`, but already spoken for. */
  private building = 0;
  /** Set by close, cleared by reopen. */
  private closed = false;
  /**
   * Counts close() calls. A build compares it across its factory await, so one
   * that started before a close() is refused even if reopen() ran since.
   */
  private generation = 0;
  /** Principal servers being built: concurrent first requests of one principal share the build. */
  private principalBuilds: Array<{ scope: AuthScope; session: Promise<Session | Refusal> }> = [];

  constructor(
    private readonly factory: SessionFactory,
    private readonly limits: SessionCapacityOptions,
    private readonly sinkFor: (session: Session) => OutgoingMessageSink,
  ) {}

  /** A 2025 session by id; a principal's 2026-07-28 server is never reachable that way. */
  legacy(id: string | undefined): Session | undefined {
    const session = id ? this.sessions.get(id) : undefined;
    return session?.stateless ? undefined : session;
  }

  /** A new 2025 session for `initialize`. */
  open(scope: AuthScope): Promise<Session | Refusal> {
    return this.build(scope, false);
  }

  /**
   * This principal's 2026-07-28 server, if it has one. A principal is the
   * scope the authenticator returned, compared with `sameScope` (the rule a
   * 2025 session id is checked with): the authenticator says who a caller is,
   * so token rotation and per-request signatures keep one server. Synchronous,
   * so nothing can reclaim the server before the caller marks it busy.
   */
  existingPrincipal(scope: AuthScope): Session | undefined {
    for (const session of this.sessions.values()) {
      if (session.stateless && sameScope(session.scope, scope)) return session;
    }
    return undefined;
  }

  /**
   * Builds this principal's 2026-07-28 server; concurrent first requests share
   * the build. A scope with neither user nor session names nobody: two
   * credentials could land on one server, so it is refused ('unnamed') and
   * the caller goes back to 2025 sessions, which a session id keeps apart.
   * A blank string names nobody either.
   */
  buildPrincipal(scope: AuthScope): Promise<Session | Refusal> {
    if (!names(scope.user) && !names(scope.session)) return Promise.resolve('unnamed');
    const pending = this.principalBuilds.find((b) => sameScope(b.scope, scope));
    if (pending) return pending.session;
    const entry = { scope, session: this.build(scope, true) };
    this.principalBuilds.push(entry);
    const done = () => { this.principalBuilds = this.principalBuilds.filter((b) => b !== entry); };
    entry.session.then(done, done);
    return entry.session;
  }

  /**
   * Ends one session. It leaves the table even if its cleanup fails (logged,
   * not thrown): a principal is found by scope, so a dead one left behind
   * would answer every later request.
   */
  end(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    for (const sse of session.sseClients) sse.end();
    release(session.server);
  }

  /** Accepts sessions again after `close` (a transport that listens again). */
  reopen(): void {
    this.closed = false;
  }

  /** Ends every session; a build in flight is refused when it finishes, even after `reopen`. */
  close(): void {
    this.closed = true;
    this.generation++;
    // Builds in flight now belong to the old generation: they take no slot in
    // a reopened table (each decrements only while its generation is current).
    this.building = 0;
    // Not joinable after reopen: those builds will be refused as 'closed'.
    this.principalBuilds = [];
    for (const id of this.sessions.keys()) this.end(id);
  }

  private async build(scope: AuthScope, stateless: boolean): Promise<Session | Refusal> {
    if (this.closed) return 'closed';
    if (!this.makeRoom()) return 'capacity';
    const generation = this.generation;
    const id = randomUUID();
    // The factory may await, so concurrent opens would each pass the
    // capacity check above; count the ones still building.
    this.building++;
    let server: MCPServer;
    try {
      server = await this.factory.build(scope, id);
    } finally {
      if (generation === this.generation) this.building--;
    }
    // A factory that drops the session id would put every HTTP session
    // on the shared local layer workspace (cross-session reads/writes,
    // no disposal) — refuse the deployment bug instead of running unsafe.
    // Its server is never released: such a factory may hand back one it shares.
    const ours = server.sessionId === id;
    // The transport closed while the factory ran (and may have reopened since):
    // never attach a server from before the close, and release what the
    // factory opened for us, as end() would.
    if (generation !== this.generation) {
      if (ours) release(server);
      return 'closed';
    }
    if (!ours) return 'bad-factory';
    // Reserved until the caller has resumed and marked it busy (both callers
    // do so in the same microtask chain): with sessionIdleMs 0 a fresh session
    // is reclaimable at once, so another request's makeRoom could end it there.
    const session: Session = { id, server, scope, sseClients: new Set(), lastSeen: Date.now(), inFlight: 1, stateless };
    setImmediate(() => { session.inFlight--; });
    server.attach(this.sinkFor(session));
    this.sessions.set(id, session);
    return session;
  }

  /**
   * Whether a new session fits. Live sessions and pending builds both count.
   * At the cap, only a session that is safe to end (see `pickReclaimable`)
   * makes room; with none, the answer is no and nothing is ended.
   */
  private makeRoom(): boolean {
    const max = this.limits.maxSessions ?? DEFAULT_MAX_SESSIONS;
    const need = this.sessions.size + this.building - max + 1;
    if (need <= 0) return true;
    const idleMs = this.limits.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS;
    for (const id of pickReclaimable(this.sessions, idleMs, need, draftCount)) this.end(id);
    return this.sessions.size + this.building < max;
  }
}

/**
 * Whether an identity field says who the caller is: a non-blank string, as
 * `AuthScope` types it. Anything else from an untyped authenticator (absent,
 * '' or whitespace, null, false, a number) names nobody and fails closed.
 */
function names(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** Releases what a server opened; a failure is logged, never thrown at the caller. */
function release(server: MCPServer): void {
  try {
    server.detach();
  } catch (err) {
    console.error('[ifc-lite-mcp http] session cleanup failed', err);
  }
}

/** Run one request; the session counts as busy until it settles, and active when it does. */
export async function busy<R>(session: Session, run: () => Promise<R>): Promise<R> {
  session.inFlight++;
  try {
    return await run();
  } finally {
    session.inFlight--;
    session.lastSeen = Date.now();
  }
}

const BAD_FACTORY = 'sessionFactory must construct the MCPServer with the provided sessionId (createMCPServer({ sessionId }))';

/** Each refusal for a 2026-07-28 request; there is no session to DELETE, so capacity says retry. */
const REFUSALS: Record<Refusal, { status: number; message: string }> = {
  capacity: { status: 503, message: 'The server is at its session limit and no idle server can be ended safely. Retry later.' },
  'bad-factory': { status: 500, message: BAD_FACTORY },
  closed: { status: 503, message: 'The server is shutting down.' },
  unnamed: { status: 400, message: 'The authenticator gave this caller no non-blank user or session, so it cannot be told apart from other callers without a session. Use initialize (2025-11-25).' },
};

/** A refusal for a 2025 request, in the body shape 2025 clients already get. */
export function refuseSession(res: ServerResponse, why: Refusal): void {
  if (why === 'capacity') return sendSessionCapacity(res);
  if (why === 'closed') return sendJson(res, 503, { error: 'shutting-down', message: REFUSALS.closed.message });
  sendJson(res, REFUSALS[why].status, { error: REFUSALS[why].message });
}

/** A refusal for a 2026-07-28 request, as a JSON-RPC error for its id. */
export function refuseRequest(res: ServerResponse, why: Refusal, id: JsonRpcId): void {
  const { status, message } = REFUSALS[why];
  if (why === 'unnamed') return sendJson(res, status, legacyOnly(id, message));
  sendJson(res, status, errorResponse(id, JsonRpcErrorCode.InternalError, message, { error: why === 'capacity' ? 'session-capacity' : why }));
}
