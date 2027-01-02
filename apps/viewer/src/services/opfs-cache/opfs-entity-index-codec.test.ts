/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CompactEntityIndexBuilder } from '@ifc-lite/parser';
import { PayloadPacker } from './opfs-format.js';
import { packByIdIndex, packEntityIndex, unpackEntityIndex } from './opfs-entity-index-codec.js';

describe('OPFS entity-index codec >65535 type guard', () => {
  it('throws instead of silently dropping or truncating a widened Uint32Array CompactEntityIndex', () => {
    const count = 65_537;
    const builder = new CompactEntityIndexBuilder(count);
    for (let i = 1; i <= count; i++) builder.add(i, `CUSTOMTYPE_${i}`, i * 10, 10);
    const byId = builder.build();

    assert.throws(
      () => packEntityIndex(new PayloadPacker(), { byId, byType: new Map() }),
      /more than 65535 unique IFC type names/,
    );
    assert.throws(
      () => packByIdIndex(new PayloadPacker(), byId),
      /more than 65535 unique IFC type names/,
    );
  });

  it('throws instead of truncating a Map entity index with >65535 unique types', () => {
    const byId = new Map<number, { expressId: number; type: string; byteOffset: number; byteLength: number; lineNumber: number }>();
    for (let i = 1; i <= 65_537; i++) {
      byId.set(i, { expressId: i, type: `MAPTYPE_${i}`, byteOffset: i * 10, byteLength: 10, lineNumber: 0 });
    }
    assert.throws(
      () => packEntityIndex(new PayloadPacker(), { byId, byType: new Map() }),
      /more than 65535 unique IFC type names/,
    );
  });

  it('preserves file-position order in byType CSR when expressIds descend (#16096)', () => {
    const builder = new CompactEntityIndexBuilder(4);
    builder.add(1000, 'IFCPROJECT', 100, 40);
    builder.add(901, 'IFCMAPCONVERSION', 200, 40);
    builder.add(500, 'IFCPROJECT', 500, 40);
    builder.add(401, 'IFCMAPCONVERSION', 600, 40);
    const byId = builder.build();

    const packer = new PayloadPacker();
    const packed = packEntityIndex(packer, { byId, byType: new Map() });
    assert.ok(packed);
    const buf = new ArrayBuffer(packer.totalBytes);
    const dst = new Uint8Array(buf);
    let at = 0;
    for (const chunk of packer.chunks) {
      dst.set(chunk, at);
      at += chunk.byteLength;
    }
    const unpacked = unpackEntityIndex(buf, 0, packer.totalBytes, packed);
    assert.ok(unpacked);
    assert.deepEqual(unpacked.byType.get('IFCPROJECT'), [1000, 500]);
    assert.deepEqual(unpacked.byType.get('IFCMAPCONVERSION'), [901, 401]);
  });
});
