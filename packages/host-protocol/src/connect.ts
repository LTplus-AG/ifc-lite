/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `connectViewer()`: the version 2 handshake from the host's or the panel's side.
 *
 * A host that embeds the viewer passes the viewer's window; the helper sends
 * the hello (at once, again whenever the viewer posts `ready`, and every
 * `retryMs` until answered, because the viewer starts listening only once
 * its configuration has loaded). A panel the viewer loads in a frame passes
 * `role: 'panel'` and waits for the viewer's offer instead. Either way
 * everything is sent to exactly `origin`, and only that origin is read.
 */

import type { ClashRunDelivery } from './clash.js';
import { openConnection, type ViewerConnection } from './connection.js';
import {
  defaultChannel, defaultWindow, HostProtocolError, isExactOrigin,
  type ChannelLike, type MessageSourceLike, type PortLike, type WindowLike, type WindowMessage,
} from './transport.js';
import { MAX_STREAM_LENGTH, randomId, type ResumePoint } from './resume.js';
import { withinCodePoints } from './text.js';
import { VIEWER_TAG } from './v1.js';
import { readCapabilities, type HelloRefusal, type HostHello, type PanelHello } from './v2.js';
import { isCompatible, isProtocolVersion, PROTOCOL_VERSION, type Capability, type ProtocolVersion } from './version.js';

interface CommonOptions {
  /** Exactly the viewer's origin, e.g. `https://viewer.example`. */
  origin: string;
  /** The capabilities whose events you want; omitted: all. */
  wants?: Capability[];
  /** How long the handshake may take. Default 10 000 ms. */
  timeoutMs?: number;
  /** How long a request may wait for its reply. Default 60 000 ms (applying a view waits for loads). */
  requestTimeoutMs?: number;
  /** Where window messages arrive. Default: `globalThis` (the page's window). */
  window?: MessageSourceLike;
  /** Aborting stops the handshake (it rejects with `aborted`) or, once connected, closes the connection. */
  signal?: AbortSignalLike;
}

/** The part of an `AbortSignal` this uses. */
export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

export interface EmbedderOptions extends CommonOptions {
  role?: 'embedder';
  /** The viewer's window: `iframe.contentWindow`, or what `window.open` returned. */
  viewer: WindowLike;
  /** Resend the hello this often until it is answered. Default 500 ms. */
  retryMs?: number;
  /** For tests: makes the channel. Default: `new MessageChannel()`. */
  channel?: () => ChannelLike;
  /**
   * Where the previous page of this host left off (`ViewerConnection.resumePoint`, kept across the reload): a viewer
   * with `connection.resume` sends the events that page missed again. Events are numbered whether or not it is given.
   */
  resumeFrom?: ResumePoint | null;
}

export interface PanelOptions extends CommonOptions {
  role: 'panel';
  /** The viewer's window (`window.parent`); when given, offers from any other window are ignored. */
  viewer?: unknown;
}

export type ConnectViewerOptions = EmbedderOptions | PanelOptions;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const REFUSALS: readonly HelloRefusal[] = ['unsupported-major', 'already-connected', 'malformed-hello'];
/** A refusal reason as sent, or `malformed-hello` for anything else (never a lookup through the prototype). */
const refusalOf = (reason: unknown): HelloRefusal => (REFUSALS as readonly unknown[]).includes(reason) ? reason as HelloRefusal : 'malformed-hello';


/** Read the viewer's side of the handshake; null when it is not exactly a hello's shape (nothing is coerced or defaulted). */
function viewerHello(data: unknown): { protocol: ProtocolVersion; capabilities: Capability[]; clashRuns: ClashRunDelivery; stream?: string; seq?: number } | null {
  if (!isRecord(data) || data.type !== 'hello' || !isProtocolVersion(data.protocol)) return null;
  const capabilities = readCapabilities(data.capabilities);
  if (!capabilities) return null;
  if (data.clashRuns !== 'on-submit' && data.clashRuns !== 'every-run') return null;
  // A stream only with the capability, and only as a non-empty string; anything else is a newer minor's and ignored.
  const stream = capabilities.includes('connection.resume') && typeof data.stream === 'string' && data.stream.length > 0 && withinCodePoints(data.stream, MAX_STREAM_LENGTH) ? data.stream : undefined;
  // The viewer's head comes only with a stream, as a whole number of 0 or more.
  const seq = stream && typeof data.seq === 'number' && Number.isSafeInteger(data.seq) && data.seq >= 0 ? data.seq : undefined;
  return { protocol: { major: data.protocol.major, minor: data.protocol.minor }, capabilities, clashRuns: data.clashRuns, ...(stream ? { stream } : {}), ...(seq !== undefined ? { seq } : {}) };
}

/** Connect to a viewer. Rejects with a `HostProtocolError` (`timeout`, `unsupported-major`, `already-connected`, `bad-origin`). */
export function connectViewer(options: ConnectViewerOptions): Promise<ViewerConnection> {
  if (!isExactOrigin(options.origin)) return Promise.reject(new HostProtocolError('bad-origin', `origin must be exactly an origin, got ${JSON.stringify(options.origin)}`));
  const { signal } = options;
  if (signal?.aborted) return Promise.reject(aborted());
  const pending = options.role === 'panel' ? awaitOffer(options) : sendHello(options);
  if (!signal) return pending;
  // Once connected, aborting closes the connection; the handshakes stop themselves on abort.
  return pending.then((connection) => {
    const close = () => connection.close();
    if (signal.aborted) close();
    else { signal.addEventListener('abort', close, { once: true }); connection.onClose(() => signal.removeEventListener('abort', close)); }
    return connection;
  });
}

const aborted = () => new HostProtocolError('aborted', 'connectViewer was aborted');

function sendHello(options: EmbedderOptions): Promise<ViewerConnection> {
  const { origin, viewer } = options;
  const window = options.window ?? defaultWindow();
  const makeChannel = options.channel ?? defaultChannel;
  // One connectionId for every retry: the viewer refuses a repeat instead of letting it replace the connection it made.
  const resume = options.resumeFrom ?? true;
  const hello: HostHello = { target: VIEWER_TAG, type: 'hello', protocol: { ...PROTOCOL_VERSION }, connectionId: randomId(), resume: resume === true ? true : { ...resume }, ...(options.wants ? { wants: [...options.wants] } : {}) };
  return new Promise((resolve, reject) => {
    const attempts = new Set<PortLike>();
    let settled = false;
    let lastRefusal: HelloRefusal | null = null;
    let unanswered = 0;
    const finish = (outcome: { connection: ViewerConnection; port: PortLike } | HostProtocolError) => {
      if (settled) return;
      settled = true;
      clearInterval(retry); clearTimeout(deadline);
      window?.removeEventListener('message', onWindowMessage);
      options.signal?.removeEventListener('abort', onAbort);
      const kept = outcome instanceof HostProtocolError ? null : outcome.port;
      // Every other attempt says bye before it closes: the viewer may have accepted it, and not every browser tells it the port closed.
      for (const port of attempts) {
        if (port === kept) continue;
        try { port.postMessage({ type: 'bye' }); } catch (error) { console.warn('[host-protocol] could not say bye', error); }
        port.onmessage = null;
        port.close();
      }
      if (outcome instanceof HostProtocolError) reject(outcome); else resolve(outcome.connection);
    };
    const attempt = () => {
      if (settled) return;
      let channel: ChannelLike;
      try { channel = makeChannel(); } catch (error) { finish(error instanceof HostProtocolError ? error : new HostProtocolError('closed', String(error))); return; }
      const port = channel.port1;
      attempts.add(port);
      unanswered++;
      port.onmessage = ({ data }) => {
        unanswered--;
        if (settled) {
          // A late answer: if the viewer accepted this attempt, tell it the connection is not wanted.
          if (isRecord(data) && data.type === 'hello') { try { port.postMessage({ type: 'bye' }); } catch (error) { console.warn('[host-protocol] could not say bye', error); } }
          port.onmessage = null; port.close(); return;
        }
        attempts.delete(port);
        if (isRecord(data) && data.type === 'hello-refused') {
          port.onmessage = null; port.close();
          lastRefusal = refusalOf(data.reason);
          // Another of our hellos may still be answered; once none is, the refusal is the answer.
          if (lastRefusal !== 'already-connected' || unanswered === 0) finish(new HostProtocolError(lastRefusal, `the viewer refused the handshake: ${lastRefusal}`));
          return;
        }
        const answer = viewerHello(data);
        if (!answer || !isCompatible(answer.protocol)) {
          try { port.postMessage({ type: 'bye' }); } catch (error) { console.warn('[host-protocol] could not say bye', error); }
          port.onmessage = null; port.close();
          finish(new HostProtocolError(answer ? 'unsupported-major' : 'malformed-hello', answer ? `the viewer speaks protocol ${answer.protocol.major}, this host ${PROTOCOL_VERSION.major}` : 'the viewer answered with a malformed hello'));
          return;
        }
        // A resumed stream counts on from where the previous page left off; a new one (or another stream: the viewer
        // started again) from the viewer's head, so this page's point never names an event from before it connected.
        const from = resume !== true && answer.stream === resume.stream ? resume.seq : answer.seq ?? 0;
        finish({ port, connection: openConnection(port, { ...answer, seq: from }, options.requestTimeoutMs ?? 60_000) });
      };
      try {
        viewer.postMessage(hello, origin, [channel.port2]);
      } catch (error) {
        console.warn('[host-protocol] could not post hello', error);
      }
    };
    // The viewer posts `ready` (version 1) once its bridge listens: answer it with a hello at once.
    const onWindowMessage = (event: WindowMessage) => {
      if (event.source === viewer && event.origin === origin && isRecord(event.data) && event.data.source === VIEWER_TAG && event.data.type === 'ready') attempt();
    };
    const onAbort = () => finish(aborted());
    options.signal?.addEventListener('abort', onAbort, { once: true });
    window?.addEventListener('message', onWindowMessage);
    const retry = setInterval(attempt, options.retryMs ?? 500);
    const deadline = setTimeout(() => finish(new HostProtocolError(lastRefusal ?? 'timeout', lastRefusal ? `the viewer refused the handshake: ${lastRefusal}` : 'the viewer did not answer the hello')), options.timeoutMs ?? 10_000);
    attempt();
  });
}

function awaitOffer(options: PanelOptions): Promise<ViewerConnection> {
  const window = options.window ?? defaultWindow();
  if (!window) return Promise.reject(new HostProtocolError('closed', 'no window to receive the viewer\'s offer on'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const onMessage = (event: WindowMessage) => {
      if (event.origin !== options.origin || (options.viewer !== undefined && event.source !== options.viewer)) return;
      const port = event.ports?.[0];
      if (!port || !isRecord(event.data) || event.data.source !== VIEWER_TAG || event.data.type !== 'hello') return;
      const offer = viewerHello(event.data);
      if (settled) { port.postMessage({ type: 'hello-refused', reason: 'already-connected', protocol: { ...PROTOCOL_VERSION } }); port.close(); return; }
      if (!offer || !isCompatible(offer.protocol)) {
        port.postMessage({ type: 'hello-refused', reason: offer ? 'unsupported-major' : 'malformed-hello', protocol: { ...PROTOCOL_VERSION } });
        port.close();
        stop(new HostProtocolError(offer ? 'unsupported-major' : 'malformed-hello', 'the viewer\'s offer is not one this panel can accept'));
        return;
      }
      const answer: PanelHello = { type: 'hello', protocol: { ...PROTOCOL_VERSION }, ...(options.wants ? { wants: [...options.wants] } : {}) };
      port.postMessage(answer);
      settled = true;
      clearTimeout(deadline);
      options.signal?.removeEventListener('abort', onAbort);
      // Keep listening: a later offer is refused as already connected rather than left unanswered.
      const connection = openConnection(port, offer, options.requestTimeoutMs ?? 60_000);
      connection.onClose(() => window.removeEventListener('message', onMessage));
      resolve(connection);
    };
    const stop = (error: HostProtocolError) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      window.removeEventListener('message', onMessage);
      options.signal?.removeEventListener('abort', onAbort);
      reject(error);
    };
    const onAbort = () => stop(aborted());
    options.signal?.addEventListener('abort', onAbort, { once: true });
    window.addEventListener('message', onMessage);
    const deadline = setTimeout(() => stop(new HostProtocolError('timeout', 'the viewer made no offer')), options.timeoutMs ?? 10_000);
  });
}
