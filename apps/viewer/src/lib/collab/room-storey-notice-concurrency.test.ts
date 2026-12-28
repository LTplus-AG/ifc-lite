/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCollabDoc, snapshotToIfcx } from '@ifc-lite/collab';
import { roomYjs } from '@/test/collab-room-harness.js';
import * as runtime from './collab-session-runtime.js';

const LOWER = '/m0/Level0', UPPER = '/m0/Level1', TOP = '/m0/Level2', FOURTH = '/m0/Level3';
const WALL = '/m0/wall';
const storey = new Set([LOWER, UPPER, TOP, FOURTH]);
const LIMIT = runtime.ROOM_STOREY_NOTICE_LIMIT ?? 256;

function editor(options?: { maxNotes?: number; initialUpdate?: Uint8Array; clientId?: number }) {
  const doc = createCollabDoc();
  if (options?.clientId !== undefined) doc.clientID = options.clientId;
  if (options?.initialUpdate) roomYjs.applyUpdate(doc, options.initialUpdate);
  const notices: Array<readonly string[]> = [];
  const events: Array<{ children: readonly string[]; details?: { readonly more?: boolean } }> = [];
  const observer = runtime.watchRoomStoreyNotices?.(doc, {
    isStorey: path => storey.has(path),
    notify: (children, details) => {
      notices.push(children);
      events.push({ children, details });
    },
    maxNotes: options?.maxNotes,
  });
  return {
    doc, notices, events,
    move(from: string | null, to: string | null, children = [WALL]) {
      doc.transact(() => observer?.record(children.map(child => ({ child, from, to }))));
    },
    receive(peer: { doc: ReturnType<typeof createCollabDoc> }) {
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer.doc));
    },
    dispose() {
      observer?.detach();
      doc.destroy();
    },
  };
}

test('#14789 one merged update groups overlaps across separate local edits', () => {
  const a = editor(), b = editor();
  const children = Array.from({ length: 5 }, (_, i) => `${WALL}-${i}`);
  try {
    const before = snapshotToIfcx(a.doc, { timestamp: '0' });
    for (const child of children) {
      a.move(LOWER, TOP, [child]);
      b.move(LOWER, UPPER, [child]);
    }
    a.receive(b);
    b.receive(a);
    a.receive(b);
    assert.deepEqual(a.notices, [children]);
    assert.deepEqual(b.notices, [children]);
    assert.deepEqual(snapshotToIfcx(a.doc, { timestamp: '0' }), before, 'advisory notes stay out of IFCX');
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('#14789 acknowledging a peer move before editing does not produce a notice', () => {
  const a = editor(), b = editor();
  try {
    a.move(LOWER, UPPER);
    b.receive(a);
    b.move(UPPER, TOP);
    a.receive(b);
    assert.deepEqual(a.notices, []);
    assert.deepEqual(b.notices, []);
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('#14789 distinct concurrent destinations warn after Undo, Redo and a deliberate return', () => {
  for (const kind of ['partial', 'full', 'redo', 'return'] as const) {
    const a = editor(), b = editor();
    try {
      a.move(LOWER, UPPER);
      a.move(UPPER, TOP);
      a.move(TOP, UPPER);
      if (kind === 'full' || kind === 'redo') a.move(UPPER, LOWER);
      if (kind === 'redo') a.move(LOWER, UPPER);
      if (kind === 'return') a.move(UPPER, LOWER);
      b.move(LOWER, FOURTH);
      a.receive(b);
      b.receive(a);
      assert.deepEqual(a.notices, [[WALL]], kind);
      assert.deepEqual(b.notices, [[WALL]], kind);
    } finally {
      a.dispose();
      b.dispose();
    }
  }
});

test('#14789 a concurrent move to the same storey does not erase earlier local moves on Undo', () => {
  const a = editor(), b = editor();
  try {
    a.move(LOWER, UPPER);
    a.move(UPPER, TOP);
    b.move(LOWER, TOP);
    a.receive(b);
    assert.deepEqual(a.notices, [], 'the peers reached the same storey');
    a.move(TOP, UPPER);
    b.move(TOP, FOURTH);
    a.receive(b);
    b.receive(a);
    assert.deepEqual(a.notices, [[WALL]]);
    assert.deepEqual(b.notices, [[WALL]]);
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('#14789 two undos that write the same destination stay silent', () => {
  const a = editor(), b = editor();
  try {
    a.move(LOWER, UPPER);
    b.move(LOWER, TOP);
    a.move(UPPER, LOWER);
    b.move(TOP, LOWER);
    a.receive(b);
    b.receive(a);
    assert.deepEqual(a.notices, []);
    assert.deepEqual(b.notices, []);
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('#14789 many sessions moving the same elements supersede old notes with linear Yjs history', t => {
  const elements = Array.from({ length: 10 }, (_, i) => `${WALL}-${i}`);
  const storeys = [LOWER, UPPER, TOP, FOURTH];
  let roomUpdate: Uint8Array | undefined;
  let sizeAt30 = 0;
  let sizeAt60 = 0;
  let liveBytes = 0;
  for (let session = 0; session < 60; session += 1) {
    const current = editor({ initialUpdate: roomUpdate });
    try {
      assert.deepEqual(current.events, [], `session ${session} opens silently`);
      const from = storeys[session % storeys.length];
      const to = storeys[(session + 1) % storeys.length];
      current.move(from, to, elements);
      const notes = current.doc.getMap<unknown>('ifclite::storeyMoveNotices');
      assert.equal(notes.size, elements.length, `session ${session} supersedes prior peer keys`);
      let serialized = 0;
      notes.forEach((raw, key) => {
        const note = raw as { v?: Record<string, number>; seen?: unknown };
        assert.equal(note.seen, undefined, 'no unbounded transitive seen map');
        assert.ok(Object.keys(note.v ?? {}).length <= 1, 'at most active superseded peer');
        serialized += key.length + JSON.stringify(raw).length;
      });
      liveBytes = serialized;
      roomUpdate = roomYjs.encodeStateAsUpdate(current.doc);
      if (session === 29) sizeAt30 = roomUpdate.byteLength;
      if (session === 59) sizeAt60 = roomUpdate.byteLength;
    } finally {
      current.dispose();
    }
  }
  const bytesPerMove = sizeAt60 / (60 * elements.length);
  assert.ok(liveBytes < 2_000, `live map entries stay constant (${liveBytes} B)`);
  assert.ok(bytesPerMove <= 80, `encoded Yjs history stays linear per move (${bytesPerMove.toFixed(1)} B/move, total ${sizeAt60} B)`);
  assert.ok(sizeAt60 <= sizeAt30 * 2.2, `no quadratic growth across sessions (30s=${sizeAt30} B, 60s=${sizeAt60} B)`);
  t.diagnostic(`60 sessions x 10 elements (600 moves): mapSize=10, liveBytes=${liveBytes}, encoded30=${sizeAt30}, encoded60=${sizeAt60} (${bytesPerMove.toFixed(1)} B/move)`);

  const reopened = editor({ initialUpdate: roomUpdate });
  try {
    assert.deepEqual(reopened.events, [], 'reopening after many sessions emits no notice');
  } finally {
    reopened.dispose();
  }
});

test('#14789 synced edits stay silent after a room exceeds the 256-note limit', () => {
  // Case 1: 300 moves by B, then A and B take turns on 20 + 20 different elements, synced after every move.
  const a1 = editor(), b1 = editor();
  try {
    for (let i = 0; i < 300; i += 1) {
      b1.move(LOWER, UPPER, [`${WALL}-seed-${i}`]);
      a1.receive(b1);
    }
    for (let i = 0; i < 20; i += 1) {
      a1.move(LOWER, TOP, [`${WALL}-turn-a-${i}`]);
      b1.receive(a1);
      b1.move(LOWER, FOURTH, [`${WALL}-turn-b-${i}`]);
      a1.receive(b1);
    }
    assert.deepEqual(a1.events, [], 'A sees no false warnings while synced');
    assert.deepEqual(b1.events, [], 'B sees no false warnings while synced');
  } finally {
    a1.dispose();
    b1.dispose();
  }

  // Case 2: A moves 1 element and syncs; B then moves 300 different elements at once.
  const a2 = editor(), b2 = editor();
  try {
    a2.move(LOWER, TOP, [`${WALL}-solo`]);
    b2.receive(a2);
    const bulk = Array.from({ length: 300 }, (_, i) => `${WALL}-bulk-${i}`);
    b2.move(LOWER, UPPER, bulk);
    a2.receive(b2);
    assert.deepEqual(a2.events, [], 'A sees no false warning after B bulk-moves other elements post-sync');
    assert.deepEqual(b2.events, []);
  } finally {
    a2.dispose();
    b2.dispose();
  }
});

test('#14789 third editor trimming an unseen conflict does not silence its authors (direct and relay, 255 and 300)', () => {
  for (const extraMoves of [255, 300]) {
    // Direct: A and C conflict on WALL; B receives both, then moves extraMoves other elements (plus a follow-up trim).
    const a = editor(), b = editor(), c = editor();
    try {
      a.move(LOWER, UPPER, [WALL]);
      c.move(LOWER, TOP, [WALL]);
      b.receive(a);
      b.receive(c);
      for (let i = 0; i < extraMoves; i += 1) b.move(LOWER, FOURTH, [`${WALL}-other-${i}`]);
      if (extraMoves >= 300) {
        // A follow-up trim must carry the unvouched conflict forward.
        b.move(LOWER, FOURTH, [`${WALL}-other-extra`]);
      }
      a.receive(b);
      c.receive(b);
      assert.equal(a.events.length, 1, `direct ${extraMoves}: A is warned`);
      assert.equal(c.events.length, 1, `direct ${extraMoves}: C is warned`);
      assert.ok(a.events[0].children.includes(WALL) || a.events[0].details?.more === true, `direct ${extraMoves}: A notice`);
      assert.ok(c.events[0].children.includes(WALL) || c.events[0].details?.more === true, `direct ${extraMoves}: C notice`);
    } finally {
      a.dispose();
      b.dispose();
      c.dispose();
    }

    // Relay: A sends its move then drops off; C conflicts and sees A's move; B receives both and moves extraMoves others; A reconnects.
    const ra = editor(), rb = editor(), rc = editor();
    try {
      ra.move(LOWER, UPPER, [WALL]);
      const aMove = roomYjs.encodeStateAsUpdate(ra.doc);
      // A drops off here while relay delivers A's move to B and C.
      rc.move(LOWER, TOP, [WALL]);
      roomYjs.applyUpdate(rc.doc, aMove);
      assert.deepEqual(rc.notices, [[WALL]], `relay ${extraMoves}: online C gets exact warning`);
      roomYjs.applyUpdate(rb.doc, aMove);
      rb.receive(rc);
      for (let i = 0; i < extraMoves; i += 1) rb.move(LOWER, FOURTH, [`${WALL}-relay-${i}`]);
      // A reconnects after B trimmed the room.
      ra.receive(rb);
      assert.equal(ra.events.length, 1, `relay ${extraMoves}: reconnecting A is warned`);
      assert.ok(ra.events[0].children.includes(WALL) || ra.events[0].details?.more === true, `relay ${extraMoves}: A notice`);
      // After reconnecting, a later synced move by A followed by an unrelated trim by B stays silent.
      ra.move(LOWER, TOP, [`${WALL}-later`]);
      rb.receive(ra);
      rb.move(LOWER, FOURTH, [`${WALL}-later-b`]);
      ra.receive(rb);
      assert.equal(ra.events.length, 1, `relay ${extraMoves}: no false warning on later synced move`);
    } finally {
      ra.dispose();
      rb.dispose();
      rc.dispose();
    }
  }
});

test('#14789 correcting a locally-trimmed element in sync stays silent, while an earlier concurrent move still warns', () => {
  // Synced: C moves 200, 256, 257, 300 elements (one-by-one and at once), then A corrects x0 or the last element.
  for (const count of [200, 256, 257, 300]) {
    for (const mode of ['one-by-one', 'at-once'] as const) {
      for (const targetIndex of [0, count - 1]) {
        const a = editor(), c = editor();
        try {
          const items = Array.from({ length: count }, (_, i) => `${WALL}-x-${i}`);
          if (mode === 'at-once') {
            c.move(LOWER, UPPER, items);
            a.receive(c);
          } else {
            for (const item of items) {
              c.move(LOWER, UPPER, [item]);
              a.receive(c);
            }
          }
          a.move(UPPER, TOP, [items[targetIndex]]);
          c.receive(a);
          assert.deepEqual(c.events, [], `synced ${count} ${mode} target=${targetIndex}: C stays silent`);
          assert.deepEqual(a.events, [], `synced ${count} ${mode} target=${targetIndex}: A stays silent`);
        } finally {
          a.dispose();
          c.dispose();
        }
      }
    }
  }

  // Opposite: A moves x0 BEFORE getting C's 300, then syncs C's 300 and moves another element y (trimming A's x0).
  const a = editor(), c = editor();
  try {
    const items = Array.from({ length: 300 }, (_, i) => `${WALL}-opp-${i}`);
    a.move(LOWER, TOP, [items[0]]);
    c.move(LOWER, UPPER, items);
    a.receive(c);
    assert.equal(a.events.length, 1, 'A is warned upon receiving C overflow');
    // A moves something else (evicting A's own x0 note), then C receives A.
    a.move(LOWER, FOURTH, [`${WALL}-opp-y`]);
    c.receive(a);
    assert.equal(c.events.length, 1, 'C is still warned about the earlier concurrent move on x0');
    assert.ok(c.events[0].children.includes(items[0]) || c.events[0].details?.more === true);
  } finally {
    a.dispose();
    c.dispose();
  }
});

test('#14789 peer trimming our note does not drop our local move before a third peer conflicts', () => {
  const limit = 8;
  const p1 = editor({ maxNotes: limit });
  const p2 = editor({ maxNotes: limit });
  const p3 = editor({ maxNotes: limit });
  try {
    const items = Array.from({ length: 8 }, (_, i) => `${WALL}-pt-${i}`);
    p1.move(LOWER, TOP, items);
    p3.move(LOWER, FOURTH, [items[1]]);
    p2.receive(p1);
    p2.move(LOWER, UPPER, [`${WALL}-pt-a`, `${WALL}-pt-b`, `${WALL}-pt-c`]);
    // P2 trimmed P1's oldest notes (including items[1]) and syncs back to P1.
    p1.receive(p2);
    assert.equal(p1.events.length, 0, 'P1 stays silent when P2 only trimmed P1 notes in sync');
    // P3 later delivers its concurrent move on items[1]: P1 must still warn by name.
    p1.receive(p3);
    assert.equal(p1.events.length, 1, 'P1 still warns after peer trim when third peer conflicts');
    assert.deepEqual(p1.events[0].children, [items[1]]);
  } finally {
    p1.dispose();
    p2.dispose();
    p3.dispose();
  }
});

for (const concurrent of [false, true]) {
  const expected = concurrent ? 'an unseen competing move still warns' : 'a delivered move stays silent';
  test(`#14789 after 16 peer reopens and a 257-child batch, ${expected}`, () => {
    const a = editor();
    let b = editor();
    try {
      a.move(LOWER, UPPER);
      b.receive(a);
      for (let session = 1; session <= 16; session += 1) {
        b.move(LOWER, TOP, [`${WALL}-session-${session}`]);
        a.receive(b);
        const saved = roomYjs.encodeStateAsUpdate(b.doc);
        b.dispose();
        b = editor({ initialUpdate: saved });
      }
      assert.deepEqual(a.events, []);
      // B17 knows the first move only. In the control its competing move
      // comes first in the batch, outside the last 256 retained notes.
      const contested = `${WALL}-fresh-0`;
      if (concurrent) a.move(LOWER, FOURTH, [contested]);
      const batch = Array.from({ length: 257 }, (_, i) => `${WALL}-fresh-${i}`);
      b.move(LOWER, TOP, batch);
      a.receive(b);
      assert.deepEqual(a.events, concurrent ? [{ children: [], details: { more: true } }] : []);
    } finally {
      a.dispose();
      b.dispose();
    }
  });
}

test('#14789 long-lived rooms with more than 16 reopens stay silent without spurious overflow notices', () => {
  const limit = 8;
  let a = editor({ maxNotes: limit });
  let b = editor({ maxNotes: limit });
  try {
    for (let round = 0; round < 24; round += 1) {
      const batch = Array.from({ length: 6 }, (_, i) => `${WALL}-re-${(round * 3 + i) % 25}`);
      a.move(LOWER, round % 2 === 0 ? UPPER : TOP, batch);
      b.receive(a);
      b.move(LOWER, round % 2 === 0 ? FOURTH : LOWER, batch.slice(0, 4));
      a.receive(b);
      assert.deepEqual(a.events, [], `round ${round}: synced A stays silent`);
      assert.deepEqual(b.events, [], `round ${round}: synced B stays silent`);

      const savedA = roomYjs.encodeStateAsUpdate(a.doc);
      a.dispose();
      a = editor({ maxNotes: limit, initialUpdate: savedA });
      assert.deepEqual(a.events, [], `round ${round}: reopened A stays silent`);
    }
    // After 25 distinct sessions and repeated trimming, concurrent moves on different live elements
    // must NOT emit a spurious "too many changes" warning from old folded buckets.
    a.move(LOWER, UPPER, [`${WALL}-re-live-a`]);
    b.move(LOWER, TOP, [`${WALL}-re-live-b`]);
    b.receive(a);
    assert.deepEqual(b.events, [], 'concurrent unrelated live moves after >16 reopens emit no spurious overflow');
    a.receive(b);
    assert.deepEqual(a.events, [], 'reverse sync emits no spurious overflow either');
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('#14789 reopening after two-hop supersede stays silent when an offline peer trims the old note', () => {
  const limit = 8;
  const a = editor({ maxNotes: limit });
  const b = editor({ maxNotes: limit });
  const c = editor({ maxNotes: limit });
  const offline = editor({ maxNotes: limit });
  let reopened: ReturnType<typeof editor> | undefined;
  try {
    a.move(LOWER, UPPER, [`${WALL}-hop-0`]);
    offline.receive(a);
    b.receive(a);
    b.move(LOWER, TOP, [`${WALL}-hop-0`]);
    c.receive(b);
    c.move(LOWER, FOURTH, [`${WALL}-hop-0`]);
    const saved = roomYjs.encodeStateAsUpdate(c.doc);
    reopened = editor({ maxNotes: limit, initialUpdate: saved });
    reopened.move(LOWER, UPPER, [`${WALL}-hop-local`]);
    // Offline peer never saw B or C, so it trims A's old note and syncs to reopened C.
    offline.move(LOWER, TOP, Array.from({ length: 8 }, (_, i) => `${WALL}-hop-fill-${i}`));
    reopened.receive(offline);
    assert.deepEqual(reopened.events, [], 'Yjs client clock recognizes A was already observed before reopen');
  } finally {
    a.dispose();
    b.dispose();
    c.dispose();
    offline.dispose();
    reopened?.dispose();
  }
});

for (const evictFirst of [true, false]) {
  const history = evictFirst ? '534/91 wall-r9' : '693/54 wall-r3';
  test(`#14789 ${history}: a trimmed correction retires only its acknowledged child`, () => {
    const a = editor({ maxNotes: 2 }), b = editor({ maxNotes: 2 }), c = editor({ maxNotes: 2 });
    const x = evictFirst ? '/m0/wall-r9' : '/m0/wall-r3';
    const sibling = '/m0/sibling';
    try {
      a.move(LOWER, UPPER, [x, sibling]);
      if (evictFirst) a.move(LOWER, TOP, ['/m0/other']);
      b.receive(a);
      b.move(UPPER, TOP, [x]);
      // B's replacement and the sibling's original note are both gone
      // before A sees the update. Only x was actually superseded.
      b.move(LOWER, FOURTH, ['/m0/fill1', '/m0/fill2']);
      a.receive(b);
      assert.deepEqual(a.events, []);
      c.move(LOWER, FOURTH, [x, sibling]);
      a.receive(c);
      assert.deepEqual(a.notices, [[sibling]]);
    } finally {
      a.dispose();
      b.dispose();
      c.dispose();
    }
  });
}

test('#14789 848/61: one overflow covers the pending set, but not subsequent edits', () => {
  const a = editor({ maxNotes: 2 }), b = editor({ maxNotes: 2 }), c = editor({ maxNotes: 2 });
  try {
    a.move(LOWER, UPPER, ['/m0/first']);
    b.receive(a);
    a.move(LOWER, TOP, ['/m0/second']);
    b.move(LOWER, TOP, ['/m0/b1', '/m0/b2', '/m0/b3']);
    a.receive(b);
    assert.deepEqual(a.events, [{ children: [], details: { more: true } }]);
    c.move(LOWER, FOURTH, ['/m0/c1', '/m0/c2', '/m0/c3']);
    a.receive(c);
    assert.equal(a.events.length, 1, 'the earlier warning covered both outstanding moves');
    a.move(LOWER, TOP, ['/m0/new']);
    c.move(LOWER, UPPER, ['/m0/new', '/m0/c4', '/m0/c5']);
    a.receive(c);
    assert.equal(a.events.length, 2);
    assert.equal(a.events[1].details?.more, true);
  } finally {
    a.dispose();
    b.dispose();
    c.dispose();
  }
});

for (const delivery of ['direct', 'folded']) {
  test(`#14789 authorless overflow cannot silence a later conflict (${delivery})`, () => {
    for (const fields of [{}, { t: {} }, { t: { invalid: 1, '42': -1 } }, { t: { '42': 0 } }]) {
      const a = editor(), relay = editor({ maxNotes: 1 }), c = editor();
      const malformed = createCollabDoc();
      try {
        a.move(LOWER, UPPER);
        c.move(LOWER, TOP);
        const key = 'ifclite::storeyMoveNotices';
        const note = a.doc.getMap<unknown>(key).get(`${WALL}\n${a.doc.clientID}`);
        assert.ok(note && typeof note === 'object' && 'c' in note && typeof note.c === 'number');
        const bucket = { ...fields, children: [WALL], w: { [a.doc.clientID]: note.c } };
        malformed.getMap(key).set(`\0overflow\n${malformed.clientID}`, { s: 1, n: 1, b: [bucket] });
        if (delivery === 'direct') {
          a.receive({ doc: malformed });
        } else {
          relay.receive(a);
          relay.receive({ doc: malformed });
          // An unrelated trim with the same w gives the folded bucket a real author.
          relay.move(LOWER, FOURTH, ['/m0/fill1', '/m0/fill2']);
          a.receive(relay);
        }
        assert.deepEqual(a.events, []);
        a.receive(c);
        assert.deepEqual(a.notices, [[WALL]], JSON.stringify(fields));
      } finally {
        a.dispose();
        relay.dispose();
        c.dispose();
        malformed.destroy();
      }
    }
  });
}

/** Client ids decide the order in which the peers of a trimmed bucket are read, so both ends are tested. */
for (const [order, clientId] of [['lowest', 1], ['highest', 4_000_000_000]] as const) {
  for (const unseen of [false, true]) {
    const expected = unseen ? 'is warned about its unseen move' : 'stays silent while synced';
    test(`#14789 the peer with the ${order} client id ${expected} after a fold of 17 peers`, () => {
      const seed = createCollabDoc();
      seed.clientID = 3_001;
      const self = editor({ clientId });
      let relay: ReturnType<typeof editor> | undefined;
      try {
        // Two trimmed edits whose authors saw each other, this peer and 14 more: 16 peers each, 17 once folded.
        const known = Object.fromEntries([clientId, ...Array.from({ length: 14 }, (_, i) => 1_000 + i)].map(id => [id, 1]));
        const others = Array.from({ length: 30 }, (_, i) => ({ s: i + 3, t: { 50: i + 1 }, w: { [clientId]: 1, 60: i + 1 } }));
        seed.getMap<unknown>('ifclite::storeyMoveNotices').set('\0overflow\n2000', { s: 32, n: 1, b: [
          { s: 1, t: { 2000: 1 }, w: { ...known, 2001: 1 } }, { s: 2, t: { 2001: 1 }, w: { ...known, 2000: 1 } }, ...others,
        ] });
        self.move(LOWER, UPPER);
        relay = editor({ maxNotes: 1, clientId: 3_000, initialUpdate: roomYjs.encodeStateAsUpdate(seed) });
        relay.receive(self);
        // One more trimmed note makes 33 buckets, so the two oldest that fit are folded.
        relay.move(LOWER, FOURTH, [`${WALL}-other`]);
        const notes = relay.doc.getMap<{ b: Array<{ t: Record<string, number>; w: Record<string, number> }> }>('ifclite::storeyMoveNotices');
        const folded = notes.get('\0overflow\n3000')?.b.find(({ t }) => t['2000'] && t['2001']);
        assert.equal(Object.keys(folded?.w ?? {}).length, 17, 'premise: the fold keeps 17 peers');
        assert.equal(folded?.w[clientId], 1);
        if (unseen) self.move(LOWER, TOP, [`${WALL}-unseen`]);
        self.receive(relay);
        assert.deepEqual(self.events, unseen ? [{ children: [], details: { more: true } }] : []);
      } finally {
        relay?.dispose();
        self.dispose();
        seed.destroy();
      }
    });
  }
}

const oracleRuns = Number(process.env.STOREY_NOTICE_RANDOM_RUNS ?? 250);
assert.ok(Number.isSafeInteger(oracleRuns) && oracleRuns > 0,
  'STOREY_NOTICE_RANDOM_RUNS must be a positive safe integer');
const oracleOptions = oracleRuns > 250 ? { timeout: 360_000 } : {};
test('#14789 random moves, syncs, offline phases, and reopens match full-history reference oracle', oracleOptions, t => {
  const runs = oracleRuns;
  const limit = 8;
  const storeys = [LOWER, UPPER, TOP, FOURTH];

  interface RefMove {
    id: number;
    author: string;
    child: string;
    to: string;
    rev: number;
    seen: ReadonlySet<number>;
    trimmed: boolean;
  }

  let totalMoves = 0;
  let totalConflicts = 0;
  let totalOverflowNotices = 0;
  let failedRuns = 0;
  const sampleFailures: string[] = [];

  for (let run = 0; run < runs; run += 1) {
    let seed = (run + 1) * 2654435761 >>> 0;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const pickInt = (max: number) => Math.floor(next() * max);

    const editorCount = 2 + pickInt(3); // 2..4 editors
    const elementCount = 4 + pickInt(22); // 4..25 elements (frequently exceeds limit=8)
    const elements = Array.from({ length: elementCount }, (_, i) => `${WALL}-r${i}`);
    const stepCount = run < 20 ? 300 + pickInt(301) : 40 + pickInt(140); // includes up to 600-move long runs
    const allMoves: RefMove[] = [];

    const makePeer = (initialUpdate?: Uint8Array, initialReceived?: ReadonlySet<number>) => {
      const ed = editor({ maxNotes: limit, initialUpdate });
      return {
        ed,
        author: String(ed.doc.clientID),
        received: new Set<number>(initialReceived ?? []),
        pending: new Map<string, { move: RefMove; overflowWarned: boolean }>(),
        revs: new Map<string, number>(),
      };
    };

    const peers = Array.from({ length: editorCount }, () => makePeer());
    const offline = new Set<number>();
    let runFailure: string | null = null;
    const recordFailure = (message: string) => {
      if (runFailure !== null) return;
      runFailure = message;
      failedRuns += 1;
      if (sampleFailures.length < 10) sampleFailures.push(message);
    };

    const syncPair = (srcIdx: number, dstIdx: number, step: number) => {
      if (runFailure !== null) return;
      const src = peers[srcIdx], dst = peers[dstIdx];
      const beforeReceived = new Set(dst.received);
      const newlyReceived: RefMove[] = [];
      for (const id of src.received) {
        if (!beforeReceived.has(id)) {
          newlyReceived.push(allMoves[id]);
          dst.received.add(id);
        }
      }
      const eventsBefore = dst.ed.events.length;
      dst.ed.receive(src.ed);
      const emitted = dst.ed.events.slice(eventsBefore);

      // Invariant 1: strictly synced / no concurrent moves => zero notices.
      const allPendingSeenByIncoming = [...dst.pending.values()].every(({ move }) =>
        newlyReceived.every(inc => inc.author === dst.author || inc.seen.has(move.id)),
      );
      if ((dst.pending.size === 0 || newlyReceived.length === 0 || allPendingSeenByIncoming) && emitted.length > 0) {
        recordFailure(`run=${run} step=${step}: false notice while synced (emitted=${JSON.stringify(emitted)})`);
        return;
      }

      // Compute reference real conflicts on dst.
      const namedInEmitted = new Set(emitted.flatMap(ev => ev.children));
      const hasMore = emitted.some(ev => ev.details?.more === true);
      if (hasMore) totalOverflowNotices += 1;

      // Invariant 3: "too many changes" only when a genuinely trimmed note from another author was unknown and concurrent.
      if (hasMore) {
        const realUnseenTrimmedConcurrent = newlyReceived.some(inc => {
          if (inc.author === dst.author || !inc.trimmed) return false;
          return [...dst.pending.values()].some(({ move, overflowWarned }) => !overflowWarned && !inc.seen.has(move.id));
        });
        if (!realUnseenTrimmedConcurrent) {
          recordFailure(`run=${run} step=${step}: spurious "too many changes" without an unseen concurrent trimmed note`);
          return;
        }
      }

      // Invariant 2: no real unseen conflict is silently missed.
      for (const [child, entry] of [...dst.pending.entries()]) {
        const localM = entry.move;
        let superseded = false;
        const competing: RefMove[] = [];
        for (const id of dst.received) {
          const m = allMoves[id];
          if (m.child !== child || m.author === dst.author) continue;
          if (m.seen.has(localM.id)) { superseded = true; break; }
          if (!localM.seen.has(m.id)) competing.push(m);
        }
        if (superseded) {
          dst.pending.delete(child);
          continue;
        }
        const newestCompeting = competing.filter(m => !competing.some(other => other.id !== m.id && other.seen.has(m.id)));
        const newlyCompeting = newestCompeting.some(m => !beforeReceived.has(m.id) && m.to !== localM.to);
        if (newlyCompeting) {
          totalConflicts += 1;
          const covered = namedInEmitted.has(child) || hasMore || entry.overflowWarned;
          if (!covered) {
            recordFailure(`run=${run} step=${step}: missed conflict on ${child} (emitted=${JSON.stringify(emitted)})`);
            return;
          }
        }
        if (namedInEmitted.has(child)) {
          dst.pending.delete(child);
        } else if (hasMore) {
          entry.overflowWarned = true;
        }
      }
    };

    try {
      for (let step = 0; step < stepCount && runFailure === null; step += 1) {
        const roll = next();
        if (roll < 0.48) {
          const idx = pickInt(editorCount);
          const peer = peers[idx];
          const batchSize = next() < 0.08 ? 12 : 1 + pickInt(3);
          const chosen: string[] = [];
          const picked = new Set<string>();
          for (let b = 0; b < batchSize; b += 1) {
            const el = elements[pickInt(elementCount)];
            if (picked.has(el)) continue;
            picked.add(el);
            chosen.push(el);
          }
          const to = storeys[pickInt(storeys.length)];
          const seenSnapshot = new Set(peer.received);
          const map = peer.ed.doc.getMap<unknown>('ifclite::storeyMoveNotices');
          const liveBefore = new Map<string, number>();
          map.forEach((value, key) => {
            if (!key.startsWith('\0') && value && typeof value === 'object' && 'r' in value) {
              liveBefore.set(key, Number((value as { r: number }).r));
            }
          });
          peer.ed.move(LOWER, to, chosen);
          totalMoves += chosen.length;
          const chosenSet = new Set(chosen);
          // Mark the exact previously-live note revision evicted by the cap (not overwritten/superseded) as trimmed.
          for (const [key, rev] of liveBefore) {
            const split = key.lastIndexOf('\n');
            const oldChild = key.slice(0, split), oldAuthor = key.slice(split + 1);
            if (chosenSet.has(oldChild)) continue;
            const after = map.get(key) as { r?: number } | undefined;
            if (!after || after.r !== rev) {
              for (let mIdx = allMoves.length - 1; mIdx >= 0; mIdx -= 1) {
                const prev = allMoves[mIdx];
                if (prev.child === oldChild && prev.author === oldAuthor && prev.rev === rev) {
                  prev.trimmed = true;
                  break;
                }
              }
            }
          }
          const keepStart = Math.max(0, chosen.length - limit);
          for (let ci = 0; ci < chosen.length; ci += 1) {
            const child = chosen[ci];
            const rev = (peer.revs.get(child) ?? 0) + 1;
            peer.revs.set(child, rev);
            const move: RefMove = {
              id: allMoves.length, author: peer.author, child, to, rev, seen: seenSnapshot, trimmed: ci < keepStart,
            };
            allMoves.push(move);
            peer.received.add(move.id);
            peer.pending.set(child, { move, overflowWarned: false });
          }
          if (peer.ed.doc.getMap<unknown>('ifclite::storeyMoveNotices').size > limit + 1 + editorCount) {
            recordFailure(`run=${run} step=${step}: map exceeded bound`);
          }
        } else if (roll < 0.84) {
          const online = peers.map((_, i) => i).filter(i => !offline.has(i));
          if (online.length >= 2) {
            const aIdx = online[pickInt(online.length)];
            let bIdx = online[pickInt(online.length)];
            if (bIdx === aIdx) bIdx = online[(online.indexOf(aIdx) + 1) % online.length];
            syncPair(aIdx, bIdx, step);
            if (next() < 0.5) syncPair(bIdx, aIdx, step);
          }
        } else if (roll < 0.94) {
          const idx = pickInt(editorCount);
          if (offline.has(idx)) {
            offline.delete(idx);
            const online = peers.map((_, i) => i).filter(i => i !== idx && !offline.has(i));
            if (online.length > 0) {
              const partner = online[pickInt(online.length)];
              syncPair(partner, idx, step);
              syncPair(idx, partner, step);
            }
          } else if (offline.size < editorCount - 1) {
            offline.add(idx);
          }
        } else {
          const idx = pickInt(editorCount);
          const old = peers[idx];
          const saved = roomYjs.encodeStateAsUpdate(old.ed.doc);
          const savedReceived = new Set(old.received);
          old.ed.dispose();
          const fresh = makePeer(saved, savedReceived);
          if (fresh.ed.events.length > 0) {
            recordFailure(`run=${run} step=${step}: reopen emitted spurious notice`);
          }
          peers[idx] = fresh;
        }
      }
    } finally {
      for (const peer of peers) peer.ed.dispose();
    }
  }
  t.diagnostic(`random oracle: ${runs} runs, ${totalMoves} moves, ${totalConflicts} conflicts, ${totalOverflowNotices} overflow notices, ${failedRuns} failed (limit=${limit})`);
  assert.equal(
    failedRuns, 0,
    `${failedRuns}/${runs} random runs failed; first ${sampleFailures.length}:\n${sampleFailures.join('\n')}`,
  );
});

test('#14789 overflowing the room limit trims oldest first, warns unseen peers, and reopens cleanly', t => {
  const total = LIMIT + 104;
  const elements = Array.from({ length: total }, (_, i) => `${WALL}-${String(i).padStart(4, '0')}`);
  const a = editor(), b = editor();
  try {
    a.move(LOWER, TOP, [elements[0]]);
    // B moves elements[0] first, then enough additional elements to push elements[0] past the room limit.
    for (const child of elements) b.move(LOWER, UPPER, [child]);
    const notesB = b.doc.getMap<unknown>('ifclite::storeyMoveNotices');
    assert.equal(notesB.size, LIMIT + 1, 'limit live notes plus one overflow marker');
    assert.equal(notesB.has(`${elements[0]}\n${b.doc.clientID}`), false, 'oldest note trimmed first');
    assert.equal(notesB.has(`${elements[total - 1]}\n${b.doc.clientID}`), true, 'newest note kept');
    assert.equal(notesB.has(`\0overflow\n${b.doc.clientID}`), true, 'overflow marker recorded');
    const encodedB = roomYjs.encodeStateAsUpdate(b.doc);
    assert.ok(encodedB.byteLength < 64_000, `bounded room payload (${encodedB.byteLength} B)`);
    t.diagnostic(`overflow ${total} elements (limit ${LIMIT}): mapSize=${notesB.size}, encodedBytes=${encodedB.byteLength}`);

    // A's unseen concurrent move on elements[0] must not vanish silently even though B trimmed its own elements[0] note.
    a.receive(b);
    assert.deepEqual(a.events, [{ children: [], details: { more: true } }]);
    a.receive(b);
    assert.equal(a.events.length, 1, 'duplicate overflow delivery does not repeat the notice');

    // B still tracks its locally-trimmed move and catches A's surviving note for elements[0].
    b.receive(a);
    assert.deepEqual(b.events, [{ children: [elements[0]], details: undefined }]);

    // Reopening the merged room emits no spurious notice and keeps the limit enforced on further moves.
    const merged = roomYjs.encodeStateAsUpdate(b.doc);
    const reopened = editor({ initialUpdate: merged });
    try {
      assert.deepEqual(reopened.events, []);
      reopened.move(LOWER, FOURTH, [`${WALL}-after-reopen`]);
      assert.equal(
        reopened.doc.getMap<unknown>('ifclite::storeyMoveNotices').size,
        LIMIT + 1,
        'reopened room stays capped at limit + 1 overflow marker',
      );
      const concurrent = editor({ initialUpdate: merged });
      try {
        concurrent.move(LOWER, TOP, [`${WALL}-after-reopen`]);
        reopened.receive(concurrent);
        concurrent.receive(reopened);
        assert.deepEqual(reopened.notices, [[`${WALL}-after-reopen`]]);
        assert.deepEqual(concurrent.notices, [[`${WALL}-after-reopen`]]);
      } finally {
        concurrent.dispose();
      }
    } finally {
      reopened.dispose();
    }
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('#14789 two participants who both overflow concurrently both receive a warning', () => {
  const a = editor({ maxNotes: 4 }), b = editor({ maxNotes: 4 });
  try {
    a.move(LOWER, TOP, [`${WALL}-shared`]);
    for (let i = 0; i < 6; i += 1) a.move(LOWER, TOP, [`${WALL}-a-${i}`]);
    b.move(LOWER, UPPER, [`${WALL}-shared`]);
    for (let i = 0; i < 6; i += 1) b.move(LOWER, UPPER, [`${WALL}-b-${i}`]);
    a.receive(b);
    b.receive(a);
    assert.ok(a.events.some(({ details }) => details?.more === true), 'A sees B overflow');
    assert.ok(b.events.some(({ details }) => details?.more === true), 'B sees A overflow');
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('#14789 rooms saved by older versions open cleanly and trim legacy notes first', () => {
  // Pre-PR room (empty map) opens silently.
  const emptyDoc = createCollabDoc();
  const emptyUpdate = roomYjs.encodeStateAsUpdate(emptyDoc);
  emptyDoc.destroy();
  const fromEmpty = editor({ initialUpdate: emptyUpdate });
  try {
    assert.deepEqual(fromEmpty.events, []);
  } finally {
    fromEmpty.dispose();
  }

  // Room with legacy `{ child, author, to, revision, seen }` notes and malformed keys.
  const legacyDoc = createCollabDoc();
  const legacyMap = legacyDoc.getMap<unknown>('ifclite::storeyMoveNotices');
  legacyDoc.transact(() => {
    legacyMap.set(`${WALL}-old\n101`, { child: `${WALL}-old`, author: '101', to: UPPER, revision: 1, seen: { '99': 1 } });
    legacyMap.set(`${WALL}-keep\n102`, { child: `${WALL}-keep`, author: '102', to: TOP, revision: 1, seen: {} });
    legacyMap.set('malformed-key', { garbage: true });
    legacyMap.set(`${WALL}-bad\nnotanid`, null);
  });
  const legacyUpdate = roomYjs.encodeStateAsUpdate(legacyDoc);
  legacyDoc.destroy();

  const opened = editor({ maxNotes: 2, initialUpdate: legacyUpdate });
  try {
    assert.deepEqual(opened.events, [], 'opening legacy room emits no notice');
    // Moving `${WALL}-old` supersedes its legacy key, and moving two new walls evicts the other legacy note first.
    opened.move(UPPER, TOP, [`${WALL}-old`]);
    assert.equal(opened.doc.getMap<unknown>('ifclite::storeyMoveNotices').has(`${WALL}-old\n101`), false);
    opened.move(LOWER, UPPER, [`${WALL}-new-1`]);
    const notes = opened.doc.getMap<unknown>('ifclite::storeyMoveNotices');
    assert.equal(notes.has(`${WALL}-keep\n102`), false, 'legacy note (s=0) evicted before newer notes');
    assert.equal(notes.has('malformed-key'), false, 'malformed keys cleaned during write');
    assert.equal(notes.size, 3, '2 live notes plus 1 overflow marker');
  } finally {
    opened.dispose();
  }
});

test('#14789 read-side cap bounds adversarial author floods without stalling or dropping warnings', t => {
  const receiver = editor({ maxNotes: 8 });
  const attacker = createCollabDoc();
  try {
    receiver.move(LOWER, TOP, [WALL]);
    const bigSeen = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [String(10_000 + i), 1]));
    const incoming = attacker.getMap<unknown>('ifclite::storeyMoveNotices');
    attacker.transact(() => {
      for (let i = 1; i <= 2_000; i += 1) {
        incoming.set(`${WALL}\n${i}`, { to: UPPER, r: 1, s: i, p: bigSeen });
      }
    });
    const notes = receiver.doc.getMap<unknown>('ifclite::storeyMoveNotices');
    const get = notes.get.bind(notes);
    let reads = 0;
    t.mock.method(notes, 'get', (key: string) => {
      if (incoming.has(key)) reads += 1;
      return get(key);
    });
    const started = performance.now();
    roomYjs.applyUpdate(receiver.doc, roomYjs.encodeStateAsUpdate(attacker));
    t.diagnostic(`flood encode and apply: ${(performance.now() - started).toFixed(1)} ms, ${reads} reads`);
    assert.ok(reads > 0 && reads <= 256, `limit 8 permits at most 256 incoming reads, got ${reads}`);
    assert.ok(receiver.events.length === 1, 'receiver still emits one warning under flood');
    assert.ok(
      receiver.events[0].children.includes(WALL) || receiver.events[0].details?.more === true,
      'warning reports the conflict or trimmed overflow',
    );
  } finally {
    receiver.dispose();
    attacker.destroy();
  }
});

test('#14789 exceeding the read budget warns even without a named conflict', () => {
  const receiver = editor({ maxNotes: 8 });
  const peer = createCollabDoc();
  try {
    receiver.move(LOWER, TOP);
    const notes = peer.getMap<unknown>('ifclite::storeyMoveNotices');
    // Invalid values consume reads without filling the smaller 64-note index.
    // Neither the first 256 keys nor the next valid note concerns the local wall.
    peer.transact(() => {
      for (let i = 0; i < 256; i += 1) notes.set(`/m0/unrelated-${i}\n1`, null);
    });
    receiver.receive({ doc: peer });
    assert.deepEqual(receiver.events, [], 'exactly 256 keys fit the budget');
    peer.transact(() => {
      for (let i = 256; i < 512; i += 1) notes.set(`/m0/unrelated-${i}\n1`, null);
      notes.set('/m0/unrelated-512\n1', { to: UPPER, r: 1, s: 1 });
    });
    receiver.receive({ doc: peer });
    assert.deepEqual(receiver.events, [{ children: [], details: { more: true } }]);
  } finally {
    receiver.dispose();
    peer.destroy();
  }
});

test('#14789 compaction keeps the newest correction after a nonadjacent lossless fold', () => {
  const seed = createCollabDoc();
  const map = seed.getMap<unknown>('ifclite::storeyMoveNotices');
  // Sequences 1 and 34 differ only in what author 1 knows of itself.
  // All intervening buckets have distinct clocks for an unrelated peer.
  const middle = Array.from({ length: 32 }, (_, i) => ({
    s: i + 2, t: { '2': i + 1 }, w: { '3': 3, '4': i + 1 },
  }));
  map.set('\0overflow\n1', { s: 32, n: 1, b: [
    { s: 1, t: { '1': 1 }, w: { '3': 5 } }, ...middle.slice(0, 31),
  ] });
  map.set('\0overflow\n2', { s: 34, n: 1, b: [
    middle[31], { s: 34, t: { '2': 33 }, w: { '1': 1, '3': 5 }, children: [WALL] },
  ] });
  const peer = editor({ maxNotes: 1, initialUpdate: roomYjs.encodeStateAsUpdate(seed) });
  try {
    // Trigger compaction with a fresh, unrelated batch.
    peer.move(LOWER, UPPER, ['/m0/new-a', '/m0/new-b']);
    const notes = peer.doc.getMap<{ b: Array<{ s: number; w: Record<string, number>; children?: string[] }> }>(
      'ifclite::storeyMoveNotices',
    );
    const buckets = notes.get(`\0overflow\n${peer.doc.clientID}`)?.b;
    assert.equal(buckets?.length, 32);
    const correction = buckets?.find(bucket => bucket.children?.includes(WALL));
    assert.equal(correction?.s, 34);
    assert.equal(correction?.w['3'], 5, 'a local move at clock 4 is still covered');
  } finally {
    peer.dispose();
    seed.destroy();
  }
});
