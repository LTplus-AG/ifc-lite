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
const EMPTY_AWARENESS_UPDATE = new Uint8Array([0]);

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

/** Encode a doc update broadcast frame. */
export function encodeSyncUpdateMessage(update: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeUpdate(enc, update);
  return encoding.toUint8Array(enc);
}

/** Encode an awareness update frame for the given client IDs. */
export function encodeAwarenessMessage(awareness: Awareness, clients: number[]): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(enc, encodeAwarenessUpdate(awareness, clients));
  return encoding.toUint8Array(enc);
}

/** Encode an empty awareness keepalive frame. */
export function encodeKeepaliveMessage(): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(enc, EMPTY_AWARENESS_UPDATE);
  return encoding.toUint8Array(enc);
}
