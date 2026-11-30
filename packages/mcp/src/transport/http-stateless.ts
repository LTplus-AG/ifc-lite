/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Serving 2026-07-28 requests over HTTP, where there is no session.
 *
 * The protocol keeps no state between requests, but this server does:
 * `model_load` puts a model in a registry that later calls name by
 * `model_id`. That state lives in one `MCPServer` per authenticated
 * principal: requests whose scopes compare equal (`sameScope`, the rule a
 * 2025 session id is checked with) share loaded models and layer drafts, and
 * any others never see each other's. The CLI gives every token its own
 * scope `session`, so there each token is its own principal.
 * With no authenticator (loopback dev) every caller is the same principal.
 * The server counts against `maxSessions` and is reclaimed by the same idle
 * rule as a 2025 session; after that its models are gone and the client
 * loads them again.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JsonRpcMessage, JsonRpcResponse } from '../protocol/index.js';
import { MODERN_VERSIONS, modernHttpStatus, type EraHeaders } from '../sdk/era.js';
import type { MCPServer } from '../server.js';
import { acceptsSse, header, jsonAnswer, sendJson, startSse, writeSse } from './http-helpers.js';

export function eraHeaders(req: IncomingMessage): EraHeaders {
  return { protocolVersion: header(req, 'mcp-protocol-version'), method: header(req, 'mcp-method'), name: header(req, 'mcp-name') };
}

/** Whether `MCP-Protocol-Version` names a revision we serve without a session. */
export function isModernHeader(req: IncomingMessage): boolean {
  const version = header(req, 'mcp-protocol-version')?.trim();
  return version !== undefined && MODERN_VERSIONS.includes(version);
}

/**
 * Answers one 2026-07-28 request. SSE only for a tools/call that asked for
 * progress, when the client accepts it (the stream carries that call's
 * progress and its response, and closes); JSON otherwise, so every other
 * error keeps its HTTP status. The client closing the response cancels the
 * request, also when it left while the principal's server was being built.
 */
export async function serveStateless(
  server: MCPServer,
  message: JsonRpcMessage,
  req: IncomingMessage,
  res: ServerResponse,
  dispatch: (run: () => Promise<JsonRpcResponse | null>) => Promise<JsonRpcResponse | null>,
): Promise<void> {
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  // Nobody reads a response after the client left: drop it.
  const gone = () => abort.signal.aborted || res.writableEnded;
  if (req.socket.destroyed) abort.abort();
  const params = 'params' in message ? message.params as { _meta?: { progressToken?: unknown } } | undefined : undefined;
  const streams = 'method' in message && message.method === 'tools/call' && params?._meta?.progressToken !== undefined;
  if (streams && acceptsSse(req)) {
    startSse(res);
    const sink = { send: (m: JsonRpcMessage) => { if (!gone()) writeSse(res, m); } };
    const response = await dispatch(() => server.handleStateless(message, sink, abort.signal));
    if (gone()) return;
    if (response) writeSse(res, response);
    res.end();
    return;
  }
  const response = await dispatch(() => server.handleStateless(message, null, abort.signal));
  if (gone()) return;
  const answer = jsonAnswer(message, response);
  sendJson(res, answer && 'error' in answer ? modernHttpStatus(answer.error.code) : 200, answer);
}
