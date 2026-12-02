/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Protocol versions, capabilities and the compatibility rules.
 *
 * - **Same major required.** A peer whose major differs is refused in the
 *   handshake; nothing else is exchanged.
 * - **Capabilities, not version checks.** A minor release only adds: an
 *   optional field, a message type or a capability. A host enables a feature
 *   only when the viewer lists its capability, never by comparing minors.
 *   Unknown fields are dropped; an unknown request gets an error reply.
 * - **Major:** any removal, or a change of meaning or shape. The viewer keeps
 *   the previous major for a deprecation window (at least three months or
 *   twelve weekly releases, whichever is longer). The package major follows
 *   the protocol major.
 * - **Version 1** is the window-message transport without a handshake
 *   (`v1.ts`). The viewer keeps serving it during the deprecation window of
 *   version 2.
 */

import type { EventType, RequestType } from './messages.js';

export interface ProtocolVersion { major: number; minor: number }

export const PROTOCOL_MAJOR = 2;
export const PROTOCOL_MINOR = 1;
export const PROTOCOL_VERSION: Readonly<ProtocolVersion> = Object.freeze({ major: PROTOCOL_MAJOR, minor: PROTOCOL_MINOR });

/** What a viewer can do; each names the requests it answers and the events it sends. */
export const CAPABILITIES = {
  /** `apply-view`, and the configured start view's `start-view` outcome. */
  'view.apply': { requests: ['apply-view'], events: ['start-view'] },
  'view.capture': { requests: ['capture-view'], events: [] },
  /** The user's "Save view". */
  'view.saved': { requests: [], events: ['view-saved'] },
  'clash.run': { requests: [], events: ['clash-run'] },
  /** Decisions both ways: `clash-decision` out, `apply-clash-decisions` in. */
  'clash.decisions': { requests: ['apply-clash-decisions'], events: ['clash-decision'] },
  /** A host that reloads gets the events its previous page missed (`resume` in the hello; see resume.ts). */
  'connection.resume': { requests: [], events: [] },
} as const satisfies Record<string, { requests: readonly RequestType[]; events: readonly EventType[] }>;

export type Capability = keyof typeof CAPABILITIES;
export const CAPABILITY_IDS = Object.keys(CAPABILITIES) as Capability[];

/** The capability a request or event belongs to. */
export function capabilityOf(message: RequestType | EventType): Capability {
  for (const id of CAPABILITY_IDS) {
    const { requests, events } = CAPABILITIES[id] as { requests: readonly string[]; events: readonly string[] };
    if (requests.includes(message) || events.includes(message)) return id;
  }
  throw new Error(`no capability lists ${message}`);
}

/** Whether `value` is a protocol version this side can talk to: well formed and the same major. */
export function isCompatible(value: unknown, local: ProtocolVersion = PROTOCOL_VERSION): value is ProtocolVersion {
  return isProtocolVersion(value) && value.major === local.major;
}

export function isProtocolVersion(value: unknown): value is ProtocolVersion {
  // An array is an object too; the schema wants a plain one, so `Object.assign([], { major: 2, minor: 0 })` is refused.
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { major, minor } = value as Record<string, unknown>;
  return Number.isInteger(major) && (major as number) >= 1 && Number.isInteger(minor) && (minor as number) >= 0;
}
