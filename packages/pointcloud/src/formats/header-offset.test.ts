/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { decodePly, parsePlyHeader } from './ply.js';
import { decodePcd } from './pcd.js';
import { parseHeader as parsePcdHeader } from './pcd-header.js';
import { PlyStreamingSource } from '../streaming/ply-source.js';

const enc = new TextEncoder();

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

describe('PLY end_header line termination and byte offsets (#15600)', () => {
  it('ignores end_header inside comment lines and decodes binary payload at the exact byte offset', async () => {
    const headerStr = [
      'ply',
      'format binary_little_endian 1.0',
      'comment end_header follows',
      'comment end_header',
      'obj_info end_header metadata',
      'element vertex 1',
      'property uchar x',
      'property uchar y',
      'property uchar z',
      'end_header',
      '',
    ].join('\n');
    const headerBytes = enc.encode(headerStr);
    const payload = new Uint8Array([1, 2, 3]);
    const fileBytes = concatBytes(headerBytes, payload);

    const parsed = parsePlyHeader(fileBytes);
    expect(parsed.bodyOffset).toBe(headerBytes.byteLength);

    const decoded = decodePly(fileBytes);
    expect(Array.from(decoded.positions)).toEqual([1, 2, 3]);

    const source = new PlyStreamingSource(new Blob([fileBytes]));
    try {
      const info = await source.open();
      expect(info.totalPointCount).toBe(1);
      const chunk = await source.next(10);
      expect(chunk).not.toBeNull();
      expect(Array.from(chunk!.positions)).toEqual([1, 2, 3]);
    } finally {
      source.close();
    }
  });

  it('computes exact byte bodyOffset past UTF-8 comments and CRLF endings in PLY headers', () => {
    const headerStr = [
      'ply',
      'format binary_little_endian 1.0',
      'comment café end_header 日本語',
      'element vertex 1',
      'property uchar x',
      'property uchar y',
      'property uchar z',
      '  end_header \t',
      '',
    ].join('\r\n');
    const headerBytes = enc.encode(headerStr);
    const fileBytes = concatBytes(headerBytes, new Uint8Array([7, 8, 9]));

    expect(parsePlyHeader(fileBytes).bodyOffset).toBe(headerBytes.byteLength);
    expect(Array.from(decodePly(fileBytes).positions)).toEqual([7, 8, 9]);
  });

  it('rejects a PLY header that only mentions end_header inside a comment', () => {
    const bytes = enc.encode('ply\nformat ascii 1.0\ncomment end_header follows\nelement vertex 1\nproperty float x\n');
    expect(() => parsePlyHeader(bytes)).toThrow(/missing end_header/);
  });

  it('rejects a standalone end_header line missing its terminating newline', () => {
    const bytes = enc.encode('ply\nformat ascii 1.0\nelement vertex 0\nend_header');
    expect(() => parsePlyHeader(bytes)).toThrow(/not terminated by newline/);
  });
});

describe('PCD UTF-8 header comments and binary byte offsets (#15600)', () => {
  it('computes binary bodyOffset in UTF-8 bytes when comments contain multi-byte characters', () => {
    const headerStr = [
      '# .PCD v0.7',
      '# é',
      'VERSION 0.7',
      'FIELDS x y z',
      'SIZE 1 1 1',
      'TYPE U U U',
      'COUNT 1 1 1',
      'WIDTH 1',
      'HEIGHT 1',
      'POINTS 1',
      'DATA binary',
      '',
    ].join('\n');
    const headerBytes = enc.encode(headerStr);
    const fileBytes = concatBytes(headerBytes, new Uint8Array([1, 2, 3]));

    const header = parsePcdHeader(fileBytes);
    expect(header.bodyOffset).toBe(headerBytes.byteLength);

    const decoded = decodePcd(fileBytes);
    expect(Array.from(decoded.positions)).toEqual([1, 2, 3]);
  });

  it('handles 3-byte and 4-byte UTF-8 comments, CRLF, and DATA text inside comments', () => {
    const headerStr = [
      '# .PCD v0.7 — 日本語 🎉',
      '# DATA binary (comment only)',
      'VERSION 0.7',
      'FIELDS x y z',
      'SIZE 1 1 1',
      'TYPE U U U',
      'COUNT 1 1 1',
      'WIDTH 1',
      'HEIGHT 1',
      'POINTS 1',
      'DATA binary',
      '',
    ].join('\r\n');
    const headerBytes = enc.encode(headerStr);
    const fileBytes = concatBytes(headerBytes, new Uint8Array([11, 22, 33]));

    expect(parsePcdHeader(fileBytes).bodyOffset).toBe(headerBytes.byteLength);
    expect(Array.from(decodePcd(fileBytes).positions)).toEqual([11, 22, 33]);
  });

  it('decodes DATA ascii correctly after multi-byte UTF-8 comments', () => {
    const text = [
      '# é café',
      'VERSION 0.7',
      'FIELDS x y z',
      'SIZE 4 4 4',
      'TYPE F F F',
      'COUNT 1 1 1',
      'WIDTH 1',
      'HEIGHT 1',
      'POINTS 1',
      'DATA ascii',
      '1.5 2.5 3.5',
      '',
    ].join('\n');
    const decoded = decodePcd(enc.encode(text));
    expect(Array.from(decoded.positions)).toEqual([1.5, 2.5, 3.5]);
  });
});
