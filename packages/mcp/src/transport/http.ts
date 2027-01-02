/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Streamable HTTP transport (MCP 2025-03-26 .. 2025-11-25 and 2026-07-28).
 *
 * Single endpoint behaviour:
 *   - POST  /          → submit a JSON-RPC request, return a JSON response
 *                        OR upgrade to SSE for long-running ops with progress.
 *   - GET   /          → open an SSE channel for server-initiated events (2025).
 *   - DELETE /         → end the session (2025).
 *
 * 2025-era clients identify their session with the `Mcp-Session-Id` header,
 * assigned on `initialize`; each session has its own `MCPServer`. A
 * 2026-07-28 request names its revision in `params._meta` and carries no
 * session: it is served by one `MCPServer` per authenticated principal
 * (`sameScope`): equal scopes share loaded models, unequal ones never do
 * (see `http-stateless.ts`).
 *
 * Auth is intentionally pluggable via the `authenticator` option — the spec
 * says callers must support both bearer tokens and OAuth 2.1; this layer
 * just hands the request to whatever the deployer registers.
 */

import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { JsonRpcMessage } from '../protocol/index.js';
import { errorResponse, isJsonRpcRequest, parseMessage } from '../protocol/jsonrpc.js';
import { JsonRpcErrorCode } from '../protocol/index.js';
import { MCPServer, OutgoingMessageSink } from '../server.js';
import { AuthScope } from '../auth/scope.js';
import { classifyEra } from '../sdk/era.js';
import { normalizeOrigin } from '../bridge/guards.js';
import { acceptsSse, assertSessionLimits, jsonAnswer, parseHostHeader, readBody, sameScope, sendJson, sendUnknownSession, startSse, writeSse, setCors, type SessionCapacityOptions } from './http-helpers.js';
import { busy, refuseRequest, refuseSession, SessionTable, type Session } from './http-sessions.js';
import { eraHeaders, headerMismatch, isModernHeader, serveStateless } from './http-stateless.js';

export interface HttpAuthenticator {
  /**
   * Called for every inbound request. Returns the auth scope for the caller,
   * or null/undefined if the request must be rejected with 401.
   */
  authenticate(req: IncomingMessage): Promise<AuthScope | null> | AuthScope | null;
}

export interface SessionFactory {
  /**
   * Build a fresh MCPServer for this session. Called on `initialize`, and
   * for the first 2026-07-28 request of a principal that has no server yet.
   *
   * The server MUST be constructed with `sessionId` (i.e.
   * `createMCPServer({ ..., sessionId })`): it keys per-session state —
   * the layer workspace in particular (#1030) — and its disposal on
   * session end. The transport rejects servers built without it rather
   * than letting every HTTP session silently share the local workspace.
   */
  build(scope: AuthScope, sessionId: string): Promise<MCPServer> | MCPServer;
}

export interface HttpTransportOptions extends SessionCapacityOptions {
  port: number;
  host?: string;
  authenticator: HttpAuthenticator;
  sessionFactory: SessionFactory;
  /** Maximum request body bytes. */
  maxBodyBytes?: number;
  /**
   * Browser Origins allowed to make JSON-RPC requests and read responses
   * cross-origin. Empty / undefined (the default) means NO browser cross-origin
   * access — a page the user visits cannot invoke tools. Operators who
   * genuinely need browser access opt in explicitly (CLI `--allow-origin`).
   * Each entry must be a bare http(s) origin (`scheme://host[:port]`); it is
   * normalized to the form browsers send, and the constructor throws on an
   * entry with a path, query or credentials, since it could never match.
   */
  allowedOrigins?: string[];
}

export class HttpTransport {
  private server: Server;
  private sessions: SessionTable;
  private opts: HttpTransportOptions;
  /** Browser Origins permitted to make requests and read responses (empty = none). */
  private allowedOrigins: Set<string>;
  /** Host header values accepted, to defeat DNS rebinding. */
  private allowedHosts: Set<string>;
  /**
   * Whether to enforce the Host allowlist. DNS-rebinding is a loopback-bind
   * concern; a deliberate public bind (`--host 0.0.0.0`/`::`, gated by
   * `--token`/`--insecure`) is reached via arbitrary hostnames/IPs we cannot
   * enumerate, so enforcing the allowlist there would 421 every real client.
   */
  private enforceHostCheck: boolean;

  constructor(opts: HttpTransportOptions) {
    assertSessionLimits(opts);
    this.opts = opts;
    this.allowedOrigins = new Set((opts.allowedOrigins ?? []).map(normalizeAllowedOrigin));
    // A wildcard bind has no single hostname to allowlist — real clients send
    // the machine IP / DNS name, never `0.0.0.0`/`::`.
    const isWildcardBind = opts.host === '0.0.0.0' || opts.host === '::' || opts.host === '';
    this.enforceHostCheck = !isWildcardBind;
    // Accept the configured bind host plus the loopback aliases that resolve
    // to it. A DNS-rebinding attacker controls a name pointing at 127.0.0.1,
    // so requests arrive with an unexpected Host header and are rejected.
    this.allowedHosts = new Set(
      ['127.0.0.1', 'localhost', '::1', isWildcardBind ? undefined : opts.host].filter(
        (h): h is string => Boolean(h),
      ),
    );
    this.sessions = new SessionTable(opts.sessionFactory, opts, (session) => this.makeSinkFor(session));
    this.server = createServer((req, res) => {
      // Surface unhandled rejections via console.error rather than crashing
      // the process — one bad request must not take down the worker.
      this.handle(req, res).catch((err) => {
        console.error('[ifc-lite-mcp http] unhandled', err);
        if (!res.writableEnded) {
          if (!res.headersSent) res.statusCode = 500;
          res.end(res.headersSent ? undefined : 'Internal Server Error');
        }
      });
    });
  }

  listen(): Promise<void> {
    this.sessions.reopen();
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.opts.port, this.opts.host ?? '0.0.0.0', () => resolve());
    });
  }

  /** Actual bound port — differs from `opts.port` when listening on 0. */
  port(): number | undefined {
    const addr = this.server.address();
    return typeof addr === 'object' && addr !== null ? addr.port : undefined;
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.sessions.close();
      this.server.close(() => resolve());
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // DNS-rebinding defense: a malicious page can point a hostname it controls
    // at our loopback IP, but the browser still sends that hostname in Host.
    // Reject any Host that isn't the expected bind host / loopback alias. This
    // runs before the Origin check, so a bad Host wins with 421.
    const host = parseHostHeader(req.headers.host);
    if (this.enforceHostCheck && host && !this.allowedHosts.has(host)) {
      res.statusCode = 421; // Misdirected Request
      res.end('Misdirected Request');
      return;
    }

    // A browser does not need to read a response for a request to consume a
    // session or invoke a tool. Reject every present, malformed or untrusted
    // Origin before authentication, body reads and session work. Origin-less
    // native clients remain valid; browser access is an explicit opt-in.
    const originHeader = req.headers.origin;
    if (originHeader !== undefined && (
      typeof originHeader !== 'string' ||
      originHeader.length === 0 ||
      !this.allowedOrigins.has(originHeader)
    )) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
    const origin = typeof originHeader === 'string' ? originHeader : undefined;
    setCors(res, origin, this.allowedOrigins);
    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

    const scope = await this.opts.authenticator.authenticate(req);
    if (!scope) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    const sessionId = (req.headers['mcp-session-id'] as string | undefined)?.trim();
    // 2026-07-28 has no session to stream or end.
    if ((req.method === 'GET' || req.method === 'DELETE') && !sessionId && isModernHeader(req)) {
      res.statusCode = 405;
      res.end('Method Not Allowed');
      return;
    }

    if (req.method === 'GET') {
      // Open an SSE channel for an existing session. Same identity rule as
      // POST: a leaked Mcp-Session-Id must not let a differently-scoped
      // token attach to the victim's event stream.
      if (!sessionId) { res.statusCode = 400; res.end('Mcp-Session-Id required'); return; }
      const session = this.sessions.legacy(sessionId);
      if (!session) return sendUnknownSession(res);
      if (!sameScope(session.scope, scope)) {
        res.statusCode = 403;
        res.end('session scope mismatch');
        return;
      }
      session.lastSeen = Date.now();
      this.openSse(session, res);
      return;
    }

    if (req.method === 'DELETE') {
      // Ending a session disposes its layer drafts — destructive, so the
      // caller must present the same scope identity the session was bound
      // to; a leaked session id alone must not destroy another principal's
      // unpublished work.
      if (sessionId) {
        const session = this.sessions.legacy(sessionId);
        if (session && !sameScope(session.scope, scope)) {
          res.statusCode = 403;
          res.end('session scope mismatch');
          return;
        }
        if (session) this.sessions.end(session.id);
      }
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.end('Method Not Allowed');
      return;
    }

    // A POST still uploading its body counts as in flight for the session it
    // names (same scope only), or for its principal's server when it names
    // 2026-07-28, so an `initialize` at the cap cannot reclaim either between
    // the headers and the last byte.
    const named = this.sessions.legacy(sessionId);
    // 2026-07-28 requests must name their revision in the header too (checked below).
    const principalHeld = isModernHeader(req) ? this.sessions.existingPrincipal(scope) : undefined;
    const holder = principalHeld ?? (named && sameScope(named.scope, scope) ? named : undefined);
    const body = await readBody(req, this.opts.maxBodyBytes ?? 32 * 1024 * 1024, holder);
    const message = parseMessage(body);
    if (!message) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(errorResponse(null, JsonRpcErrorCode.ParseError, 'Failed to parse JSON-RPC')));
      return;
    }

    const headers = eraHeaders(req);
    const route = classifyEra(message, headers);
    if (route.era === 'rejected') {
      if (!route.response) { res.statusCode = route.httpStatus; res.end(); return; }
      return sendJson(res, route.httpStatus, route.response);
    }
    if (route.era === 'modern') {
      // A 2026-07-28 notification needs nothing from us: cancelling is closing the request's stream.
      if (!isJsonRpcRequest(message)) { res.statusCode = 202; res.end(); return; }
      const mismatch = headerMismatch(message, headers);
      if (mismatch) return sendJson(res, 400, mismatch);
      // Any Mcp-Session-Id is ignored: this revision has no sessions.
      let principal: Awaited<ReturnType<SessionTable['buildPrincipal']>>;
      try {
        // Looked up again, not reused: close() may have ended it during the upload.
        principal = this.sessions.existingPrincipal(scope) ?? await this.sessions.buildPrincipal(scope);
      } catch (err) {
        console.error('[ifc-lite-mcp http] session factory failed', err);
        return sendJson(res, 500, errorResponse(message.id, JsonRpcErrorCode.InternalError, 'The session factory failed'));
      }
      if (typeof principal === 'string') return refuseRequest(res, principal, message.id);
      return serveStateless(principal.server, message, req, res, (run) => busy(principal, run));
    }

    let session: Session;
    const live = this.sessions.legacy(sessionId);
    if (live) {
      session = live;
      // The session was bound to a specific scope/principal at initialize.
      // A leaked Mcp-Session-Id must NOT be reusable by a caller whose
      // current token has different (narrower OR wider) access — accepting
      // a wider token would silently downgrade and accepting a narrower
      // one would leak the original privileges. Require an exact scope
      // identity match and reject otherwise.
      if (!sameScope(session.scope, scope)) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'session scope mismatch' }));
        return;
      }
      // After the identity check: a refused caller must not keep another
      // principal's session from ever looking idle.
      session.lastSeen = Date.now();
    } else {
      // A session id we do not hold (DELETEd, reclaimed at the cap, never issued)
      // is the spec's 404 for `initialize` too: re-initialize WITHOUT an id.
      if (sessionId) return sendUnknownSession(res);
      // Per spec, `initialize` is the only request allowed without a session;
      // the response carries the new Mcp-Session-Id.
      if ((message as { method?: string }).method !== 'initialize') {
        res.statusCode = 400;
        res.end('Mcp-Session-Id required');
        return;
      }
      const opened = await this.sessions.open(scope);
      if (typeof opened === 'string') return refuseSession(res, opened);
      session = opened;
      res.setHeader('Mcp-Session-Id', session.id);
    }

    if (acceptsSse(req)) {
      // Stream notifications during the call, write the final response, and close.
      startSse(res);
      this.trackSse(session, res);
      try {
        const response = await busy(session, () => session.server.handleMessage(message));
        if (res.writableEnded || res.destroyed) return;
        if (response) writeSse(res, response);
        res.end();
      } catch (err) {
        console.error('[ifc-lite-mcp http] unhandled', err);
        if (res.writableEnded || res.destroyed) return;
        if (isJsonRpcRequest(message)) writeSse(res, errorResponse(message.id, JsonRpcErrorCode.InternalError, 'Internal error'));
        res.end();
      }
      return;
    }

    // Plain JSON response (the common case).
    const response = jsonAnswer(message, await busy(session, () => session.server.handleMessage(message)));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(response ? JSON.stringify(response) : '{}');
  }

  private openSse(session: Session, res: ServerResponse): void {
    startSse(res);
    res.write(': connected\n\n');
    this.trackSse(session, res);
    const ka = setInterval(() => res.write(': keepalive\n\n'), 15_000);
    res.on('close', () => clearInterval(ka));
  }

  /** An open stream keeps its session from being reclaimed; idle time starts when it closes. */
  private trackSse(session: Session, res: ServerResponse): void {
    session.sseClients.add(res);
    res.on('close', () => {
      session.sseClients.delete(res);
      session.lastSeen = Date.now();
    });
  }

  private makeSinkFor(session: Session): OutgoingMessageSink {
    return {
      send: (message: JsonRpcMessage) => {
        // Fan out notifications + responses to every active SSE client.
        for (const sse of session.sseClients) {
          if (sse.writableEnded || sse.destroyed) continue;
          try { writeSse(sse, message); } catch (err) {
            console.error('[ifc-lite-mcp http] event stream write failed', err);
          }
        }
      },
    };
  }
}

// ── Built-in authenticators ──────────────────────────────────────────────

export class BearerTokenAuth implements HttpAuthenticator {
  constructor(private tokens: Map<string, AuthScope>) {}

  authenticate(req: IncomingMessage): AuthScope | null {
    const header = req.headers.authorization ?? '';
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    return this.tokens.get(match[1]) ?? null;
  }
}

/** Permissive authenticator for local dev — ALL requests get full scope. */
export class AllowAllAuth implements HttpAuthenticator {
  constructor(private scope: AuthScope) {}
  authenticate(): AuthScope { return this.scope; }
}

/**
 * Browsers send an Origin in serialized form (`scheme://host[:port]`,
 * lowercase host, default port dropped), so allowlist entries are compared in
 * that form. Anything that is not a bare http(s) origin is a configuration error.
 */
function normalizeAllowedOrigin(entry: string): string {
  const origin = normalizeOrigin(entry);
  // `href` keeps credentials, a path and an empty `?` or `#`; `origin` does not.
  if (origin === null || new URL(entry).href !== `${origin}/`) {
    throw new Error(`Invalid allowed origin "${entry}": expected http(s)://host[:port] with no path, query or credentials`);
  }
  return origin;
}
