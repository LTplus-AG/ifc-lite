/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-user layer extraction.
 *
 * A layer includes the client's surviving writes, including those made
 * before the baseline. Yjs records who inserted each item, but its delete
 * set does not identify who removed a value. This is a snapshot of current
 * contributions, not a history of edits or a differential against a fork.
 */

import type { IfcxFile } from '@ifc-lite/ifcx';
import * as Y from 'yjs';
import { createCollabDoc } from '../doc/schema.js';
import { readableLayer, readableSnapshot } from './readable.js';
import { snapshotToIfcx, type SnapshotOptions } from './to-ifcx.js';

export interface LayerExtractionOptions {
  /** clientID to filter to. If omitted, all clients are included. */
  clientId?: number;
  /** Forwarded to `snapshotToIfcx` for header/timestamp control. */
  snapshot?: SnapshotOptions;
}

/**
 * Capture a baseline state vector. Composed-with-baseline IFCX layer
 * composition is the v0.7 mode; for v0.1 we still expose this so callers
 * can pin a "before" point for downstream tooling.
 */
export function captureBaseline(doc: Y.Doc): Uint8Array {
  return Y.encodeStateVector(doc);
}

/**
 * Extract a per-user IFCX layer from `doc`.
 *
 * A write can depend on another client's parent map or on an earlier
 * value of the same key. Integrate all dependencies before selecting the
 * client's entries so a missing dependency cannot block later writes.
 *
 * `baseline` is currently unused at the per-write level (the v0.1
 * limitation noted above) but kept in the signature so callers don't have
 * to refactor when the v0.7 differential mode lands.
 */
export function extractUserLayer(
  doc: Y.Doc,
  baseline: Uint8Array | undefined,
  options: LayerExtractionOptions = {},
): IfcxFile {
  void baseline;
  if (options.clientId === undefined) return readableSnapshot(snapshotToIfcx(doc, options.snapshot), doc);

  const replay = createCollabDoc({ gc: false });
  try {
    Y.applyUpdate(replay, Y.encodeStateAsUpdate(doc));
    retainClientWrites(replay, options.clientId);
    const layer = snapshotToIfcx(replay, { author: `client-${options.clientId}`, ...options.snapshot });
    return readableLayer(layer, snapshotToIfcx(doc, options.snapshot));
  } finally {
    replay.destroy();
  }
}

/**
 * Keep just the containers needed to reach live items by this client.
 * Item ids survive replay, including in nested maps and arrays. Deleting
 * an enclosing type also deletes its contents, so mark ancestors first.
 * Only ever run this on the disposable copy.
 */
function retainClientWrites(replay: Y.Doc, clientId: number): void {
  const parents = new Set<Y.Item>();
  for (const item of replay.store.clients.get(clientId) ?? []) {
    if (!(item instanceof Y.Item) || item.deleted) continue;
    let parent = item.parent;
    while (parent instanceof Y.AbstractType && parent._item && !parents.has(parent._item)) {
      parents.add(parent._item);
      parent = parent._item.parent;
    }
  }
  replay.transact(transaction => {
    for (const [author, items] of replay.store.clients) {
      if (author === clientId) continue;
      for (const item of items) {
        if (item instanceof Y.Item && !item.deleted && !parents.has(item)) item.delete(transaction);
      }
    }
  });
}

/**
 * Filter a Y update so it only contains operations from `clientId`.
 *
 * We use Yjs's diff-against-state-vector machinery: build a state
 * vector that has every client *except* `clientId` advanced past the
 * end of the input update, then `diffUpdate` returns just `clientId`'s
 * structs.
 */
export function filterUpdateByClient(update: Uint8Array, clientId: number): Uint8Array {
  const tmp = createCollabDoc({ gc: false });
  Y.applyUpdate(tmp, update);
  const sv = Y.encodeStateVectorFromUpdate(update);
  const decoded = decodeStateVector(sv);
  // Keep our client at clock 0 so we receive all of its ops; advance
  // every other client to their final clock so they're excluded.
  decoded.delete(clientId);
  const adjusted = encodeStateVector(decoded);
  return Y.encodeStateAsUpdate(tmp, adjusted);
}

/* -------------------- minimal SV codec helpers ---------------------- */

import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

function decodeStateVector(buf: Uint8Array): Map<number, number> {
  const decoder = decoding.createDecoder(buf);
  const ssLen = decoding.readVarUint(decoder);
  const map = new Map<number, number>();
  for (let i = 0; i < ssLen; i++) {
    const client = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    map.set(client, clock);
  }
  return map;
}

function encodeStateVector(map: Map<number, number>): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, map.size);
  for (const [client, clock] of map) {
    encoding.writeVarUint(encoder, client);
    encoding.writeVarUint(encoder, clock);
  }
  return encoding.toUint8Array(encoder);
}
