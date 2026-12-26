/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { AuditLog } from './log.js';
import type { AuditEvent } from './types.js';

const ENCODER = new TextEncoder();

function makeAudit(seq: number, extra = ''): AuditEvent {
  return {
    seq,
    ts: '2026-12-25T10:00:00.000Z',
    kind: 'activate',
    extensionId: `com.example.ext-${seq}${extra}`,
    version: '1.0.0',
    trigger: 'onStartup',
  };
}

/** Independent slow reference matching the original forward-push + while-shift logic. */
function referenceHydrate(
  events: Iterable<AuditEvent>,
  maxEvents: number,
  maxBytes: number,
  initialNextSeq = 1,
): { kept: AuditEvent[]; totalBytes: number; nextSeq: number } {
  const kept: AuditEvent[] = [];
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
  events: readonly AuditEvent[],
  maxEvents: number,
  maxBytes: number,
  preAppends = 0,
): void {
  const fixedNow = () => new Date('2026-12-25T12:00:00.000Z');
  const log = new AuditLog({ maxEvents, maxBytes, now: fixedNow });
  for (let i = 0; i < preAppends; i += 1) {
    log.append({ kind: 'enable', extensionId: `pre-${i}` });
  }
  log.hydrate(events);
  const ref = referenceHydrate(events, maxEvents, maxBytes, 1 + preAppends);

  expect(log.size()).toBe(ref.kept.length);
  expect(log.byteSize()).toBe(ref.totalBytes);
  expect(log.list()).toEqual(ref.kept);
  const appended = log.append({ kind: 'enable', extensionId: 'post' });
  expect(appended.seq).toBe(ref.nextSeq);
}

describe('AuditLog.hydrate', () => {
  it('avoids Array.prototype.shift and skips serializing evicted prefix rows', () => {
    const events = Array.from({ length: 400 }, (_, i) => makeAudit(i + 1));
    const log = new AuditLog({ maxEvents: 12, maxBytes: 1024 * 1024 });

    const shiftSpy = vi.spyOn(Array.prototype, 'shift');
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      log.hydrate(events);
      expect(shiftSpy).toHaveBeenCalledTimes(0);
      expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(12);
    } finally {
      shiftSpy.mockRestore();
      stringifySpy.mockRestore();
    }

    expect(log.size()).toBe(12);
    expect(log.list().map((e) => e.seq)).toEqual(
      Array.from({ length: 12 }, (_, i) => 389 + i),
    );
    expect(log.append({ kind: 'enable', extensionId: 'next' }).seq).toBe(401);
  });

  it('stops byte-capped hydration without shifting or serializing older rows', () => {
    const events = Array.from({ length: 300 }, (_, i) => makeAudit(i + 1));
    const singleBytes = ENCODER.encode(JSON.stringify(events[299])).byteLength;
    const maxBytes = singleBytes * 4;
    const log = new AuditLog({ maxEvents: 300, maxBytes });

    const shiftSpy = vi.spyOn(Array.prototype, 'shift');
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      log.hydrate(events);
      expect(shiftSpy).toHaveBeenCalledTimes(0);
      expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(5);
    } finally {
      shiftSpy.mockRestore();
      stringifySpy.mockRestore();
    }

    assertMatchesReference(events, 300, maxBytes);
  });

  it('matches the slow reference on empty, single, exact-cap, duplicate, gapped, and unsorted seqs', () => {
    assertMatchesReference([], 10, 1024);
    assertMatchesReference([makeAudit(1)], 10, 1024);
    assertMatchesReference([makeAudit(1), makeAudit(2), makeAudit(3)], 3, 1024);
    assertMatchesReference([makeAudit(5), makeAudit(5), makeAudit(5), makeAudit(5)], 2, 1024);
    assertMatchesReference([makeAudit(100), makeAudit(2), makeAudit(50), makeAudit(3)], 2, 1024);
    assertMatchesReference([makeAudit(0), makeAudit(-5), makeAudit(10)], 2, 1024);
    assertMatchesReference([makeAudit(1), makeAudit(2)], 2, 1024, 10);
  });

  it('matches the slow reference when rows exceed maxBytes at start, middle, end, or alone', () => {
    const small = (seq: number) => makeAudit(seq);
    const huge = (seq: number) => makeAudit(seq, 'x'.repeat(500));
    const cap = 300;

    assertMatchesReference([huge(1), small(2), small(3)], 10, cap);
    assertMatchesReference([small(1), huge(2), small(3)], 10, cap);
    assertMatchesReference([small(1), small(2), huge(3)], 10, cap);
    assertMatchesReference([huge(10)], 10, cap);
    assertMatchesReference([huge(1), huge(2), small(3), huge(4), small(5)], 10, cap);
  });

  it('matches the slow reference on boundary limits, UTF-8 emoji, missing/NaN seq, and zero-byte rows', () => {
    const events = [
      makeAudit(1, '-🏗️'),
      makeAudit(2, '-🧱🧱🧱'),
      makeAudit(3, '-📐'),
      makeAudit(4, '-🏢'),
    ];
    for (const maxEvents of [0, -1, 2.5, Number.POSITIVE_INFINITY, Number.NaN]) {
      for (const maxBytes of [0, -1, 300, Number.POSITIVE_INFINITY, Number.NaN]) {
        assertMatchesReference(events, maxEvents, maxBytes);
      }
    }

    const missingSeq = Object.assign(makeAudit(1), { seq: undefined });
    const nanSeq = Object.assign(makeAudit(2), { seq: Number.NaN });
    const valid = makeAudit(7);
    assertMatchesReference([missingSeq, nanSeq, valid], 2, 10_000);
    assertMatchesReference([valid, missingSeq, nanSeq], 2, 10_000);

    const zeroRow = Object.assign(makeAudit(9), { toJSON: () => undefined });
    assertMatchesReference([makeAudit(8), zeroRow], 10, 0);
    assertMatchesReference([makeAudit(8), zeroRow], 10, -1);
  });

  it('deep-freezes kept events and throws on null elements or throwing seq getters', () => {
    const nested: AuditEvent = {
      seq: 1,
      ts: '2026-12-25T10:00:00.000Z',
      kind: 'install',
      extensionId: 'com.example.a',
      grantedCapabilities: ['model.read'],
    };
    const log = new AuditLog({ maxEvents: 2, maxBytes: 10_000 });
    log.hydrate([nested]);
    const kept = log.list()[0];
    expect(Object.isFrozen(kept)).toBe(true);
    if (kept.kind === 'install') {
      expect(Object.isFrozen(kept.grantedCapabilities)).toBe(true);
    }

    const badList: AuditEvent[] = [makeAudit(1), makeAudit(2)];
    Reflect.set(badList, 0, null);
    expect(() => log.hydrate(badList)).toThrow(TypeError);

    const throwingSeq = Object.defineProperty(makeAudit(1), 'seq', {
      enumerable: true,
      get() {
        throw new Error('broken seq getter');
      },
    });
    expect(() => log.hydrate([throwingSeq, makeAudit(2)])).toThrow('broken seq getter');
  });

  it('matches the slow reference across randomized mixed shapes in one sequence', () => {
    let seed = 0x91e10da5;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (let trial = 0; trial < 80; trial += 1) {
      const n = Math.floor(nextRand() * 40);
      const events: AuditEvent[] = [];
      let seq = 1;
      for (let i = 0; i < n; i += 1) {
        const shape = Math.floor(nextRand() * 6);
        if (shape === 0) seq += Math.floor(nextRand() * 50) + 1;
        else if (shape === 1) seq = Math.max(1, seq - Math.floor(nextRand() * 20));
        else seq += 1;
        const payload = shape === 2
          ? 'x'.repeat(200 + Math.floor(nextRand() * 300))
          : shape === 3
            ? '-🏗️🧱'.repeat(1 + Math.floor(nextRand() * 6))
            : '';
        const ev = makeAudit(seq, payload);
        if (shape === 4) Reflect.set(ev, 'seq', undefined);
        else if (shape === 5) Reflect.set(ev, 'seq', Number.NaN);
        events.push(ev);
      }
      const maxEvents = Math.floor(nextRand() * 25);
      const maxBytes = Math.floor(nextRand() * 1400);
      const preAppends = Math.floor(nextRand() * 5);
      assertMatchesReference(events, maxEvents, maxBytes, preAppends);
    }
  });
});
