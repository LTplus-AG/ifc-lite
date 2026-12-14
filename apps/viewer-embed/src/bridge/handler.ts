/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inbound postMessage command handler: receives commands from the parent SDK,
 * dispatches them to the store and renderer, and handles the
 * READY → INIT → INIT_ACK handshake.
 */

import {
  isEmbedMessage,
  createResponse,
  createEvent,
  EMBED_SOURCE,
  PROTOCOL_VERSION,
  type EmbedMessageEnvelope,
  type InboundCommandType,
} from '@ifc-lite/embed-protocol';
import { handleBridgeCommand, type BridgeContext } from './commands.js';

/** Optional security knobs for the bridge (all opt-in; defaults preserve the public-widget behaviour). */
interface BridgeOptions {
  /**
   * Optional inbound origin allowlist. When non-empty, postMessage commands
   * whose event.origin is not on the list are dropped. When empty/undefined
   * the bridge accepts any sender (public read-only embed default).
   */
  allowedOrigins?: string[];
  /**
   * Optional expected parent origin (e.g. from ?parentOrigin= or
   * document.referrer). Used as the outbound targetOrigin for content-bearing
   * events before the first inbound message arrives, so they are not broadcast
   * to '*'. The READY handshake still uses '*' regardless.
   */
  expectedParentOrigin?: string;
  /**
   * Optional INIT token. When set, the INIT command's payload.token must match
   * or the INIT is rejected.
   */
  initToken?: string;
}

let ctx: BridgeContext | null = null;
let allowedOrigins: string[] = [];
let initToken: string | undefined;
/**
 * Outbound targetOrigin. '*' until a concrete parent origin is known. The
 * READY handshake is always allowed to post to '*'; content-bearing events are
 * withheld while this is '*' (see emitToParent).
 */
let parentOrigin: string = '*';
/** True once a concrete (non-'*') parentOrigin has been captured. */
let parentOriginResolved = false;

/** Is `origin` permitted given the configured allowlist? Empty allowlist permits all. */
function isOriginAllowed(origin: string): boolean {
  if (allowedOrigins.length === 0) return true;
  return allowedOrigins.includes(origin);
}

/** Adopt a concrete outbound targetOrigin once, ignoring '*'/'null'. */
function captureParentOrigin(origin: string | undefined) {
  if (parentOriginResolved) return;
  if (!origin || origin === 'null' || origin === '*') return;
  parentOrigin = origin;
  parentOriginResolved = true;
}

/** Initialize the bridge with store and callback references */
export function initBridge(context: BridgeContext, options: BridgeOptions = {}) {
  ctx = context;
  allowedOrigins = options.allowedOrigins ?? [];
  initToken = options.initToken;
  // Seed the outbound targetOrigin from an expected parent origin so
  // content-bearing auto-load events are not broadcast to '*' before any
  // inbound command is received. Crucially this seed stays *overridable*: a
  // stale/misconfigured ?parentOrigin= or referrer must not permanently lock
  // the target, or replies/events would be addressed to the wrong origin and
  // silently dropped. The first valid inbound message confirms the real origin
  // (via captureParentOrigin in onMessage) and supersedes this seed.
  const seed = options.expectedParentOrigin;
  if (seed && seed !== 'null' && seed !== '*') {
    parentOrigin = seed;
    parentOriginResolved = false;
  }
  window.addEventListener('message', onMessage);

  // Send READY event to parent (handshake bootstrap — allowed to use '*').
  emitToParent(createEvent('READY', { version: PROTOCOL_VERSION }));
}

/** Clean up the bridge */
export function destroyBridge() {
  window.removeEventListener('message', onMessage);
  ctx = null;
  allowedOrigins = [];
  initToken = undefined;
  parentOrigin = '*';
  parentOriginResolved = false;
}

/** Emit an event to the parent window */
export function emitToParent(msg: EmbedMessageEnvelope, transfer?: Transferable[]) {
  if (window.parent === window) return; // Not in an iframe
  // Only the READY handshake (carries no model data) may broadcast to '*'.
  // Withhold every other message until a concrete parentOrigin is known so we
  // don't leak content/responses to unknown ancestor origins.
  if (parentOrigin === '*' && msg.type !== 'READY') return;
  window.parent.postMessage(msg, parentOrigin, transfer ?? []);
}

/** Emit a typed event to the parent */
export function emitEvent(type: string, data?: unknown) {
  emitToParent({
    source: EMBED_SOURCE,
    version: PROTOCOL_VERSION,
    type,
    data,
  });
}

// ---- Internal message handler ----

function onMessage(event: MessageEvent) {
  if (!isEmbedMessage(event.data)) return;
  if (!ctx) return;

  // When an allowlist is configured, drop inbound commands from any other
  // origin. With no allowlist (the public-widget default) every sender is
  // accepted, preserving generic embedding.
  if (!isOriginAllowed(event.origin)) return;

  // Mirror the SDK side's event.source check (packages/embed-sdk/src/index.ts
  // onMessage: `event.source !== this.iframe.contentWindow`). Unlike the SDK,
  // the embed side does not know its host's window at construction time --
  // but `emitToParent` already has a fixed reference: it only ever posts to
  // `window.parent` (and treats `window.parent === window` as "not in an
  // iframe", see below). So `window.parent` is the exact mirror of the SDK's
  // `this.iframe.contentWindow`: the one window this side could ever reply
  // to. An event.source that isn't window.parent is rejected from message
  // zero -- fail-closed, no first-message gap, no latch to reset.
  //
  // A grandparent (or other ancestor) frame is rejected here too. That is
  // consistent, not a new limitation: emitToParent never targets anything
  // but window.parent, so an ancestor further up the chain could never have
  // received a reply anyway.
  if (event.source !== window.parent) return;

  const msg = event.data as EmbedMessageEnvelope;

  // Capture the first valid inbound origin as the outbound targetOrigin so all
  // subsequent replies/events go only to that origin instead of '*'.
  captureParentOrigin(event.origin);

  const { type, requestId, data } = msg;
  const deps = { ctx, initToken, emitToParent, emitEvent };

  // Handle commands with request/response pattern
  if (requestId) {
    handleBridgeCommand(deps, type as InboundCommandType, data, requestId).catch((err) => {
      emitToParent(createResponse(requestId, undefined, {
        code: 'COMMAND_FAILED',
        message: err instanceof Error ? err.message : String(err),
      }));
    });
    return;
  }

  // Handle fire-and-forget commands (no requestId)
  handleBridgeCommand(deps, type as InboundCommandType, data).catch(() => {
    // swallow-ok: fire-and-forget postMessage commands have no requestId to reply to
  });
}
