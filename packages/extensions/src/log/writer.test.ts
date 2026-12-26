/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { ActionLog } from './writer.js';
import type { ActionEvent } from './types.js';

const ENCODER = new TextEncoder();

function makeAction(seq: number, extra = ''): ActionEvent {
  return {
    seq,
    ts: '2026-12-25T10:00:00.000Z',
    intent: 'lens.apply',
    params: { id: `lens-${seq}${extra}` },
    success: true,
  };
}

/** Independent slow reference matching the original forward-push + while-shift logic. */
function referenceHydrate(
  events: Iterable<ActionEvent>,
  maxEvents: number,
  maxBytes: number,
  initialNextSeq = 1,
): { kept: ActionEvent[]; totalBytes: number; nextSeq: number } {
  const kept: ActionEvent[] = [];
  const sizes: number[] = [];
  let totalBytes = 0;
  let nextSeq = initialNextSeq;
  for (const event of events) {
    const copy = { ...event };
    const byteSize = ENCODER.encode(JSON.stringify(copy)).byteLength;
    kept.push(copy);
    sizes.push(byteSize);
    totalBytes += byteSize;
    if (event.seq >= nextSeq) nextSeq = event.seq + 1;
  }
  while ((kept.length > maxEvents || totalBytes > maxBytes) && kept.length > 0) {
    kept.shift();
    totalBytes -= sizes.shift() ?? 0;
  }
  return { kept, totalBytes, nextSeq };
}

function assertMatchesReference(
  events: readonly ActionEvent[],
  maxEvents: number,
  maxBytes: number,
  preAppends = 0,
): void {
  const fixedNow = () => new Date('2026-12-25T12:00:00.000Z');
  const log = new ActionLog({ maxEvents, maxBytes, now: fixedNow });
  for (let i = 0; i < preAppends; i += 1) {
    log.append({ intent: 'lens.clear', params: {} });
  }
  log.hydrate(events);
  const ref = referenceHydrate(events, maxEvents, maxBytes, 1 + preAppends);

  expect(log.size()).toBe(ref.kept.length);
  expect(log.byteSize()).toBe(ref.totalBytes);
  expect(log.list()).toEqual(ref.kept);
  const appended = log.append({ intent: 'lens.clear', params: {} });
  expect(appended.seq).toBe(ref.nextSeq);
}

describe('ActionLog.hydrate', () => {
  it('avoids Array.prototype.shift and skips serializing evicted prefix rows', () => {
    const events = Array.from({ length: 400 }, (_, i) => makeAction(i + 1));
    const log = new ActionLog({ maxEvents: 15, maxBytes: 1024 * 1024 });

    const shiftSpy = vi.spyOn(Array.prototype, 'shift');
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      log.hydrate(events);
      expect(shiftSpy).toHaveBeenCalledTimes(0);
      expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(15);
    } finally {
      shiftSpy.mockRestore();
      stringifySpy.mockRestore();
    }

    expect(log.size()).toBe(15);
    expect(log.list().map((e) => e.seq)).toEqual(
      Array.from({ length: 15 }, (_, i) => 386 + i),
    );
    expect(log.append({ intent: 'lens.clear', params: {} }).seq).toBe(401);
  });

  it('stops byte-capped hydration without shifting or serializing older rows', () => {
    const events = Array.from({ length: 300 }, (_, i) => makeAction(i + 1));
    const singleBytes = ENCODER.encode(JSON.stringify(events[299])).byteLength;
    const maxBytes = singleBytes * 5;
    const log = new ActionLog({ maxEvents: 300, maxBytes });

    const shiftSpy = vi.spyOn(Array.prototype, 'shift');
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      log.hydrate(events);
      expect(shiftSpy).toHaveBeenCalledTimes(0);
      // At most 5 kept + 1 row that crosses the byte limit.
      expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(6);
    } finally {
      shiftSpy.mockRestore();
      stringifySpy.mockRestore();
    }

    assertMatchesReference(events, 300, maxBytes);
  });

  it('matches the slow reference on empty, single, exact-cap, duplicate, gapped, and unsorted seqs', () => {
    assertMatchesReference([], 10, 1024);
    assertMatchesReference([makeAction(1)], 10, 1024);
    assertMatchesReference([makeAction(1), makeAction(2), makeAction(3)], 3, 1024);
    assertMatchesReference([makeAction(5), makeAction(5), makeAction(5), makeAction(5)], 2, 1024);
    assertMatchesReference([makeAction(100), makeAction(2), makeAction(50), makeAction(3)], 2, 1024);
    assertMatchesReference([makeAction(0), makeAction(-5), makeAction(10)], 2, 1024);
    assertMatchesReference([makeAction(1), makeAction(2)], 2, 1024, 10);
  });

  it('matches the slow reference when rows exceed maxBytes at start, middle, end, or alone', () => {
    const small = (seq: number) => makeAction(seq);
    const huge = (seq: number) => makeAction(seq, 'x'.repeat(500));
    const cap = 250;

    assertMatchesReference([huge(1), small(2), small(3)], 10, cap);
    assertMatchesReference([small(1), huge(2), small(3)], 10, cap);
    assertMatchesReference([small(1), small(2), huge(3)], 10, cap);
    assertMatchesReference([huge(10)], 10, cap);
    assertMatchesReference([huge(1), huge(2), small(3), huge(4), small(5)], 10, cap);
  });

  it('matches the slow reference on boundary limits, non-integer caps, UTF-8 emoji, and zero-byte rows', () => {
    const events = [
      makeAction(1, ' 🏗️'),
      makeAction(2, ' 🧱🧱🧱'),
      makeAction(3, ' 📐'),
      makeAction(4, ' 🏢'),
    ];
    for (const maxEvents of [0, -1, 2.5, Number.POSITIVE_INFINITY, Number.NaN]) {
      for (const maxBytes of [0, -1, 240, Number.POSITIVE_INFINITY, Number.NaN]) {
        assertMatchesReference(events, maxEvents, maxBytes);
      }
    }

    // Event with missing seq and NaN seq (damaged metadata)
    const missingSeq = Object.assign(makeAction(1), { seq: undefined });
    const nanSeq = Object.assign(makeAction(2), { seq: Number.NaN });
    const valid = makeAction(7);
    assertMatchesReference([missingSeq, nanSeq, valid], 2, 10_000);
    assertMatchesReference([valid, missingSeq, nanSeq], 2, 10_000);

    // Zero-byte row via toJSON returning undefined
    const zeroRow = Object.assign(makeAction(9), { toJSON: () => undefined });
    assertMatchesReference([makeAction(8), zeroRow], 10, 0);
    assertMatchesReference([makeAction(8), zeroRow], 10, -1);
  });

  it('freezes kept events and ignores later changes of the input array', () => {
    const input = [makeAction(1), makeAction(2), makeAction(3)];
    const log = new ActionLog({ maxEvents: 2, maxBytes: 10_000 });
    log.hydrate(input);
    input.push(makeAction(4));
    expect(log.size()).toBe(2);
    const kept = log.list();
    expect(Object.isFrozen(kept[0])).toBe(true);
    expect(Object.isFrozen(kept[0].params)).toBe(true);
  });

  it('throws on null elements and throwing seq getters just like the original loop', () => {
    const log = new ActionLog({ maxEvents: 1, maxBytes: 10_000 });
    const badList: ActionEvent[] = [makeAction(1), makeAction(2)];
    Reflect.set(badList, 0, null);
    expect(() => log.hydrate(badList)).toThrow(TypeError);

    const throwingSeq = Object.defineProperty(makeAction(1), 'seq', {
      enumerable: true,
      get() {
        throw new Error('broken seq getter');
      },
    });
    expect(() => log.hydrate([throwingSeq, makeAction(2)])).toThrow('broken seq getter');
  });

  it('matches the slow reference across randomized mixed shapes in one sequence', () => {
    let seed = 0x51a7c3;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (let trial = 0; trial < 80; trial += 1) {
      const n = Math.floor(nextRand() * 40);
      const events: ActionEvent[] = [];
      let seq = 1;
      for (let i = 0; i < n; i += 1) {
        const shape = Math.floor(nextRand() * 6);
        if (shape === 0) seq += Math.floor(nextRand() * 50) + 1; // gap
        else if (shape === 1) seq = Math.max(1, seq - Math.floor(nextRand() * 20)); // out of order / dup
        else seq += 1;
        const payload = shape === 2
          ? 'x'.repeat(200 + Math.floor(nextRand() * 300)) // huge
          : shape === 3
            ? ' 🏗️🧱'.repeat(1 + Math.floor(nextRand() * 6)) // multi-byte UTF-8
            : '';
        const ev = makeAction(seq, payload);
        if (shape === 4) Reflect.set(ev, 'seq', undefined);
        else if (shape === 5) Reflect.set(ev, 'seq', Number.NaN);
        events.push(ev);
      }
      const maxEvents = Math.floor(nextRand() * 25);
      const maxBytes = Math.floor(nextRand() * 1200);
      const preAppends = Math.floor(nextRand() * 5);
      assertMatchesReference(events, maxEvents, maxBytes, preAppends);
    }
  });
});
