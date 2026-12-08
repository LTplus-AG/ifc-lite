/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Serving 2026-07-28 requests over HTTP, where there is no session.
 *
 * The protocol keeps no state between requests, but this server does:
 * `model_load` puts a model in a registry that later calls name by
 * `model_id`. That state lives in one `MCPServer` per principal: the scope
 * the authenticator returned, compared with `sameScope`. Requests whose
 * scopes compare equal share loaded models and layer drafts; any others
 * never see each other's. A scope with neither `user` nor `session` names
 * nobody, so http.ts sends that caller back to 2025 sessions rather than
 * risk merging two credentials. The CLI gives every token its own session,
 * and anonymous callers the session 'anonymous' (one shared server).
 * The server counts against `maxSessions` and is reclaimed by the same idle
 * rule as a 2025 session; after that its models are gone and the client
 * loads them again.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JsonRpcMessage, JsonRpcRequest, JsonRpcResponse } from '../protocol/index.js';
import { errorResponse } from '../protocol/jsonrpc.js';
import { isModernVersion, modernHttpStatus, type EraHeaders } from '../sdk/era.js';
import type { MCPServer } from '../server.js';
import { acceptsSse, header, jsonAnswer, sendJson, startSse, writeSse } from './http-helpers.js';

export function eraHeaders(req: IncomingMessage): EraHeaders {
  return { protocolVersion: header(req, 'mcp-protocol-version'), method: header(req, 'mcp-method'), name: header(req, 'mcp-name') };
}

/** The 2026-07-28 header/body mismatch error (the SDK's internal HEADER_MISMATCH_ERROR_CODE). */
const HEADER_MISMATCH = -32020;

/** The body field `Mcp-Name` mirrors, per method (SEP-2243). */
const NAME_FIELD: Record<string, string> = { 'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri' };
const BASE64_PREFIX = '=?base64?';
const BASE64_SUFFIX = '?=';

/** An `Mcp-Name` value, Base64 sentinel decoded; undefined when the sentinel is not canonical Base64 of UTF-8. */
function decodeName(raw: string): string | undefined {
  if (!(raw.startsWith(BASE64_PREFIX) && raw.endsWith(BASE64_SUFFIX))) return raw;
  // '=?base64?=' overlaps prefix and suffix: not a sentinel.
  if (raw.length < BASE64_PREFIX.length + BASE64_SUFFIX.length) return undefined;
  const b64 = raw.slice(BASE64_PREFIX.length, raw.length - BASE64_SUFFIX.length);
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.toString('base64') !== b64) return undefined;
  // Valid UTF-8 survives a round trip; replaced sequences do not.
  const text = bytes.toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
}

/**
 * The standard-header rule for a 2026-07-28 HTTP request: `MCP-Protocol-Version`
 * and `Mcp-Method` present, and `Mcp-Name` present and equal to the body's
 * name or uri, so a gateway that routes or authorises by header sees what
 * runs. `classifyEra` already cross-checks the values it is given. Mirrors
 * the SDK's `validateStandardRequestHeaders`, which 2.4 does not export.
 * Answers 400 with -32020, or undefined when the headers are fine.
 */
export function headerMismatch(message: JsonRpcRequest, headers: EraHeaders): JsonRpcResponse | undefined {
  const fail = (header: string, body: string) => errorResponse(message.id, HEADER_MISMATCH, `Bad Request: the request headers and body disagree: ${body}`, { mismatch: { header, body } });
  if (headers.protocolVersion === undefined) return fail('(missing)', 'the required MCP-Protocol-Version header is absent');
  if (headers.method === undefined) return fail('(missing)', `the body names method ${message.method} but the required Mcp-Method header is absent`);
  if (!Object.hasOwn(NAME_FIELD, message.method)) return undefined;
  const field = NAME_FIELD[message.method];
  const bodyValue = (message.params as Record<string, unknown> | undefined)?.[field];
  const value = typeof bodyValue === 'string' ? bodyValue : undefined;
  // The SDK's order: a missing header matters only with a body value; a bad sentinel always does.
  if (headers.name === undefined) {
    return value === undefined ? undefined : fail('(missing)', `the body carries params.${field}="${value}" but the required Mcp-Name header is absent`);
  }
  const raw = headers.name.trim();
  const name = decodeName(raw);
  if (name === undefined) return fail(raw, 'the Mcp-Name header carries an invalid Base64 sentinel value');
  return value === undefined || name === value ? undefined : fail(raw, `the body carries params.${field}="${value}" but the Mcp-Name header names "${name}"`);
}

/** Whether `MCP-Protocol-Version` names a revision we serve without a session. */
export function isModernHeader(req: IncomingMessage): boolean {
  return isModernVersion(header(req, 'mcp-protocol-version')?.trim());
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
  const streams = 'method' in message && message.method === 'tools/call' && params?._meta?.progressToken != null;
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
