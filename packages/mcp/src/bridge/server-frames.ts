/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tab's parser for frames FROM the bridge (#9523). Browser-safe.
 * Re-exported by `bridge-protocol.ts`.
 */

import type {
  BridgeCallMessage,
  BridgeCancelMessage,
  BridgeErrorCode,
  BridgeErrorMessage,
  BridgePermission,
  BridgeResultAckMessage,
  BridgeServerMessage,
  BridgeSurfaceMessage,
  BridgeWelcomeMessage,
  ParseResult,
} from './protocol.js';
import { isRecord } from './json-bounds.js';
import { clip, quoted } from './sanitize.js';

function isPermission(v: unknown): v is BridgePermission {
  return v === 'read-only' || v === 'read-write';
}

/** Parse a frame from the bridge (for the tab). Lenient: checks `type` and the fields the tab acts on. */
export function parseServerMessage(text: string, options: { resultAck: true }): ParseResult<BridgeServerMessage | BridgeResultAckMessage>;
export function parseServerMessage(text: string): ParseResult<BridgeServerMessage>;
export function parseServerMessage(text: string, options?: { resultAck: true }): ParseResult<BridgeServerMessage | BridgeResultAckMessage> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `not JSON: ${clip((err as Error).message, 120)}` };
  }
  if (!isRecord(raw)) return { ok: false, error: 'message must be a JSON object' };
  switch (raw.type) {
    case 'welcome': {
      if (typeof raw.sessionId !== 'string' || !isPermission(raw.permission)) return { ok: false, error: 'malformed welcome' };
      // `features` is optional (older bridges omit it); anything but strings is dropped, never fatal.
      const bridgeRec = isRecord(raw.bridge) ? raw.bridge : undefined;
      const welcome: BridgeWelcomeMessage = {
        type: 'welcome',
        protocol: typeof raw.protocol === 'number' ? raw.protocol : 1,
        sessionId: raw.sessionId,
        permission: raw.permission,
        readOnlyCeiling: Boolean(raw.readOnlyCeiling),
        bridge: {
          name: typeof bridgeRec?.name === 'string' ? bridgeRec.name : '',
          version: typeof bridgeRec?.version === 'string' ? bridgeRec.version : '',
        },
        features: Array.isArray(raw.features) ? raw.features.filter((f): f is string => typeof f === 'string') : [],
        ...(typeof raw.proof === 'string' ? { proof: raw.proof } : {}),
        ...(raw.resultAck === true ? { resultAck: true as const } : {}),
      };
      return { ok: true, value: welcome };
    }
    case 'call': {
      if (typeof raw.sessionId !== 'string' || typeof raw.id !== 'string' || typeof raw.name !== 'string' || !isRecord(raw.arguments)) {
        return { ok: false, error: 'malformed call' };
      }
      const callMsg: BridgeCallMessage = {
        type: 'call',
        sessionId: raw.sessionId,
        id: raw.id,
        name: raw.name,
        arguments: raw.arguments,
      };
      return { ok: true, value: callMsg };
    }
    case 'a2ui-surface': {
      if (typeof raw.sessionId !== 'string' || typeof raw.id !== 'string' || !isRecord(raw.surface)
        || !Array.isArray(raw.surface.messages) || (raw.surface.title !== undefined && typeof raw.surface.title !== 'string')) {
        return { ok: false, error: 'malformed A2UI surface' };
      }
      const surfaceMsg: BridgeSurfaceMessage = {
        type: 'a2ui-surface',
        sessionId: raw.sessionId,
        id: raw.id,
        surface: {
          messages: raw.surface.messages,
          ...(raw.surface.title !== undefined ? { title: raw.surface.title } : {}),
        },
      };
      return { ok: true, value: surfaceMsg };
    }
    case 'cancel': {
      if (typeof raw.sessionId !== 'string' || typeof raw.id !== 'string') return { ok: false, error: 'malformed cancel' };
      const cancelMsg: BridgeCancelMessage = {
        type: 'cancel',
        sessionId: raw.sessionId,
        id: raw.id,
        reason: raw.reason === 'timeout' ? 'timeout' : 'cancelled',
      };
      return { ok: true, value: cancelMsg };
    }
    case 'result-ack':
      if (!options?.resultAck) return { ok: false, error: `unknown message type ${quoted(raw.type, 32)}` };
      if (typeof raw.sessionId !== 'string' || typeof raw.id !== 'string' || typeof raw.accepted !== 'boolean') {
        return { ok: false, error: 'malformed result acknowledgement' };
      }
      return { ok: true, value: { type: 'result-ack', sessionId: raw.sessionId, id: raw.id, accepted: raw.accepted } };
    case 'error': {
      if (typeof raw.code !== 'string' || typeof raw.message !== 'string') return { ok: false, error: 'malformed error' };
      const errMsg: BridgeErrorMessage = {
        type: 'error',
        code: raw.code as BridgeErrorCode,
        message: raw.message,
      };
      return { ok: true, value: errMsg };
    }
    default:
      return { ok: false, error: `unknown message type ${quoted(raw.type, 32)}` };
  }
}
