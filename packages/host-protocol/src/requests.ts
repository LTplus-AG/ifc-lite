/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How the viewer reads a request, in either version: the id, the type and the
 * payload's shape are checked before anything runs, and anything malformed,
 * unknown or missing gets an error reply, never an empty default. The viewer
 * and `fakeViewer` both use it, so they refuse the same requests with the
 * same words. (The saved view itself is checked further by the viewer.)
 */

import { isRequestId, REQUEST_TYPES, type RequestId, type RequestType } from './messages.js';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Why a request's payload has the wrong shape, or null when it is right. */
export const REQUEST_PAYLOAD_CHECKS: Record<RequestType, (payload: unknown) => string | null> = {
  'apply-view': (payload) => (isRecord(payload) ? null : 'payload must be a saved view object'),
  'capture-view': (payload) => (payload === undefined ? null : 'takes no payload'),
  'apply-clash-decisions': (payload) => (Array.isArray(payload) ? null : 'payload must be a list of decisions'),
};

export type ReadRequest =
  | { ok: true; id: RequestId; type: RequestType; payload: unknown }
  | { ok: false; id: RequestId | null; error: string };

/**
 * Read a request (the envelope's `id`, `type` and `payload`). `offered`
 * says whether this endpoint answers a type; one it does not is unknown.
 */
export function readRequest(data: Record<string, unknown>, offered: (type: RequestType) => boolean = () => true): ReadRequest {
  if (!isRequestId(data.id)) return { ok: false, id: null, error: 'id must be a non-empty string (at most 128 characters) or a finite number' };
  const id = data.id;
  const known = typeof data.type === 'string' && (REQUEST_TYPES as readonly string[]).includes(data.type) && offered(data.type as RequestType);
  // typeof for anything but a string: JSON.stringify throws on a BigInt, and every request must get its reply.
  if (!known) return { ok: false, id, error: `unknown message type ${typeof data.type === 'string' ? JSON.stringify(data.type) : typeof data.type}` };
  const type = data.type as RequestType;
  const shapeError = REQUEST_PAYLOAD_CHECKS[type](data.payload);
  if (shapeError) return { ok: false, id, error: `${type}: ${shapeError}` };
  return { ok: true, id, type, payload: data.payload };
}
