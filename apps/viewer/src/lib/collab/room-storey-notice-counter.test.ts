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

function editor() {
  const doc = createCollabDoc();
  const notices: Array<readonly string[]> = [];
  const observer = runtime.watchRoomStoreyNotices?.(doc, {
    isStorey: path => storey.has(path),
    notify: children => notices.push(children),
  });
  return {
    doc, notices,
    move(from: string | null, to: string | null, undo = false, children = [WALL]) {
      doc.transact(() => observer?.record(children.map(child => ({ child, from, to })), undo));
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
      a.move(LOWER, TOP, false, [child]);
      b.move(LOWER, UPPER, false, [child]);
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

test('#14789 partial Undo, full Undo, Redo and a deliberate return count the active local moves', () => {
  for (const [kind, expectNotice] of [
    ['partial', true], ['full', false], ['redo', true], ['return', true],
  ] as const) {
    const a = editor(), b = editor();
    try {
      a.move(LOWER, UPPER);
      a.move(UPPER, TOP);
      a.move(TOP, UPPER, true);
      if (kind === 'full' || kind === 'redo') a.move(UPPER, LOWER, true);
      if (kind === 'redo') a.move(LOWER, UPPER);
      if (kind === 'return') a.move(UPPER, LOWER);
      b.move(LOWER, FOURTH);
      a.receive(b);
      b.receive(a);
      const expected = expectNotice ? [[WALL]] : [];
      assert.deepEqual(a.notices, expected, kind);
      assert.deepEqual(b.notices, expected, kind);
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
    a.move(TOP, UPPER, true);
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

test('#14789 an Undo of a move made before sharing introduces no outstanding move', () => {
  const a = editor(), b = editor();
  try {
    a.move(UPPER, TOP);
    a.move(TOP, UPPER, true);
    a.move(UPPER, LOWER, true);
    b.move(UPPER, FOURTH);
    a.receive(b);
    b.receive(a);
    assert.deepEqual(a.notices, []);
    assert.deepEqual(b.notices, []);
  } finally {
    a.dispose();
    b.dispose();
  }
});
