/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  decodeIfcString,
  decodeStepStringLiteral,
  ifcGuidToUuid,
  parsePropertyValue,
  splitStepTopLevel,
  stepRecordWidthRefusal,
} from './index.js';

describe('encoding malformed-input resilience', () => {
  describe('decodeIfcString & decodeStepStringLiteral', () => {
    it('replaces overflow and surrogate \\S\\ code points with U+FFFD without throwing', () => {
      const overflowMin = `\\S\\${String.fromCodePoint(0x10FF80)}`;
      const overflowMax = `\\S\\${String.fromCodePoint(0x10FFFF)}`;
      const surrogateLow = `\\S\\${String.fromCodePoint(0xD780)}`;
      const surrogateMid = `\\S\\${String.fromCodePoint(0xD7B0)}`;

      for (const sample of [overflowMin, overflowMax, surrogateLow, surrogateMid]) {
        const decoded = decodeIfcString(sample);
        expect(decoded).toBe('\uFFFD');
        expect(decoded.charCodeAt(0)).toBe(0xFFFD);
        expect(decodeStepStringLiteral(sample)).toBe('\uFFFD');
      }
    });

    it('keeps non-ASCII \\P?\\ directives literal to match Rust byte indexing', () => {
      expect(decodeIfcString('\\Pé\\')).toBe('\\Pé\\');
      expect(decodeStepStringLiteral('\\Pé\\')).toBe('\\Pé\\');
      expect(decodeIfcString('\\PA\\ok')).toBe('ok');
    });

    it('handles repeated \\X2\\ and \\X4\\ openers in linear time', () => {
      const cases = [
        '\\X2\\ '.repeat(8000),
        `${'\\X2\\ '.repeat(8000)}\\X0\\`,
        '\\X4\\ '.repeat(8000),
        `${'\\X4\\ '.repeat(8000)}\\X0\\`,
      ];
      for (const input of cases) {
        const t0 = performance.now();
        const a = decodeIfcString(input);
        const b = decodeStepStringLiteral(input);
        const elapsed = performance.now() - t0;
        expect(a).toBe(input);
        expect(b).toBe(input);
        expect(elapsed).toBeLessThan(150);
      }
    });

    it.each([
      ['\\X\\Z\\\\\\X2\\00FC\\X0\\', '\\X\\Z\\ü'],
      ['\\X2\\ZZ\\X0\\\\\\X2\\00FC\\X0\\', '\\X2\\ZZ\\X0\\ü'],
      ['\\P1\\\\\\', '\\'],
      ['\\Pa\\\\S\\ZZ', 'ÚZ'],
      ['\\X2\\0041\\X0\\\\\\', 'A\\'],
    ])('delegates decodeStepStringLiteral(%j) in parity with decodeIfcString', (raw, expected) => {
      expect(decodeStepStringLiteral(raw)).toBe(expected);
      expect(decodeIfcString(raw)).toBe(expected);
    });
  });

  describe('splitStepTopLevel', () => {
    it.each([
      ['1),2,3', ['1)', '2', '3']],
      ['1),2,(3,4),5', ['1)', '2', '(3,4)', '5']],
      ['1],2,[3,4],5', ['1]', '2', '[3,4]', '5']],
      ['((1))),2,(3,4)', ['((1)))', '2', '(3,4)']],
    ])('clamps nesting depth at 0 on unmatched closers: %s', (input, expected) => {
      expect(splitStepTopLevel(input)).toEqual(expected);
    });
  });

  describe('parsePropertyValue', () => {
    it('unwraps deeply nested typed tuples iteratively without stack overflow', () => {
      let nested: unknown = 'leaf';
      for (let i = 0; i < 15_000; i++) {
        nested = ['IFCLABEL', nested];
      }
      expect(parsePropertyValue(nested)).toEqual({ displayValue: 'leaf', ifcType: 'Label' });
    });

    it('breaks circular typed tuples safely', () => {
      const cycle: unknown[] = ['IFCTEXT', null];
      cycle[1] = cycle;
      expect(parsePropertyValue(cycle)).toEqual({ displayValue: '\u2014', ifcType: 'Text' });
    });

    it('handles null-prototype objects without throwing TypeError', () => {
      const nullProto = Object.create(null);
      expect(parsePropertyValue(nullProto)).toEqual({ displayValue: '[object Object]' });
    });

    it('parses multiline stringified typed values consistently with tuples', () => {
      expect(parsePropertyValue('IFCTEXT,Line 1\nLine 2')).toEqual({
        displayValue: 'Line 1\nLine 2',
        ifcType: 'Text',
      });
    });
  });

  describe('stepRecordWidthRefusal', () => {
    it('counts adjacent empty parentheses and trailing empty slots', () => {
      const adjacentTopLevel = `(${'()'.repeat(300)});`;
      expect(stepRecordWidthRefusal(adjacentTopLevel, 1)).toMatch(/more than 256 attributes/);

      const adjacentTyped = `(${'A()'.repeat(300)});`;
      expect(stepRecordWidthRefusal(adjacentTyped, 1)).toMatch(/more than 256 attributes/);

      // 256 commas create 257 slots; 255 commas create 256 slots.
      expect(stepRecordWidthRefusal(`(${','.repeat(255)});`, 1)).toBeUndefined();
      expect(stepRecordWidthRefusal(`(${','.repeat(256)});`, 1)).toMatch(/more than 256 attributes/);
      expect(stepRecordWidthRefusal(`(${'1,'.repeat(256)});`, 1)).toMatch(/more than 256 attributes/);
    });

    it('refuses > 2^24 nested adjacent () pairs instead of bypassing token limits', () => {
      const nested = `((${'()'.repeat(16_777_220)}));`;
      expect(stepRecordWidthRefusal(nested, 1)).toMatch(/more than 16777216 values/);
    });
  });

  describe('ifcGuidToUuid', () => {
    it.each([
      '4000000000000000000000',
      '8000000000000000000000',
      'z000000000000000000000',
      '$000000000000000000000',
    ])('rejects invalid first character > 3: %s', (badGuid) => {
      expect(() => ifcGuidToUuid(badGuid)).toThrow(/first character/i);
    });
  });
});
