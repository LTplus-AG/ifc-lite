/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { BlockStore } from './block-store.js';
import { extractPropertiesOnDemand } from './columnar-parser.js';
import { IfcParser } from './ifc-parser.js';
import { sourceBytesFromTransferable } from './source-bytes.js';

const SAMPLE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('blocked-test.ifc','2026-06-04T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Test Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCSITE('0000000000000000000010',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#20=IFCBUILDING('0000000000000000000020',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#30=IFCBUILDINGSTOREY('0000000000000000000030',$,'Level 0',$,$,$,$,$,.ELEMENT.,0.);
#40=IFCRELAGGREGATES('0000000000000000000040',$,$,$,#1,(#10));
#41=IFCRELAGGREGATES('0000000000000000000041',$,$,$,#10,(#20));
#42=IFCRELAGGREGATES('0000000000000000000042',$,$,$,#20,(#30));
#100=IFCWALL('0000000000000000000100',$,'Wall-A',$,$,$,#200,$);
#101=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000101',$,$,$,(#100),#30);
#110=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#111=IFCPROPERTYSET('0000000000000000000111',$,'Pset_WallCommon',$,(#110));
#112=IFCRELDEFINESBYPROPERTIES('0000000000000000000112',$,$,$,(#100),#111);
#200=IFCPRODUCTDEFINITIONSHAPE($,$,());
ENDSEC;
END-ISO-10303-21;
`;

/** Minimal LZ4 literal-only raw block (valid mode-2 payload for unit testing BlockStore mode 2). */
function makeLz4LiteralBlock(bytes: Uint8Array): Uint8Array {
  const len = bytes.length;
  const extraCount = len >= 15 ? Math.floor((len - 15) / 255) + 1 : 0;
  const out = new Uint8Array(1 + extraCount + len);
  let op = 0;
  if (len >= 15) {
    out[op++] = 0xf0;
    let rem = len - 15;
    while (rem >= 255) { out[op++] = 255; rem -= 255; }
    out[op++] = rem;
  } else {
    out[op++] = len << 4;
  }
  out.set(bytes, op);
  return out;
}

describe('ColumnarParser on blocked LZ4 IfcSourceBytes', () => {
  it('produces identical entities, hierarchy, and on-demand properties as contiguous ArrayBuffer', async () => {
    const raw = new TextEncoder().encode(SAMPLE_IFC);
    const blockSize = 128;
    const parts: Uint8Array[] = [];
    const index: number[] = [0];
    const storedMask: number[] = [];
    let total = 0;
    for (let pos = 0; pos < raw.length; pos += blockSize) {
      const slice = raw.subarray(pos, Math.min(raw.length, pos + blockSize));
      const encoded = makeLz4LiteralBlock(slice);
      parts.push(encoded);
      total += encoded.length;
      index.push(total);
      storedMask.push(2);
    }
    const blocks = new Uint8Array(total);
    let cursor = 0;
    for (const p of parts) { blocks.set(p, cursor); cursor += p.length; }

    // Verify BlockStore mode-2 read & readInto parity directly.
    const bs = new BlockStore({
      blocks,
      index: Uint32Array.from(index),
      storedMask: Uint8Array.from(storedMask),
      blockSize,
      totalLength: raw.length,
    });
    expect(bs.read(0, raw.length)).toEqual(raw);
    const dst = new Uint8Array(raw.length);
    expect(bs.readInto(0, raw.length, dst, 0)).toBe(raw.length);
    expect(dst).toEqual(raw);

    const blockedSource = sourceBytesFromTransferable({
      kind: 'blocked',
      blocks,
      index: Uint32Array.from(index),
      storedMask: Uint8Array.from(storedMask),
      blockSize,
      totalLength: raw.length,
      contentKey: 'test-lz4-key',
    });

    const parser = new IfcParser();
    const contiguous = await parser.parseColumnar(raw.buffer.slice(0));
    const blocked = await parser.parseColumnar(blockedSource);

    expect(blocked.entityCount).toBe(contiguous.entityCount);
    expect(blocked.entities.count).toBe(contiguous.entities.count);
    expect(blocked.entities.getName(100)).toBe('Wall-A');
    expect(blocked.entities.getGlobalId(100)).toBe('0000000000000000000100');
    expect(blocked.entities.hasGeometry(100)).toBe(contiguous.entities.hasGeometry(100));
    expect(blocked.spatialHierarchy?.byStorey.get(30)).toEqual(contiguous.spatialHierarchy?.byStorey.get(30));
    expect(extractPropertiesOnDemand(blocked, 100)).toEqual(extractPropertiesOnDemand(contiguous, 100));
  });
});
