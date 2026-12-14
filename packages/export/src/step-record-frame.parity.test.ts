/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript half of the STEP record-frame parity pin (#7682, EXPORT-STEP-1).
 * The Rust half is `rust/export/src/step_record_frame_tests.rs`; both read
 * `rust/export/tests/fixtures/step_record_frame_vectors.json`, so the frame
 * every by-index writer edits through cannot drift between the two writers.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { frameArgs, opensStepRecord, stepRecordFrame, stepRecordHead, withFrameArgs } from './step-record-frame.js';

interface Fixture {
  framed: Array<{ text: string; args: string }>;
  refused: string[];
  unframed: string[];
}

// NOT guarded by existsSync: a missing fixture means the pin is not enforced.
const fixture: Fixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../rust/export/tests/fixtures/step_record_frame_vectors.json', import.meta.url)),
    'utf8',
  ),
);

describe('STEP record frame parity with the Rust writer (#7682)', () => {
  it('carries vectors', () => {
    expect(fixture.framed.length).toBeGreaterThan(0);
    expect(fixture.refused.length).toBeGreaterThan(0);
  });

  for (const { text, args } of fixture.framed) {
    it(`frames ${JSON.stringify(text)}`, () => {
      const frame = stepRecordFrame(text);
      expect(frame).not.toBeNull();
      expect(frame && frameArgs(text, frame)).toBe(args);
    });
  }

  for (const text of fixture.refused) {
    it(`refuses ${JSON.stringify(text)}`, () => {
      expect(stepRecordFrame(text)).toBeNull();
    });
  }

  // #7682 review: a line that declares an instance but has no frame opens a
  // record all the same, so an edit on it is reported as unreadable.
  for (const text of fixture.unframed) {
    it(`has no frame but opens a record: ${JSON.stringify(text)}`, () => {
      expect(stepRecordFrame(text)).toBeNull();
      expect(opensStepRecord(text)).toBe(true);
    });
  }

  it('reads the type keyword past trivia', () => {
    const text = '#12 /* =x */ = IFCDOOR\u000b(1);';
    const head = stepRecordHead(text);
    expect(head && text.slice(head.typeStart, head.typeEnd)).toBe('IFCDOOR');
  });

  it('replaces the argument list and keeps every other character', () => {
    const text = '#5 = IFCWALL (\'a\',$) /* c */ ;';
    const frame = stepRecordFrame(text);
    expect(frame && withFrameArgs(text, frame, "'b',#1")).toBe("#5 = IFCWALL ('b',#1) /* c */ ;");
  });

  const assertLinearFrame = (label: string, payload: string): number => {
    const text = `#1=IFCWALL(${payload});`;
    const budget = text.length * 20;
    const origIndexOf = String.prototype.indexOf;
    const origLastIndexOf = String.prototype.lastIndexOf;
    const origCharCodeAt = String.prototype.charCodeAt;
    let ops = 0;
    let exceeded: string | undefined;
    const restorePrototypes = (): void => {
      String.prototype.indexOf = origIndexOf;
      String.prototype.lastIndexOf = origLastIndexOf;
      String.prototype.charCodeAt = origCharCodeAt;
    };
    const charge = (cost: number): void => {
      ops += cost;
      if (ops > budget && exceeded === undefined) {
        exceeded = `${label}: exceeded linear scan budget ${budget} (${ops} ops)`;
        restorePrototypes();
        throw new Error(exceeded);
      }
    };

    // Temporary prototype spy to enforce O(n) indexOf scanning without wall-clock assertions.
    String.prototype.indexOf = function indexOfSpy(this: string, search: string, fromIndex?: number): number {
      const start = fromIndex === undefined ? 0 : Math.max(0, Math.min(this.length, Math.trunc(Number(fromIndex) || 0)));
      const hit = origIndexOf.call(this, search, fromIndex);
      charge(hit >= 0 ? hit - start + 1 : this.length - start + 1);
      return hit;
    };
    // Temporary prototype spy to enforce O(n) lastIndexOf scanning without wall-clock assertions.
    String.prototype.lastIndexOf = function lastIndexOfSpy(this: string, search: string, fromIndex?: number): number {
      const num = fromIndex === undefined ? Number.NaN : Number(fromIndex);
      const start = Number.isNaN(num) ? this.length : Math.max(0, Math.min(this.length, Math.trunc(num)));
      const hit = origLastIndexOf.call(this, search, fromIndex);
      charge(hit >= 0 ? start - hit + 1 : start + 1);
      return hit;
    };
    // Temporary prototype spy to enforce O(n) charCodeAt reads without wall-clock assertions.
    String.prototype.charCodeAt = function charCodeAtSpy(this: string, index: number): number {
      charge(1);
      return origCharCodeAt.call(this, index);
    };

    let frame: ReturnType<typeof stepRecordFrame> = null;
    let args: string | null = null;
    try {
      frame = stepRecordFrame(text);
      args = frame ? frameArgs(text, frame) : null;
    } finally {
      restorePrototypes();
    }

    expect(exceeded).toBeUndefined();
    expect(ops).toBeLessThanOrEqual(budget);
    expect(frame).not.toBeNull();
    expect(args).toBe(payload);
    return ops;
  };

  it('B1 A7: hasEmbeddedRecordBoundary scans repeated comment-semicolons in linear time (#13370 Neon r2 B1 A7)', () => {
    const cases = [
      {
        label: 'repeated /*;/*/ comments after unclean quote',
        payload: `'a'b${'/*;/*/'.repeat(2_000)}X`,
      },
      {
        label: 'combined ;/*, /*;/*/, and long #111...X adversary',
        payload: `'a'b${';/*'.repeat(1_000)}*/${'/*;/*/'.repeat(1_000)}#${'1'.repeat(1_000)}X`,
      },
    ];

    for (const { label, payload } of cases) {
      assertLinearFrame(label, payload);
    }
  });

  describe('hasEmbeddedRecordBoundary caches failed eq and afterEq offsets in linear time (#13370 Neon r5 blocker)', () => {
    const n = 2_000;

    it('caches failed afterEq type token across shared comment (long !AAAA... head)', () => {
      assertLinearFrame('shared comment to long !AAAA... afterEq', `'a'b${';#9=/*'.repeat(n)}*/!${'A'.repeat(n)}X`);
    });

    it('caches failed eq across shared comment before spaced token', () => {
      assertLinearFrame('shared comment to spaced = X afterEq', `'a'b${';#9/*'.repeat(n)}*/=${' '.repeat(n)}X`);
    });

    it('caches failed afterEq before spaced non-paren tail', () => {
      assertLinearFrame('shared comment to ! + spaces + X afterEq', `'a'b${';#9=/*'.repeat(n)}*/!${' '.repeat(n)}X`);
    });

    it('keeps failedAfterEq separate from failedHeads when #10 follows /*...*/ after =', () => {
      expect(stepRecordFrame("#1=IFCWALL('a'b;#9=/*\n;/**/#10=IFCWALL(1));")).toBeNull();
    });
  });
});
