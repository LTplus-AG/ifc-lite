/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which protocol era an inbound message belongs to.
 *
 * - legacy (2025-03-26 .. 2025-11-25): a connection opens with `initialize`;
 *   on HTTP the `Mcp-Session-Id` header names that connection afterwards.
 * - modern (2026-07-28): no handshake and no session. Each request carries
 *   its revision and client capabilities in `params._meta`, and the server
 *   answers it on its own.
 *
 * The SDK's `classifyInboundRequest` makes the call (body first, then the
 * HTTP headers when there are any); stdio and in-process pass no headers.
 */

import {
  classifyInboundRequest,
  isJSONRPCNotification,
  isJSONRPCRequest,
  ProtocolErrorCode,
  UnsupportedProtocolVersionError,
} from '@modelcontextprotocol/server';
import { PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS, type JsonRpcMessage, type JsonRpcResponse, type ServerCapabilities } from '../protocol/index.js';
import { errorResponse } from '../protocol/jsonrpc.js';

const FIRST_MODERN_VERSION = '2026-07-28';
/** Whether `version` is a revision without the initialize handshake. */
const isModern = (version: string) => version >= FIRST_MODERN_VERSION;
const newestFirst = (versions: string[]) => versions.sort().reverse();

/** Revisions served per request, newest first: `server/discover` lists these. */
export const MODERN_VERSIONS: readonly string[] = newestFirst([...SUPPORTED_PROTOCOL_VERSIONS].filter(isModern));

/** Handshake revisions; the SDK offers the first one when `initialize` asks for a version we do not speak. */
export const LEGACY_VERSIONS: readonly string[] = [
  PROTOCOL_VERSION,
  ...newestFirst([...SUPPORTED_PROTOCOL_VERSIONS].filter((v) => v !== PROTOCOL_VERSION && !isModern(v))),
];

/** Whether `version` is a revision we serve per request (an `MCP-Protocol-Version` value or an envelope claim). */
export function isModernVersion(version: string | undefined): boolean {
  return version !== undefined && MODERN_VERSIONS.includes(version);
}

export type Era = 'legacy' | 'modern';

/** HTTP request headers the classification cross-checks against the body. */
export interface EraHeaders {
  protocolVersion?: string;
  method?: string;
  name?: string;
}

type EraRoute =
  | { era: Era }
  /** Refused before dispatch. `response` is null for a notification. */
  | { era: 'rejected'; response: JsonRpcResponse | null; httpStatus: number };

const LEGACY: EraRoute = { era: 'legacy' };
const MODERN: EraRoute = { era: 'modern' };

export function classifyEra(message: JsonRpcMessage, headers: EraHeaders = {}): EraRoute {
  if (!isJSONRPCRequest(message) && !isJSONRPCNotification(message)) {
    // Named 2026-07-28 in the header: a sessionless client, so it gets a JSON-RPC answer.
    if (isModernVersion(headers.protocolVersion?.trim())) {
      const id = 'id' in message && (typeof message.id === 'string' || typeof message.id === 'number') ? message.id : null;
      return { era: 'rejected', response: errorResponse(id, ProtocolErrorCode.InvalidRequest, 'Invalid JSON-RPC request'), httpStatus: 400 };
    }
    // Otherwise malformed envelopes and client responses keep the legacy
    // path, which answers them as it always has (see LoopbackTransport.deliver).
    return LEGACY;
  }
  const outcome = classifyInboundRequest({
    httpMethod: 'POST',
    body: message,
    protocolVersionHeader: headers.protocolVersion,
    mcpMethodHeader: headers.method,
    mcpNameHeader: headers.name,
  });
  if (outcome.kind === 'legacy') return LEGACY;
  const id = isJSONRPCRequest(message) ? message.id : null;
  // A notification is refused without a body: JSON-RPC never answers one.
  const answer = (response: JsonRpcResponse) => (isJSONRPCRequest(message) ? response : null);
  if (outcome.kind === 'reject') {
    return { era: 'rejected', response: answer(errorResponse(id, outcome.code, outcome.message, outcome.data)), httpStatus: outcome.httpStatus };
  }
  // An envelope claiming a revision we do not serve, a 2025 one included:
  // those never had an envelope. `supported` lists only what an envelope may
  // name (as the SDK's own entry does); 2025 clients find theirs through initialize.
  const requested = outcome.classification.revision;
  if (!isModernVersion(requested)) return { era: 'rejected', response: answer(unsupported(id, MODERN_VERSIONS, requested ?? 'unknown')), httpStatus: 400 };
  return MODERN;
}

/**
 * The answer to a 2026-07-28 request this deployment will not serve without a
 * session: -32022 listing the 2025 revisions, so the client falls back to
 * initialize (the spec's fallback on a recognised modern error).
 */
export function legacyOnly(id: string | number, why: string): JsonRpcResponse {
  return unsupported(id, LEGACY_VERSIONS, MODERN_VERSIONS[0], why);
}

/** -32022: the client picks a revision from `supported` and retries. */
function unsupported(id: string | number | null, supported: readonly string[], requested: string, why?: string): JsonRpcResponse {
  const error = new UnsupportedProtocolVersionError({ supported: [...supported], requested }, why);
  return errorResponse(id, error.code, error.message, error.data);
}

/**
 * What a 2026-07-28 client may rely on. Change notifications reach such
 * clients only through `subscriptions/listen`, which is not served yet, and
 * logging has no per-connection level any more (log lines are not forwarded
 * to these clients), so neither is advertised.
 */
export function modernCapabilities(capabilities: ServerCapabilities): ServerCapabilities {
  const { logging: _logging, tools, resources, prompts, ...rest } = capabilities;
  return {
    ...rest,
    ...(tools && { tools: {} }),
    ...(resources && { resources: {} }),
    ...(prompts && { prompts: {} }),
  };
}

/**
 * The HTTP status a 2026-07-28 JSON-RPC error answer goes out with. An error
 * a dispatched request produced is the payload of a 200, except the two the
 * spec ties to a status: unknown method (404) and missing client capability
 * (400). Mirrors the SDK's rule, which it does not export.
 */
export function modernHttpStatus(code: number): number {
  if (code === ProtocolErrorCode.MethodNotFound) return 404;
  if (code === ProtocolErrorCode.MissingRequiredClientCapability) return 400;
  return 200;
}
