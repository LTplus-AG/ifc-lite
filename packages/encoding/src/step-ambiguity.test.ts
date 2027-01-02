/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { ambiguityOf, sourceAmbiguity } from './index.js';

const bytes = (text: string) => Uint8Array.from(text, sign => sign.charCodeAt(0));
const CASES = [["\\S\\'", 'text'], ["\\\n\nS\r\\'", 'text'], ['*\n\n/', 'comment'], ['/*/', 'slashes'], ['\0', 'zero']] as const;

describe('ambiguityOf', () => {
  it('reads blocks as one text, wherever they are cut', () => {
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
    const size = 1 << 20;
    for (const [pattern, name] of CASES) for (let at = size - pattern.length - 1; at <= size + 1; at++) {
      const source = new Uint8Array(size + 10).fill(0x20);
      source.set(bytes('ISO-10303-21;'));
      source.set(bytes(pattern), at);
      expect(sourceAmbiguity(source), `${name} at ${at}`).toBe(name);
    }
  });

  it.each(['iso-10303-21;', '/*' + ' '.repeat(1100) + '*/ISO-10303-21;', 'DATA;'])('reads STEP source %#', prefix => {
    expect(sourceAmbiguity(bytes(prefix + '/*/'))).toBe('slashes');
  });

  it('reads decoded blocks as one source, with or without a byte count', () => {
    const text = ' '.repeat((1 << 20) - 1) + '*\n/';
    const decodeUtf8 = (start: number, end: number) => {
      expect(end - start).toBeLessThanOrEqual(1 << 20);
      return text.slice(start, end);
    };
    expect(sourceAmbiguity({ byteLength: text.length, decodeUtf8 })).toBe('comment');
    expect(sourceAmbiguity({ decodeUtf8 })).toBe('comment');
  });

  it.each(['\ufeff  {', 'glTF', 'PK\x03\x04', '3D Geometry File Format 70'])('leaves other formats to their readers (%s)', prefix => {
    const source = new TextEncoder().encode(prefix + '"data": "ISO-10303-21;/*/"}');
    expect(sourceAmbiguity(source)).toBeUndefined();
  });

  it('looks only at STEP files', () => {
    for (const [pattern] of CASES) expect(sourceAmbiguity(bytes(`{"data": "${pattern}"}`))).toBeUndefined();
    expect(sourceAmbiguity(new Uint8Array())).toBeUndefined();
    expect(sourceAmbiguity({})).toBeUndefined();
    expect(sourceAmbiguity(bytes("ISO-10303-21;/* a */'b'"))).toBeUndefined();
  });
});
