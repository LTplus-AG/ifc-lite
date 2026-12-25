/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tab's end of `ifc-lite-mcp --bridge` (#9523): one WebSocket to the
 * bridge on this computer, serving the tools it announced at pairing.
 *
 *   tab -> hello { read-only, tools }      bridge -> welcome { sessionId, readOnlyCeiling }
 *   bridge -> call { id, name, arguments }  tab -> result { id, result }
 *   bridge -> cancel { id }                 (the call's AbortSignal fires; no result is sent)
 *   tab -> update { permission, tools }     (the user allowed or stopped edits)
 *
 * Rules this class owns:
 *   - It connects only when `connect()` is called, and only to 127.0.0.1.
 *   - Every frame from the bridge is checked with the protocol's own
 *     validator. Invalid frames, frames naming another session and calls that
 *     arrive before `welcome` are ignored without closing the socket.
 *   - Each call gets its own AbortController. `cancel`, the socket closing,
 *     `disconnect()` and `pagehide` abort it, and an aborted call's late
 *     result is not sent: the bridge has already settled it and would drop it.
 *   - A pairing code works once. After any drop the client stays
 *     `disconnected` (or `error`) and never retries with the old code; the
 *     user pairs again with a fresh link.
 *   - Nothing here throws into the event loop.
 *   - Calls are admitted by `CallAdmission`: a few run at once, each with a
 *     tab-side time limit; a peer that floods is disconnected.
 *   - The activity log records tool, model, duration and outcome per call,
 *     never arguments or results (an applied edit's row says what changed).
 *   - Every pairing starts read-only. `setPermission` is the only way to
 *     grant edits; `canEditNow()` is what the tab's own dispatcher asks
 *     before it writes, so the grant is enforced here, not only by the
 *     bridge. A revoke takes effect at once for every call not yet written:
 *     each edit checks the grant synchronously with its write.
 */

import { agentSurfaces } from './agent-surfaces.js';
import {
  BRIDGE_FEATURE_IMAGE_CONTENT,
  BRIDGE_FEATURE_UI_EVENTS,
  BRIDGE_LIMITS,
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_SURFACE_TOOL,
  normalizePairingCode,
  parseServerMessage,
  parseTabMessage,
  type BridgeHelloMessage,
  type BridgeUiEvent,
  type BridgeUpdateMessage,
} from '@ifc-lite/mcp/bridge-protocol';
import type { AgentBridgePermission, AgentBridgeStatus } from './state';
import { CALL_LIMITS, type CallLimits } from './call-admission';
import { CallRunner } from './call-runner';
import { handshakeProofs } from './resume';
import { sendUiEventFrame } from './ui-event-frame';
import { FLOOD_CLOSE, WELCOME_TIMEOUT_CLOSE, statusForClose } from './close-outcome';


import { DEFAULT_WELCOME_TIMEOUT_MS, type BridgeClientOptions, type WebSocketLike } from './client-options';
export { DEFAULT_WELCOME_TIMEOUT_MS, type BridgeClientOptions, type WebSocketConstructor, type LocalNetworkPermission, type WebSocketLike } from './client-options';
const OPEN = 1;

function adaptBrowserWebSocket(raw: WebSocket): WebSocketLike {
  let onopen: WebSocketLike['onopen'] = null;
  let onmessage: WebSocketLike['onmessage'] = null;
  let onclose: WebSocketLike['onclose'] = null;
  let onerror: WebSocketLike['onerror'] = null;
  return {
    get readyState() { return raw.readyState; },
    get onopen() { return onopen; },
    set onopen(fn) { onopen = fn; raw.onopen = fn ? (event) => fn(event) : null; },
    get onmessage() { return onmessage; },
    set onmessage(fn) { onmessage = fn; raw.onmessage = fn ? (event) => fn(event) : null; },
    get onclose() { return onclose; },
    set onclose(fn) { onclose = fn; raw.onclose = fn ? (event) => fn(event) : null; },
    get onerror() { return onerror; },
    set onerror(fn) { onerror = fn; raw.onerror = fn ? (event) => fn(event) : null; },
    send(data: string) { raw.send(data); },
    close(code?: number, reason?: string) { raw.close(code, reason); },
  };
}

function warn(message: string, err?: unknown): void {
  console.warn(`[agent-bridge] ${message}`, ...(err === undefined ? [] : [err]));
}

export class BridgeClient {
  private proofs?: Awaited<ReturnType<typeof handshakeProofs>>;
  private ws: WebSocketLike | null = null;
  private sessionId: string | null = null;
  /** The bridge accepts `ui-event` frames (welcome.features). */
  private uiEvents = false;
  private opened = false;
  private ended = false;
  private lastFrameError: string | null = null;
  private welcomeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly limits: CallLimits;
  private runner: CallRunner | null = null;
  private current: AgentBridgeStatus = { kind: 'idle' };
  private readonly mutating: ReadonlySet<string>;
  private readonly now: () => number;
  private readonly lifecycle: BridgeClientOptions['lifecycle'];
  private readonly onPageHide = (): void => this.end({ kind: 'disconnected', reason: 'page-hidden' }, 1000, 'page hidden');

  constructor(private readonly opts: BridgeClientOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.limits = { ...CALL_LIMITS, ...opts.limits };
    this.lifecycle = opts.lifecycle !== undefined ? opts.lifecycle : (typeof window === 'undefined' ? null : window);
    this.mutating = new Set(opts.tools.filter((tool) => !tool.readOnly).map((tool) => tool.name));
  }

  get status(): AgentBridgeStatus {
    return this.current;
  }

  /** True only while paired and the user has allowed edits (and the bridge allows them). */
  canEditNow(): boolean {
    return this.current.kind === 'connected' && this.current.permission === 'read-write' && !this.current.readOnlyCeiling;
  }

  /**
   * Grant (`read-write`) or revoke (`read-only`) edits on the live session,
   * and tell the bridge with an `update` carrying the permission and the tool
   * list. The tab's revoke changes first and synchronously, so a revoke
   * refuses every edit not yet written even if the update is lost. Returns
   * false when nothing changed (not paired, already so, or a grant the
   * bridge's `--read-only` ceiling forbids).
   */
  setPermission(permission: AgentBridgePermission): boolean {
    const status = this.current;
    // `connected` holds only between welcome and the end, so the socket and session id are set.
    if (status.kind !== 'connected' || !this.ws || !this.sessionId) return false;
    if (permission === status.permission || (permission === 'read-write' && status.readOnlyCeiling)) return false;
    const ws = this.ws;
    const update: BridgeUpdateMessage = { type: 'update', sessionId: this.sessionId, permission, tools: [...this.opts.tools] };
    const json = JSON.stringify(update);
    // The bridge refuses an invalid update with an error frame that does not
    // say which frame it was, so the tab would show a grant the bridge never
    // applied. Check with the bridge's own validator first: an update it
    // would refuse grants nothing (a revoke still applies in the tab).
    const valid = parseTabMessage(json);
    if (!valid.ok) {
      warn(`the permission update would be refused by the bridge: ${valid.error}`);
      if (permission === 'read-write') return false;
    }
    // Revoke before sending; grant only after the update was sent successfully.
    if (permission === 'read-only') this.setStatus({ ...status, permission });
    try {
      if (valid.ok) ws.send(json);
    } catch (err) {
      warn('could not tell the bridge about the permission change', err);
      if (permission === 'read-write') return false;
    }
    if (permission === 'read-write') this.setStatus({ ...status, permission });
    return true;
  }

  /** Send a click on an agent-pushed surface back to the agent; false when it cannot go (see `sendUiEventFrame`). */
  sendUiEvent(event: BridgeUiEvent): boolean {
    const ws = this.ws;
    if (this.current.kind !== 'connected' || !ws || !this.sessionId || !this.uiEvents) return false;
    return sendUiEventFrame((json) => ws.send(json), this.sessionId, event);
  }

  /** Open the socket and pair. Call once per client: a used pairing code is never resent. */
  connect(): void {
    if (this.ws || this.ended) return;
    this.setStatus({ kind: 'connecting', port: this.opts.port });
    const NativeWebSocket = typeof globalThis.WebSocket === 'function' ? globalThis.WebSocket : undefined;
    if (!this.opts.WebSocket && !NativeWebSocket) {
      this.end({ kind: 'error', code: 'unreachable', port: this.opts.port });
      return;
    }
    let ws: WebSocketLike;
    try {
      // 127.0.0.1, never `localhost`: no resolver involved, and it is the
      // Host the bridge expects.
      const url = `ws://127.0.0.1:${this.opts.port}/`;
      ws = this.opts.WebSocket ? new this.opts.WebSocket(url) : adaptBrowserWebSocket(new NativeWebSocket!(url));
    } catch (err) {
      // Thrown synchronously when the browser blocks the address outright.
      warn('the browser refused to open the connection', err);
      this.end({ kind: 'error', code: 'permission-denied', port: this.opts.port });
      return;
    }
    this.ws = ws;
    ws.onopen = () => this.guard('open', () => this.handleOpen(ws));
    ws.onmessage = (event) => this.guard('message', () => this.handleMessage(ws, event.data));
    ws.onclose = (event) => this.guard('close', () => this.handleClose(ws, event.code));
    ws.onerror = () => { /* a close event always follows; it carries the outcome */ };
    this.lifecycle?.addEventListener('pagehide', this.onPageHide);
  }

  /** Close the connection at the user's request. In-flight calls are aborted and not answered. */
  disconnect(): void {
    this.end({ kind: 'idle' }, 1000, 'disconnected by the user');
  }

  // ── socket events ────────────────────────────────────────────────────

  private handleOpen(ws: WebSocketLike): void {
    if (ws !== this.ws) return;
    this.opened = true;
    this.setStatus({ kind: 'connecting', port: this.opts.port, opened: true });
    const hello: BridgeHelloMessage = {
      type: 'hello',
      protocol: BRIDGE_PROTOCOL_VERSION,
      pairingCode: normalizePairingCode(this.opts.pairingCode),
      permission: 'read-only',
      resultAck: true,
      a2uiSurface: true,
      tools: [...this.opts.tools],
      ...(this.opts.clientInfo ? { client: this.opts.clientInfo } : {}),
    };
    if (this.opts.authenticate) {
      const resume = this.opts.authenticate.resume;
      void handshakeProofs(resume ? this.opts.pairingCode : hello.pairingCode, this.opts.authenticate.pendingNonce).then((proofs) => {
        if (ws !== this.ws || this.ended) return;
        this.proofs = proofs;
        this.opts.authenticate?.prepared?.(proofs.nonce.slice(0, 32), proofs.next);
        ws.send(JSON.stringify({ ...hello, pairingCode: proofs.tab, nonce: proofs.nonce, resume }));
      }).catch((err: unknown) => {
        warn('could not prepare a verified handshake', err);
        this.end({ kind: 'error', code: 'pairing-failed', port: this.opts.port }, 1000, 'handshake failed');
      });
    } else ws.send(JSON.stringify(hello));
    this.welcomeTimer = setTimeout(() => {
      this.welcomeTimer = null;
      if (!this.sessionId) this.end({ kind: 'error', code: 'handshake-timeout', port: this.opts.port }, WELCOME_TIMEOUT_CLOSE, 'no welcome');
    }, this.opts.welcomeTimeoutMs ?? DEFAULT_WELCOME_TIMEOUT_MS);
  }

  private handleMessage(ws: WebSocketLike, data: unknown): void {
    if (ws !== this.ws || this.ended) return;
    if (typeof data !== 'string') {
      warn('ignored a binary frame from the bridge');
      return;
    }
    const parsed = parseServerMessage(data, { resultAck: true });
    if (!parsed.ok) {
      warn(`ignored an invalid frame from the bridge: ${parsed.error}`);
      return;
    }
    const msg = parsed.value;
    switch (msg.type) {
      case 'welcome': {
        if (this.sessionId) return;
        if (msg.protocol !== BRIDGE_PROTOCOL_VERSION) {
          this.end({ kind: 'error', code: 'protocol-mismatch', port: this.opts.port }, 1000, 'protocol mismatch');
          return;
        }
        if (this.opts.authenticate) {
          if (!this.proofs || this.proofs.bridge !== msg.proof) {
            this.end({ kind: 'error', code: 'pairing-failed', port: this.opts.port }, 1000, 'bridge proof failed');
            return;
          }
          this.opts.authenticate.accepted(this.proofs.next);
          this.proofs = undefined;
        }
        this.clearWelcomeTimer();
        this.sessionId = msg.sessionId;
        this.uiEvents = msg.features?.includes(BRIDGE_FEATURE_UI_EVENTS) === true;
        this.runner = new CallRunner({
          sessionId: msg.sessionId,
          limits: this.limits,
          maxResultBytes: this.opts.maxResultBytes ?? BRIDGE_LIMITS.maxResultBytes,
          // Images only to a bridge that said it forwards them; an older one refuses the whole result.
          imageContent: msg.features?.includes(BRIDGE_FEATURE_IMAGE_CONTENT) === true,
          now: this.now,
          dispatch: (name, args, signal, onDelivery) => {
            if (name !== BRIDGE_SURFACE_TOOL) return this.opts.dispatch(name, args, signal, onDelivery);
            agentSurfaces.push({ messages: args.messages as unknown[], title: args.title as string | undefined });
            return Promise.resolve({ text: 'Surface delivered to the viewer.', structured: {}, isError: false });
          },
          ...(msg.resultAck === true ? { onAckTimeout: () =>
            this.end({ kind: 'disconnected', reason: 'connection-lost' }, 1000, 'result acknowledgement timeout') } : {}),
          modelIdFor: this.opts.modelIdFor,
          mutates: (name) => this.mutating.has(name),
          onActivity: this.opts.onActivity,
          send: (json) => ws.send(json),
          isLive: () => ws === this.ws && !this.ended && ws.readyState === OPEN,
          onFlood: () => this.end({ kind: 'disconnected', reason: 'flooded' }, FLOOD_CLOSE, 'too many calls'),
        });
        // Every pairing starts read-only, whatever the welcome says; only the user grants edits.
        this.setStatus({
          kind: 'connected', port: this.opts.port, permission: 'read-only', since: this.now(), readOnlyCeiling: msg.readOnlyCeiling,
        });
        return;
      }
      case 'a2ui-surface':
        if (msg.sessionId === this.sessionId && this.runner && !this.runner.has(msg.id)) {
          this.runner.admit({ type: 'call', name: BRIDGE_SURFACE_TOOL, sessionId: msg.sessionId, id: msg.id, arguments: msg.surface });
        }
        return;
      case 'call':
        if (msg.name === BRIDGE_SURFACE_TOOL) return;
        if (!this.runner || msg.sessionId !== this.sessionId || this.runner.has(msg.id)) return;
        this.runner.admit(msg);
        return;
      case 'result-ack':
        if (msg.sessionId === this.sessionId) this.runner?.acknowledge(msg.id, msg.accepted);
        return;
      case 'cancel':
        if (this.runner && msg.sessionId === this.sessionId) this.runner.cancel(msg.id);
        return;
      case 'error':
        if (this.sessionId) {
          // During a session an error frame is the bridge refusing one frame
          // of ours; it does not decide how a later close is reported. It does
          // not name the frame, so it cannot be tied to a grant; an `update` is
          // checked with the bridge's own validator before it is sent instead
          // (see setPermission).
          if (msg.code === 'UI_EVENT_REFUSED') this.opts.onRefusedEvent?.();
          warn(`the bridge refused a frame: ${msg.code}: ${msg.message}`);
          return;
        }
        // Before welcome every error frame is fatal and followed by a close;
        // keep the code in case the close code is lost on the way.
        this.lastFrameError = msg.code;
        warn(`the bridge reported ${msg.code}: ${msg.message}`);
        return;
    }
  }

  private handleClose(ws: WebSocketLike, code: number): void {
    if (ws !== this.ws || this.ended) return;
    const port = this.opts.port;
    const status = statusForClose(code, { paired: this.sessionId !== null, opened: this.opened, frameError: this.lastFrameError, port });
    this.lastFrameError = null;
    this.end(status);
    // Never opened: only the browser can tell "permission denied" from "nothing listening".
    const probe = this.opts.probePermission;
    if (!this.opened && probe && status.kind === 'error' && status.code === 'unreachable') {
      void probe().then((permission) => {
        if (this.current.kind !== 'error' || this.current.code !== 'unreachable') return;
        if (permission === 'denied') this.setStatus({ kind: 'error', code: 'permission-denied', port });
        // A prompt still pending (Firefox times it out after ~5 min, closing 1006) or dismissed looks like "nothing listening".
        else if (permission === 'prompt') this.setStatus({ kind: 'error', code: 'unreachable', port, permission });
      }, (err: unknown) => warn('could not read the loopback-network permission', err));
    }
  }

  // ── calls ────────────────────────────────────────────────────────────

  // ── teardown ─────────────────────────────────────────────────────────

  /** Final state: abort every call, drop the socket, never reconnect. */
  private end(status: AgentBridgeStatus, closeCode?: number, closeReason?: string): void {
    if (this.ended) return;
    this.ended = true;
    this.clearWelcomeTimer();
    this.lifecycle?.removeEventListener('pagehide', this.onPageHide);
    this.runner?.abortAll();
    const ws = this.ws;
    if (ws && closeCode !== undefined) {
      try {
        ws.close(closeCode, closeReason);
      } catch (err) {
        warn('closing the socket failed', err);
      }
    }
    this.setStatus(status);
  }

  private clearWelcomeTimer(): void {
    if (this.welcomeTimer !== null) clearTimeout(this.welcomeTimer);
    this.welcomeTimer = null;
  }

  private setStatus(status: AgentBridgeStatus): void {
    this.current = status;
    try {
      this.opts.onStatus(status);
    } catch (err) {
      warn('the status listener failed', err);
    }
  }

  private guard(what: string, run: () => void): void {
    try {
      run();
    } catch (err) {
      warn(`a ${what} event failed`, err);
    }
  }
}
