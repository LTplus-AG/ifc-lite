/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Version 2: a handshake, then a private `MessagePort`.
 *
 * **A host that embeds the viewer** (it holds the viewer's window: an iframe's
 * `contentWindow`, or the window `window.open` returned):
 * 1. The host creates a `MessageChannel` and posts a {@link HostHello} to the
 *    viewer window at exactly the viewer's origin, transferring one port.
 * 2. The viewer reads it only from its embedding window (parent, else opener)
 *    at exactly its configured `host.origin`; anything else is ignored.
 * 3. On that port it answers with a {@link ViewerHello} (its version and
 *    capabilities) or a {@link HelloRefused}, and closes the port after a refusal.
 *
 * **A panel the viewer loads in a frame** gets the mirror image: the viewer
 * posts a {@link ViewerOffer} with a port to the frame at exactly the frame's
 * origin, and the panel answers on the port with a {@link PanelHello}.
 *
 * After the handshake every message goes over the port: requests
 * `{ type, id, payload? }`, replies `{ type: 'reply', id, ok, result | error }`,
 * events `{ type, payload }`, and `{ type: 'bye' }` from either side before it
 * closes. The payloads are version 1's (`messages.ts`).
 *
 * One connection per endpoint. A new hello from the verified window replaces
 * the open connection (the old port gets `bye` and is closed): a host page
 * that reloads must be able to connect again, and not every browser fires
 * the port's `close` event to say the old page is gone. Only a hello that
 * repeats the open connection's `connectionId` is refused (`already-connected`):
 * that is a retry of the same `connectViewer()` call, which must not replace
 * the connection it already made.
 */

import type { ClashRunDelivery } from './clash.js';
import type { EventPayloads, EventType, Reply, RequestId, RequestPayloads, RequestType } from './messages.js';
import { readResume, type ResumePoint } from './resume.js';
import { withinCodePoints } from './text.js';
import { VIEWER_TAG } from './v1.js';
import { CAPABILITY_IDS, isCompatible, isProtocolVersion, PROTOCOL_VERSION, type Capability, type ProtocolVersion } from './version.js';

/** Host to viewer, as a window message with a `MessagePort` transferred. */
export interface HostHello {
  target: typeof VIEWER_TAG;
  type: 'hello';
  protocol: ProtocolVersion;
  /** The capabilities whose events the host wants. Omitted: all of them. Requests are not limited by it. */
  wants?: Capability[];
  /**
   * The same for every hello one connection attempt sends (it retries), and
   * different for every attempt: a repeat is refused instead of replacing the
   * connection it made. At most 128 characters.
   */
  connectionId?: string;
  /**
   * With `connection.resume`: `true` to have the events numbered, or the point the host's previous page reached, to
   * get the events it missed again. A viewer without the capability ignores it.
   */
  resume?: true | ResumePoint;
}

/** Viewer to host, on the port: the handshake accepted. */
export interface ViewerHello {
  type: 'hello';
  protocol: ProtocolVersion;
  capabilities: Capability[];
  clashRuns: ClashRunDelivery;
  /** With `connection.resume`, when the hello asked for it: the stream the events' numbers count in. */
  stream?: string;
  /** With `stream`: the number of the last event the viewer posted so far, where this connection starts. */
  seq?: number;
}

/** Viewer to panel frame, as a window message with a `MessagePort` transferred. */
export interface ViewerOffer {
  source: typeof VIEWER_TAG;
  type: 'hello';
  protocol: ProtocolVersion;
  capabilities: Capability[];
  clashRuns: ClashRunDelivery;
}

/** Panel to viewer, on the port: the offer accepted. */
export interface PanelHello {
  type: 'hello';
  protocol: ProtocolVersion;
  wants?: Capability[];
}

/**
 * The handshake refused, on the port; the sender closes it afterwards.
 * `unsupported-major`: the majors differ. `already-connected`: a retry of the
 * hello that opened the current connection (the same `connectionId`). `malformed-hello`: the hello is not in this shape.
 */
export type HelloRefusal = 'unsupported-major' | 'already-connected' | 'malformed-hello';
export interface HelloRefused { type: 'hello-refused'; reason: HelloRefusal; protocol: ProtocolVersion }

/** Either side, on the port, before it closes. */
export interface Bye { type: 'bye' }

export type V2Request = {
  [T in RequestType]: RequestPayloads[T] extends undefined
    ? { type: T; id: RequestId; payload?: undefined }
    : { type: T; id: RequestId; payload: RequestPayloads[T] };
}[RequestType];

export type V2Reply = { type: 'reply' } & Reply;

/** `seq`: with `connection.resume`, when the host's hello asked for it, the event's number in the viewer's stream. */
export type V2Event = { [T in EventType]: { type: T; payload: EventPayloads[T]; seq?: number } }[EventType];

/** Everything the viewer sends on the port. */
export type V2ViewerMessage = ViewerHello | HelloRefused | V2Reply | V2Event | Bye;
/** Everything a host or panel sends on the port. */
export type V2HostMessage = PanelHello | HelloRefused | V2Request | Bye;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A capability list as sent: known ids only (unknown ones, from a newer minor, are dropped), each once. */
export function readCapabilities(value: unknown): Capability[] | null {
  // Unknown strings are a newer minor's and are dropped; anything but a string makes the list malformed.
  // By index: `every()` skips holes, and a sparse array (`new Array(1)`) survives structured clone.
  if (!Array.isArray(value)) return null;
  for (let i = 0; i < value.length; i++) if (typeof value[i] !== 'string') return null;
  return [...new Set(value.filter((id): id is Capability => typeof id === 'string' && (CAPABILITY_IDS as string[]).includes(id)))];
}

export type HelloVerdict =
  /**
   * `resume` (2.1): what the hello asked of `connection.resume`, null when it did not ask. Optional, so a verdict a
   * 2.0 consumer builds still type-checks; read it as `verdict.resume ?? null`.
   */
  | { ok: true; protocol: ProtocolVersion; wants: Capability[] | null; connectionId: string | null; replaces: boolean; resume?: true | ResumePoint | null }
  | { ok: false; reason: HelloRefusal };

/** In code points, as JSON Schema's `maxLength` counts. */
const MAX_CONNECTION_ID_LENGTH = 128;

/**
 * The viewer's verdict on a hello (a {@link HostHello}, or a {@link PanelHello}
 * on the port). `open`: the endpoint's open connection, if any, with the
 * connectionId its hello named. Shared by the viewer and `fakeViewer`, so both
 * judge the same hellos the same way.
 */
export function judgeHello(hello: unknown, open: { connectionId: string | null } | null, local: ProtocolVersion = PROTOCOL_VERSION): HelloVerdict {
  if (!isRecord(hello) || hello.type !== 'hello' || !isProtocolVersion(hello.protocol)) return { ok: false, reason: 'malformed-hello' };
  if (!isCompatible(hello.protocol, local)) return { ok: false, reason: 'unsupported-major' };
  const wants = hello.wants === undefined ? null : readCapabilities(hello.wants);
  if (wants === null && hello.wants !== undefined) return { ok: false, reason: 'malformed-hello' };
  // Omitted is the only way to send no id; an explicit null is malformed, as in the schema.
  const connectionId = hello.connectionId === undefined ? null : hello.connectionId;
  if (hello.connectionId === null || (connectionId !== null && (typeof connectionId !== 'string' || connectionId.length === 0 || !withinCodePoints(connectionId, MAX_CONNECTION_ID_LENGTH)))) return { ok: false, reason: 'malformed-hello' };
  if (open && connectionId !== null && open.connectionId === connectionId) return { ok: false, reason: 'already-connected' };
  const resume = readResume(hello.resume);
  if (resume === null) return { ok: false, reason: 'malformed-hello' };
  return { ok: true, protocol: { major: hello.protocol.major, minor: hello.protocol.minor }, wants, connectionId, replaces: open !== null, resume: resume ?? null };
}

/** Whether a window message is a host's hello addressed to the viewer (its port is checked separately). */
export function isHostHello(data: unknown): boolean {
  return isRecord(data) && data.target === VIEWER_TAG && data.type === 'hello';
}
