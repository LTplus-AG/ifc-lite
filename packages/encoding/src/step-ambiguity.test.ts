/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as encoding from './index.js';

const getAmbiguityOf = () => {
  expect(typeof (encoding as Record<string, unknown>).ambiguityOf).toBe('function');
  return encoding.ambiguityOf;
};
const getSourceAmbiguity = () => {
  expect(typeof (encoding as Record<string, unknown>).sourceAmbiguity).toBe('function');
  return encoding.sourceAmbiguity;
};

const bytes = (text: string) => Uint8Array.from(text, sign => sign.charCodeAt(0));
const CASES = [["\\S\\'", 'text'], ["\\\n\nS\r\\'", 'text'], ['*\n\n/', 'comment'], ['/*/', 'slashes'], ['\0', 'zero']] as const;

describe('ambiguityOf', () => {
  it('reads blocks as one text, wherever they are cut', () => {
    const ambiguityOf = getAmbiguityOf();
    for (const [pattern, name] of CASES) {
      const all = bytes(`ab${pattern}cd`);
      for (let a = 0; a <= all.length; a++) for (let b = a; b <= all.length; b++) {
        expect(ambiguityOf([all.subarray(0, a), all.subarray(a, b), all.subarray(b)]), `${name} ${a} ${b}`).toBe(name);
      }
    }
    expect(ambiguityOf([bytes('/* a *'), bytes('/'), bytes('* b */')])).toBeUndefined();
  });
});

describe('sourceAmbiguity', () => {
  it('finds a pattern at every place around the end of a block', () => {
    const sourceAmbiguity = getSourceAmbiguity();
    const size = 1 << 20;
    for (const [pattern, name] of CASES) for (let at = size - pattern.length - 1; at <= size + 1; at++) {
      const source = new Uint8Array(size + 10).fill(0x20);
      source.set(bytes('ISO-10303-21;'));
      source.set(bytes(pattern), at);
      expect(sourceAmbiguity(source), `${name} at ${at}`).toBe(name);
    }
  });

  it.each(['iso-10303-21;', '/*' + ' '.repeat(1100) + '*/ISO-10303-21;', 'DATA;'])('reads STEP source %#', prefix => {
    const sourceAmbiguity = getSourceAmbiguity();
    expect(sourceAmbiguity(bytes(prefix + '/*/'))).toBe('slashes');
  });

  it('reads decoded blocks as one source, with or without a byte count', () => {
    const sourceAmbiguity = getSourceAmbiguity();
    const text = ' '.repeat((1 << 20) - 1) + '*\n/';
    const decodeUtf8 = (start: number, end: number) => {
      expect(end - start).toBeLessThanOrEqual(1 << 20);
      return text.slice(start, end);
    };
    expect(sourceAmbiguity({ byteLength: text.length, decodeUtf8 })).toBe('comment');
    expect(sourceAmbiguity({ decodeUtf8 })).toBe('comment');
  });

  it.each(['\ufeff  {', 'glTF', 'PK\x03\x04', '3D Geometry File Format 70'])('leaves other formats to their readers (%s)', prefix => {
    const sourceAmbiguity = getSourceAmbiguity();
    const source = new TextEncoder().encode(prefix + '"data": "ISO-10303-21;/*/"}');
    expect(sourceAmbiguity(source)).toBeUndefined();
  });

  it.each(['{', '{"a":1}\n', 'glTF', 'PK\x03\x04', '3D Geometry File Format 70'])('scans prefixed STEP sources when step mode is forced (%s)', prefix => {
    const sourceAmbiguity = getSourceAmbiguity();
    const source = new TextEncoder().encode(prefix + 'ISO-10303-21;/*/ a */');
    expect(sourceAmbiguity(source, { step: true })).toBe('slashes');
  });

  it('does not treat a bare { before STEP text as JSON', () => {
    const sourceAmbiguity = getSourceAmbiguity();
    expect(sourceAmbiguity(bytes('{ISO-10303-21;/*/ a */'))).toBe('slashes');
  });

  it('does not skip bytes when a chunked source returns short reads', () => {
    const sourceAmbiguity = getSourceAmbiguity();
    const raw = bytes("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n/*\0*/\nENDSEC;\nEND-ISO-10303-21;\n");
    const shortReader = {
      byteLength: raw.byteLength,
      slice: (start: number, end: number) => raw.subarray(start, Math.min(end, start + 7)),
    };
    expect(sourceAmbiguity(shortReader, { step: true })).toBe('zero');
    expect(sourceAmbiguity({ byteLength: 100, slice: () => new Uint8Array(0) }, { step: true })).toBeUndefined();
  });

  it('does not overshoot when decodeUtf8 splits a multibyte UTF-8 sequence across a block boundary', () => {
    const sourceAmbiguity = getSourceAmbiguity();
    const boundary = 1 << 20;
    const raw = new Uint8Array(boundary + 8).fill(0x20);
    raw.set(bytes('ISO-10303-21;'));
    // 'é' (0xC3 0xA9) straddles the 1 MiB boundary immediately before a NUL byte.
    raw[boundary - 1] = 0xc3;
    raw[boundary] = 0xa9;
    raw[boundary + 1] = 0x00;
    const decoder = new TextDecoder('utf-8');
    const source = {
      byteLength: raw.byteLength,
      decodeUtf8: (start: number, end: number) => decoder.decode(raw.subarray(start, end)),
    };
    expect(sourceAmbiguity(source, { step: true })).toBe('zero');
  });

  it('looks only at STEP files', () => {
    const sourceAmbiguity = getSourceAmbiguity();
    for (const [pattern] of CASES) expect(sourceAmbiguity(bytes(`{"data": "${pattern}"}`))).toBeUndefined();
    expect(sourceAmbiguity(new Uint8Array())).toBeUndefined();
    expect(sourceAmbiguity({})).toBeUndefined();
    expect(sourceAmbiguity(bytes("ISO-10303-21;/* a */'b'"))).toBeUndefined();
  });
});
