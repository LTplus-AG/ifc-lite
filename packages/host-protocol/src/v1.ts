/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Version 1: window messages between the viewer and the window that embeds it
 * (its parent frame, else its opener), exactly as the first host bridge
 * defined them. Kept unchanged for a deprecation window; new hosts connect
 * with version 2 (`connectViewer`).
 *
 * Out, to exactly the configured `host.origin`:
 * `{ source: 'ifc-lite-viewer', version: 1, type, payload }`.
 * In, read only from the embedding window at that origin:
 * `{ target: 'ifc-lite-viewer', id, type, payload }`, answered by a `reply`
 * carrying the same `id`.
 */

import type { EventPayloads, ReadyPayload, Reply, RequestId, RequestPayloads, RequestType } from './messages.js';

/** The tag on every viewer message (`source`) and every message addressed to the viewer (`target`). */
export const VIEWER_TAG = 'ifc-lite-viewer';
export const V1_VERSION = 1;

/** What a version 1 viewer posts, by type. */
export interface V1OutboundPayloads extends EventPayloads {
  ready: ReadyPayload;
  reply: Reply;
}

export type V1OutboundType = keyof V1OutboundPayloads;

export type V1ViewerMessage = {
  [T in V1OutboundType]: { source: typeof VIEWER_TAG; version: typeof V1_VERSION; type: T; payload: V1OutboundPayloads[T] };
}[V1OutboundType];

export type V1HostRequest = {
  [T in RequestType]: RequestPayloads[T] extends undefined
    ? { target: typeof VIEWER_TAG; id: RequestId; type: T; payload?: undefined }
    : { target: typeof VIEWER_TAG; id: RequestId; type: T; payload: RequestPayloads[T] };
}[RequestType];

export const V1_OUTBOUND_TYPES = ['ready', 'start-view', 'view-saved', 'clash-run', 'clash-decision', 'reply'] as const satisfies readonly V1OutboundType[];
