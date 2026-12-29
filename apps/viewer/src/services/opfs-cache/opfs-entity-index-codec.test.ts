/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CompactEntityIndexBuilder } from '@ifc-lite/parser';
import { PayloadPacker } from './opfs-format.js';
import { packByIdIndex, packEntityIndex } from './opfs-entity-index-codec.js';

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
});
