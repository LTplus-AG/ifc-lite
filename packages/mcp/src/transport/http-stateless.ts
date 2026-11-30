/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Serving 2026-07-28 requests over HTTP, where there is no session.
 *
 * The protocol keeps no state between requests, but this server does:
 * `model_load` puts a model in a registry that later calls name by
 * `model_id`. That state lives in one `MCPServer` per authenticated
 * principal (`sameScope`): requests with the same token share loaded models
 * and layer drafts, requests with different tokens never see each other's.
 * With no authenticator (loopback dev) every caller is the same principal.
 * The server counts against `maxSessions` and is reclaimed by the same idle
 * rule as a 2025 session; after that its models are gone and the client
 * loads them again.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JsonRpcMessage, JsonRpcResponse } from '../protocol/index.js';
import { isModern, modernHttpStatus, type EraHeaders } from '../sdk/era.js';
import type { MCPServer } from '../server.js';
import { acceptsSse, header, jsonAnswer, sendJson, startSse, writeSse } from './http-helpers.js';

export function eraHeaders(req: IncomingMessage): EraHeaders {
  return { protocolVersion: header(req, 'mcp-protocol-version'), method: header(req, 'mcp-method'), name: header(req, 'mcp-name') };
}

/** Whether the request names a 2026-07-28-era revision in `MCP-Protocol-Version`. */
export function isModernHeader(req: IncomingMessage): boolean {
  const version = header(req, 'mcp-protocol-version')?.trim();
  return version !== undefined && isModern(version);
}

/**
 * Answers one 2026-07-28 request. SSE only when the client accepts it and
 * asked for progress (the stream then carries that request's progress and its
 * response, and closes); JSON otherwise. The client closing the response
 * cancels the request.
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
  const params = 'params' in message ? message.params as { _meta?: { progressToken?: unknown } } | undefined : undefined;
  if (acceptsSse(req) && params?._meta?.progressToken !== undefined) {
    startSse(res);
    const sink = { send: (m: JsonRpcMessage) => { if (!res.writableEnded) writeSse(res, m); } };
    const response = await dispatch(() => server.handleStateless(message, sink, abort.signal));
    if (res.writableEnded) return;
    if (response) writeSse(res, response);
    res.end();
    return;
  }
  const response = await dispatch(() => server.handleStateless(message, null, abort.signal));
  if (res.writableEnded) return;
  const answer = jsonAnswer(message, response);
  sendJson(res, answer && 'error' in answer ? modernHttpStatus(answer.error.code) : 200, answer);
}
