/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { EntityExtractor } from './entity-extractor.js';
import { BlockStore } from './block-store.js';
import { scanColumnarEntities } from './entity-scanner.js';
import { extractPropertiesOnDemand } from './columnar-parser.js';
import { scanAndBuildColumnarStore } from './columnar-store-builder.js';
import { IfcInputError } from './ifc-input-error.js';
import { IfcParser } from './ifc-parser.js';
import { LazyByTypeMap } from './lazy-by-type-map.js';
import { extractGeoreferencingOnDemand } from './on-demand-georeferencing.js';
import { contiguousSourceBytes, sourceBytesFromTransferable } from './source-bytes.js';
import { inspectStepEnvelope } from './step-envelope.js';
import { WorkerIndexPublisher } from './worker-index-publication.js';
import { WorkerParser } from './worker-parser.js';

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
#100=IFCWALL('0000000000000000000100',$,'Wall''s \\X2\\00FC\\X0\\-A',$,$,$,#200,$);
#102=IFCWALL(/* inline comment */'0000000000000000000102',$,'Commented Wall',$,$,$,$,$);
#103=IFCWALLTYPE('0000000000000000000103',$,'TypeOverlapping',$,$,$,$,$,$,.STANDARD.);
#103=IFCWALL('0000000000000000000103',$,'WallFirst',$,$,$,#200,$);
#101=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000101',$,$,$,(#100,#102),#30);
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

function packLz4Blocks(raw: Uint8Array, blockSize: number) {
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
  return { blocks, index: Uint32Array.from(index), storedMask: Uint8Array.from(storedMask) };
}

function buildPreScannedIndex(ifcText: string) {
  const raw = new TextEncoder().encode(ifcText);
  const typeStrings: string[] = [];
  const typeMap = new Map<string, number>();
  const rows: Array<{ id: number; start: number; length: number; typeIdx: number }> = [];
  for (const m of ifcText.matchAll(/^#(\d+)=([A-Z0-9_]+)\([^;\n]*;/gm)) {
    const id = Number(m[1]);
    const kw = m[2].toUpperCase();
    let idx = typeMap.get(kw);
    if (idx === undefined) { idx = typeStrings.length; typeStrings.push(kw); typeMap.set(kw, idx); }
    const start = new TextEncoder().encode(ifcText.slice(0, m.index!)).byteLength;
    const length = new TextEncoder().encode(m[0]).byteLength;
    rows.push({ id, start, length, typeIdx: idx });
  }
  return {
    raw,
    preScannedEntityIndex: {
      ids: Uint32Array.from(rows.map((r) => r.id)),
      starts: Uint32Array.from(rows.map((r) => r.start)),
      lengths: Uint32Array.from(rows.map((r) => r.length)),
      typeIndices: Uint16Array.from(rows.map((r) => r.typeIdx)),
      typeStrings,
      oversizedIdCount: 0,
      malformedRecordCount: 0,
    },
  };
}

describe('ColumnarParser on blocked LZ4 IfcSourceBytes', () => {
  it('decodes LZ4 matches, overlapping RLE, varints, rejects malformed streams/payloads, and keeps BlockStore cache/readInto consistent', () => {
    // 1. Match copy + overlapping RLE + multi-sequence + 255 varints (litLen=270, matchLen=274).
    const lit270 = new Uint8Array(270);
    for (let i = 0; i < lit270.length; i++) lit270[i] = 0x41 + (i % 26);
    // Token 0xff -> litLen = 15 + 255 + 0 = 270; matchLen = 4 + 15 + 255 + 0 = 274 (offset = 1 -> RLE of last literal byte)
    // Followed by final sequence: 4 literals "END!" (token 0x40)
    const complexLz4 = new Uint8Array(1 + 2 + 270 + 2 + 2 + 1 + 4);
    let p = 0;
    complexLz4[p++] = 0xff;
    complexLz4[p++] = 255;
    complexLz4[p++] = 0;
    complexLz4.set(lit270, p); p += 270;
    complexLz4[p++] = 1; // offset low = 1 (overlapping RLE)
    complexLz4[p++] = 0; // offset high
    complexLz4[p++] = 255; // matchLen extra
    complexLz4[p++] = 0;
    complexLz4[p++] = 0x40; // 4 trailing literals
    complexLz4.set([0x45, 0x4e, 0x44, 0x21], p);
    const expectedComplex = new Uint8Array(270 + 274 + 4);
    expectedComplex.set(lit270, 0);
    expectedComplex.fill(lit270[269], 270, 270 + 274);
    expectedComplex.set([0x45, 0x4e, 0x44, 0x21], 270 + 274);

    const complexStore = new BlockStore({
      blocks: complexLz4,
      index: Uint32Array.from([0, complexLz4.length]),
      storedMask: Uint8Array.from([2]),
      blockSize: expectedComplex.length,
      totalLength: expectedComplex.length,
    });
    expect(complexStore.read(0, expectedComplex.length)).toEqual(expectedComplex);

    // 2. BlockStore fast-register invalidation across 1-block LRU eviction & clearCache, plus readInto bounds/counters.
    const twoBlockRaw = new Uint8Array(256);
    for (let i = 0; i < 256; i++) twoBlockRaw[i] = i & 0xff;
    const packed2 = packLz4Blocks(twoBlockRaw, 128);
    const bs = new BlockStore({ ...packed2, blockSize: 128, totalLength: 256 }, 128);
    const dst = new Uint8Array(256);
    // Repeated reads on block 0 hit fast register; reading block 1 evicts block 0; re-reading block 0 inflates fresh.
    expect(bs.readInto(0, 64, dst, 0)).toBe(64);
    expect(bs.counters.misses).toBe(1);
    expect(bs.readInto(0, 64, dst, 0)).toBe(64);
    expect(bs.counters.hits).toBe(1);
    expect(bs.readInto(128, 192, dst, 128)).toBe(64);
    expect(bs.counters.evictions).toBe(1);
    expect(bs.readInto(0, 64, dst, 0)).toBe(64);
    expect(dst.subarray(0, 64)).toEqual(twoBlockRaw.subarray(0, 64));
    expect(dst.subarray(128, 192)).toEqual(twoBlockRaw.subarray(128, 192));
    bs.clearCache();
    expect(bs.readInto(120.7, 136.9, dst, 0)).toBe(16);
    expect(bs.counters.boundaryStitches).toBe(1);
    expect(dst.subarray(0, 16)).toEqual(twoBlockRaw.subarray(120, 136));
    expect(() => bs.readInto(Number.NaN, 10, dst, 0)).toThrow(RangeError);
    expect(() => bs.readInto(0, Number.NaN, dst, 0)).toThrow(RangeError);
    expect(bs.readInto(-10, 0, dst, 0)).toBe(0);
    expect(() => bs.readInto(0, 16, new Uint8Array(4), 0)).toThrow(RangeError);
    expect(() => bs.readInto(0, 4, dst, Number.NaN)).toThrow(RangeError);
    expect(() => bs.readInto(0, 4, dst, 1.5)).toThrow(RangeError);

    // 3. Constructor & LZ4 corrupt-stream validation.
    expect(() => new BlockStore({
      blocks: new Uint8Array(10), index: Uint32Array.from([0, 10]),
      storedMask: Uint8Array.from([3]), blockSize: 16, totalLength: 10,
    })).toThrow(/unsupported storedMask mode/);
    expect(() => new BlockStore({
      blocks: new Uint8Array(8), index: Uint32Array.from([0, 8]),
      storedMask: Uint8Array.from([1]), blockSize: 16, totalLength: 10,
    })).toThrow(/verbatim block 0 length/);

    const corruptCases: Array<[number[], number, RegExp]> = [
      [[0x20, 0x41, 0x42], 10, /corrupt LZ4/],
      [[0xf0, 0xff], 10, /truncated literal length/],
      [[0x10, 0x41, 0x01], 10, /truncated match offset/],
      [[0x10, 0x41, 0x00, 0x00], 10, /invalid match offset/],
      [[0x10, 0x41, 0x05, 0x00], 10, /invalid match offset/],
      [[0x1f, 0x41, 0x01, 0x00], 10, /truncated match length/],
      [[0x14, 0x41, 0x01, 0x00], 5, /exceeds output bounds/],
    ];
    for (const [bytesArr, totalLen, re] of corruptCases) {
      const bad = new BlockStore({
        blocks: Uint8Array.from(bytesArr),
        index: Uint32Array.from([0, bytesArr.length]),
        storedMask: Uint8Array.from([2]),
        blockSize: Math.max(16, totalLen),
        totalLength: totalLen,
      });
      expect(() => bad.read(0, totalLen)).toThrow(re);
    }
    // The last sequence's match-length nibble is ignored (LZ4 block format, end-of-block rule 1): [0x11, 0x41] is 'A'.
    for (const token of [0x10, 0x11, 0x1f]) {
      const lastOnly = new BlockStore({
        blocks: Uint8Array.from([token, 0x41]), index: Uint32Array.from([0, 2]),
        storedMask: Uint8Array.from([2]), blockSize: 16, totalLength: 1,
      });
      expect(Array.from(lastOnly.read(0, 1))).toEqual([0x41]);
    }
  });

  it('treats an empty blocked-source pre-scan as complete instead of materializing the file (#13008)', async () => {
    const raw = new TextEncoder().encode(SAMPLE_IFC);
    const packed = packLz4Blocks(raw, 128);
    const source = sourceBytesFromTransferable({ kind: 'blocked', ...packed, blockSize: 128, totalLength: raw.length, contentKey: 'test-empty-prescan' });
    const materialize = vi.spyOn(source, 'materialize');
    const empty = { ids: new Uint32Array(0), starts: new Uint32Array(0), lengths: new Uint32Array(0), oversizedIdCount: 3, malformedRecordCount: 0 };
    const diagnostics: string[] = [];
    const result = await scanColumnarEntities(source, { disableWorkerScan: true, preScannedEntityIndex: empty, onDiagnostic: (d) => diagnostics.push(d) });
    expect(materialize).not.toHaveBeenCalled();
    expect(result.oversizedIdCount).toBe(3);
    expect(diagnostics.some((d) => /3/.test(d))).toBe(true);
  });

  it('reads only quoted Description slots in both source layouts (#14993)', async () => {
    const text = SAMPLE_IFC.replace('#200=IFCPRODUCTDEFINITIONSHAPE', `#300=IFCWALL('0000000000000000000300',$,'A, B',/* , 'wrong' */'O''Brien \\X2\\00FC\\X0\\',$,$,$,$,$);
#301=IFCWALL(/* comment */'0000000000000000000301',$,'Other','#12',$,$,$,$,$);
#302=IFCMATERIAL('Steel','Grade','Category');
#303=IFCWALL('0000000000000000000303',$,'Empty',$,'Wrong',$,$,$,$);
#304=IFCBUILDINGSTOREY('0000000000000000000304',$,'Storey','Floor',$,$,$,$,.ELEMENT.,0.);
#200=IFCPRODUCTDEFINITIONSHAPE`);
    const { raw, preScannedEntityIndex } = buildPreScannedIndex(text);
    const source = sourceBytesFromTransferable({
      kind: 'blocked', ...packLz4Blocks(raw, 128), blockSize: 128, totalLength: raw.length, contentKey: 'description',
    });
    const materialize = vi.spyOn(source, 'materialize');
    for (const input of [raw.buffer.slice(0), source]) {
      const { entities } = await new IfcParser().parseColumnar(input, { disableWorkerScan: true, preScannedEntityIndex });
      expect([300, 301, 302, 303, 304].map(id => entities.getDescription(id)))
        .toEqual(["O'Brien ü", '#12', 'Grade', '', 'Floor']);
    }
    expect(materialize).not.toHaveBeenCalled();
  });

  it('keeps contiguous precedence when a duplicate id needs the comment fallback (#13008)', async () => {
    const text = SAMPLE_IFC.replace('#200=IFCPRODUCTDEFINITIONSHAPE', "#300=IFCWALL(/*c*/'0000000000000000000300',$,'First',$,$,$,$,$);\n#300=IFCWALL('0000000000000000000301',$,'Second',$,$,$,$,$);\n#200=IFCPRODUCTDEFINITIONSHAPE");
    const { raw, preScannedEntityIndex } = buildPreScannedIndex(text);
    const packed = packLz4Blocks(raw, 128);
    const blockedSource = sourceBytesFromTransferable({ kind: 'blocked', ...packed, blockSize: 128, totalLength: raw.length, contentKey: 'test-dup-comment' });
    const parser = new IfcParser();
    const contiguous = await parser.parseColumnar(raw.buffer.slice(0), { disableWorkerScan: true, preScannedEntityIndex });
    const blocked = await parser.parseColumnar(blockedSource, { disableWorkerScan: true, preScannedEntityIndex });
    expect(contiguous.entities.getName(300)).toBe('Second');
    expect(blocked.entities.getName(300)).toBe(contiguous.entities.getName(300));
    expect(blocked.entities.getGlobalId(300)).toBe(contiguous.entities.getGlobalId(300));
  });

  it('lets a later bucket overwrite a comment-suspect duplicate from an earlier bucket, as contiguous does (#13008)', async () => {
    const text = SAMPLE_IFC.replace('#200=IFCPRODUCTDEFINITIONSHAPE', "#300=IFCWALL(/*c*/'0000000000000000000300',$,'First',$,$,$,$,$);\n#300=IFCSPATIALZONE('0000000000000000000301',$,'Second',$,$,$,$,$,$,$);\n#200=IFCPRODUCTDEFINITIONSHAPE");
    const { raw, preScannedEntityIndex } = buildPreScannedIndex(text);
    const packed = packLz4Blocks(raw, 128);
    const blockedSource = sourceBytesFromTransferable({ kind: 'blocked', ...packed, blockSize: 128, totalLength: raw.length, contentKey: 'test-dup-bucket' });
    const parser = new IfcParser();
    const contiguous = await parser.parseColumnar(raw.buffer.slice(0), { disableWorkerScan: true, preScannedEntityIndex });
    const blocked = await parser.parseColumnar(blockedSource, { disableWorkerScan: true, preScannedEntityIndex });
    expect(contiguous.entities.getName(300)).toBe('Second');
    expect(blocked.entities.getName(300)).toBe(contiguous.entities.getName(300));
    expect(blocked.entities.getGlobalId(300)).toBe(contiguous.entities.getGlobalId(300));
  });

  it('matches contiguous parse with zero materialization, duplicate IDs, inline comments, escaped names, and SAB resident IfcSourceBytes', async () => {
    const { raw, preScannedEntityIndex } = buildPreScannedIndex(SAMPLE_IFC);
    const packed = packLz4Blocks(raw, 128);
    const blockedSource = sourceBytesFromTransferable({
      kind: 'blocked',
      ...packed,
      blockSize: 128,
      totalLength: raw.length,
      contentKey: 'test-lz4-key',
    });
    // Assert zero materialization on the primary pre-scanned blocked path.
    let materializeCalls = 0;
    const noMatSource: typeof blockedSource = {
      get byteLength() { return blockedSource.byteLength; },
      get length() { return blockedSource.length; },
      get isResident() { return blockedSource.isResident; },
      get contentKey() { return blockedSource.contentKey; },
      slice: (s, e) => blockedSource.slice(s, e),
      decodeUtf8: (s, e) => blockedSource.decodeUtf8(s, e),
      materialize: () => { materializeCalls++; throw new Error('blockedSource.materialize() must not be called'); },
      withMaterialized: (fn) => { materializeCalls++; return blockedSource.withMaterialized(fn); },
      withMaterializedAsync: (fn) => { materializeCalls++; return blockedSource.withMaterializedAsync(fn); },
      toTransferable: () => blockedSource.toTransferable(),
    };

    const parser = new IfcParser();
    const contiguous = await parser.parseColumnar(raw.buffer.slice(0), { disableWorkerScan: true, preScannedEntityIndex });
    const blocked = await parser.parseColumnar(noMatSource, { disableWorkerScan: true, preScannedEntityIndex });
    expect(materializeCalls).toBe(0);

    expect(blocked.entityCount).toBe(contiguous.entityCount);
    expect(blocked.entities.count).toBe(contiguous.entities.count);
    expect(blocked.entities.getName(100)).toBe(contiguous.entities.getName(100));
    expect(blocked.entities.getName(100)).toBe("Wall's ü-A");
    expect(blocked.entities.getGlobalId(102)).toBe('0000000000000000000102');
    expect(blocked.entities.getName(102)).toBe('Commented Wall');
    expect(blocked.entities.hasGeometry(100)).toBe(contiguous.entities.hasGeometry(100));
    expect(blocked.entities.hasGeometry(102)).toBe(false);
    // Duplicate expressId #103 across geometry + typeObject buckets preserves exact contiguous precedence & per-row flags.
    const contigRows103: Array<[number, string, boolean]> = [];
    const blockedRows103: Array<[number, string, boolean]> = [];
    for (let i = 0; i < contiguous.entities.count; i++) {
      if (contiguous.entities.expressId[i] === 103) {
        contigRows103.push([contiguous.entities.expressId[i], contiguous.strings.get(contiguous.entities.name[i]), Boolean(contiguous.entities.flags[i] & 1)]);
      }
      if (blocked.entities.expressId[i] === 103) {
        blockedRows103.push([blocked.entities.expressId[i], blocked.strings.get(blocked.entities.name[i]), Boolean(blocked.entities.flags[i] & 1)]);
      }
    }
    expect(blockedRows103).toEqual(contigRows103);
    expect(blocked.spatialHierarchy?.byStorey.get(30)).toEqual(contiguous.spatialHierarchy?.byStorey.get(30));
    expect(extractPropertiesOnDemand(blocked, 100)).toEqual(extractPropertiesOnDemand(contiguous, 100));

    // Resident SharedArrayBuffer-backed IfcSourceBytes unwraps cleanly to the contiguous fast path without TextDecoder SAB TypeError.
    const sab = new SharedArrayBuffer(raw.byteLength);
    new Uint8Array(sab).set(raw);
    const sabSource = contiguousSourceBytes(new Uint8Array(sab), 'sab-key');
    const fromSab = await parser.parseColumnar(sabSource, { disableWorkerScan: true, preScannedEntityIndex });
    expect(fromSab.source).toBe(sabSource);
    expect(fromSab.entities.getName(100)).toBe("Wall's ü-A");
    expect(fromSab.entities.getName(102)).toBe('Commented Wall');
  });

  it('orders non-resident georeferencing property-set scans by byte offset while preserving first-wins precedence', async () => {
    // 70 IfcPropertySet records (> 64 threshold), with #500 placed BEFORE #100 in file bytes so
    // sorted-by-ID psetIds [100, ..., 500] is out of file order. First-wins must still pick #100!
    const lines = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('georef.ifc','',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC2X3'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);",
      "#501=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(999.),$);",
      "#500=IFCPROPERTYSET('0000000000000000000500',$,'ePSet_MapConversion',$,(#501));",
    ];
    for (let i = 0; i < 68; i++) {
      const id = 200 + i;
      lines.push(`#${id}=IFCPROPERTYSET('0000000000000000000${id}',$,'Pset_Filler_${i}',$,());`);
    }
    lines.push("#101=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);");
    lines.push("#100=IFCPROPERTYSET('0000000000000000000100',$,'ePSet_MapConversion',$,(#101));");
    lines.push('ENDSEC;', 'END-ISO-10303-21;', '');

    const text = lines.join('\n');
    const { raw, preScannedEntityIndex } = buildPreScannedIndex(text);
    const packed = packLz4Blocks(raw, 256);
    const blockedSource = sourceBytesFromTransferable({
      kind: 'blocked', ...packed, blockSize: 256, totalLength: raw.length, contentKey: 'georef-key',
    });

    const parser = new IfcParser();
    const contigStore = await parser.parseColumnar(raw.buffer.slice(0), { disableWorkerScan: true, preScannedEntityIndex });
    // Out of core (lazy type index) the scan filters and reorders; a compacted source without it scans as before.
    const blockedStore = await parser.parseColumnar(blockedSource, { disableWorkerScan: true, preScannedEntityIndex, lazyIndexes: true });
    const compactedStore = await parser.parseColumnar(blockedSource, { disableWorkerScan: true, preScannedEntityIndex });
    expect(blockedStore.entityIndex.byType).toBeInstanceOf(LazyByTypeMap);
    expect(compactedStore.entityIndex.byType).not.toBeInstanceOf(LazyByTypeMap);
    const contigGeo = extractGeoreferencingOnDemand(contigStore);
    const blockedGeo = extractGeoreferencingOnDemand(blockedStore);
    expect(blockedGeo?.mapConversion?.eastings).toBe(2600000);
    expect(blockedGeo).toEqual(contigGeo);
    // A compacted store keeps main's loop: no byte filter, so every property set is decoded (70 here).
    const decoded = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    expect(extractGeoreferencingOnDemand(compactedStore)).toEqual(contigGeo);
    expect(decoded.mock.calls.filter(([ref]) => ref.type.toUpperCase() === 'IFCPROPERTYSET').length).toBeGreaterThanOrEqual(70);
    decoded.mockRestore();
  });

  it('preserves worker-computed sourceContentKey on contiguous and blocked IfcSourceTransfer in WorkerParser', async () => {
    const { raw } = buildPreScannedIndex(SAMPLE_IFC);
    const parsed = await new IfcParser().parseColumnar(raw.buffer.slice(0), { disableWorkerScan: true });
    const pub = new WorkerIndexPublisher('columns-by-type-v1').serialize(parsed, true);
    pub.payload.sourceContentKey = 'worker-precomputed-sha256';

    const origWorker = globalThis.Worker;
    class StubWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      onmessageerror: ((e: MessageEvent) => void) | null = null;
      postMessage(msg: { type: string; id?: string }) {
        if (msg.type === 'parse') {
          queueMicrotask(() => {
            this.onmessage?.({
              data: { type: 'complete', id: msg.id, payload: structuredClone(pub.payload), memory: { workerHeapMB: 1, transportBytes: 1 } },
            } as MessageEvent);
          });
        }
      }
      terminate() {}
    }
    try {
      (globalThis as { Worker?: unknown }).Worker = StubWorker;
      const wp = new WorkerParser({ workerUrl: 'stub://worker' });
      const hydrated = await wp.parseColumnar({ kind: 'contiguous', bytes: raw.slice(), contentKey: null });
      expect(hydrated.source.contentKey).toBe('worker-precomputed-sha256');
      const hydratedBlocked = await wp.parseColumnar({
        kind: 'blocked',
        blocks: raw.slice(),
        index: Uint32Array.of(0, raw.byteLength),
        storedMask: Uint8Array.of(1),
        blockSize: 65536,
        totalLength: raw.byteLength,
        contentKey: '',
      });
      expect(hydratedBlocked.source.contentKey).toBe('worker-precomputed-sha256');
      wp.terminate();
    } finally {
      (globalThis as { Worker?: unknown }).Worker = origWorker;
    }
  });

  it('diagnoses empty blocked-source parses with bounded reads instead of materializing (#16104)', async () => {
    const enc = new TextEncoder();
    const emptyPreScan = {
      ids: new Uint32Array(0),
      starts: new Uint32Array(0),
      lengths: new Uint32Array(0),
      oversizedIdCount: 0,
      malformedRecordCount: 0,
    };
    const makeBlocked = (raw: Uint8Array, contentKey: string, blockSize = 4096) =>
      sourceBytesFromTransferable({
        kind: 'blocked',
        ...packLz4Blocks(raw, blockSize),
        blockSize,
        totalLength: raw.length,
        contentKey,
      });

    const parser = new IfcParser();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // 1. Non-STEP bytes with both damage counters zero must warn without materializing.
      const htmlSource = makeBlocked(enc.encode('<html>not an IFC file</html>'), 'blocked-non-step', 16);
      const htmlMat = vi.spyOn(htmlSource, 'materialize');
      const htmlStore = await parser.parseColumnar(htmlSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      expect(htmlStore.entityCount).toBe(0);
      expect(htmlMat).not.toHaveBeenCalled();
      expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/not an IFC\/STEP file/i)]);

      // 2. ZIP archive bytes warn about ZIP without materializing.
      warn.mockClear();
      const zipSource = makeBlocked(Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00), 'blocked-zip', 4);
      const zipMat = vi.spyOn(zipSource, 'materialize');
      await parser.parseColumnar(zipSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      expect(zipMat).not.toHaveBeenCalled();
      expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/ZIP archive/i)]);

      // 3. Valid empty DATA with comments (small and >64 KiB spanning chunk boundaries) stays quiet.
      warn.mockClear();
      const validSmall = makeBlocked(
        enc.encode('ISO-10303-21;\nHEADER;\nFILE_SCHEMA((\'IFC4\'));\nENDSEC;\nDATA;\n/* no entities */\nENDSEC;\nEND-ISO-10303-21;\n'),
        'blocked-valid-empty-small',
        32,
      );
      const validSmallMat = vi.spyOn(validSmall, 'materialize');
      await parser.parseColumnar(validSmall, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      expect(validSmallMat).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();

      // Split DATA, a multi-chunk comment, ENDSEC; and END-ISO-10303-21; across 64 KiB chunk boundaries.
      const MAX_SLICE_BYTES = 64 * 1024;
      const HEADER_DECODE_MAX = 256 * 1024;
      const OVER_115_MIB = Math.ceil(1.15 * 1024 * 1024);
      const watchBounded = (source: ReturnType<typeof makeBlocked>) => {
        const mat = vi.spyOn(source, 'materialize');
        const slice = vi.spyOn(source, 'slice');
        const assertBounded = (allowBuildHeaderSlice = false) => {
          expect(mat).not.toHaveBeenCalled();
          expect(slice).toHaveBeenCalled();
          const calls = slice.mock.calls;
          if (allowBuildHeaderSlice) {
            // `buildColumnarStore` intentionally reads a single up-to-256 KiB schema-header prefix
            // (matching Rust `MAX_HEADER_BYTES` in `source-header.ts`) after empty-source inspection;
            // explicitly verify both that final header slice and every prior `<= 64 KiB` inspection read.
            expect(calls.length).toBeGreaterThan(1);
            const buildHeaderSlice = calls[calls.length - 1];
            const expectedHeaderEnd = Math.min(source.byteLength, HEADER_DECODE_MAX);
            expect(buildHeaderSlice[0]).toBe(0);
            expect(buildHeaderSlice[1]).toBe(expectedHeaderEnd);
            expect(buildHeaderSlice[1] - buildHeaderSlice[0]).toBeLessThanOrEqual(HEADER_DECODE_MAX);
            for (const [start, end] of calls.slice(0, -1)) {
              expect(end - start).toBeLessThanOrEqual(MAX_SLICE_BYTES);
            }
          } else {
            for (const [start, end] of calls) {
              expect(end - start).toBeLessThanOrEqual(MAX_SLICE_BYTES);
            }
          }
          slice.mockClear();
        };
        return { mat, slice, assertBounded };
      };

      const assertSourceEnvelopeParity = async (
        text: string,
        key: string,
        expectedEnv: { data: boolean; footer: boolean; dataContent: boolean },
        blockSize = 4096,
      ) => {
        const bytes = enc.encode(text);
        expect(bytes.length, `${key}: must exceed 64 KiB to exercise bounded streaming`).toBeGreaterThan(MAX_SLICE_BYTES);
        expect(inspectStepEnvelope(bytes), `${key}: oracle`).toEqual(expectedEnv);
        const source = makeBlocked(bytes, key, blockSize);
        const watch = watchBounded(source);
        if (!expectedEnv.footer) {
          await expect(
            scanAndBuildColumnarStore(source, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan }, undefined, `${key}.ifc`),
            `${key}: scanAndBuildColumnarStore`,
          ).rejects.toMatchObject({ name: 'IfcInputError', code: 'TRUNCATED_STEP' } satisfies Partial<IfcInputError>);
          watch.assertBounded(false);
        } else if (!expectedEnv.data) {
          await expect(
            scanAndBuildColumnarStore(source, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan }, undefined, `${key}.ifc`),
            `${key}: scanAndBuildColumnarStore`,
          ).rejects.toMatchObject({
            name: 'IfcInputError',
            code: 'MISSING_DATA',
            message: expect.stringMatching(/has no DATA section/i),
          });
          watch.assertBounded(false);
        } else if (expectedEnv.dataContent) {
          await expect(
            scanAndBuildColumnarStore(source, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan }, undefined, `${key}.ifc`),
            `${key}: scanAndBuildColumnarStore`,
          ).rejects.toMatchObject({
            name: 'IfcInputError',
            code: 'MISSING_DATA',
            message: expect.stringMatching(/no record the parser can read/i),
          });
          watch.assertBounded(false);
        } else {
          const store = await scanAndBuildColumnarStore(
            source,
            { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan },
            undefined,
            `${key}.ifc`,
          );
          expect(store.entityCount).toBe(0);
          watch.assertBounded(true);
        }
        return { source, watch };
      };

      const header = "ISO-10303-21;\nHEADER;\nFILE_NAME('Bob''s.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\n";
      const padToSplitData = ' '.repeat(Math.max(0, 65534 - header.length));
      const bigComment = '/*' + 'x'.repeat(70000) + '*/';
      const beforeEndsec = `${header}${padToSplitData}DATA;\n${bigComment}`;
      const padToSplitFooter = ' '.repeat(Math.max(0, 196600 - beforeEndsec.length));
      const largeValidText = `${beforeEndsec}${padToSplitFooter}ENDSEC;\nEND-ISO-10303-21;/* trailing\ncomment */\n`;
      const { source: largeValidSource, watch: largeValidWatch } = await assertSourceEnvelopeParity(
        largeValidText,
        'blocked-valid-empty-large',
        { data: true, footer: true, dataContent: false },
      );
      await parser.parseColumnar(largeValidSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      largeValidWatch.assertBounded(true);
      expect(warn).not.toHaveBeenCalled();

      // 4. Large (>64 KiB) split envelope with unreadable DATA content warns and rejects under validationLabel.
      warn.mockClear();
      const largeGarbageText = `${beforeEndsec}\n#1=garbage;\n${padToSplitFooter}ENDSEC;\nEND-ISO-10303-21;\n`;
      const { source: largeGarbageSource, watch: largeGarbageWatch } = await assertSourceEnvelopeParity(
        largeGarbageText,
        'blocked-garbage-large',
        { data: true, footer: true, dataContent: true },
      );
      await parser.parseColumnar(largeGarbageSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      largeGarbageWatch.assertBounded(true);
      expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/no record the parser can read/i)]);

      // 5. Large (>64 KiB) truncated envelope warns and throws TRUNCATED_STEP without materializing.
      warn.mockClear();
      const largeTruncatedText = `${beforeEndsec}\nENDSEC;\n`;
      const { source: largeTruncatedSource, watch: largeTruncatedWatch } = await assertSourceEnvelopeParity(
        largeTruncatedText,
        'blocked-truncated-large',
        { data: true, footer: false, dataContent: false },
      );
      await parser.parseColumnar(largeTruncatedSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      largeTruncatedWatch.assertBounded(true);
      expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/truncated/i)]);

      // 6. Leading whitespace spanning >64 KiB before non-STEP bytes still warns as INVALID_STEP.
      warn.mockClear();
      const paddedGarbageSource = makeBlocked(enc.encode(' '.repeat(70000) + '{"not":"step"}'), 'blocked-padded-non-step');
      const paddedGarbageWatch = watchBounded(paddedGarbageSource);
      await parser.parseColumnar(paddedGarbageSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      paddedGarbageWatch.assertBounded(true);
      expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/not an IFC\/STEP file/i)]);

      // 7. Damaged header quote in a >64 KiB blocked source still diagnoses DATA without materializing or >64 KiB slices.
      warn.mockClear();
      const damagedHeader = "ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's.ifc','',(''),(''),'','','');\nENDSEC;\nDATA;\n";
      const damagedValidText = `${damagedHeader}${bigComment}\nENDSEC;\nEND-ISO-10303-21;\n`;
      const { source: damagedValidSource, watch: damagedValidWatch } = await assertSourceEnvelopeParity(
        damagedValidText,
        'blocked-damaged-header-valid',
        { data: true, footer: true, dataContent: false },
      );
      await parser.parseColumnar(damagedValidSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      damagedValidWatch.assertBounded(true);
      expect(warn.mock.calls.length).toBeGreaterThan(0);
      for (const call of warn.mock.calls) {
        expect(String(call)).toMatch(/file header is damaged/i);
      }

      // 8. Valid >1.15 MiB quoted HEADER string followed by valid empty DATA; ENDSEC; emits no false truncation warning.
      warn.mockClear();
      const longHeaderPayload = `${'a'.repeat(610_000)}''\nENDSEC;\nDATA;\n${'b'.repeat(610_000)}`;
      const longQuotedHeaderText = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('${longHeaderPayload}'),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n/* no entities */\nENDSEC;\nEND-ISO-10303-21;\n`;
      const longQuotedHeaderSource = makeBlocked(enc.encode(longQuotedHeaderText), 'blocked-valid-over-115mib-header', 16384);
      expect(longQuotedHeaderSource.byteLength).toBeGreaterThan(OVER_115_MIB);
      const longQuotedHeaderWatch = watchBounded(longQuotedHeaderSource);
      // Bounded streaming validates the >1.15 MiB clean header without `readHeader`'s 1 MiB cap,
      // so the quoted `\nENDSEC;\nDATA;\n` stays string text and never false-truncates.
      await parser.parseColumnar(longQuotedHeaderSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      longQuotedHeaderWatch.assertBounded(true);
      expect(warn).not.toHaveBeenCalled();
      const validatedLongStore = await scanAndBuildColumnarStore(
        longQuotedHeaderSource,
        { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan },
        undefined,
        'long-header.ifc',
      );
      expect(validatedLongStore.entityCount).toBe(0);
      longQuotedHeaderWatch.assertBounded(true);

      // 9. Truly truncated >1.15 MiB quoted HEADER (unclosed string, no DATA/footer) still warns and rejects with bounded reads.
      warn.mockClear();
      const truncatedLongHeaderText = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('${'a'.repeat(1_220_000)}`;
      expect(truncatedLongHeaderText.length).toBeGreaterThan(OVER_115_MIB);
      const { source: truncatedLongHeaderSource, watch: truncatedLongHeaderWatch } = await assertSourceEnvelopeParity(
        truncatedLongHeaderText,
        'blocked-truncated-over-115mib-header',
        { data: false, footer: false, dataContent: false },
        16384,
      );
      await parser.parseColumnar(truncatedLongHeaderSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      truncatedLongHeaderWatch.assertBounded(true);
      expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/truncated/i)]);

      // 10. Unclosed damaged header string ending at ENDSEC; /* it's */ DATA; across chunks stays quiet with bounded reads.
      warn.mockClear();
      const unclosedDamagedText = `ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's${'z'.repeat(70_000)}.ifc);\nENDSEC;\n/* it's 'data', */\nDATA;\n${bigComment}\nENDSEC;\nEND-ISO-10303-21;\n`;
      const { source: unclosedDamagedSource, watch: unclosedDamagedWatch } = await assertSourceEnvelopeParity(
        unclosedDamagedText,
        'blocked-unclosed-damaged-header',
        { data: true, footer: true, dataContent: false },
      );
      await parser.parseColumnar(unclosedDamagedSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      unclosedDamagedWatch.assertBounded(true);
      expect(warn.mock.calls.length).toBeGreaterThan(0);
      for (const call of warn.mock.calls) {
        expect(String(call)).toMatch(/file header is damaged/i);
      }

      // 11. Damaged header recovery: cleanly closed second parameter containing `;/* separator */ENDSEC;DATA;`
      // must NOT commit to recovery early (matches `step-header-quotes.ts:100-145`), whereas a truly unclosed
      // parameter recovers at `;/* separator */ENDSEC;DATA;` even when the comment straddles byte 65536.
      warn.mockClear();
      const closedSecondParamLead = `ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's`;
      const closedSecondParamMid = `.ifc',';`;
      const closedSecondParamMarker = `/* sep${' '.repeat(12)}arator */`;
      const closedSecondParamPad = 'z'.repeat(Math.max(0, MAX_SLICE_BYTES - 6 - closedSecondParamLead.length - closedSecondParamMid.length));
      const closedSecondParamHeader = `${closedSecondParamLead}${closedSecondParamPad}${closedSecondParamMid}${closedSecondParamMarker}ENDSEC;DATA;');\nENDSEC;\nDATA;\n`;
      const closedSepStart = closedSecondParamHeader.indexOf(closedSecondParamMarker);
      const closedSepEnd = closedSepStart + closedSecondParamMarker.length;
      expect(closedSepStart).toBeLessThan(MAX_SLICE_BYTES);
      expect(closedSepEnd).toBeGreaterThan(MAX_SLICE_BYTES);

      const closedSecondParamValidText = `${closedSecondParamHeader}/* no entities */\nENDSEC;\nEND-ISO-10303-21;\n`;
      const { source: closedSecondParamValidSource, watch: closedSecondParamValidWatch } = await assertSourceEnvelopeParity(
        closedSecondParamValidText,
        'blocked-damaged-closed-second-param-valid',
        { data: true, footer: true, dataContent: false },
      );
      await parser.parseColumnar(closedSecondParamValidSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      closedSecondParamValidWatch.assertBounded(true);
      expect(warn.mock.calls.length).toBeGreaterThan(0);
      for (const call of warn.mock.calls) {
        expect(String(call)).toMatch(/file header is damaged/i);
      }

      warn.mockClear();
      const closedSecondParamTruncatedText = `${closedSecondParamHeader}/* truncated before footer */\nENDSEC;\n`;
      const { source: closedSecondParamTruncatedSource, watch: closedSecondParamTruncatedWatch } = await assertSourceEnvelopeParity(
        closedSecondParamTruncatedText,
        'blocked-damaged-closed-second-param-truncated',
        { data: true, footer: false, dataContent: false },
      );
      warn.mockClear();
      await parser.parseColumnar(closedSecondParamTruncatedSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      closedSecondParamTruncatedWatch.assertBounded(true);
      expect(warn.mock.calls.map(String)).toEqual([
        expect.stringMatching(/file header is damaged/i),
        expect.stringMatching(/truncated/i),
      ]);

      // Truly unclosed damaged header string with `;/* separator */ENDSEC;DATA;` straddling byte 65536.
      warn.mockClear();
      const commentLead = `ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's`;
      const commentMid = `.ifc);`;
      const commentMarker = `/* sep${' '.repeat(12)}arator */`;
      const padToSplitComment = 'z'.repeat(Math.max(0, MAX_SLICE_BYTES - 6 - commentLead.length - commentMid.length));
      const commentBeforeEndsecText = `${commentLead}${padToSplitComment}${commentMid}${commentMarker}ENDSEC;DATA;\n${bigComment}\nENDSEC;\nEND-ISO-10303-21;\n`;
      const sepStart = commentBeforeEndsecText.indexOf(commentMarker);
      const sepEnd = sepStart + commentMarker.length;
      expect(sepStart).toBeLessThan(MAX_SLICE_BYTES);
      expect(sepEnd).toBeGreaterThan(MAX_SLICE_BYTES);
      const { source: commentBeforeEndsecSource, watch: commentBeforeEndsecWatch } = await assertSourceEnvelopeParity(
        commentBeforeEndsecText,
        'blocked-damaged-comment-before-endsec',
        { data: true, footer: true, dataContent: false },
      );
      await parser.parseColumnar(commentBeforeEndsecSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      commentBeforeEndsecWatch.assertBounded(true);
      expect(warn.mock.calls.length).toBeGreaterThan(0);
      for (const call of warn.mock.calls) {
        expect(String(call)).toMatch(/file header is damaged/i);
      }

      // Parity across >64 KiB blocked sources with critical markers straddling the 64 KiB boundary:
      // unclosed header strings (with and without stray quotes), `;/* ... */ENDSEC;DATA;`, comments with `;`,
      // unclosed `/*` inside a valid parameter, `\n`-only comments, parameterized `DATA(`, lowercase `endsec;data;`,
      // and damaged `ANCHOR;` after `HEADER;`.
      const padToBoundary = (prefix: string, suffix: string, beforeMarkerOffset = 6): string => {
        const padLen = Math.max(0, MAX_SLICE_BYTES - beforeMarkerOffset - prefix.length);
        return `${prefix}${'z'.repeat(padLen)}${suffix}`;
      };
      const parityCases: Array<[string, string, { data: boolean; footer: boolean; dataContent: boolean }]> = [
        [
          'unclosed-no-stray-semi-comment-before-endsec',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_NAME('Bob", ".ifc;/* separator */ENDSEC;DATA;\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: true, footer: true, dataContent: false },
        ],
        [
          'unclosed-comment-opener-inside-valid-param',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's", ".ifc',';/* unclosed comment','next');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: true, footer: true, dataContent: false },
        ],
        [
          'semi-nl-comment-before-endsec',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's", ".ifc);\n/* separator */ENDSEC;DATA;\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: true, footer: true, dataContent: false },
        ],
        [
          'nl-only-comment-before-endsec',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's", ".ifc)\n/* separator */ENDSEC;DATA;\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: false, footer: false, dataContent: false },
        ],
        [
          'semi-inside-comment-before-endsec',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's", ".ifc);/* sep;arator */ENDSEC;DATA;\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: false, footer: false, dataContent: false },
        ],
        [
          'semi-inside-comment-between-endsec-and-data-no-nl',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's", ".ifc);ENDSEC;/* ; */DATA;\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: false, footer: false, dataContent: false },
        ],
        [
          'semi-inside-comment-between-endsec-and-data-after-nl',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's", ".ifc);\nENDSEC;/* ; */DATA;\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: true, footer: true, dataContent: false },
        ],
        [
          'parameterized-data-after-damaged-header',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's", ".ifc);\nENDSEC;\nDATA('it',('IFC4'));\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: true, footer: true, dataContent: false },
        ],
        [
          'lowercase-endsec-data-after-damaged-header',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's", ".ifc);\nendsec;data;\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: false, footer: true, dataContent: false },
        ],
        [
          'damaged-anchor-after-valid-header',
          padToBoundary("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nANCHOR;\n<a>='x's", ";\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"),
          { data: true, footer: true, dataContent: false },
        ],
      ];
      for (const [label, text, expectedEnv] of parityCases) {
        await assertSourceEnvelopeParity(text, `blocked-parity-${label}`, expectedEnv);
      }

      // 12. Headerless >64 KiB damaged source containing `'unclosed;\nENDSEC;DATA;ENDSEC;END-ISO-10303-21;`
      // (and headerless without quote) must never silently pass validation; both match `inspectStepEnvelope` (MISSING_DATA).
      warn.mockClear();
      const headerlessDamagedText = `ISO-10303-21;\n'unclosed;${' '.repeat(70_000)}\nENDSEC;DATA;ENDSEC;END-ISO-10303-21;\n`;
      const { source: headerlessDamagedSource, watch: headerlessDamagedWatch } = await assertSourceEnvelopeParity(
        headerlessDamagedText,
        'blocked-headerless-damaged-large',
        { data: false, footer: true, dataContent: false },
      );
      warn.mockClear();
      await parser.parseColumnar(headerlessDamagedSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      headerlessDamagedWatch.assertBounded(true);
      expect(warn.mock.calls.map(String)).toEqual([
        expect.stringMatching(/file header is damaged/i),
        expect.stringMatching(/has no DATA section/i),
      ]);

      warn.mockClear();
      const headerlessPlainText = `ISO-10303-21;\n${' '.repeat(70_000)}\nENDSEC;DATA;ENDSEC;END-ISO-10303-21;\n`;
      const { source: headerlessPlainSource, watch: headerlessPlainWatch } = await assertSourceEnvelopeParity(
        headerlessPlainText,
        'blocked-headerless-plain-large',
        { data: false, footer: true, dataContent: false },
      );
      await parser.parseColumnar(headerlessPlainSource, { disableWorkerScan: true, preScannedEntityIndex: emptyPreScan });
      headerlessPlainWatch.assertBounded(true);
      expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/has no DATA section/i)]);
    } finally {
      warn.mockRestore();
    }
  });
});

it('distinguishes missing and explicitly empty GlobalId in diagnostics only (#16153)', async () => {
  const text = SAMPLE_IFC.replace('ENDSEC;\nEND-ISO', `#801=IFCWALL($,$,'Missing',$,$,$,$,$,$);
#802=IFCWALL(/* id */'',$,'Empty',$,$,$,$,$,$);
#803=IFCBUILDINGSTOREY($,$,'Storey',$,$,$,$,$,.ELEMENT.,3.);
#804=IFCMATERIAL('',$,$);
ENDSEC;\nEND-ISO`);
  const { raw, preScannedEntityIndex } = buildPreScannedIndex(text);
  const blocked = sourceBytesFromTransferable({
    kind: 'blocked', ...packLz4Blocks(raw, 128), blockSize: 128, totalLength: raw.length, contentKey: 'missing-id',
  });
  for (const input of [raw.buffer.slice(0), blocked]) {
    const diagnostics: string[] = [];
    const { entities } = await new IfcParser().parseColumnar(input, {
      disableWorkerScan: true, preScannedEntityIndex, onDiagnostic: (message) => diagnostics.push(message),
    });
    expect([801, 802, 803].map((key) => entities.getGlobalId(key))).toEqual(['', '', '']);
    const notes = diagnostics.filter((line) => line.includes('GlobalId') && line.includes('#'));
    expect(notes).toContainEqual(expect.stringMatching(/missing GlobalId.*#801/i));
    expect(notes).toContainEqual(expect.stringMatching(/empty GlobalId.*#802/i));
    expect(notes).toContainEqual(expect.stringMatching(/missing GlobalId.*#803/i));
    expect(notes.join(' ')).not.toContain('#804');
  }
});

it('counts every missing GlobalId but limits the diagnostic to ten examples (#16153)', async () => {
  const walls = Array.from({ length: 12 }, (_, i) => `#${900 + i}=IFCWALL($,$,'Wall',$,$,$,$,$,$);`);
  const input = new TextEncoder().encode(SAMPLE_IFC.replace('ENDSEC;\nEND-ISO', walls.join('\n') + '\nENDSEC;\nEND-ISO'));
  const notes: string[] = [];
  await new IfcParser().parseColumnar(input.buffer, {
    disableWorkerScan: true, onDiagnostic: message => notes.push(message),
  });
  const warning = notes.find(line => line.includes('missing GlobalId'));
  expect(warning).toMatch(/12 record.*…/);
  expect(warning?.match(/#\d+/g)).toHaveLength(10);
});

it('reports NominalValue references across source blocks per load in both read orders (#16153)', async () => {
  const bad = Array.from({ length: 12 }, (_, i) =>
    `#${700 + i}=IFCPROPERTYSINGLEVALUE('BlockedRef${i}',$,/* across blocks */#999,$);`);
  const text = SAMPLE_IFC.replace('ENDSEC;\nEND-ISO', [
    ...bad,
    `#720=IFCPROPERTYSET('0000000000000000000720',$,'Pset_Blocked',$,(${bad.map((_, i) => '#' + (700 + i)).join(',')}));`,
    `#721=IFCRELDEFINESBYPROPERTIES('0000000000000000000721',$,$,$,(#100),#720);`,
    'ENDSEC;\nEND-ISO',
  ].join('\n'));
  const blockSize = 32;
  const { raw, preScannedEntityIndex } = buildPreScannedIndex(text);
  const idx700 = preScannedEntityIndex.ids.indexOf(700);
  const start700 = preScannedEntityIndex.starts[idx700];
  const end700 = start700 + preScannedEntityIndex.lengths[idx700] - 1;
  expect(Math.floor(start700 / blockSize)).toBeLessThan(Math.floor(end700 / blockSize));
  const blocked = sourceBytesFromTransferable({
    kind: 'blocked', ...packLz4Blocks(raw, blockSize), blockSize, totalLength: raw.length, contentKey: 'blocked-nominal',
  });
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    for (const readSecondFirst of [false, true]) {
      const notesA: string[] = [];
      const notesB: string[] = [];
      const storeA = await new IfcParser().parseColumnar(blocked, {
        disableWorkerScan: true, preScannedEntityIndex, onDiagnostic: (message) => notesA.push(message),
      });
      const storeB = await new IfcParser().parseColumnar(blocked, {
        disableWorkerScan: true, preScannedEntityIndex, onDiagnostic: (message) => notesB.push(message),
      });
      const [first, second] = readSecondFirst
        ? [[storeB, notesB], [storeA, notesA]] as const
        : [[storeA, notesA], [storeB, notesB]] as const;

      const firstPset = first[0].getProperties(100).find((p) => p.name === 'Pset_Blocked');
      expect(firstPset?.properties.map((p) => p.value)).toEqual(bad.map(() => null));
      expect(first[1].filter((line) => line.includes('NominalValue'))).toHaveLength(11);
      expect(second[1].filter((line) => line.includes('NominalValue'))).toHaveLength(0);

      const secondPset = second[0].getProperties(100).find((p) => p.name === 'Pset_Blocked');
      expect(secondPset?.properties.map((p) => p.value)).toEqual(bad.map(() => null));
      const secondLines = second[1].filter((line) => line.includes('NominalValue'));
      expect(secondLines).toHaveLength(11);
      expect(secondLines[0]).toMatch(/#700.*BlockedRef0.*#999/);
      expect(secondLines.at(-1)).toMatch(/further.*suppressed/i);

      first[0].getProperties(100);
      expect(first[1].filter((line) => line.includes('NominalValue'))).toHaveLength(11);
    }
  } finally {
    warnings.mockRestore();
  }
});

it('shares one NominalValue report between early and final stores in both read orders (#16153)', async () => {
  const firstBatch = Array.from({ length: 6 }, (_, i) =>
    `#${751 + i}=IFCPROPERTYSINGLEVALUE('EarlyA${i}',$,#999,$);`);
  const secondBatch = Array.from({ length: 6 }, (_, i) =>
    `#${761 + i}=IFCPROPERTYSINGLEVALUE('EarlyB${i}',$,#999,$);`);
  const text = SAMPLE_IFC.replace('ENDSEC;\nEND-ISO', [
    ...firstBatch,
    ...secondBatch,
    `#770=IFCPROPERTYSET('0000000000000000000770',$,'Pset_EarlyA',$,(${firstBatch.map((_, i) => '#' + (751 + i)).join(',')}));`,
    `#771=IFCPROPERTYSET('0000000000000000000771',$,'Pset_EarlyB',$,(${secondBatch.map((_, i) => '#' + (761 + i)).join(',')}));`,
    `#750=IFCWALLTYPE('0000000000000000000750',$,'WallTypeA',$,$,(#770),$,$,$,.STANDARD.);`,
    `#760=IFCWALLTYPE('0000000000000000000760',$,'WallTypeB',$,$,(#771),$,$,$,.STANDARD.);`,
    'ENDSEC;\nEND-ISO',
  ].join('\n'));
  const { raw, preScannedEntityIndex } = buildPreScannedIndex(text);
  const blocked = sourceBytesFromTransferable({
    kind: 'blocked', ...packLz4Blocks(raw, 64), blockSize: 64, totalLength: raw.length, contentKey: 'early-final-nominal',
  });
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    for (const readFinalFirst of [false, true]) {
      const notes: string[] = [];
      let early: Awaited<ReturnType<IfcParser['parseColumnar']>> | undefined;
      const final = await new IfcParser().parseColumnar(blocked, {
        disableWorkerScan: true,
        preScannedEntityIndex,
        onDiagnostic: (message) => notes.push(message),
        onSpatialReady: (partial) => { early = partial; },
      });
      expect(early).toBeDefined();
      expect(early).not.toBe(final);
      const firstStore = readFinalFirst ? final : early!;
      const secondStore = readFinalFirst ? early! : final;

      expect(extractPropertiesOnDemand(firstStore, 750)[0].properties.map((p) => p.value)).toEqual(firstBatch.map(() => null));
      expect(notes.filter((line) => line.includes('NominalValue'))).toHaveLength(6);

      expect(extractPropertiesOnDemand(secondStore, 750)[0].properties.map((p) => p.value)).toEqual(firstBatch.map(() => null));
      expect(notes.filter((line) => line.includes('NominalValue'))).toHaveLength(6);

      expect(extractPropertiesOnDemand(secondStore, 760)[0].properties.map((p) => p.value)).toEqual(secondBatch.map(() => null));
      const lines = notes.filter((line) => line.includes('NominalValue'));
      expect(lines).toHaveLength(11);
      expect(lines.at(-1)).toMatch(/further.*suppressed/i);

      expect(extractPropertiesOnDemand(firstStore, 760)[0].properties.map((p) => p.value)).toEqual(secondBatch.map(() => null));
      expect(notes.filter((line) => line.includes('NominalValue'))).toHaveLength(11);
    }
  } finally {
    warnings.mockRestore();
  }
});
