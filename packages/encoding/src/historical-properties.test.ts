/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  decodeIfcString,
  decodeStepStringLiteral,
  encodeIfcString,
  ifcGuidToUuid,
  isValidIfcGuid,
  isValidUuid,
  parsePropertyValue,
  splitStepTopLevel,
  stepStringLiteralEnd,
  uuidToIfcGuid,
} from './index.js';

const DEFAULT_CASES = process.env.IFC_PROPERTIES_DEEP === '1' ? 2048 : 64;
const BASE_SEED = 0x1fc10303;

function createRng(seed: number) {
  let state = seed >>> 0;
  return {
    nextU32(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    },
    int(min: number, maxInclusive: number): number {
      return min + (this.nextU32() % (maxInclusive - min + 1));
    },
    pick<T>(items: readonly T[]): T {
      return items[this.nextU32() % items.length]!;
    },
    bool(): boolean {
      return (this.nextU32() & 1) === 1;
    },
  };
}

type Rng = ReturnType<typeof createRng>;

const HEX = '0123456789abcdef';
const NON_HEX = 'ghijklmnopqrstuvwxyzGHIJKLMNOPQRSTUVWXYZ_@!#?+/:';
const STRING_PIECES = [
  'Wall',
  '100 x 150mm',
  "'quoted'",
  "''",
  '\\',
  '\\\\server\\share\\file',
  '\\S\\A',
  '\\X\\C4',
  '\\X2\\0041\\X0\\',
  '\\X4\\0001F600\\X0\\',
  '/*comment*/',
  '(a,b)',
  ',',
  'äöüßéèêñ',
  'ΔΩ∑π',
  '建物🧱',
];

function randomHexUuid(rng: Rng): string {
  const chars: string[] = [];
  for (let i = 0; i < 32; i++) {
    const ch = HEX[rng.int(0, 15)]!;
    chars.push(rng.bool() ? ch.toUpperCase() : ch);
  }
  const raw = chars.join('');
  return rng.bool()
    ? `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`
    : raw;
}

function randomStepText(rng: Rng, maxParts = 6): string {
  const count = rng.int(1, maxParts);
  let out = '';
  for (let i = 0; i < count; i++) {
    out += rng.pick(STRING_PIECES);
  }
  return out;
}

describe('historical regression properties (@ifc-lite/encoding)', () => {
  // #2311: valid 128-bit UUIDs biject with 22-char IFC GUIDs; any non-hex
  // character at any position must be rejected rather than silently zeroed.
  it('uuidToIfcGuid/ifcGuidToUuid bijects valid UUIDs and rejects non-hex characters', () => {
    const rng = createRng(BASE_SEED ^ 0x2311);
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const uuid = randomHexUuid(rng);
      const guid = uuidToIfcGuid(uuid);
      expect(isValidIfcGuid(guid)).toBe(true);
      const roundTripped = ifcGuidToUuid(guid);
      expect(isValidUuid(roundTripped)).toBe(true);
      const canonical = uuid.replace(/-/g, '').toLowerCase();
      expect(roundTripped.replace(/-/g, '').toLowerCase()).toBe(canonical);

      const badPos = rng.int(0, 31);
      const badChar = NON_HEX[rng.int(0, NON_HEX.length - 1)]!;
      const corruptedHex = canonical.slice(0, badPos) + badChar + canonical.slice(badPos + 1);
      const formattedCorrupted =
        `${corruptedHex.slice(0, 8)}-${corruptedHex.slice(8, 12)}-${corruptedHex.slice(12, 16)}-${corruptedHex.slice(16, 20)}-${corruptedHex.slice(20)}`;
      expect(() => uuidToIfcGuid(formattedCorrupted)).toThrow(/non-hexadecimal/i);
    }
  });

  // STEP string encoding/decoding round-trip and top-level token splitting
  // preserve arbitrary escapes, quotes, commas, parens, comments, and Unicode.
  it('STEP string encode/decode and top-level list splitting round-trip arbitrary payloads', () => {
    const rng = createRng(BASE_SEED ^ 0x57eb);
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const fieldCount = rng.int(2, 5);
      const originals: string[] = [];
      const tokens: string[] = [];
      for (let f = 0; f < fieldCount; f++) {
        const text = randomStepText(rng);
        originals.push(text);
        const encoded = encodeIfcString(text);
        expect(decodeIfcString(encoded)).toBe(text);
        const inner = encoded.replace(/'/g, "''");
        const literal = `'${inner}'`;
        expect(stepStringLiteralEnd(literal, 0)).toBe(literal.length);
        expect(decodeStepStringLiteral(inner)).toBe(text);
        tokens.push(literal);
      }
      const joined = tokens.join(',');
      const split = splitStepTopLevel(joined);
      expect(split).toHaveLength(fieldCount);
      for (let f = 0; f < fieldCount; f++) {
        const token = split[f]!.trim();
        expect(token.startsWith("'") && token.endsWith("'")).toBe(true);
        expect(decodeStepStringLiteral(token.slice(1, -1))).toBe(originals[f]);
      }
    }
  });

  // #2501: display property parsing must never double-decode STEP escapes or
  // collapse doubled backslashes on already-decoded literal strings.
  it('parsePropertyValue preserves literal backslashes and STEP-like escapes without re-decoding', () => {
    const rng = createRng(BASE_SEED ^ 0x2501);
    const literalPayloads = [
      '\\\\server\\share\\model.ifc',
      '\\\\host\\dir\\sub\\\\leaf',
      '\\X\\C4',
      '\\X2\\0041\\X0\\',
      '\\S\\A',
      'C:\\\\Users\\\\bim\\\\test',
    ];
    const ifcTypes = ['IFCLABEL', 'IFCTEXT', 'IFCIDENTIFIER'];
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const prefix = rng.bool() ? `p${rng.int(0, 999)}:` : '';
      const payload = prefix + rng.pick(literalPayloads) + (rng.bool() ? `/${rng.int(1, 99)}` : '');

      expect(parsePropertyValue(payload).displayValue).toBe(payload);

      const ifcType = rng.pick(ifcTypes);
      const fromTuple = parsePropertyValue([ifcType, payload]);
      expect(fromTuple.displayValue).toBe(payload);
      expect(fromTuple.ifcType).toBeTruthy();

      const fromCsvString = parsePropertyValue(`${ifcType},${payload}`);
      expect(fromCsvString.displayValue).toBe(payload);
      expect(fromCsvString.ifcType).toBe(fromTuple.ifcType);
    }
  });
});
