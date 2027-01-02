/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * y-protocol wire message framing helpers shared by `Room` (`room.ts`).
 */

import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import type * as Y from 'yjs';

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;

/**
 * An awareness update naming ZERO clients: a single varUint `0` length prefix.
 * `applyAwarenessUpdate` decodes it as a no-op, but it is a real WebSocket
 * message, which is the point. See `Room.sendKeepalive`.
 */
const KEEPALIVE = framePayload(MESSAGE_AWARENESS, new Uint8Array([0]));

/**
 * Hard ceiling on a single awareness frame. Presence/cursor payloads are
 * tiny; anything larger is abuse. Caps the decode + broadcast amplification
 * an unmetered awareness flood could drive.
 */
export const MAX_AWARENESS_BYTES = 128 * 1024;

/** Encode the initial y-protocols sync step 1 frame for a newly connected peer. */
export function encodeSyncStep1Message(doc: Y.Doc): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(enc, doc);
  return encoding.toUint8Array(enc);
}

// Copy the payload straight into the final frame instead of through encoder
// chunks. The message tags and lengths below 128 are single-byte varUints.
function framePayload(type: number, payload: Uint8Array, subtype?: number): Uint8Array {
  if (payload.byteLength < 128) {
    const offset = subtype === undefined ? 2 : 3;
    const frame = new Uint8Array(offset + payload.byteLength);
    frame[0] = type;
    if (subtype !== undefined) frame[1] = subtype;
    frame[offset - 1] = payload.byteLength;
    frame.set(payload, offset);
    return frame;
  }
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, type);
  if (subtype !== undefined) encoding.writeVarUint(enc, subtype);
  encoding.writeVarUint(enc, payload.byteLength);
  const header = encoding.toUint8Array(enc);
  const frame = new Uint8Array(header.length + payload.byteLength);
  frame.set(header);
  frame.set(payload, header.length);
  return frame;
}

/** Encode a doc update broadcast frame. */
export function encodeSyncUpdateMessage(update: Uint8Array): Uint8Array {
  return framePayload(MESSAGE_SYNC, update, syncProtocol.messageYjsUpdate);
}

/** Encode an awareness update frame for the given client IDs. */
export function encodeAwarenessMessage(awareness: Awareness, clients: number[]): Uint8Array {
  return framePayload(MESSAGE_AWARENESS, encodeAwarenessUpdate(awareness, clients));
}

/** Encode an empty awareness keepalive frame. */
export function encodeKeepaliveMessage(): Uint8Array {
  return KEEPALIVE.slice();
}
