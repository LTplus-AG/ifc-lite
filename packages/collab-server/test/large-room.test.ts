/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as encoding from 'lib0/encoding';
import { expect, it } from 'vitest';
import { encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { MemoryPersistence } from '../src/persistence.js';
import type { PeerConnection } from '../src/room-types.js';
import {
  encodeAwarenessMessage, encodeKeepaliveMessage, encodeSyncUpdateMessage,
  MAX_AWARENESS_BYTES, MESSAGE_AWARENESS, MESSAGE_SYNC,
} from '../src/room-wire.js';
import { Room } from '../src/room.js';

// #13918. Use the protocol encoders as the wire oracle.
function syncFrame(update: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeUpdate(enc, update);
  return encoding.toUint8Array(enc);
}

function awarenessFrame(payload: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(enc, payload);
  return encoding.toUint8Array(enc);
}

it('keeps the exact update framing across varUint widths and owns its output', () => {
  for (const length of [0, 1, 127, 128, 16383, 16384, 2097151, 2097152]) {
    const bytes = new Uint8Array(length + 6).fill(37).subarray(3, 3 + length);
    const expected = syncFrame(bytes);
    const actual = encodeSyncUpdateMessage(bytes);
    bytes.fill(0);
    expect(Buffer.compare(actual, expected)).toBe(0);
  }
  const keepalive = encodeKeepaliveMessage();
  keepalive.fill(255);
  expect(encodeKeepaliveMessage()).toEqual(awarenessFrame(new Uint8Array([0])));
});

function peer(userId: string) {
  const sent: Uint8Array[] = [];
  const ws = {
    OPEN: 1, readyState: 1,
    send(data: unknown) {
      if (!(data instanceof Uint8Array)) throw new Error('expected binary data');
      sent.push(data);
    },
    close: () => undefined,
  } as PeerConnection['ws'];
  const conn: PeerConnection = { ws, principal: { userId, role: 'editor' }, awarenessClients: new Set() };
  return { conn, sent };
}

it('fans out one doc frame in a large room, skipping only the origin and rejecting invalid input', async () => {
  const rejects: string[] = [];
  const room = new Room('fanout', {
    persistence: new MemoryPersistence(), counters: { reject: reason => rejects.push(reason) },
  });
  const source = new Y.Doc();
  try {
    const peers = Array.from({ length: 256 }, (_, i) => peer(String(i)));
    const [origin, viewer] = peers;
    viewer.conn.principal.role = 'viewer';
    for (const p of peers) room.addConnection(p.conn);
    room.addConnection(origin.conn);
    expect(room.peerCount).toBe(peers.length);
    for (const p of peers) p.sent.length = 0;
    source.getMap('model').set('Name', 'A'.repeat(32768));
    const frame = syncFrame(Y.encodeStateAsUpdate(source));
    room.handleMessage(viewer.conn, frame);
    room.handleMessage(origin.conn, new Uint8Array());
    room.handleMessage(origin.conn, new Uint8Array([MESSAGE_AWARENESS, 128]));
    room.handleMessage(origin.conn, awarenessFrame(new Uint8Array(MAX_AWARENESS_BYTES + 1)));
    expect(rejects).toEqual(['role', 'malformed', 'malformed', 'awareness-size']);
    expect(peers.every(p => !p.sent.length)).toBe(true);
    room.handleMessage(origin.conn, frame);
    expect(origin.sent).toHaveLength(0);
    expect(peers.slice(1).every(p => p.sent.length === 1 && p.sent[0] === viewer.sent[0])).toBe(true);
    expect(Buffer.compare(viewer.sent[0], frame)).toBe(0);
    expect(room.doc.getMap('model').get('Name')).toBe('A'.repeat(32768));
  } finally {
    source.destroy();
    await room.destroy();
  }
});

it('persists a lone writer even when there is no broadcast recipient', async () => {
  const persistence = new MemoryPersistence();
  const room = new Room('solo', { persistence });
  const origin = peer('solo');
  const restored = new Y.Doc();
  try {
    room.addConnection(origin.conn);
    origin.sent.length = 0;
    room.doc.transact(() => room.doc.getMap('model').set('Name', 'saved'), origin.conn);
    expect(origin.sent).toEqual([]);
    const saved = await persistence.load('solo');
    if (!saved) throw new Error('missing append');
    Y.applyUpdate(restored, saved);
    expect(restored.getMap('model').get('Name')).toBe('saved');
  } finally {
    restored.destroy();
    await room.destroy();
  }
});

function presence(entries: Array<[number, number, string | null]>): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, entries.length);
  for (const [id, clock, name] of entries) {
    encoding.writeVarUint(enc, id);
    encoding.writeVarUint(enc, clock);
    encoding.writeVarString(enc, JSON.stringify(name === null ? null : { name }));
  }
  return awarenessFrame(encoding.toUint8Array(enc));
}

it('keeps added, updated, removed order and connection ownership across reconnects', async () => {
  const room = new Room('roster', { persistence: new MemoryPersistence() });
  const origin = peer('a');
  const observer = peer('b');
  const base = room.awareness.clientID < 1024 ? 1024 : 1;
  const ids = Array.from({ length: 512 }, (_, i) => base + i);
  const [a, b] = ids;
  const c = base + ids.length;
  try {
    room.addConnection(origin.conn);
    room.addConnection(observer.conn);
    const expected = (clients: number[]) => awarenessFrame(encodeAwarenessUpdate(room.awareness, clients));
    room.handleMessage(origin.conn, presence(ids.map(id => [id, 1, 'peer-' + id])));
    expect(observer.sent.at(-1)).toEqual(expected(ids));
    expect(encodeAwarenessMessage(room.awareness, [])).toEqual(encodeKeepaliveMessage());
    const mixed = presence([[b, 2, null], [a, 2, 'changed'], [c, 1, 'added']]);
    room.handleMessage(origin.conn, mixed);
    expect(observer.sent.at(-1)).toEqual(expected([c, a, b]));
    expect([...origin.conn.awarenessClients]).toEqual([...ids.filter(id => id !== b), c]);
    const count = observer.sent.length;
    room.handleMessage(origin.conn, mixed);
    expect(observer.sent).toHaveLength(count);
    room.handleMessage(origin.conn, presence([[a, 3, 'again']]));
    expect(observer.sent.at(-1)).toEqual(expected([a]));
    expect(origin.sent).toHaveLength(1); // handshake only
    const returning = peer('a');
    room.addConnection(returning.conn);
    expect(returning.sent[1]).toEqual(expected([...origin.conn.awarenessClients]));
    room.removeConnection(origin.conn);
    expect(room.awareness.getStates().size).toBe(0);
    expect(observer.sent.at(-1)).toEqual(expected([...origin.conn.awarenessClients]));

    // Disconnect retains the clock. Exercise the same-ID update and
    // explicit departure separately from ownership of a new addition.
    room.handleMessage(returning.conn, presence([[a, 4, 'back']]));
    expect(room.awareness.getStates().get(a)).toEqual({ name: 'back' });
    expect(observer.sent.at(-1)).toEqual(expected([a]));
    room.handleMessage(returning.conn, presence([[a, 5, null]]));
    expect(room.awareness.getStates().has(a)).toBe(false);
    expect(observer.sent.at(-1)).toEqual(expected([a]));

    // A fresh ID is an addition owned and cleaned up by the returning socket.
    const fresh = c + 1;
    room.handleMessage(returning.conn, presence([[fresh, 1, 'fresh']]));
    expect([...returning.conn.awarenessClients]).toEqual([fresh]);
    expect(room.awareness.getStates().get(fresh)).toEqual({ name: 'fresh' });
    expect(observer.sent.at(-1)).toEqual(expected([fresh]));
    room.removeConnection(returning.conn);
    expect(room.awareness.getStates().has(fresh)).toBe(false);
    expect(observer.sent.at(-1)).toEqual(expected([fresh]));
  } finally {
    await room.destroy();
  }
});
