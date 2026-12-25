/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Equivalence tests for byte-scanning `countObjVertices`, `countStepEntities`,
 * and `countUsdMeshes` against the original full-decode TextDecoder reference.
 */

import { describe, expect, it } from 'vitest';
import { countObjVertices } from './obj.js';
import { countStepEntities, countUsdMeshes } from './zero-content.js';

function refDecode(buf: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

function refCountObjVertices(buf: Uint8Array): number {
  const text = refDecode(buf);
  if (text === null) return 0;
  let count = 0;
  for (const line of text.split('\n')) if (line.startsWith('v ')) count++;
  return count;
}

function refCountStepEntities(buf: Uint8Array): number {
  const text = refDecode(buf);
  if (text === null) return 0;
  let count = 0;
  for (const line of text.split('\n')) if (/^#\d+\s*=/.test(line)) count++;
  return count;
}

function refCountUsdMeshes(buf: Uint8Array): number {
  const text = refDecode(buf);
  if (text === null) return 0;
  let count = 0;
  for (const line of text.split('\n')) if (/^\s*def Mesh "/.test(line)) count++;
  return count;
}

const enc = new TextEncoder();

describe('byte-scanning artifact counters match full-decode reference', () => {
  const UTF8_TEXT_SAMPLES = [
    '',
    'v 1 2 3',
    'v 1 2 3\r\nvn 0 0 1\r\nvt 0 0\r\nv 4 5 6\n# Gebäude café 日本語 🏗️\n',
    ' v 1 2 3\nv\tv 1 2 3\nv',
    '#1=IFCWALL();\n#2 = IFCSLAB();\n#3\u00a0= IFCDOOR();\n #4=IFCBEAM();\n#abc=X;\n#99=/* #100= */\n',
    'def Mesh "A"\n    def Mesh "B"\n\t\rdef Mesh "C"\n\u00a0def Mesh "D"\nclass Mesh "P"\n  custom string s = "def Mesh \\"x\\""\n',
    'v 0 0 0\n#1=A();\n  def Mesh "M"\n',
  ];

  const INVALID_UTF8_SAMPLES: Uint8Array[] = [
    new Uint8Array([0xff, 0xfe, 0xfd]),
    new Uint8Array([0x76, 0x20, 0x31, 0x0a, 0xc0, 0xaf]), // overlong 2-byte after valid "v 1"
    new Uint8Array([0x76, 0x20, 0x31, 0x0a, 0xed, 0xa0, 0x80]), // UTF-16 surrogate
    new Uint8Array([0x76, 0x20, 0x31, 0x0a, 0xf4, 0x90, 0x80, 0x80]), // > U+10FFFF
    new Uint8Array([0x23, 0x31, 0x3d, 0x41, 0x0a, 0xe2, 0x82]), // truncated 3-byte sequence
    new Uint8Array([0x64, 0x65, 0x66, 0x20, 0x4d, 0x65, 0x73, 0x68, 0x20, 0x22, 0x41, 0x22, 0x0a, 0x80]), // stray continuation
  ];

  it('matches reference on valid UTF-8 text combinations', () => {
    for (const sample of UTF8_TEXT_SAMPLES) {
      const bytes = enc.encode(sample);
      expect(countObjVertices(bytes)).toBe(refCountObjVertices(bytes));
      expect(countStepEntities(bytes)).toBe(refCountStepEntities(bytes));
      expect(countUsdMeshes(bytes)).toBe(refCountUsdMeshes(bytes));
    }
  });

  it('matches reference (returns 0) on invalid UTF-8 sequences even after valid matches', () => {
    for (const bytes of INVALID_UTF8_SAMPLES) {
      expect(countObjVertices(bytes)).toBe(refCountObjVertices(bytes));
      expect(countStepEntities(bytes)).toBe(refCountStepEntities(bytes));
      expect(countUsdMeshes(bytes)).toBe(refCountUsdMeshes(bytes));
    }
  });
});
