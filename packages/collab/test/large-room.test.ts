/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createPresence, type PresenceMap } from '../src/awareness/presence.js';
import { createConflictDetector } from '../src/conflicts/detector.js';
import { createEntity, setAttribute } from '../src/doc/entity.js';
import { createCollabDoc } from '../src/doc/schema.js';

// #13918. A merged catch-up may contain several structs per author and key.
it('reports each distinct writer in transaction order and expires the whole batch', () => {
  vi.useFakeTimers({ now: 1000 });
  const doc = createCollabDoc();
  doc.clientID = 500;
  createEntity(doc, 'wall');
  const seed = Y.encodeStateAsUpdate(doc);
  const vector = Y.encodeStateVector(doc);
  const detector = createConflictDetector(doc, { windowMs: 100 });
  try {
    const updates = Array.from({ length: 96 }, (_, i) => {
      const peer = createCollabDoc({ gc: false });
      peer.clientID = i + 1;
      Y.applyUpdate(peer, seed);
      peer.transact(() => {
        setAttribute(peer, 'wall', 'Name', 'first');
        setAttribute(peer, 'wall', 'unique-' + i, i);
        setAttribute(peer, 'wall', 'Name', 'last-' + i);
      });
      const update = Y.encodeStateAsUpdate(peer, vector);
      peer.destroy();
      return update;
    });
    let order: number[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      order = [...tr.afterState.keys()].filter(id => id !== doc.clientID);
    });
    Y.applyUpdate(doc, Y.mergeUpdates(updates));
    expect(order).toHaveLength(updates.length);
    expect(detector.active()).toEqual(order.slice(1).map((_, i) => ({
      kind: 'attribute', path: 'wall', field: 'Name',
      contributors: order.slice(0, i + 2), detectedAt: 1000,
    })));
    vi.setSystemTime(1400);
    setAttribute(doc, 'wall', 'Name', 'boundary');
    expect(detector.active()).toHaveLength(95);
    vi.setSystemTime(1401);
    setAttribute(doc, 'wall', 'Name', 'expired');
    expect(detector.active()).toEqual([]);
  } finally {
    detector.destroy();
    doc.destroy();
    vi.useRealTimers();
  }
});

it('keeps the first surviving occurrence of a repeated contributor at the window boundary', () => {
  vi.useFakeTimers({ now: 1000 });
  const doc = createCollabDoc();
  createEntity(doc, 'wall');
  const peer = createCollabDoc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const detector = createConflictDetector(doc, { windowMs: 100 });
  try {
    // A whole consecutive run should expire as one at 1100, including
    // when its final write has a slightly earlier wall clock.
    vi.setSystemTime(990);
    for (let i = 0; i < 128; i++) setAttribute(doc, 'wall', 'Name', i);
    vi.setSystemTime(1000);
    setAttribute(doc, 'wall', 'Name', 'one');
    vi.setSystemTime(995);
    setAttribute(doc, 'wall', 'Name', 'one-again');
    vi.setSystemTime(1020);
    setAttribute(peer, 'wall', 'Name', 'two');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)));
    vi.setSystemTime(1060);
    setAttribute(doc, 'wall', 'Name', 'three');
    vi.setSystemTime(1099);
    setAttribute(doc, 'wall', 'Name', 'before');
    vi.setSystemTime(1100);
    setAttribute(doc, 'wall', 'Name', 'four');
    expect(detector.active().map(event => event.contributors)).toEqual([
      [doc.clientID, peer.clientID], [doc.clientID, peer.clientID],
      [doc.clientID, peer.clientID], [peer.clientID, doc.clientID],
    ]);
  } finally {
    detector.destroy();
    doc.destroy();
    peer.destroy();
    vi.useRealTimers();
  }
});

it('skips idle roster scans and shares just one fresh roster per observed change', () => {
  const doc = new Y.Doc();
  doc.clientID = 5000;
  const presence = createPresence(doc);
  const states = presence.awareness.getStates();
  for (let i = 0; i < 2048; i++) states.set(i, { selection: ['wall-' + i] });
  const scans = vi.spyOn(states, 'forEach');
  try {
    const publish = (n: number) => presence.awareness.setLocalState({ selection: [String(n)] });
    publish(1);
    const seen: PresenceMap[] = [];
    const stopA = presence.onUpdate(peers => seen.push(peers));
    const stopB = presence.onUpdate(peers => seen.push(peers));
    publish(2);
    publish(3);
    stopA();
    stopB();
    publish(4);
    const scanCount = scans.mock.calls.length;
    expect(seen).toHaveLength(4);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]).not.toBe(seen[2]);
    expect(seen[0][2047].selection).toEqual(['wall-2047']);
    expect(seen[0][doc.clientID].selection).toEqual(['2']);
    expect(presence.getPeers()[doc.clientID].selection).toEqual(['4']);
    expect(scanCount).toBe(2);
  } finally {
    scans.mockRestore();
    presence.dispose();
    doc.destroy();
  }
});
