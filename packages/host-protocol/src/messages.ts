/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The messages, by name, and what each carries. The same payloads travel in
 * both transports: version 1 wraps them in window-message envelopes
 * (`v1.ts`), version 2 sends them over a `MessagePort` after the handshake
 * (`v2.ts`).
 */

import type { ClashDecisionEvent, ClashDecisionInput, ClashRunDelivery, ClashRunMessage } from './clash.js';
import type { HostSavedView, HostViewApplyReport, StartViewOutcome, ViewSavedMessage } from './view.js';

/** A request id: a non-empty string of at most 128 characters, or a finite number. */
export type RequestId = string | number;
export const MAX_REQUEST_ID_LENGTH = 128;

/** What each request takes. `undefined`: no payload (one that has a payload is refused). */
export interface RequestPayloads {
  'apply-view': HostSavedView;
  'capture-view': undefined;
  'apply-clash-decisions': ClashDecisionInput[];
}

/** What each request answers with. */
export interface RequestResults {
  'apply-view': HostViewApplyReport;
  'capture-view': HostSavedView;
  'apply-clash-decisions': { written: number };
}

export type RequestType = keyof RequestPayloads;

/** What the viewer tells the host without being asked. */
export interface EventPayloads {
  'start-view': StartViewOutcome;
  'view-saved': ViewSavedMessage;
  'clash-run': ClashRunMessage;
  'clash-decision': ClashDecisionEvent;
}

export type EventType = keyof EventPayloads;

/** Every request gets exactly one reply with its id; `id` is null only when the request had no valid id. */
export type Reply<T = unknown> =
  | { id: RequestId | null; ok: true; result: T }
  | { id: RequestId | null; ok: false; error: string };

/** Version 1's `ready` payload (version 2 says the same in its hello). */
export interface ReadyPayload { clashRuns: ClashRunDelivery }

export const REQUEST_TYPES = ['apply-view', 'capture-view', 'apply-clash-decisions'] as const satisfies readonly RequestType[];
export const EVENT_TYPES = ['start-view', 'view-saved', 'clash-run', 'clash-decision'] as const satisfies readonly EventType[];

/** Whether `value` is a request id the viewer accepts. */
export function isRequestId(value: unknown): value is RequestId {
  return (typeof value === 'string' && value.length > 0 && value.length <= MAX_REQUEST_ID_LENGTH)
    || (typeof value === 'number' && Number.isFinite(value));
}
