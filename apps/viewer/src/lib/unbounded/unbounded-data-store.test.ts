/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit & integration coverage for PR 3b (#13165, #13194):
 * - Pure-JS byte-aligned UTF-8 lexical STEP block decoding, property/quantity extraction
 *   with explicit unit resolution, schema-exact `Tag`, and lexical head/tail unit detection
 * - `OpfsStorageController` & serialized worker dispatch cold->warm persistence, atomic
 *   batch validation, phase-guarded finalization, ring flush/rotation durability, short-write
 *   and non-`NotFoundError` rejection, and closed-session error propagation
 * - `UnboundedDataStore` O(1) async lookup at >50 GiB virtual byte offsets, GUID hash collision
 *   filtering, occurrence + type-inherited property/quantity merging, spatial-only `getEntitiesByType`,
 *   distinct child ID cap, string-weighted byte budget + active oversized fallback, and 64-entity LRU.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { IfcTypeEnum, PropertyValueType, QuantityType } from '@ifc-lite/data';
import { extractLengthUnitScale } from '@ifc-lite/parser';
import { collectAnnotationEntityIds } from '../../components/viewer/hierarchy/hierarchyGeometry.js';
import { GEOMETRY_OUTPUT_REVISION } from '../../hooks/geometryCacheKey.js';
import { getIfcLengthUnitScale } from '../geo/effective-georef.js';
import { EntityBlockIndex } from './entity-block-index.js';
import { fnv1a64Ascii } from './sorted-guid-table.js';
import type { SyncAccessHandleLike } from './sorted-run-table.js';
import {
  UnboundedSpatialTreeBuilder,
  deserializeSpatialTree,
  serializeSpatialTree,
} from './unbounded-spatial-tree.js';
import {
  findStepRecordInBlock,
  findStepRecordsInBlock,
  splitStepArgs,
  toIfcPascalType,
  unescapeStepString,
} from './step-record-decode.js';
import { detectUnitsFromHeadTail } from './step-unit-decode.js';
import {
  decodeEntitySummary,
  decodePropertyRecord,
  decodeQuantityRecord,
  parseStepTypedValue,
} from './unbounded-hydration-extract.js';
import { UNBOUNDED_MANIFEST_VERSION, wrapBrowserDir } from './opfs-storage-host.js';
import {
  OpfsStorageController,
  type OpfsDirLike,
  type OpfsStorageHost,
  type UnboundedManifest,
} from './opfs-storage-session.js';
import type { ScanReply } from './unbounded-scan-protocol.js';
import { driveFullBackgroundScan } from './unbounded-scan-driver.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import { OpfsRequestError } from './opfs-storage-error.js';
import { createSerializedOpfsDispatcher, type OpfsWorkerRequest } from './opfs-worker-dispatch.js';
import {
  UnboundedDataStore,
  isUnboundedDataStore,
  type UnboundedFileReader,
  type UnboundedOpfsLookup,
} from './unbounded-data-store.js';

const enc = new TextEncoder();

function notFoundErr(msg: string): Error {
  return Object.assign(new Error(msg), { name: 'NotFoundError' });
}

class MemorySyncHandle implements SyncAccessHandleLike {
  buf = new Uint8Array(0);
  closed = false;
  flushCount = 0;

  getSize(): number {
    return this.buf.byteLength;
  }

  truncate(size: number): void {
    if (size === this.buf.byteLength) return;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, Math.min(size, this.buf.byteLength)));
    this.buf = next;
  }

  read(target: ArrayBufferView | ArrayBuffer, opts?: { at?: number }): number {
    const at = opts?.at ?? 0;
    const dst = target instanceof ArrayBuffer
      ? new Uint8Array(target)
      : new Uint8Array(target.buffer, target.byteOffset, target.byteLength);
    const avail = Math.max(0, Math.min(dst.byteLength, this.buf.byteLength - at));
    dst.set(this.buf.subarray(at, at + avail), 0);
    return avail;
  }

  write(source: ArrayBufferView | ArrayBuffer, opts?: { at?: number }): number {
    const at = opts?.at ?? 0;
    const src = source instanceof ArrayBuffer
      ? new Uint8Array(source)
      : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    const end = at + src.byteLength;
    if (end > this.buf.byteLength) {
      const next = new Uint8Array(end);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf.set(src, at);
    return src.byteLength;
  }

  flush(): void {
    this.flushCount++;
  }

  close(): void {
    this.closed = true;
  }
}

class MemoryOpfsHost implements OpfsStorageHost {
  readonly dirs = new Map<string, Map<string, Uint8Array>>();
  readonly openHandles: MemorySyncHandle[] = [];
  readonly opLog: string[] = [];
  failOpenOnName: string | null = null;
  failWriteSmallOnName: string | null = null;
  failRemoveOnName: Error | null = null;
  failGetKeyDirError: Error | null = null;
  gateGetKeyDir: Promise<void> | null = null;
  beforeManifestOpen?: () => Promise<void>;
  syncSupported = true;

  async makeRoom(): Promise<void> {}
  async makeRoomAfterScan(): Promise<void> {}
  async trim(): Promise<void> {}
  async markUsed(): Promise<void> {}
  folderFor(key: string): string { return key; }

  async getKeyDir(key: string, create: boolean): Promise<OpfsDirLike> {
    if (this.gateGetKeyDir) await this.gateGetKeyDir;
    if (this.failGetKeyDirError) throw this.failGetKeyDirError;
    let files = this.dirs.get(key);
    if (!files) {
      if (!create) throw notFoundErr(`dir missing: ${key}`);
      files = new Map();
      this.dirs.set(key, files);
    }
    const dirFiles = files;
    return {
      openSync: async (name: string): Promise<SyncAccessHandleLike> => {
        if (this.failOpenOnName === name) throw new Error(`injected open failure: ${name}`);
        if (name === 'manifest.json') await this.beforeManifestOpen?.();
        const h = new MemorySyncHandle();
        const existing = dirFiles.get(name);
        if (existing) h.buf = existing.slice();
        const origFlush = h.flush.bind(h);
        const origClose = h.close.bind(h);
        h.flush = () => {
          origFlush();
          this.opLog.push(`flush:${name}`);
          dirFiles.set(name, h.buf.slice());
        };
        h.close = () => {
          this.opLog.push(`close:${name}`);
          origClose();
        };
        this.openHandles.push(h);
        return h;
      },
      readSmallFile: async (name: string): Promise<ArrayBuffer | null> => {
        const b = dirFiles.get(name);
        return b ? b.slice().buffer : null;
      },
      readFile: async name => {
        const b = dirFiles.get(name);
        return b ? new File([b.slice()], name) : null;
      },
      writeSmallFile: async (name: string, data: ArrayBuffer | Uint8Array): Promise<void> => {
        if (this.failWriteSmallOnName === name) throw new Error(`injected write failure: ${name}`);
        if (name === 'manifest.json') await this.beforeManifestOpen?.();
        this.opLog.push(`writeSmall:${name}`);
        const bytes = data instanceof Uint8Array ? data.slice() : new Uint8Array(data).slice();
        dirFiles.set(name, bytes);
      },
      removeEntry: async (name: string): Promise<void> => {
        if (this.failRemoveOnName) throw this.failRemoveOnName;
        dirFiles.delete(name);
      },
    };
  }

  async probeSyncAccessHandle(): Promise<{ supported: boolean; reason?: string }> {
    return this.syncSupported ? { supported: true } : { supported: false, reason: 'disabled in test' };
  }
}

/** Virtual sparse FileReader backed by exact 64-bit byte-offset segments (>50 GiB). */
class SparseVirtualFile implements UnboundedFileReader {
  readonly size: number;
  readonly segments: Array<{ start: number; bytes: Uint8Array }> = [];
  sliceCalls = 0;

  constructor(size: number) {
    this.size = size;
  }

  put(start: number, text: string): number {
    const bytes = enc.encode(text);
    this.segments.push({ start, bytes });
    return bytes.byteLength;
  }

  slice(start = 0, end = this.size): { arrayBuffer(): Promise<ArrayBuffer> } {
    this.sliceCalls++;
    const len = Math.max(0, Math.min(this.size, end) - start);
    const out = new Uint8Array(len);
    for (const seg of this.segments) {
      const segEnd = seg.start + seg.bytes.byteLength;
      const ovStart = Math.max(start, seg.start);
      const ovEnd = Math.min(start + len, segEnd);
      if (ovStart < ovEnd) {
        out.set(seg.bytes.subarray(ovStart - seg.start, ovEnd - seg.start), ovStart - start);
      }
    }
    return { arrayBuffer: async () => out.buffer };
  }
}

function makeManifestBase(
  fileSize: number,
  lastModified: number,
): Omit<UnboundedManifest, 'version' | 'geometryRevision' | 'tableFences' | 'tileRing'> {
  return {
    fingerprint: 'fp-test',
    fileName: 'campus-50gb.ifc',
    fileSize,
    lastModified,
    stripeHashes: ['deadbeef'],
    schema: 'IFC4',
    lengthScale: 1,
    planeAngleToRadians: Math.PI / 180,
    rtcZup: [0, 0, 0],
    needsShift: false,
    totalEntities: 100,
    oversizedIdCount: 0,
    truncatedRecordCount: 0,
    totalProducts: 10,
    boundsMinYup: [0, 0, 0],
    boundsMaxYup: [10, 10, 10],
    preambleBase64: '',
    knownRepMapIds: [7],
    tileCount: 2,
  };
}

describe('step-record-decode & unbounded-hydration-extract (#13165, #13194)', () => {
  it('respects STEP strings, doubled quotes, block comments, UTF-8 byte offsets, and \\X2\\ escapes', () => {
    const line0 = `#10=IFCWALL('0000000000000000000010',$,'Fake #42=IFCWALL(''x''); Müller',$,$,#1,#2,$);`;
    const line1 = `/* #42=IFCSLAB('comment-decoy',$,'Decoy'); */`;
    const line2 = `#42=IFCWALLSTANDARDCASE('0123456789ABCDEFGH1234',$,'O''Brien \\X2\\00DC\\X0\\ber',/* mid */'Desc','WallType',#3,#4,'T-42');`;
    const block = enc.encode([line0, line1, line2].join('\n'));
    // Regression (#13194): compute expected UTF-8 byte offset independently of decoder output.
    const expectedLocalOffset = enc.encode(`${line0}\n${line1}\n`).byteLength;

    const rec10 = findStepRecordInBlock(block, 10);
    assert.ok(rec10);
    assert.equal(decodeEntitySummary({ ...rec10, byteOffset: 0 }).name, "Fake #42=IFCWALL('x'); Müller");

    const rec = findStepRecordInBlock(block, 42);
    assert.ok(rec, 'must locate real #42 past string and comment decoys');
    assert.equal(rec.upperType, 'IFCWALLSTANDARDCASE');
    assert.equal(rec.localOffset, expectedLocalOffset, 'localOffset must be exact UTF-8 byte offset');
    const summary = decodeEntitySummary({ ...rec, byteOffset: 50_000_000_000 + expectedLocalOffset });
    assert.equal(summary.type, 'IfcWallStandardCase');
    assert.equal(summary.globalId, '0123456789ABCDEFGH1234');
    assert.equal(summary.name, "O'Brien \u00dcber");
    assert.equal(summary.description, 'Desc');
    assert.equal(summary.objectType, 'WallType');
    assert.equal(summary.tag, 'T-42');
    assert.equal(summary.byteOffset, 50_000_000_000 + expectedLocalOffset);

    const multi = findStepRecordsInBlock(block, new Set([10, 42, 999]));
    assert.deepEqual([...multi.keys()].sort((a, b) => a - b), [10, 42]);
  });

  it('decodes typed properties, explicit units, rejects complex fallback, and gates Tag by schema', () => {
    assert.equal(toIfcPascalType('IFCBUILDINGELEMENTPROXY'), 'IfcBuildingElementProxy');
    assert.equal(unescapeStepString("'A''B \\X2\\00E4\\X0\\'"), "A'B \u00e4");

    const unitRecs = new Map([
      [99, { expressId: 99, upperType: 'IFCSIUNIT', body: '(*,.LENGTHUNIT.,.MILLI.,.METRE.)', localOffset: 0 }],
      [98, { expressId: 98, upperType: 'IFCMEASUREWITHUNIT', body: '(IFCLENGTHMEASURE(25.4),#99)', localOffset: 0 }],
      [97, { expressId: 97, upperType: 'IFCCONVERSIONBASEDUNIT', body: "(#1,.LENGTHUNIT.,'INCH',#98)", localOffset: 0 }],
      [96, { expressId: 96, upperType: 'IFCSIUNIT', body: '(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.)', localOffset: 0 }],
      [95, { expressId: 95, upperType: 'IFCMEASUREWITHUNIT', body: '(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.5555555555555556),#96)', localOffset: 0 }],
      [94, { expressId: 94, upperType: 'IFCCONVERSIONBASEDUNITWITHOFFSET', body: "(#1,.THERMODYNAMICTEMPERATUREUNIT.,'DEGREE FAHRENHEIT',#95,-459.67)", localOffset: 0 }],
      [93, { expressId: 93, upperType: 'IFCCONVERSIONBASEDUNITWITHOFFSET', body: "(#1,.THERMODYNAMICTEMPERATUREUNIT.,'BAD FAHRENHEIT',#95,$)", localOffset: 0 }],
      [92, { expressId: 92, upperType: 'IFCSIUNIT', body: '(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.)', localOffset: 0 }],
      [91, { expressId: 91, upperType: 'IFCMEASUREWITHUNIT', body: '(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.5555555555555556),#92)', localOffset: 0 }],
      [90, { expressId: 90, upperType: 'IFCCONVERSIONBASEDUNITWITHOFFSET', body: "(#1,.THERMODYNAMICTEMPERATUREUNIT.,'DEGREE FAHRENHEIT',#91,32.)", localOffset: 0 }],
    ]);

    const single = decodePropertyRecord({
      expressId: 1,
      upperType: 'IFCPROPERTYSINGLEVALUE',
      body: "('FireRating',$,IFCLABEL('REI 90'),$)",
      localOffset: 0,
    }, unitRecs);
    assert.deepEqual(single, { name: 'FireRating', type: PropertyValueType.Label, value: 'REI 90', dataType: 'IFCLABEL' });

    // Regression (#13194): explicit property units resolve symbol + scale, or preserve '#id' when unresolved.
    const singleMm = decodePropertyRecord({
      expressId: 11,
      upperType: 'IFCPROPERTYSINGLEVALUE',
      body: "('Width',$,IFCLENGTHMEASURE(500.),#99)",
      localOffset: 0,
    }, unitRecs);
    assert.equal(singleMm?.unit, 'mm');
    assert.equal(singleMm?.unitSiScale, 1e-3);

    const singleInch = decodePropertyRecord({
      expressId: 12,
      upperType: 'IFCPROPERTYSINGLEVALUE',
      body: "('Clearance',$,IFCLENGTHMEASURE(12.),#97)",
      localOffset: 0,
    }, unitRecs);
    assert.equal(singleInch?.unit, 'in');
    assert.ok(Math.abs((singleInch?.unitSiScale ?? 0) - 0.0254) < 1e-12);

    const singleUnresolved = decodePropertyRecord({
      expressId: 13,
      upperType: 'IFCPROPERTYSINGLEVALUE',
      body: "('Width',$,IFCLENGTHMEASURE(500.),#999)",
      localOffset: 0,
    }, unitRecs);
    assert.equal(singleUnresolved?.unit, '#999');
    assert.equal(singleUnresolved?.unitSiScale, undefined);

    // Regression (#13194): IfcConversionBasedUnitWithOffset converts ConversionOffset to additive SI offset (-offset * siScale)
    // and leaves records with unreadable offsets unresolved.
    const singleFahr = decodePropertyRecord({
      expressId: 17,
      upperType: 'IFCPROPERTYSINGLEVALUE',
      body: "('SupplyTemp',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(68.),#94)",
      localOffset: 0,
    }, unitRecs);
    assert.equal(singleFahr?.unit, '°F');
    assert.ok(Math.abs((68 * (singleFahr?.unitSiScale ?? 0) + (singleFahr?.unitSiOffset ?? 0)) - 293.15) < 1e-6);

    const singleBadOffset = decodePropertyRecord({
      expressId: 18,
      upperType: 'IFCPROPERTYSINGLEVALUE',
      body: "('BadTemp',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(68.),#93)",
      localOffset: 0,
    }, unitRecs);
    assert.equal(singleBadOffset?.unit, '#93');
    assert.equal(singleBadOffset?.unitSiScale, undefined);
    assert.equal(singleBadOffset?.unitSiOffset, undefined);

    // °F over °C would need two offsets: unknown, not 68 °F = 20 K.
    const overCelsius = decodePropertyRecord({
      expressId: 19,
      upperType: 'IFCPROPERTYSINGLEVALUE',
      body: "('OverCelsius',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(68.),#90)",
      localOffset: 0,
    }, unitRecs);
    assert.equal(overCelsius?.unit, '#90');
    assert.equal(overCelsius?.unitSiScale, undefined);

    // Regression (#13194): IfcComplexProperty must not misread UsageName as a scalar value.
    const complex = decodePropertyRecord({
      expressId: 14,
      upperType: 'IFCCOMPLEXPROPERTY',
      body: "('Assembly',$,'WallLayer',(#42))",
      localOffset: 0,
    }, unitRecs);
    assert.equal(complex, null);

    const enumerated = decodePropertyRecord({
      expressId: 2,
      upperType: 'IFCPROPERTYENUMERATEDVALUE',
      body: "('Phase',$,(IFCLABEL('A, B'),IFCLABEL('C')),#10)",
      localOffset: 0,
    });
    assert.equal(enumerated?.type, PropertyValueType.Enum);
    assert.deepEqual(enumerated?.values, ['A, B', 'C']);

    const listVal = decodePropertyRecord({
      expressId: 3,
      upperType: 'IFCPROPERTYLISTVALUE',
      body: "('Tags',$,(IFCTEXT('One, 1'),IFCTEXT('Two')),$)",
      localOffset: 0,
    });
    assert.equal(listVal?.type, PropertyValueType.List);
    assert.deepEqual(listVal?.values, ['One, 1', 'Two']);

    const bounded = decodePropertyRecord({
      expressId: 4,
      upperType: 'IFCPROPERTYBOUNDEDVALUE',
      body: "('Temp',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(30.5),IFCTHERMODYNAMICTEMPERATUREMEASURE(10.0),$)",
      localOffset: 0,
    });
    assert.equal(bounded?.value, '10..30.5');

    assert.equal(parseStepTypedValue('IFCLOGICAL(.U.)').valueType, PropertyValueType.Logical);
    assert.equal(parseStepTypedValue('IFCBOOLEAN(.T.)').value, true);
    assert.equal(parseStepTypedValue('IFCINTEGER(7)').valueType, PropertyValueType.Integer);

    const qtyOk = decodeQuantityRecord({
      expressId: 5,
      upperType: 'IFCQUANTITYAREA',
      body: "('NetSideArea',$,$,12.5,$)",
      localOffset: 0,
    }, unitRecs);
    assert.deepEqual(qtyOk, { name: 'NetSideArea', value: 12.5, type: QuantityType.Area });

    // Regression (#13194): explicit quantity units preserve symbol + scale, or set explicitUnitUnresolved.
    const qtyMm = decodeQuantityRecord({
      expressId: 15,
      upperType: 'IFCQUANTITYLENGTH',
      body: "('Length',$,#99,500.,$)",
      localOffset: 0,
    }, unitRecs);
    assert.deepEqual(qtyMm, {
      name: 'Length',
      value: 500,
      type: QuantityType.Length,
      unit: 'mm',
      explicitUnit: 'mm',
      explicitUnitSiScale: 1e-3,
    });

    const qtyUnresolved = decodeQuantityRecord({
      expressId: 16,
      upperType: 'IFCQUANTITYLENGTH',
      body: "('Length',$,#999,500.,$)",
      localOffset: 0,
    }, unitRecs);
    assert.deepEqual(qtyUnresolved, {
      name: 'Length',
      value: 500,
      type: QuantityType.Length,
      explicitUnitUnresolved: true,
    });

    const qtyEmpty = decodeQuantityRecord({
      expressId: 6,
      upperType: 'IFCQUANTITYLENGTH',
      body: "('Length',$,$,,$)",
      localOffset: 0,
    });
    assert.equal(qtyEmpty, null, 'empty quantity arg must not coerce to 0');

    // Regression (#13194): IfcBuildingStorey arg[7] is LongName, not Tag.
    const storey = decodeEntitySummary({
      expressId: 7,
      upperType: 'IFCBUILDINGSTOREY',
      body: "('0Storey000000000000007',$,'L1',$,$,#40,$,'LongName',.ELEMENT.,3.5)",
      localOffset: 0,
      byteOffset: 0,
    });
    assert.equal(storey.objectType, null, 'non-string args must not leak into objectType');
    assert.equal(storey.tag, null, 'IfcBuildingStorey arg[7] is LongName, not Tag');
    assert.deepEqual(splitStepArgs("('a,b',/* c */(1,2),'d')"), ["'a,b'", '(1,2)', "'d'"]);
  });

  it('detects SI (including DECA/HECTO) and imperial units lexically while ignoring quoted text', () => {
    const headMm = enc.encode(
      "HEADER; FILE_SCHEMA(('IFC2X3')); ENDSEC; DATA; #5=IFCWALL('g',$,'IFCUNITASSIGNMENT((#99))',$,$,#1,#2,$); #1=IFCUNITASSIGNMENT((#2,#3)); #2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.); #3=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);",
    );
    const resMm = detectUnitsFromHeadTail(headMm, new Uint8Array(0));
    assert.equal(resMm.schema, 'IFC2X3');
    assert.equal(resMm.lengthScale, 0.001, 'must ignore IFCUNITASSIGNMENT inside quoted string');
    assert.equal(resMm.planeAngleToRadians, 1.0);

    // Regression (#13194): full IfcSIPrefix support (DECA -> 10, HECTO -> 100).
    const headDeca = enc.encode(
      "HEADER; FILE_SCHEMA(('IFC4')); ENDSEC; DATA; #1=IFCUNITASSIGNMENT((#2)); #2=IFCSIUNIT(*,.LENGTHUNIT.,.DECA.,.METRE.);",
    );
    assert.equal(detectUnitsFromHeadTail(headDeca, new Uint8Array(0)).lengthScale, 10);

    const headOnly = enc.encode("HEADER; FILE_SCHEMA(('IFC4')); ENDSEC; DATA; #10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);");
    const tailFoot = enc.encode(
      "#99=IFCUNITASSIGNMENT((#98)); #98=IFCCONVERSIONBASEDUNIT(#97,.LENGTHUNIT.,'FOOT',#96);",
    );
    const resFoot = detectUnitsFromHeadTail(headOnly, tailFoot);
    assert.equal(resFoot.schema, 'IFC4');
    assert.equal(resFoot.lengthScale, 0.3048);

    // Regression (#13194): tail slice starting inside a quoted STEP string must not invert quote parity and skip units.
    const headBase = enc.encode("HEADER; FILE_SCHEMA(('IFC4')); ENDSEC; DATA;");
    const tailMidStringFoot = enc.encode(
      "end');\n#99=IFCUNITASSIGNMENT((#98));\n#98=IFCCONVERSIONBASEDUNIT(#97,.LENGTHUNIT.,'FOOT',#96);\nENDSEC;\nEND-ISO-10303-21;",
    );
    assert.equal(detectUnitsFromHeadTail(headBase, tailMidStringFoot).lengthScale, 0.3048);
    const tailMidStringMm = enc.encode(
      "end');\n#1=IFCUNITASSIGNMENT((#2));\n#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\nENDSEC;\nEND-ISO-10303-21;",
    );
    assert.equal(detectUnitsFromHeadTail(headBase, tailMidStringMm).lengthScale, 0.001);

    // Regression (#13194): prefer IfcProject.UnitsInContext assignment over unreferenced IFCUNITASSIGNMENTs.
    const headProjectUnits = enc.encode([
      "HEADER; FILE_SCHEMA(('IFC4')); ENDSEC; DATA;",
      '#1=IFCUNITASSIGNMENT((#2));',
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#10=IFCPROJECT('0ProjUnits000000000001',$,'P',$,$,$,$,(#11),#20);",
      '#20=IFCUNITASSIGNMENT((#21));',
      '#21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    ].join('\n'));
    assert.equal(detectUnitsFromHeadTail(headProjectUnits, new Uint8Array(0)).lengthScale, 0.001);

    const headMissingProjectAssign = enc.encode([
      "HEADER; FILE_SCHEMA(('IFC4')); ENDSEC; DATA;",
      '#1=IFCUNITASSIGNMENT((#2));',
      '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      "#10=IFCPROJECT('0ProjUnits000000000002',$,'P',$,$,$,$,(#11),#999);",
    ].join('\n'));
    assert.equal(
      detectUnitsFromHeadTail(headMissingProjectAssign, new Uint8Array(0)).lengthScale,
      1.0,
      'missing IfcProject.UnitsInContext must not adopt an unrelated IFCUNITASSIGNMENT',
    );
  });
});

// Exercise the production command queue and controller with browser-style structured clones.
function storageTransport(host: MemoryOpfsHost) {
  const dispatch = createSerializedOpfsDispatcher(new OpfsStorageController(host), (reply, transfer) => {
    const data = structuredClone(reply, { transfer });
    worker.onmessage?.(new MessageEvent('message', { data }));
  });
  const worker: NonNullable<ConstructorParameters<typeof OpfsStorageClient>[1]> = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage(message: OpfsWorkerRequest, transfer: Transferable[]) {
      void dispatch(structuredClone(message, { transfer }));
    },
    terminate() { host.opLog.push('terminate'); },
  };
  return worker;
}

const replayWasm = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);

it('remembers duplicate IDs across bitmap evictions and masks exact 64-bit replay intervals (#14979)', async () => {
  const { SeenRecordIds } = await import('./duplicate-records.js');
  const { ShadowedRecordMask } = await import('./shadowed-record-file.js');
  const handle = new MemorySyncHandle();
  const ids = new SeenRecordIds(handle, 1);
  assert.equal(ids.add(1), true);
  assert.equal(ids.add(1 + 2 ** 16), true);
  assert.equal(ids.add(1), false);
  assert.equal(ids.add(1 + 2 ** 16), false);
  handle.close();

  const base = 2 ** 32;
  const table = new DataView(new ArrayBuffer(5000 * 16));
  for (let i = 0; i < 5000; i++) {
    const offset = base + (5000 - i) * 10;
    table.setFloat64(i * 16, offset, true);
    table.setFloat64(i * 16 + 8, offset + 4, true);
  }
  const mask = new ShadowedRecordMask(new Blob([table.buffer]), base + 51000);
  const bytes = enc.encode('abcdefghijklmn');
  await mask.apply(bytes, base + 9038);
  assert.equal(new TextDecoder().decode(bytes), 'ab    ghijkl  ');
});

it('rejects an older duplicate whose record span saturated at 4 GiB (#14979)', async () => {
  const { shadowedRecords } = await import('./duplicate-records.js');
  const index = new EntityBlockIndex();
  index.appendBatch(Uint32Array.of(1, 1), Uint32Array.of(1, 1), Uint32Array.of(0, 10),
    Uint32Array.of(0, 1), Uint32Array.of(0xffffffff, 24));
  const seen = new Set<number>();
  const masks = shadowedRecords(index.finalize(), async () => assert.fail('singleton spans need no record read'), id => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  await assert.rejects(masks.next(), /saturated byte span/);
});

it('checks exact record spans inside and across joined blocks (#14979)', async () => {
  const { shadowedRecords } = await import('./duplicate-records.js');
  const record = (id: number, value: number) => `#${id}=IFCCARTESIANPOINT((${value}.,0.,0.));`;
  const old = record(2, 1), current = record(2, 9);
  for (const groups of [
    [[old, record(1, 0), current]],
    [[old, current]],
    [[old, record(1, 0)], [record(3, 0), current]],
  ]) {
    const index = new EntityBlockIndex();
    const file = enc.encode(groups.flat().join(''));
    let start = 0;
    for (const group of groups) {
      const ids = group.map(text => Number(text.slice(1, text.indexOf('='))));
      const length = group.join('').length;
      index.appendBatch(Uint32Array.of(Math.min(...ids)), Uint32Array.of(Math.max(...ids)),
        Uint32Array.of(start), Uint32Array.of(0), Uint32Array.of(length));
      start += length;
    }
    const seen = new Set<number>();
    const spans = [];
    for await (const span of shadowedRecords(index.finalize(), async (lo, hi) => file.slice(lo, hi), id => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }, 'last', true)) spans.push(span);
    assert.deepEqual(spans, [{ start: 0, end: old.length }]);
  }
});

it('marks an oversized natural singleton without reading its body in a compacted index (#14979)', async () => {
  const { shadowedRecords } = await import('./duplicate-records.js');
  const index = new EntityBlockIndex();
  const oversized = 16 * 1024 * 1024;
  const last = enc.encode("#5=IFCLABEL('Last');");
  index.appendBatch(Uint32Array.of(5, 100, 5), Uint32Array.of(5, 200, 5),
    Uint32Array.of(0, oversized, 2 * oversized), Uint32Array.of(0, 0, 0),
    Uint32Array.of(oversized, oversized, last.length));
  const ids = new Set<number>();
  const marks = [];
  for await (const range of shadowedRecords(index.finalize(), async (start, end) => {
    assert.deepEqual([start, end], [2 * oversized, 2 * oversized + last.length]);
    return last;
  }, id => {
    if (ids.has(id)) return false;
    ids.add(id);
    return true;
  }, 'last', true)) marks.push(range);
  assert.deepEqual(marks, [{ start: 0, end: oversized }]);
});

describe('streamed last-definition replay (#14979)', {
  skip: !existsSync(replayWasm) && 'Run pnpm build:wasm to exercise streamed replay',
}, () => {
  const record = (id: string, value: string) => `#${id}=IFCLABEL('${value}');`;
  const header = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n";
  const old = record('5', 'Old');
  const current = record('00000000005', 'New');
  const joinedCases = [
    {
      name: 'inside a joined block with a disjoint index', maxBlocks: 2,
      records: [old, record('9', 'Spacer'), record('2', 'Spacer'), current, record('1', 'Outside')],
      ranges: [[1, 1], [2, 9]], disjoint: true,
    },
    {
      name: 'inside a joined block with one ID', maxBlocks: 2,
      records: [old, current, record('1', 'Outside')],
      ranges: [[1, 1], [5, 5]], disjoint: true,
    },
    {
      name: 'across two joined blocks', maxBlocks: 4,
      records: [old, record('3', 'Spacer'), record('8', 'Spacer'), `/* ${'x'.repeat(1400)} */`,
        record('6', 'Spacer'), current, record('7', 'Spacer'), record('1', 'Outside')],
      ranges: [[1, 1], [3, 8], [5, 7]], disjoint: false,
    },
  ];
  for (const { name, maxBlocks, records, ranges, disjoint } of joinedCases) {
    it(`masks the first definition ${name}`, async () => {
      const wasm = await import('@ifc-lite/wasm');
      wasm.initSync({ module: readFileSync(replayWasm) });
      const { scanWithDuplicateReplay } = await import('./unbounded-duplicate-replay.js');
      const { ShadowedRecordMask } = await import('./shadowed-record-file.js');
      const source = header + records.join('\n') + '\nENDSEC;END-ISO-10303-21;';
      const file = new File([source], 'joined-records.ifc');
      const host = new MemoryOpfsHost();
      const frame = { lengthScale: 1, rtcZup: [0, 0, 0] as [number, number, number], needsShift: false };
      let passes = 0;
      const result = await scanWithDuplicateReplay(file, frame, () => host.getKeyDir('joined', true), async scan => {
        let next = await scan.next();
        while (!next.done) next = await scan.next();
        if (passes++ === 0) {
          const { blocks, joinedBlocks } = next.value;
          assert.equal(joinedBlocks, true);
          assert.equal(blocks.disjoint, disjoint);
          assert.deepEqual(Array.from(blocks.minIds, (min, i) => [min, blocks.maxIds[i]]), ranges);
        }
        return next.value;
      }, async () => {}, maxBlocks);
      assert.equal(passes, 2);
      assert.equal(result.totalEntities, records.filter(line => line.startsWith('#')).length - 1);
      assert.ok(result.shadowedRecords);
      const bytes = enc.encode(source);
      const mask = new ShadowedRecordMask(result.shadowedRecords, file.size);
      await mask.apply(bytes, 0);
      assert.equal(new TextDecoder().decode(bytes), source.replace(old, ' '.repeat(old.length)));
    });
  }

  for (const caseName of [
    'early duplicate', 'late duplicate', 'mid-file project replacement',
    'replaced earlier project', 'replaced earlier person',
  ]) {
    it(`reopens with the final placement, shape, material, GUID and properties (${caseName})`, async () => {
      const wasm = await import('@ifc-lite/wasm');
      wasm.initSync({ module: readFileSync(replayWasm) });
      const { scoutFile } = await import('./unbounded-file-scan.js');
      const { scanWithDuplicateReplay } = await import('./unbounded-duplicate-replay.js');
      const { ShadowedRecordMask } = await import('./shadowed-record-file.js');
      const { meshSparseTile } = await import('./unbounded-sparse-tile.js');
      const { serializeBlocksToBuffer } = await import('./entity-block-index.js');
      const { serializeTilesMeta } = await import('./tile-codec.js');
      const { decodeWarmIndex } = await import('./unbounded-warm-index.js');

      const afterScout = caseName !== 'early duplicate';
      const middleProject = caseName === 'mid-file project replacement';
      const projectOrderPair = caseName === 'replaced earlier project' || caseName === 'replaced earlier person';
      const pointId = middleProject ? 10 : 1;
      const lengthScale = middleProject || projectOrderPair ? 0.001 : afterScout ? 10 : 1;
      const project = (id: number, assignment = 90) => `#${id}=IFCPROJECT('7123456789abcdefghijkl',$,'Project',$,$,$,$,$,#${assignment});\n#${assignment}=IFCUNITASSIGNMENT((#${assignment + 1}));`;
      const oldUnits = middleProject
        ? "#1=IFCPERSON($,'Person',$,$,$,$,$,$);"
        : caseName === 'replaced earlier project'
          ? `${project(88, 86)}\n#87=IFCSIUNIT(*,.LENGTHUNIT.,.DECA.,.METRE.);`
          : caseName === 'replaced earlier person'
            ? "#88=IFCPERSON($,'Person',$,$,$,$,$,$);"
            : `${project(89)}\n#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`;
      const lateUnits = middleProject
        ? `${project(1)}\n#91=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`
        : projectOrderPair
          ? `${project(89, 90)}\n#91=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n${project(88, 92)}\n#93=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`
          : '#91=IFCSIUNIT(*,.LENGTHUNIT.,.DECA.,.METRE.);';
      const oldGuid = '1123456789abcdefghijkl';
      const newGuid = '2123456789abcdefghijkl';
      const file = new File([`ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#${pointId}=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#${pointId},#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCCARTESIANPOINT((${middleProject || projectOrderPair ? '-900.' : '900.'},0.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,#2,#3);
#8=IFCLOCALPLACEMENT($,#7);
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,0.1);
#21=IFCEXTRUDEDAREASOLID(#20,$,#2,2.);
#22=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCWINDOW('${oldGuid}',$,'Old',$,$,#5,#23,$);
#25=IFCMATERIAL('Glass');
#26=IFCCOLOURRGB($,0.2,0.5,0.9);
#27=IFCSURFACESTYLERENDERING(#26,0.5,$,$,$,$,$,$,.NOTDEFINED.);
#28=IFCSURFACESTYLE('GlassStyle',.BOTH.,(#27));
#29=IFCSTYLEDITEM($,(#28),$);
#30=IFCSTYLEDREPRESENTATION($,'Style','Material',(#29));
#31=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#30),#25);
#32=IFCRELASSOCIATESMATERIAL('3123456789abcdefghijkl',$,$,$,(#24),#25);
#40=IFCWALL('0123456789abcdefghijkl',$,'Other',$,$,#8,#23,$,$);
#50=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('Old set'),$);
#51=IFCPROPERTYSET('4123456789abcdefghijkl',$,'OldSet',$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('5123456789abcdefghijkl',$,$,$,(#24),#51);
#60=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('Old value'),$);
#61=IFCPROPERTYSET('6123456789abcdefghijkl',$,'FinalSet',$,(#60));
${oldUnits}
`, afterScout ? `#999=IFCTEXT('${'x'.repeat(16 * 1024 * 1024)}');\n
${lateUnits}\n${' '.repeat(5 * 1024 * 1024)}` : '', `
#${pointId}=IFCCARTESIANPOINT((500.,600.,7.));
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.1);
#24=IFCWINDOW('${newGuid}',$,'Final',$,$,#5,#23,$);
#27=IFCSURFACESTYLERENDERING(#26,0.75,$,$,$,$,$,$,.NOTDEFINED.);
#52=IFCRELDEFINESBYPROPERTIES('5123456789abcdefghijkl',$,$,$,(#24),#61);
#60=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('Final value'),$);
${afterScout ? '' : "#9=IFCLABEL('Force a third natural block');\n"}ENDSEC;END-ISO-10303-21;`], 'repeated-records.ifc');
      const host = new MemoryOpfsHost();
      const key = 'repeat';
      const storage = new OpfsStorageController(host);
      const lookup: UnboundedOpfsLookup = {
        lookupGuid: async (hi, lo) => storage.lookupGuid(hi, lo),
        lookupEntityRels: async id => storage.lookupEntityRels(id),
      };
      await storage.beginCold({ key });
      const scout = await scoutFile(file);
      if (middleProject) assert.equal(scout.lengthScale, 1, 'the final project units are outside the scout windows');
      const provisional = new UnboundedDataStore(file, EntityBlockIndex.fromSerialized(scout.blocks),
        lookup, scout.schema, scout.lengthScale, scout.shadowedRecords);
      assert.equal((await provisional.getEntityAsync(24))?.name, 'Old');
      let replays = 0;
      let tentativeJoined = false;
      let oldTileId: number | undefined;
      let oldTileSentBeforeEof = false;
      const result = await scanWithDuplicateReplay(file, scout, () => host.getKeyDir(key, false), async scan => {
        let next = await scan.next();
        while (!next.done) {
          const { batch, bytesScanned } = next.value;
          const row = batch.tileProductIds?.indexOf(24) ?? -1;
          if (!replays && row >= 0) {
            oldTileId = batch.tileKeys?.[row];
            oldTileSentBeforeEof = bytesScanned < file.size;
          }
          storage.appendScan(batch);
          next = await scan.next();
        }
        if (!replays) tentativeJoined = next.value.joinedBlocks === true;
        return next.value;
      }, async () => {
        replays++;
        assert.throws(() => storage.readTileProducts(1), /no ready session/);
        storage.appendScan({ restart: true });
      }, afterScout ? undefined : 2);
      assert.equal(replays, 1);
      assert.equal(tentativeJoined, !afterScout);
      assert.equal(result.totalProducts, 2);
      assert.ok(result.shadowedRecords);
      assert.ok(result.replayUnits);
      assert.equal(result.replayUnits.lengthScale, lengthScale);
      const replacementTile = result.tiles.find(tile => tile.sampleProductId === 24);
      const otherTile = result.tiles.find(tile => tile.sampleProductId === 40);
      assert.ok(replacementTile && otherTile);
      assert.equal((replacementTile.min[0] + replacementTile.max[0]) / 2, 500 * lengthScale);
      assert.equal(oldTileId, otherTile.tileId, 'the tentative tile ID is reused by a different product on replay');
      if (afterScout) assert.ok(oldTileSentBeforeEof, 'the old assignment reached storage before the scan ended');
      await storage.finalizeCold({
        manifestBase: {
          ...makeManifestBase(file.size, file.lastModified), fingerprint: key, tileCount: result.tiles.length,
          lengthScale: result.replayUnits.lengthScale,
          preambleBase64: btoa(new TextDecoder().decode(scout.preamble)),
          totalEntities: result.totalEntities, totalProducts: result.totalProducts, stripeHashes: result.stripeHashes,
          boundsMinYup: result.boundsMinYup, boundsMaxYup: result.boundsMaxYup,
          shadowedRecordBytes: result.shadowedRecords.size,
        },
        blocksBuf: serializeBlocksToBuffer(result.blocks),
        tilesMetaBuf: serializeTilesMeta(result.tiles),
        spatialTreeBuf: serializeSpatialTree(result.spatialTree),
      });
      storage.close();
      const warm = decodeWarmIndex(await storage.checkWarm({ key, fileSize: file.size, lastModified: file.lastModified }), key);
      assert.ok(warm?.result.shadowedRecords);
      assert.equal(warm.frame.lengthScale, lengthScale);
      const blocks = EntityBlockIndex.fromSerialized(warm.result.blocks);
      const store = new UnboundedDataStore(file, blocks, lookup, scout.schema, warm.frame.lengthScale);
      store.updateIndex(blocks, warm.result.totalEntities, 0, warm.result.shadowedRecords);
      assert.deepEqual(storage.readTileProducts(otherTile.tileId), Uint32Array.of(40));
      assert.deepEqual(storage.readTileProducts(replacementTile.tileId), Uint32Array.of(24));
      assert.deepEqual(storage.lookupEntityRels(24).psetIds, [61]);
      const oldHash = fnv1a64Ascii(oldGuid);
      assert.deepEqual(storage.lookupGuid(oldHash.hi, oldHash.lo), []);
      assert.equal(await store.findByGlobalIdAsync(oldGuid), null);
      assert.equal(await store.findByGlobalIdAsync(newGuid), 24);
      const hydrated = await store.hydrateEntityAsync(24);
      assert.equal(hydrated?.entity.name, 'Final');
      assert.equal(hydrated?.propertySets[0]?.properties[0]?.value, 'Final value');
      const { tile, missingDependencies } = await meshSparseTile({
        file, index: blocks, mask: new ShadowedRecordMask(warm.result.shadowedRecords, file.size),
        lookup: async ids => storage.lookupTileSideData(ids),
      }, warm.frame, {
        tileId: replacementTile.tileId, productIds: storage.readTileProducts(replacementTile.tileId),
        originYup: [500 * lengthScale, 7 * lengthScale, -600 * lengthScale],
      });
      assert.equal(missingDependencies, 0);
      assert.equal(tile.productColors[0], 0x40e68033);
      assert.ok(Math.abs((tile.boundsMax[0] - tile.boundsMin[0]) / lengthScale - 4) < 1e-5);
      storage.close();
    });
  }

  it('replays a repeated wall without visiting 4097 measures outside the project units (#14979)', async () => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(replayWasm) });
    const { scanWithDuplicateReplay } = await import('./unbounded-duplicate-replay.js');
    const measures = Array.from({ length: 4097 }, (_, i) => `#${101 + i}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),#91);\n`);
    const wall = (name: string) => `#100=IFCWALL('1123456789abcdefghijkl',$,'${name}',$,$,$,$,$,$);\n`;
    const file = new File([header, `#1=IFCPROJECT('7123456789abcdefghijkl',$,'Project',$,$,$,$,$,#90);
#90=IFCUNITASSIGNMENT((#91));
#91=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
`, wall('Old wall'), ...measures, wall('Final wall'), 'ENDSEC;END-ISO-10303-21;'], 'unrelated-measures.ifc');
    const host = new MemoryOpfsHost();
    const frame = { lengthScale: 1, rtcZup: [0, 0, 0] as [number, number, number], needsShift: false };
    const result = await scanWithDuplicateReplay(file, frame, () => host.getKeyDir('measures', true), async scan => {
      let next = await scan.next();
      while (!next.done) next = await scan.next();
      return next.value;
    }, async () => {});
    assert.ok(result.shadowedRecords);
    assert.equal(result.replayUnits?.lengthScale, 0.001);
    const store = new UnboundedDataStore(file, EntityBlockIndex.fromSerialized(result.blocks), {
      lookupGuid: async () => [], lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
    }, 'IFC4', result.replayUnits.lengthScale, result.shadowedRecords);
    assert.match((await store.fetchStepRecord(100))?.body ?? '', /'Final wall'/);
  });

  it('refuses a cube whose project and cyclic length chain lie between the scout windows (#15458)', async t => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(replayWasm) });
    const { scoutFile } = await import('./unbounded-file-scan.js');
    const { scanWithDuplicateReplay } = await import('./unbounded-duplicate-replay.js');
    const fixtures = new URL('../../../../../rust/core/tests/fixtures/', import.meta.url);
    const { cube }: { cube: string[] } = JSON.parse(readFileSync(new URL('offset_length_15457.json', fixtures), 'utf8'));
    const { refused }: { refused: Record<string, string> } = JSON.parse(
      readFileSync(new URL('length_chain_15458.json', fixtures), 'utf8'),
    );
    const cycle = refused['two units defined through each other'];
    assert.ok(cycle);
    const geometryStart = cube.findIndex(line => line.startsWith('#20='));
    const geometry = cube.slice(geometryStart, cube.lastIndexOf('ENDSEC;'));
    // Keep the context at #20 and move the project and units after the cube and filler points.
    const project = cube.slice(cube.indexOf('DATA;') + 1, geometryStart).join('\n')
      .replace('{unit}', cycle).replace(/#(\d+)/g, (ref, id: string) => id === '20' ? ref : `#${100 + Number(id)}`);
    const spaces = ' '.repeat(1024 * 1024);
    const points = Array.from({ length: 16 }, (_, i) => `${spaces}#${51 + i}=IFCCARTESIANPOINT((0.,0.,0.));\n`);
    const file = new File([header, geometry.join('\n'), ...points, project, spaces.repeat(5), 'ENDSEC;END-ISO-10303-21;'], 'cube.ifc');
    const scout = await scoutFile(file);
    assert.ok(scout.firstProductIds.includes(50));
    assert.equal(scout.lengthUnitPending, true);
    const warn = t.mock.method(console, 'warn', (..._args: unknown[]) => undefined);
    const host = new MemoryOpfsHost();
    const scanned = scanWithDuplicateReplay(file, scout, () => host.getKeyDir('cube', true), async scan => {
      let next = await scan.next();
      while (!next.done) next = await scan.next();
      return next.value;
    }, async () => assert.fail('an unusable scale must stop before rebuilding tiles'));
    await assert.rejects(scanned, { name: 'UnusableLengthUnitError' });
    assert.ok(warn.mock.calls.some(call => String(call.arguments[0]).includes('cannot be followed to metres')));
  });

  it('resolves a length component beyond both scout slices even without duplicates (#15458)', async t => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(replayWasm) });
    const { scoutFile } = await import('./unbounded-file-scan.js');
    const { scanWithDuplicateReplay } = await import('./unbounded-duplicate-replay.js');
    const head = `#1=IFCPROJECT('7123456789abcdefghijkl',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'CUBIT',#4);
#4=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(2.),#5);
`;
    const wall = `#6=IFCCARTESIANPOINT((500.,0.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,$,$);
#8=IFCLOCALPLACEMENT($,#7);
#9=IFCDIRECTION((0.,0.,1.));
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.1);
#11=IFCEXTRUDEDAREASOLID(#10,$,#9,2.);
#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCWALL('0123456789abcdefghijkl',$,'Wall',$,$,#8,#13,$,$);
`;
    const hole = ' '.repeat(16 * 1024 * 1024);
    const tail = ' '.repeat(5 * 1024 * 1024);
    const warn = t.mock.method(console, 'warn', (..._args: unknown[]) => undefined);
    for (const component of ['#5=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n', '']) {
      const file = new File([header, head, hole, component, wall, tail, 'ENDSEC;END-ISO-10303-21;'], 'gap.ifc');
      const scout = await scoutFile(file);
      assert.equal(scout.lengthUnitPending, true);
      assert.equal(warn.mock.callCount(), 0);
      let resets = 0;
      const scanned = scanWithDuplicateReplay(file, scout, async () => assert.fail('unique ordered ids'), async scan => {
        let next = await scan.next();
        while (!next.done) next = await scan.next();
        return next.value;
      }, async () => { resets++; });
      if (!component) {
        await assert.rejects(scanned, { name: 'UnusableLengthUnitError' });
        assert.equal(warn.mock.callCount(), 1);
        assert.equal(resets, 0);
        continue;
      }
      const result = await scanned;
      assert.equal(resets, 1);
      assert.equal(result.shadowedRecords, undefined);
      assert.equal(result.replayUnits?.lengthScale, 0.002);
      assert.equal(warn.mock.callCount(), 0);
      // The spatial index must be rebuilt too. The wall is 500 cubits (one metre) from the origin.
      assert.equal((result.boundsMinYup[0] + result.boundsMaxYup[0]) / 2, 1);
    }
  });

  it('resolves final chained units and refuses an unusable final factor after replay (#14979, #14664)', async () => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(replayWasm) });
    const { scoutFile } = await import('./unbounded-file-scan.js');
    const { scanWithDuplicateReplay } = await import('./unbounded-duplicate-replay.js');
    const hole = `/*${' '.repeat(16 * 1024 * 1024)}*/\n`;
    const tail = ' '.repeat(5 * 1024 * 1024);
    const measure = (factor: number) => `#4=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${factor}.),#7);\n`;
    for (const lastFactor of [2, 0]) {
      const file = new File([header, `#1=IFCPROJECT('7123456789abcdefghijkl',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#6));
#3=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'custom',#4);
`, measure(lastFactor ? 0 : 2), `#5=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#6=IFCSIUNIT(*,.PLANEANGLEUNIT.,.BANANA.,.RADIAN.);
#7=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'base unit',#8);
#8=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(3.),#5);
`, hole, measure(lastFactor), '#6=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n', tail, 'ENDSEC;END-ISO-10303-21;'], 'chained-replay.ifc');
      const scout = await scoutFile(file);
      assert.equal(scout.lengthUnitRefused === true, lastFactor !== 0);
      assert.ok(scout.unitReports?.some(report => report.includes('BANANA')));
      const host = new MemoryOpfsHost();
      const scanned = scanWithDuplicateReplay(file, scout, () => host.getKeyDir('chained-replay', true), async scan => {
        let next = await scan.next();
        while (!next.done) next = await scan.next();
        return next.value;
      }, async () => {});
      if (!lastFactor) {
        await assert.rejects(scanned, { name: 'UnusableLengthUnitError' });
        continue;
      }
      const result = await scanned;
      assert.ok(result.shadowedRecords);
      assert.deepEqual(result.replayUnits, { lengthScale: 0.006, planeAngleToRadians: 1, unitReports: [] });
    }
  });

  it('keeps a single scan and reports completed reads of overlapping unique records (#14979)', async () => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(replayWasm) });
    const { scanWithDuplicateReplay } = await import('./unbounded-duplicate-replay.js');
    for (const [ids, overlapping] of [[[1, 2, 3, 4], false], [[1, 3, 2, 4], true]] as const) {
      const file = new File([
        "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;",
        ...ids.map(id => `#${id}=IFCCARTESIANPOINT((0.,0.,0.));`),
        'ENDSEC;END-ISO-10303-21;',
      ], 'unique.ifc');
      const host = new MemoryOpfsHost();
      let opened = 0, scanned = 0, duplicateReads = 0;
      const result = await scanWithDuplicateReplay(file, { lengthScale: 1, rtcZup: [0, 0, 0], needsShift: false },
        async () => { opened++; return host.getKeyDir('unique', true); }, async scan => {
          scanned++;
          let next = await scan.next();
          while (!next.done) next = await scan.next();
          return next.value;
        }, async () => { assert.fail('unique records must not restart the scan'); }, undefined, () => { duplicateReads++; });
      assert.equal(opened, Number(overlapping));
      assert.equal(scanned, 1);
      assert.equal(duplicateReads, overlapping ? 2 : 0, 'each completed candidate read reports progress');
      assert.equal(result.totalEntities, 4);
      assert.equal(result.shadowedRecords, undefined);
    }
  });
});

describe('OpfsStorageClient (#13165)', () => {
  function publishEmptyScan(host: MemoryOpfsHost, controller: AbortController, opfs: OpfsStorageClient, key: string) {
    const blocks = new EntityBlockIndex().finalize();
    const empty = new Uint32Array();
    const file = new File(['DATA;ENDSEC;END-ISO-10303-21;'], 'empty.ifc');
    const worker: Parameters<typeof driveFullBackgroundScan>[0]['worker'] = {
      onmessage: null, onmessageerror: null, onerror: null,
      postMessage(msg) {
        if (msg.kind !== 'scanFull') return;
        this.onmessage?.(new MessageEvent<ScanReply>('message', { data: {
          kind: 'scanBatch', batch: {}, bytesScanned: file.size, totalEntities: 0,
        } }));
        this.onmessage?.(new MessageEvent<ScanReply>('message', { data: {
          kind: 'scanComplete', result: {
            totalEntities: 0, totalProducts: 0, truncatedRecordCount: 0, oversizedIdCount: 0,
            stripeHashes: ['0000000000000000'], knownRepMapIds: empty,
            blocks, tiles: [], boundsMinYup: [0, 0, 0], boundsMaxYup: [0, 0, 0],
            spatialTree: { nodes: [], truncated: false },
          },
        } }));
      },
      terminate() { host.opLog.push('scanner terminated'); },
    };
    return driveFullBackgroundScan({
      file, worker, opfs, rollbackTimeoutMs: 250, signal: controller.signal, fingerprint: key,
      scout: {
        schema: 'IFC4', lengthScale: 1, planeAngleToRadians: 1, rtcZup: [0, 0, 0], needsShift: false,
        blocks, preamble: new TextEncoder().encode('DATA;'), firstProductIds: empty, repMapIds: empty,
        voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty,
        matKeys: empty, matVals: empty, typeKeys: empty, typeVals: empty,
        window0BoundsMin: [0, 0, 0], window0BoundsMax: [0, 0, 0],
      },
    });
  }

  it('terminates the scanner and reports unconfirmed rollback behind a stalled finalize (#13434)', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const host = new MemoryOpfsHost();
    const controller = new AbortController();
    const storage = storageTransport(host);
    const opfs = new OpfsStorageClient(controller.signal, storage);
    host.beforeManifestOpen = () => {
      controller.abort();
      return new Promise<void>(() => { /* Stall the real dispatcher's finalize before its ACK. */ });
    };
    let queued!: () => void;
    const invalidating = new Promise<void>(resolve => { queued = resolve; });
    const post = storage.postMessage;
    storage.postMessage = (message, transfers) => {
      post(message, transfers);
      if (message.kind === 'invalidate') queued();
    };
    const scan = publishEmptyScan(host, controller, opfs, 'stalled');
    await invalidating;
    assert.equal(host.opLog.filter(event => event === 'scanner terminated').length, 1);
    t.mock.timers.tick(249);
    assert.ok(!host.opLog.includes('terminate'));
    t.mock.timers.tick(1);
    assert.equal(host.opLog.at(-1), 'terminate');
    await assert.rejects(scan, (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors[0], controller.signal.reason);
      assert.equal(error.errors[1].name, 'TimeoutError');
      assert.match(error.errors[1].message, /rollback unconfirmed/i);
      return true;
    });
    assert.equal(host.opLog.filter(event => event === 'terminate').length, 1);
    await assert.rejects(opfs.beginCold('other'), { name: 'TimeoutError' });
  });

  it('invalidates a published manifest before cancellation shuts down storage (#13165 r4906046461)', async () => {
    const host = new MemoryOpfsHost();
    const controller = new AbortController();
    const key = 'abort-at-publication';
    const storage = storageTransport(host);
    const opfs = new OpfsStorageClient(controller.signal, storage);
    const deliver = storage.onmessage!;
    storage.onmessage = event => {
      // The real dispatcher has committed, but the driver has not received its ACK.
      if (!controller.signal.aborted && host.dirs.get(key)?.has('manifest.json')) {
        controller.abort();
        return; // The driver must not depend on a late finalize reply for cleanup.
      }
      deliver(event);
    };
    await assert.rejects(publishEmptyScan(host, controller, opfs, key), { name: 'AbortError' });
    assert.ok(host.opLog.includes('flush:manifest.json'));
    assert.equal(host.dirs.get(key)?.has('manifest.json'), false);
    assert.ok(host.openHandles.every(handle => handle.closed));
    assert.equal(host.opLog.filter(event => event === 'terminate').length, 1);
    assert.ok(host.opLog.includes('scanner terminated'));
  });

  it('tells nobody about a lost file once its session has ended (#14797)', async () => {
    const lost: Error[] = [], reject: ((error: Error) => void)[] = [];
    const lookup = () => new Promise<never>((_, fail) => { reject.push(fail); });
    const store = new UnboundedDataStore(new Blob(['x']), new EntityBlockIndex(64), { lookupGuid: lookup, lookupEntityRels: lookup });
    store.onStorageLost = error => { lost.push(error); };
    store.updateIndex(new EntityBlockIndex(64), 1, 1);
    const error = new OpfsRequestError('gone', 'lookupGuid', 'NotFoundError');
    const search = () => store.findByGlobalIdAsync('0000000000000000000001');
    const open = assert.rejects(search(), error);
    await new Promise(resolve => setImmediate(resolve));
    reject.shift()!(error);
    await open;
    assert.deepEqual(lost, [error]);
    // The index is rebuilt in the same session, for one: that must not end over the old files.
    const late = [search(), search()].map(found => assert.rejects(found, error));
    await new Promise(resolve => setImmediate(resolve));
    store.endSession();
    for (const fail of reject) fail(error);
    await Promise.all(late);
    assert.deepEqual([reject.length, lost], [2, [error]]);
  });

  it('round-trips transferred batches, GUIDs, relationships and tile data through a cold and warm session', async () => {
    const host = new MemoryOpfsHost();
    const client = new OpfsStorageClient(undefined, storageTransport(host));
    const size = 55 * 1024 ** 3;
    const key = 'fp-test';
    const id = 0x80000042;
    const { hi, lo } = fnv1a64Ascii('2O2Fr$t4X7Zf8NOew3FNr2');
    assert.equal((await client.probeSyncAccessHandle()).supported, true);
    assert.equal((await client.checkWarm(key, size, 123)).hit, false);
    const ids = Uint32Array.of(id);
    const opening = client.beginCold(key);
    const bad = client.appendScan({ guidIds: ids });
    const good = client.appendScan({
      guidIds: ids, guidHashHi: Uint32Array.of(hi), guidHashLo: Uint32Array.of(lo),
      propKeys: ids, propVals: Uint32Array.of(11), typeKeys: ids, typeVals: Uint32Array.of(12),
      tileKeys: Uint32Array.of(1), tileProductIds: ids, matKeys: ids, matVals: Uint32Array.of(13),
    }, [ids.buffer]);
    assert.equal(ids.byteLength, 0);
    await Promise.all([opening, assert.rejects(bad, /mismatched guid array lengths/), good]);
    const blocksBuf = Uint8Array.of(1, 2, 3).buffer;
    await client.finalizeCold({
      manifestBase: makeManifestBase(size, 123), blocksBuf, tilesMetaBuf: Uint8Array.of(4).buffer,
    }, [blocksBuf]);
    assert.equal(blocksBuf.byteLength, 0);
    const tile = Uint8Array.of(5, 6).buffer;
    assert.equal(await client.writeCachedTile(1, tile), true);
    assert.equal(tile.byteLength, 0);
    await client.flushManifest();
    const warm = await client.checkWarm(key, size, 123);
    assert.equal(warm.hit, true);
    assert.equal(warm.manifest?.fileSize, size);
    assert.deepEqual(warm.blocksBuf, Uint8Array.of(1, 2, 3).buffer);
    assert.deepEqual(await client.lookupGuid(hi, lo), [id]);
    assert.deepEqual(await client.lookupEntityRels(id), { psetIds: [11], typeIds: [12] });
    assert.deepEqual(await client.readTileProducts(1), Uint32Array.of(id));
    assert.equal(await client.findTileForProduct(id, 999), 1);
    assert.equal(await client.findTileForProduct(17), null);
    assert.deepEqual(await client.findTilesForProducts(Uint32Array.of(17, id, id)), Uint32Array.of(1, id), 'one pair for each product that has a tile');
    assert.deepEqual((await client.lookupTileSideData(Uint32Array.of(id))).matVals, Uint32Array.of(13));
    assert.deepEqual(await client.readCachedTile(1), Uint8Array.of(5, 6).buffer);
    await client.invalidate(key);
    assert.equal((await client.checkWarm(key, size, 123)).hit, false);
    await assert.rejects(client.lookupGuid(hi, lo), /no ready session/);
    await client.close();
  });

  it('drains a queued open before closing handles and rejects further work', async () => {
    const host = new MemoryOpfsHost();
    const client = new OpfsStorageClient(undefined, storageTransport(host));
    const opening = client.beginCold('cold');
    const closing = client.close();
    assert.equal(client.close(), closing);
    await assert.rejects(client.flushManifest(), /closing/);
    await Promise.all([opening, closing]);
    assert.ok(host.openHandles.length && host.openHandles.every(handle => handle.closed));
    await assert.rejects(client.beginCold('other'), /closed/);
  });

  it('cancels blocked requests and a queued close, including when already aborted', async () => {
    const host = new MemoryOpfsHost();
    host.gateGetKeyDir = new Promise(() => { /* Deliberately never opens. */ });
    const abort = new AbortController();
    const client = new OpfsStorageClient(abort.signal, storageTransport(host));
    const calls = [client.beginCold('blocked'), client.lookupEntityRels(1), client.close()];
    await Promise.resolve();
    abort.abort();
    assert.deepEqual(host.opLog, ['terminate']);
    await Promise.all(calls.map(call => assert.rejects(call, { name: 'AbortError' })));
    client.dispose();
    assert.deepEqual(host.opLog, ['terminate']);
    const cancelled = new OpfsStorageClient(abort.signal, storageTransport(host));
    await assert.rejects(cancelled.beginCold('other'), { name: 'AbortError' });
  });

  it('isolates clone failures but rejects all outstanding calls on a fatal worker error', async () => {
    const host = new MemoryOpfsHost();
    const worker = storageTransport(host);
    const client = new OpfsStorageClient(undefined, worker);
    const buf = new ArrayBuffer(4);
    await assert.rejects(client.appendScan({}, [buf, buf]), { name: 'DataCloneError' });
    await assert.rejects(client.lookupEntityRels(42), /no ready session/);
    const calls = [client.lookupGuid(1, 2), client.readCachedTile(3)];
    worker.onmessageerror?.(new MessageEvent('messageerror'));
    await Promise.all(calls.map(call => assert.rejects(call, /deserialize/)));
    await assert.rejects(client.close(), /deserialize/);
  });
});

describe('OpfsStorageController cold/warm lifecycle (#13165, #13194)', () => {
  it('drops spilled assignments and buffered rows when a large scan replays a repeated number (#14979)', async t => {
    const host = new MemoryOpfsHost();
    const ctrl = new OpfsStorageController(host);
    t.after(() => ctrl.close());
    const key = 'large-replay';
    await ctrl.beginCold({ key });
    const stagedProducts = 2 ** 21 + 1;
    const batchSize = 2 ** 18;
    for (let from = 0; from < stagedProducts; from += batchSize) {
      const count = Math.min(batchSize, stagedProducts - from);
      ctrl.appendScan({
        tileKeys: Uint32Array.from({ length: count }, (_, i) => Math.floor((from + i) / 1024) + 1),
        tileProductIds: Uint32Array.from({ length: count }, (_, i) => from + i + 1),
      });
    }
    assert.ok(host.openHandles.some(handle => handle.getSize() >= 2 ** 24), 'the first scan spilled assignments to OPFS');

    ctrl.appendScan({ restart: true });
    ctrl.appendScan({ tileKeys: Uint32Array.of(1, 2), tileProductIds: Uint32Array.of(2, 1) });
    await ctrl.finalizeCold({
      manifestBase: { ...makeManifestBase(100, 0), fingerprint: key },
      blocksBuf: new ArrayBuffer(1),
      tilesMetaBuf: new ArrayBuffer(1),
    });
    assert.deepEqual(ctrl.readTileProducts(1), Uint32Array.of(2));
    assert.deepEqual(ctrl.readTileProducts(2), Uint32Array.of(1));
    assert.deepEqual(ctrl.readTileProducts(2049), new Uint32Array());
  });

  it('persists tables, SPT2 spatial tree, materials, and flushed cached tiles across warm reopen', async () => {
    const host = new MemoryOpfsHost();
    const ctrl = new OpfsStorageController(host);
    assert.equal((await ctrl.probeSyncAccessHandle()).supported, true);

    const key = 'campus-50gb';
    const fileSize = 55 * 1024 ** 3;
    const lastModified = 1_710_000_000_000;

    await ctrl.beginCold({ key });
    const guid = '2O2Fr$t4X7Zf8NOew3FNr2';
    const h = fnv1a64Ascii(guid);
    ctrl.appendScan({
      guidHashLo: new Uint32Array([h.lo]),
      guidHashHi: new Uint32Array([h.hi]),
      guidIds: new Uint32Array([4200]),
      propKeys: new Uint32Array([4200]),
      propVals: new Uint32Array([5000]),
      typeKeys: new Uint32Array([4200]),
      typeVals: new Uint32Array([6000]),
      voidKeys: new Uint32Array([4200]),
      voidVals: new Uint32Array([7000]),
      styleKeys: new Uint32Array([4200]),
      styleVals: new Uint32Array([8000]),
      matKeys: new Uint32Array([4200]),
      matVals: new Uint32Array([9000]),
      tileKeys: new Uint32Array([1]),
      tileProductIds: new Uint32Array([4200]),
    });

    const treeBuilder = new UnboundedSpatialTreeBuilder();
    treeBuilder.addNodes(
      new Uint32Array([1, 2]),
      new Uint8Array([1, 4]),
      new Float64Array([Number.NaN, 3.5]),
      ['Proj', 'L1'],
    );
    treeBuilder.addAggregateEdges(new Uint32Array([1]), new Uint32Array([2]));
    treeBuilder.addStoreyCounts(new Uint32Array([2]), new Uint32Array([10]));
    const spatialBuf = serializeSpatialTree(treeBuilder.finalize());

    const tilePayload = enc.encode('TILE-PAYLOAD-1').buffer;
    assert.equal(await ctrl.writeCachedTile(1, tilePayload, false), true);
    host.opLog.length = 0;
    await ctrl.finalizeCold({
      manifestBase: makeManifestBase(fileSize, lastModified),
      blocksBuf: new Uint8Array([1, 2, 3, 4]).buffer,
      tilesMetaBuf: new Uint8Array([5, 6, 7, 8]).buffer,
      hlodBuf: new Uint8Array([9, 10]).buffer,
      spatialTreeBuf: spatialBuf,
    });
    // Regression (#13194): tile ring segments must flush BEFORE manifest.json is committed.
    const ringFlushIdx = host.opLog.indexOf('flush:tiles_cache_0.bin');
    const manifestWriteIdx = host.opLog.indexOf('flush:manifest.json');
    assert.ok(ringFlushIdx >= 0 && manifestWriteIdx > ringFlushIdx, 'tile ring must flush before manifest.json write');

    ctrl.close();

    // Regression (#13194): lookups after close() must throw rather than return empty success.
    assert.throws(() => ctrl.lookupEntityRels(4200), /no ready session/);
    assert.throws(() => ctrl.lookupGuid(h.hi, h.lo), /no ready session/);
    assert.throws(() => ctrl.readTileProducts(1), /no ready session/);
    assert.throws(() => ctrl.findTileForProduct(4200), /no ready session/);
    assert.throws(() => ctrl.lookupTileSideData(new Uint32Array([4200])), /no ready session/);
    assert.throws(() => ctrl.readCachedTile(1), /no ready session/);

    // Warm hit with matching size & lastModified.
    const warm = await ctrl.checkWarm({ key, fileSize, lastModified });
    assert.equal(warm.hit, true);
    assert.equal(warm.manifest?.version, UNBOUNDED_MANIFEST_VERSION);
    assert.ok(warm.spatialTreeBuf, 'SPT2 spatial_tree.bin must round-trip on warm reopen');
    const restoredTree = deserializeSpatialTree(warm.spatialTreeBuf);
    assert.equal(restoredTree?.nodes.length, 2);
    assert.deepEqual(ctrl.lookupGuid(h.hi, h.lo), [4200]);
    assert.deepEqual(ctrl.lookupEntityRels(4200), { psetIds: [5000], typeIds: [6000] });
    assert.deepEqual(Array.from(ctrl.readTileProducts(1)), [4200]);
    assert.equal(ctrl.findTileForProduct(4200), 1);
    assert.equal(ctrl.findTileForProduct(4200, 1), 1);
    assert.equal(ctrl.findTileForProduct(4200, 999), 1, 'wrong hintTileId must fall back to exact tile_products.sst scan');
    assert.equal(ctrl.findTileForProduct(999_999), null);
    assert.equal(ctrl.findTileForProduct(-5), null);
    const side = ctrl.lookupTileSideData(new Uint32Array([4200]));
    assert.deepEqual(Array.from(side.voidVals), [7000]);
    assert.deepEqual(Array.from(side.styleVals), [8000]);
    assert.deepEqual(Array.from(side.matVals), [9000]);
    assert.deepEqual(Array.from(side.typeKeys), [4200]);
    assert.deepEqual(Array.from(side.typeVals), [6000]);
    const cached = ctrl.readCachedTile(1);
    assert.equal(new TextDecoder().decode(cached!), 'TILE-PAYLOAD-1');

    // Regression (#13194): finalizeCold on an already-warm session must be rejected.
    await assert.rejects(
      () => ctrl.finalizeCold({
        manifestBase: makeManifestBase(fileSize, lastModified),
        blocksBuf: new Uint8Array([1]).buffer,
        tilesMetaBuf: new Uint8Array([2]).buffer,
      }),
      /session phase "ready"/,
    );

    // Warm misses on changed lastModified, fileSize, or legacy manifest version (#13206).
    assert.equal((await ctrl.checkWarm({ key, fileSize, lastModified: lastModified + 1 })).hit, false);
    assert.equal((await ctrl.checkWarm({ key, fileSize: fileSize + 1, lastModified })).hit, false);
    const savedManifestBytes = host.dirs.get(key)!.get('manifest.json')!;
    const legacyManifest = { ...JSON.parse(new TextDecoder().decode(savedManifestBytes)), version: 1 };
    host.dirs.get(key)!.set('manifest.json', enc.encode(JSON.stringify(legacyManifest)));
    assert.equal(
      (await ctrl.checkWarm({ key, fileSize, lastModified })).hit,
      false,
      'legacy v1 manifest must be treated as a cache miss after v2 TMT2/UTL2 bump (#13206)',
    );

    // The stale entry is still there, so this also covers replacing it (#14048).
    // Cold re-scan without optional hlod/protos/spatialTree must clear stale files & truncate reused ring segments (#13194).
    host.dirs.get(key)!.set('protos.bin', new Uint8Array([99, 98, 97]));
    await ctrl.beginCold({ key });
    await ctrl.finalizeCold({
      manifestBase: makeManifestBase(fileSize, lastModified),
      blocksBuf: new Uint8Array([1, 2, 3, 4]).buffer,
      tilesMetaBuf: new Uint8Array([5, 6, 7, 8]).buffer,
    });
    ctrl.close();
    const warm2 = await ctrl.checkWarm({ key, fileSize, lastModified });
    assert.equal(warm2.hit, true);
    assert.equal(warm2.hlodBuf, undefined, 'stale hlod.bin must be cleared on cold re-scan');
    assert.equal(warm2.protosBuf, undefined, 'stale protos.bin must be cleared on cold re-scan');
    assert.equal(warm2.spatialTreeBuf, undefined, 'stale spatial_tree.bin must be cleared on cold re-scan');
    assert.equal(ctrl.readCachedTile(1), null, 'reused ring segments must start empty on cold re-scan');
    assert.deepEqual(warm2.manifest?.tileRing.segSizes, [0, 0, 0]);
    assert.deepEqual([...host.dirs.keys()], [key], 'the re-scan must reuse the directory, not add a second copy');

    await ctrl.invalidate(key);
    assert.equal((await ctrl.checkWarm({ key, fileSize, lastModified })).hit, false);
    // Invalidating an absent key (NotFoundError) succeeds silently.
    await ctrl.invalidate('never-existed');
  });

  // #14048: one test per manifest, so a red run names every one that is served. `undefined` drops the field.
  const current = GEOMETRY_OUTPUT_REVISION;
  for (const [name, change, hit] of [
    ['as written', {}, true],
    ['of version 2 with the current geometry revision', { version: 2, geometryRevision: current }, false],
    ['of version 6, which reads chained units as metres or degrees (#14664),', { version: 6 }, false],
    ['of version 9, which may use metres for a gap in the length chain (#15458),', { version: 9 }, false],
    ['of version 10, which lacks drawn bounds for displaced face sets (#14545),', { version: 10 }, false],
    ['of the previous geometry revision', { geometryRevision: current - 1 }, false],
    ['of a later geometry revision', { geometryRevision: current + 1 }, false],
    ['with the geometry revision as a string', { geometryRevision: String(current) }, false],
    ['without a geometry revision', { geometryRevision: undefined }, false],
  ] as const) {
    it(`${hit ? 'serves' : 'does not serve'} the tiles of a manifest ${name} (#14048)`, async () => {
      const host = new MemoryOpfsHost();
      const ctrl = new OpfsStorageController(host);
      const key = 'geometry-revision';
      await ctrl.beginCold({ key });
      await ctrl.finalizeCold({
        manifestBase: makeManifestBase(1024, 1),
        blocksBuf: new Uint8Array([1]).buffer,
        tilesMetaBuf: new Uint8Array([2]).buffer,
      });
      ctrl.close();
      const files = host.dirs.get(key)!;
      const written = JSON.parse(new TextDecoder().decode(files.get('manifest.json')!));
      files.set('manifest.json', enc.encode(JSON.stringify({ ...written, ...change })));
      assert.equal((await ctrl.checkWarm({ key, fileSize: 1024, lastModified: 1 })).hit, hit);
    });
  }

  it('validates batches atomically, rejects retry after failed finalize, propagates invalidation/short-write errors, and serializes worker RPC (#13194)', async () => {
    const host = new MemoryOpfsHost();
    const ctrl = new OpfsStorageController(host);
    host.failOpenOnName = 'tiles_cache_1.bin';
    await assert.rejects(() => ctrl.beginCold({ key: 'fail-open' }), /injected open failure/);
    assert.ok(host.openHandles.length > 0);
    assert.ok(host.openHandles.every((h) => h.closed), 'every partially opened sync handle must close on rollback');

    // Regression (#13194): rejected appendScan batch must not partially append props before throwing on mismatched types.
    host.failOpenOnName = null;
    await ctrl.beginCold({ key: 'atomic-batch' });
    assert.throws(
      () => ctrl.appendScan({
        propKeys: new Uint32Array([1]),
        propVals: new Uint32Array([10]),
        typeKeys: new Uint32Array([1, 2]),
        typeVals: new Uint32Array([100]),
      }),
      /mismatched types/,
    );
    ctrl.appendScan({ propKeys: new Uint32Array([1]), propVals: new Uint32Array([20]) });
    await ctrl.finalizeCold({
      manifestBase: makeManifestBase(1024, 1),
      blocksBuf: new Uint8Array([1]).buffer,
      tilesMetaBuf: new Uint8Array([2]).buffer,
    });
    assert.deepEqual(ctrl.lookupEntityRels(1).psetIds, [20], 'aborted batch must not leak prior rows');
    ctrl.close();

    // Regression (#13194): failed finalizeCold must not allow a second retry into empty SSTs.
    await ctrl.beginCold({ key: 'fail-finalize' });
    ctrl.appendScan({ propKeys: new Uint32Array([1]), propVals: new Uint32Array([99]) });
    host.failWriteSmallOnName = 'blocks.bin';
    await assert.rejects(
      () => ctrl.finalizeCold({
        manifestBase: makeManifestBase(1024, 1),
        blocksBuf: new Uint8Array([1]).buffer,
        tilesMetaBuf: new Uint8Array([2]).buffer,
      }),
      /injected write failure/,
    );
    host.failWriteSmallOnName = null;
    assert.ok(host.openHandles.every((h) => h.closed), 'failed finalizeCold must release all sync handles');
    await assert.rejects(
      () => ctrl.finalizeCold({
        manifestBase: makeManifestBase(1024, 1),
        blocksBuf: new Uint8Array([1]).buffer,
        tilesMetaBuf: new Uint8Array([2]).buffer,
      }),
      /no active session/,
    );
    assert.throws(() => ctrl.lookupEntityRels(1), /no ready session/);

    // Regression (#13194): non-NotFoundError during invalidate must propagate instead of succeeding.
    host.failRemoveOnName = Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' });
    await assert.rejects(() => ctrl.invalidate('atomic-batch'), /locked/);
    host.failRemoveOnName = null;

    // Regression (#13194): wrapBrowserDir.writeSmallFile rejects short writes & closes handle; removeEntry propagates non-NotFoundError.
    let shortClosed = false;
    let shortFlushed = false;
    const fakeDir = {
      getFileHandle: async () => ({
        createSyncAccessHandle: async () => ({
          getSize: () => 0,
          truncate: () => {},
          read: () => 0,
          write: () => 2, // short write for 4-byte payload
          flush: () => { shortFlushed = true; },
          close: () => { shortClosed = true; },
        }),
      }),
      removeEntry: async (name: string) => {
        if (name === 'missing') throw notFoundErr('gone');
        throw Object.assign(new Error('busy'), { name: 'NoModificationAllowedError' });
      },
    } as unknown as FileSystemDirectoryHandle;
    const wrapped = wrapBrowserDir(fakeDir);
    await assert.rejects(() => wrapped.writeSmallFile('blocks.bin', new Uint8Array([1, 2, 3, 4])), /OPFS short write/);
    assert.equal(shortClosed, true, 'short write must still close sync handle in finally');
    assert.equal(shortFlushed, false, 'short write must reject before flush');
    await wrapped.removeEntry('missing');
    await assert.rejects(() => wrapped.removeEntry('manifest.json'), /busy/);

    // Regression (#13194): serialized worker dispatcher prevents close from overtaking an in-flight beginCold.
    let releaseGate!: () => void;
    host.gateGetKeyDir = new Promise<void>((res) => { releaseGate = res; });
    const replies: Array<Record<string, unknown>> = [];
    const dispatch = createSerializedOpfsDispatcher(ctrl, (msg) => { replies.push(msg); });
    const pOpen = dispatch({ id: 1, kind: 'beginCold', key: 'serialized', requiredBytes: 0 });
    const pClose = dispatch({ id: 2, kind: 'close' });
    const pLookup = dispatch({ id: 3, kind: 'lookupEntityRels', expressId: 1 });
    await Promise.resolve();
    assert.equal(replies.length, 0, 'close must wait for in-flight beginCold');
    releaseGate();
    host.gateGetKeyDir = null;
    await Promise.all([pOpen, pClose, pLookup]);
    assert.deepEqual(replies.map((r) => [r.id, r.ok]), [[1, true], [2, true], [3, false]]);
    assert.ok(host.openHandles.every((h) => h.closed), 'handles opened by beginCold must be closed by queued close');

    // Serialized worker RPC exposes exact `findTileForProduct` lookup over `tile_products.sst`.
    replies.length = 0;
    await dispatch({ id: 10, kind: 'beginCold', key: 'find-tile', requiredBytes: 0 });
    await dispatch({
      id: 11,
      kind: 'appendScan',
      tileKeys: new Uint32Array([1, 2, 2]),
      tileProductIds: new Uint32Array([500, 100, 999]),
    });
    await dispatch({
      id: 12,
      kind: 'finalizeCold',
      manifestBase: makeManifestBase(2048, 42),
      blocksBuf: new Uint8Array([1]).buffer,
      tilesMetaBuf: new Uint8Array([2]).buffer,
    });
    await dispatch({ id: 13, kind: 'findTileForProduct', productId: 999, hintTileId: 1 });
    await dispatch({ id: 14, kind: 'findTileForProduct', productId: 12345 });
    await dispatch({ id: 15, kind: 'close' });
    await dispatch({ id: 16, kind: 'findTileForProduct', productId: 999 });
    assert.equal(replies.find((r) => r.id === 13)?.tileId, 2, 'wrong hint must resolve exact tile 2');
    assert.equal(replies.find((r) => r.id === 14)?.tileId, null);
    assert.equal(replies.find((r) => r.id === 16)?.ok, false, 'findTileForProduct after close must fail');
  });
});

it('returns the winning record when duplicate replay finishes during a scout read (#14979)', async () => {
  const { maskScoutHead } = await import('./shadowed-record-file.js');
  const old = "#24=IFCWALL('1123456789abcdefghijkl',$,'Old',$,$,$,$,$,$);";
  const last = "#24=IFCSLAB('2123456789abcdefghijkl',$,'Final',$,$,$,$,$,$);";
  const source = new File([old, '\n', last], 'repeated.ifc');
  const index = (length: number) => {
    const blocks = new EntityBlockIndex();
    blocks.appendBatch(Uint32Array.of(24), Uint32Array.of(24), Uint32Array.of(0), Uint32Array.of(0), Uint32Array.of(length));
    blocks.finalize();
    return blocks;
  };
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let reads = 0;
  const store = new UnboundedDataStore({
    size: source.size,
    slice(start, end) {
      const span = source.slice(start, end);
      reads++;
      return { async arrayBuffer() { await gate; return span.arrayBuffer(); } };
    },
  }, index(old.length), {
    lookupGuid: async () => [],
    lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
  });
  const raw = store.fetchStepRecord(24);
  const summary = store.getEntityAsync(24);
  const batch = store.fetchStepRecordsBatch([24]);
  const budgeted = store.fetchStepRecordsBatchBudgeted([24]);
  const hydration = store.hydrateEntityAsync(24);
  const shared = store.hydrateEntityAsync(24);
  assert.equal(reads, 5, 'the two hydration requests share the provisional read');
  const mask = maskScoutHead(enc.encode(old), [{ start: 0, end: old.length }]);
  store.updateIndex(index(source.size), 1, 0, new File([mask], 'shadowed.bin'));
  resume();
  const offset = old.length + 1;
  assert.equal((await raw)?.byteOffset, offset);
  assert.equal((await summary)?.name, 'Final');
  assert.equal((await batch).get(24)?.byteOffset, offset);
  assert.equal((await budgeted).records.get(24)?.byteOffset, offset);
  assert.equal((await hydration)?.entity.name, 'Final');
  assert.equal((await shared)?.entity.byteOffset, offset);
  assert.equal(store.entities.getName(24), 'Final');
  assert.equal(reads, 10, 'one bounded retry per read including one shared hydration');
});

it('retries only the outer hydration when replay interrupts a property set read (#14979)', async () => {
  const file = new SparseVirtualFile(1024);
  const root = file.put(0, "#9210=IFCWALLTYPE('0WallType0000000000001',$,'WallTypeA',$,$,(#9202),$,$,$,.STANDARD.);");
  const set = file.put(256, "#9202=IFCPROPERTYSET('0PsetType0000000000001',$,'Pset_WallCommon',$,(#9200));");
  const old = file.put(512, "#9200=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('Old'),$);");
  const last = file.put(768, "#9200=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI 60'),$);");
  const index = (final: boolean) => {
    const blocks = new EntityBlockIndex();
    const ids = Uint32Array.of(9210, 9202, 9200);
    blocks.appendBatch(ids, ids, Uint32Array.of(0, 256, final ? 768 : 512), new Uint32Array(3),
      Uint32Array.of(root, set, final ? last : old));
    blocks.finalize();
    return blocks;
  };
  let entered!: () => void, resume!: () => void;
  const readingSet = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const reads: number[] = [];
  const store = new UnboundedDataStore({
    size: file.size,
    slice(start = 0, end) {
      const span = file.slice(start, end);
      reads.push(start);
      return { async arrayBuffer() {
        if (start === 256) { entered(); await gate; }
        return span.arrayBuffer();
      } };
    },
  }, index(false), {
    lookupGuid: async () => [],
    lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
  });
  const pending = store.hydrateEntityAsync(9210);
  assert.equal(await Promise.race([readingSet.then(() => 'reading'), pending.then(() => 'done')]), 'reading');
  store.updateIndex(index(true), 3, 0);
  resume();
  const result = await pending;
  assert.equal(result?.propertySets[0]?.properties[0]?.value, 'REI 60');
  assert.deepEqual(reads, [0, 256, 0, 256, 768], 'one retry of #9202, only the winning child read');
});

describe('UnboundedDataStore >50 GiB hydration, inheritance, and LRU (#13165, #13194)', () => {
  it('hydrates entities at >50 GiB offsets, filters GUID collisions, merges inherited sets + explicit units, and invalidates on updateIndex', async () => {
    const OFFSET_52G = 52 * 1024 ** 3 + 4096;
    const OFFSET_6G = 6 * 1024 ** 3 + 512;
    const file = new SparseVirtualFile(OFFSET_52G + 65_536);

    const wallGuid = '1WallAt52GiB0000000001';
    const decoyGuid = '9DecoyGuid000000000009';
    const block52 = [
      `#9001=IFCWALL('${wallGuid}',$,'Exterior Wall 52G','Outer desc','Brick',#1,#2,'W-52');`,
      `#9002=IFCWALL('${decoyGuid}',$,'Collision Decoy',$,$,#1,#2,$);`,
      `#9099=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`,
      `#9100=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI 120'),$);`,
      `#9102=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(250.),#9099);`,
      `#9101=IFCPROPERTYSET('0PsetOcc00000000000001',$,'Pset_WallCommon',$,(#9100,#9102));`,
      `#9110=IFCQUANTITYAREA('NetSideArea',$,$,42.5,$);`,
      `#9112=IFCQUANTITYLENGTH('NominalLength',$,#9099,500.,$);`,
      `#9111=IFCELEMENTQUANTITY('0QtoOcc000000000000001',$,'Qto_WallBaseQuantities',$,$,(#9110,#9112));`,
      `#9150=IFCBUILDINGSTOREY('0StoreyAt52G0000000041',$,'Level 01','Main floor','StoreyType',#1,$,'Level 01 Long',.ELEMENT.,0.);`,
    ].join('\n');
    const len52 = file.put(OFFSET_52G, block52);

    // Regression (#13194): IfcWallType.HasPropertySets references IfcPropertySet (#9202) directly;
    // IfcPropertySetDefinitionSet (#9203) is tested separately via occurrence psetIds.
    const block6 = [
      `#9200=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI 60'),$);`,
      `#9201=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);`,
      `#9202=IFCPROPERTYSET('0PsetType0000000000001',$,'Pset_WallCommon',$,(#9200,#9201));`,
      `#9204=IFCPROPERTYSINGLEVALUE('GroupedKey',$,IFCLABEL('FromDefSet'),$);`,
      `#9205=IFCPROPERTYSET('0PsetDefS0000000000001',$,'Pset_Grouped',$,(#9204));`,
      `#9203=IFCPROPERTYSETDEFINITIONSET((#9205));`,
      `#9210=IFCWALLTYPE('0WallType0000000000001',$,'WallTypeA',$,$,(#9202),$,$,$,.STANDARD.);`,
      `#9220=IFCDOORLININGPROPERTIES('0DoorLin00000000000001',$,'DoorLining',$,50.,70.,$,$,$,$,$,$,$,$,$,$);`,
      `#9221=IFCDOORTYPE('0DoorType0000000000001',$,'DoorTypeA',$,$,(#9202,#9220),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);`,
    ].join('\n');
    const len6 = file.put(OFFSET_6G, block6);

    const blocks = new EntityBlockIndex();
    const pushBlock = (minId: number, maxId: number, start: number, len: number) => {
      blocks.appendBatch(
        new Uint32Array([minId]),
        new Uint32Array([maxId]),
        new Uint32Array([start >>> 0]),
        new Uint32Array([Math.floor(start / 2 ** 32)]),
        new Uint32Array([len]),
      );
    };
    pushBlock(9001, 9150, OFFSET_52G, len52);
    pushBlock(9200, 9221, OFFSET_6G, len6);
    blocks.finalize();

    const opfs: UnboundedOpfsLookup = {
      lookupGuid: async () => [9002, 9001], // simulated 64-bit hash collision
      lookupEntityRels: async (id) => (id === 9001 ? { psetIds: [9101, 9111, 9203], typeIds: [9210] } : { psetIds: [], typeIds: [] }),
    };

    const store = new UnboundedDataStore(file, blocks, opfs, 'IFC4', 0.001);
    assert.equal(isUnboundedDataStore(store), true);
    assert.equal(extractLengthUnitScale(store.source, store.entityIndex), 0.001, 'declared lengthUnitScale must resolve even when source is empty (#13194)');
    assert.equal(getIfcLengthUnitScale(store), 0.001, 'getIfcLengthUnitScale must preserve millimetre scale on unbounded stores (#13194)');
    assert.equal(store.entities.getTypeName(9001), 'Unknown', 'unhydrated IDs must report Unknown, never fabricated IfcProduct');

    // Spatial hierarchy provides storey names/types immediately before hydration.
    store.setSpatialHierarchy({
      project: {
        expressId: 1,
        type: IfcTypeEnum.IfcProject,
        name: 'Campus',
        elements: [],
        children: [{ expressId: 9150, type: IfcTypeEnum.IfcBuildingStorey, name: 'Level 01', elements: [9001], children: [] }],
      },
      byStorey: new Map([[9150, [9001]]]),
      byBuilding: new Map(),
      bySite: new Map(),
      bySpace: new Map(),
      storeyElevations: new Map([[9150, 0]]),
      storeyHeights: new Map(),
      elementToStorey: new Map([[9001, 9150]]),
      getStoreyElements: () => [],
      getStoreyByElevation: () => null,
      getContainingSpace: () => null,
      getPath: () => [],
    });
    assert.equal(store.entities.getName(9150), 'Level 01');
    assert.equal(store.entities.getTypeName(9150), 'IfcBuildingStorey');

    // Regression (#13194): getEntitiesByType rejects non-spatial types cleanly (never returns truncated LRU)
    // and collectAnnotationEntityIds safely skips UnboundedDataStore.
    assert.throws(() => store.getEntitiesByType('IfcWall'), /unsupported for non-spatial types/);
    assert.equal(collectAnnotationEntityIds(new Map(), store).size, 0);

    // Regression (#13194): getEntitiesByType matches getEntity attribute projection for spatial nodes.
    await store.hydrateEntityAsync(9150);
    const storeyViaType = store.getEntitiesByType('IfcBuildingStorey');
    assert.equal(storeyViaType.length, 1);
    assert.deepEqual(storeyViaType[0], store.getEntity(9150));
    assert.equal(storeyViaType[0]?.attributes[3], 'Main floor');
    assert.equal(storeyViaType[0]?.attributes[4], 'StoreyType');

    // Regression (#13194): truncated spatial hierarchy must not pretend enumeration is complete.
    const savedHierarchy = store.spatialHierarchy!;
    store.setSpatialHierarchy({ ...savedHierarchy, truncated: true });
    assert.throws(() => store.getEntitiesByType('IfcBuildingStorey'), /truncated spatial hierarchy/);
    // Regression (#13194): synthetic expressId 0 project root must be excluded from file-entity enumeration.
    store.setSpatialHierarchy({
      ...savedHierarchy,
      project: { ...savedHierarchy.project, expressId: 0 },
    });
    assert.deepEqual(store.getEntitiesByType('IfcProject'), []);
    assert.equal(store.getEntity(0), null);
    store.setSpatialHierarchy(savedHierarchy);

    // Pre-index hydration returns entity summary with empty psets.
    const pre = await store.hydrateEntityAsync(9001);
    assert.equal(pre?.entity.name, 'Exterior Wall 52G');
    assert.equal(pre?.entity.byteOffset, OFFSET_52G);
    assert.deepEqual(pre?.propertySets, []);

    const events: string[] = [];
    store.onHydrationChange((evt) => events.push(`${evt?.kind}:${evt?.expressId ?? ''}`));

    // Completing the index invalidates the pre-index cache.
    store.updateIndex(blocks, 1000, 42);
    assert.equal(store.isEntityHydrated(9001), false);
    assert.deepEqual(events, ['invalidated:']);

    // Concurrent post-index hydration deduplicates file slices and merges occurrence + type + definition-set properties.
    const beforeSingle = file.sliceCalls;
    await store.hydrateEntityAsync(9001);
    const singleSlices = file.sliceCalls - beforeSingle;
    store.clearHydrationCache();

    const beforeConcurrent = file.sliceCalls;
    const [h1, h2] = await Promise.all([store.hydrateEntityAsync(9001), store.hydrateEntityAsync(9001)]);
    assert.strictEqual(h1, h2);
    assert.equal(file.sliceCalls - beforeConcurrent, singleSlices, 'concurrent hydration must deduplicate reads to 1x');

    const pset = h1?.propertySets.find((p) => p.name === 'Pset_WallCommon');
    assert.ok(pset, 'Pset_WallCommon must merge occurrence and type properties');
    assert.equal(pset.properties.find((p) => p.name === 'FireRating')?.value, 'REI 120', 'occurrence overrides type FireRating');
    assert.equal(pset.properties.find((p) => p.name === 'IsExternal')?.value, true, 'non-overridden type property is inherited');
    assert.equal(pset.properties.find((p) => p.name === 'Width')?.unit, 'mm');
    assert.equal(pset.properties.find((p) => p.name === 'Width')?.unitSiScale, 1e-3);
    assert.equal(h1?.propertySets.find((p) => p.name === 'Pset_Grouped')?.properties[0]?.value, 'FromDefSet');
    const qto = h1?.quantitySets[0];
    assert.equal(qto?.quantities[0]?.value, 42.5);
    assert.equal(qto?.quantities[1]?.explicitUnit, 'mm');
    assert.equal(qto?.quantities[1]?.explicitUnitSiScale, 1e-3);
    assert.equal(store.entities.getTypeName(9001), 'IfcWall');
    assert.equal(store.getEntity(9001)?.attributes[7], 'W-52', 'hydrated IfcElement Tag must be projected at attributes[7] (#13194)');

    // Regression (#13194): directly selecting an IfcTypeObject (#9210 IfcWallType) with no
    // lookupEntityRels entries must still hydrate its own HasPropertySets (#9202) from attribute[5].
    const typeHydrated = await store.hydrateEntityAsync(9210);
    assert.equal(typeHydrated?.entity.type, 'IfcWallType');
    const typePset = typeHydrated?.propertySets.find((p) => p.name === 'Pset_WallCommon');
    assert.ok(typePset, 'direct IfcWallType selection must hydrate own HasPropertySets (#9202)');
    assert.equal(typePset.properties.find((p) => p.name === 'FireRating')?.value, 'REI 60');
    assert.equal(typePset.properties.find((p) => p.name === 'IsExternal')?.value, true);
    assert.equal(store.properties.getForEntity(9210).find((p) => p.name === 'Pset_WallCommon')?.properties.length, 2);
    assert.equal(store.isEntitySetsTruncated(9210), false);
    assert.equal(store.hasOmittedPredefinedSets(9210), false);

    // Regression (#13194): predefined sets (e.g. IfcDoorLiningProperties) on a type keep ordinary
    // sets intact and mark predefinedSetsOmitted (NOT memory-limit setsTruncated).
    const doorTypeHydrated = await store.hydrateEntityAsync(9221);
    assert.equal(doorTypeHydrated?.propertySets.find((p) => p.name === 'Pset_WallCommon')?.properties.length, 2);
    assert.equal(doorTypeHydrated?.predefinedSetsOmitted, true);
    assert.equal(store.hasOmittedPredefinedSets(9221), true);
    assert.equal(doorTypeHydrated?.setsTruncated, undefined, 'predefined set omission must not report memory-limit truncation');
    assert.equal(store.isEntitySetsTruncated(9221), false);
    assert.equal(store.entities.getGlobalId(9001), wallGuid);

    // Regression (#13194): GUID lookup verifies exact GlobalId against colliding candidates & rejects non-matching 22-char GUIDs.
    assert.equal(await store.findByGlobalIdAsync(wallGuid), 9001);
    assert.equal(await store.findByGlobalIdAsync('2NonMatchGuid000000002'), null);
    assert.equal(await store.findByGlobalIdAsync('invalid'), null);
  });

  it('enforces 64-entity LRU, string-weighted 4 MiB budget, oversized fallback, and distinct child ID cap (#13194)', async () => {
    const file = new SparseVirtualFile(256 * 1024);
    const lines: string[] = [];
    for (let id = 1; id <= 70; id++) {
      lines.push(`#${id}=IFCWALL('0WallLru${String(id).padStart(14, '0')}',$,'W${id}',$,$,#1,#2,$);`);
    }
    const len = file.put(0, lines.join('\n'));
    const blocks = new EntityBlockIndex();
    blocks.appendBatch(new Uint32Array([1]), new Uint32Array([70]), new Uint32Array([0]), new Uint32Array([0]), new Uint32Array([len]));
    blocks.finalize();

    const store = new UnboundedDataStore(file, blocks, {
      lookupGuid: async () => [],
      lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
    });
    store.updateIndex(blocks, 70, 1);

    for (let id = 1; id <= 70; id++) await store.hydrateEntityAsync(id);
    assert.equal(store.isEntityHydrated(1), false, 'oldest entity must be evicted past 64-entry LRU');
    assert.equal(store.isEntityHydrated(6), false);
    assert.equal(store.isEntityHydrated(7), true);
    assert.equal(store.isEntityHydrated(70), true);

    // Regression (#13194): retained string payloads count toward 4 MiB cache budget, and a single
    // >4 MiB entry does not evict existing LRU entries while remaining readable by the active panel.
    const bigFile = new SparseVirtualFile(16 * 1024 * 1024);
    const name128k = 'A'.repeat(128 * 1024);
    const bigBlocks = new EntityBlockIndex();
    let cursor = 0;
    for (let id = 1; id <= 20; id++) {
      const n = bigFile.put(cursor, `#${id}=IFCWALL('0BigName${String(id).padStart(14, '0')}',$,'${name128k}',$,$,#1,#2,$);\n`);
      bigBlocks.appendBatch(new Uint32Array([id]), new Uint32Array([id]), new Uint32Array([cursor]), new Uint32Array([0]), new Uint32Array([n]));
      cursor += n;
    }
    // Single entity with 3 properties of 800k chars (~4.8 MiB UTF-16 > 4 MiB cache cap, < 8 MiB batch cap).
    const chunk800k = 'B'.repeat(800 * 1024);
    const p1Len = bigFile.put(cursor, `#1001=IFCPROPERTYSINGLEVALUE('Big1',$,IFCTEXT('${chunk800k}'),$);\n`);
    bigBlocks.appendBatch(new Uint32Array([1001]), new Uint32Array([1001]), new Uint32Array([cursor]), new Uint32Array([0]), new Uint32Array([p1Len]));
    cursor += p1Len;
    const p2Len = bigFile.put(cursor, `#1002=IFCPROPERTYSINGLEVALUE('Big2',$,IFCTEXT('${chunk800k}'),$);\n`);
    bigBlocks.appendBatch(new Uint32Array([1002]), new Uint32Array([1002]), new Uint32Array([cursor]), new Uint32Array([0]), new Uint32Array([p2Len]));
    cursor += p2Len;
    const p3Len = bigFile.put(cursor, `#1003=IFCPROPERTYSINGLEVALUE('Big3',$,IFCTEXT('${chunk800k}'),$);\n`);
    bigBlocks.appendBatch(new Uint32Array([1003]), new Uint32Array([1003]), new Uint32Array([cursor]), new Uint32Array([0]), new Uint32Array([p3Len]));
    cursor += p3Len;
    const psLen = bigFile.put(cursor, `#1010=IFCPROPERTYSET('0OversPset000000000001',$,'Pset_Huge',$,(#1001,#1002,#1003));\n#1020=IFCWALL('0OversWall000000000001',$,'HugeWall',$,$,#1,#2,$);\n`);
    bigBlocks.appendBatch(new Uint32Array([1010]), new Uint32Array([1020]), new Uint32Array([cursor]), new Uint32Array([0]), new Uint32Array([psLen]));
    bigBlocks.finalize();

    const bigStore = new UnboundedDataStore(bigFile, bigBlocks, {
      lookupGuid: async () => [],
      lookupEntityRels: async (id) => (id === 1020 ? { psetIds: [1010], typeIds: [] } : { psetIds: [], typeIds: [] }),
    });
    bigStore.updateIndex(bigBlocks, 30, 1);

    // 20 entities × ~256 KiB UTF-16 name = ~5 MiB > 4 MiB budget -> oldest evicted well before 64 entries.
    for (let id = 1; id <= 20; id++) await bigStore.hydrateEntityAsync(id);
    assert.equal(bigStore.isEntityHydrated(1), false, '128 KiB UTF-16 names must trigger 4 MiB byte eviction');
    assert.equal(bigStore.isEntityHydrated(20), true);

    // Hydrating >4 MiB entry #1020 must NOT evict existing LRU entry #20 or claim to fit in LRU,
    // and must stay readable while selected even if another normal entity finishes hydrating (#13194).
    bigStore.setActiveEntity(1020);
    const huge = await bigStore.hydrateEntityAsync(1020);
    assert.ok(huge && huge.approxBytes > 4 * 1024 * 1024);
    assert.equal(bigStore.isEntityHydrated(20), true, 'oversized entry must not evict existing LRU entries');
    assert.equal(bigStore.isEntityHydrated(1020), false, 'oversized entry must not be counted as LRU-cached');
    assert.equal(bigStore.getEntity(1020)?.attributes[2], 'HugeWall', 'active panel must still read oversized entry');
    assert.equal(bigStore.getProperties(1020)[0]?.properties.length, 3);
    // Overlapping normal hydration for entity #1 must not wipe active oversized selection #1020.
    await bigStore.hydrateEntityAsync(1);
    assert.equal(bigStore.getEntity(1020)?.attributes[2], 'HugeWall', 'overlapping hydration must preserve active oversized selection');
    assert.equal(bigStore.getProperties(1020)[0]?.properties.length, 3);
    // Moving selection away releases the oversized slot and notifies observers of the dropped ID.
    const dropEvents: Array<number | undefined> = [];
    const unsubDrop = bigStore.onHydrationChange((evt) => {
      if (evt?.kind === 'hydrated') dropEvents.push(evt.expressId);
    });
    bigStore.setActiveEntity(1);
    unsubDrop();
    assert.equal(bigStore.getEntity(1020), null, 'moving selection away must release oversized entry');
    assert.ok(dropEvents.includes(1020), 'dropping oversized entry must notify listeners for that expressId');

    // Regression (#13194): cumulative child-hydration working-memory byte cap stops reads early and flags setsTruncated.
    const capFile = new SparseVirtualFile(24 * 1024 * 1024);
    const capBlocks = new EntityBlockIndex();
    const text500k = 'Z'.repeat(500 * 1024);
    const bigPropRefs: string[] = [];
    let capCursor = 0;
    for (let i = 0; i < 12; i++) {
      const pid = 2000 + i;
      const n = capFile.put(capCursor, `#${pid}=IFCPROPERTYSINGLEVALUE('Huge${i}',$,IFCTEXT('${text500k}'),$);\n`);
      capBlocks.appendBatch(new Uint32Array([pid]), new Uint32Array([pid]), new Uint32Array([capCursor]), new Uint32Array([0]), new Uint32Array([n]));
      capCursor += n;
      bigPropRefs.push(`#${pid}`);
    }
    const capMetaLen = capFile.put(
      capCursor,
      `#3000=IFCPROPERTYSET('0CapPset00000000000001',$,'Pset_Capped',$,(${bigPropRefs.join(',')}));\n#3001=IFCWALL('0CapWall00000000000001',$,'CappedWall',$,$,#1,#2,$);\n`,
    );
    capBlocks.appendBatch(new Uint32Array([3000]), new Uint32Array([3001]), new Uint32Array([capCursor]), new Uint32Array([0]), new Uint32Array([capMetaLen]));
    capBlocks.finalize();
    const capStore = new UnboundedDataStore(capFile, capBlocks, {
      lookupGuid: async () => [],
      lookupEntityRels: async (id) => (id === 3001 ? { psetIds: [3000], typeIds: [] } : { psetIds: [], typeIds: [] }),
    });
    capStore.updateIndex(capBlocks, 14, 1);
    const slicesBefore = capFile.sliceCalls;
    const capped = await capStore.hydrateEntityAsync(3001);
    assert.ok(capped);
    assert.equal(capped.setsTruncated, true, 'cumulative batch byte cap must explicitly flag setsTruncated');
    assert.equal(capStore.isEntitySetsTruncated(3001), true);
    assert.equal(capped.predefinedSetsOmitted, undefined);
    assert.equal(capStore.hasOmittedPredefinedSets(3001), false);
    assert.ok((capped.propertySets[0]?.properties.length ?? 0) < 12, 'must stop collecting child records before exceeding 8 MiB working cap');
    assert.ok(capFile.sliceCalls - slicesBefore < 12, 'must stop slicing additional blocks once working-memory byte cap is reached');

    // Regression (#13194): child ID cap applies to distinct record IDs, not duplicate references across sets.
    const dedupLines: string[] = [`#1=IFCWALL('0DedupWall000000000001',$,'DedupWall',$,$,#9,#9,$);`];
    const sharedRefs: string[] = [];
    for (let p = 100; p < 1124; p++) {
      dedupLines.push(`#${p}=IFCPROPERTYSINGLEVALUE('P${p}',$,IFCINTEGER(${p}),$);`);
      sharedRefs.push(`#${p}`);
    }
    dedupLines.push(`#50000=IFCPROPERTYSINGLEVALUE('DistinctLate',$,IFCLABEL('Retained'),$);`);
    const refList = `(${sharedRefs.join(',')})`;
    dedupLines.push(`#60001=IFCPROPERTYSET('0PsetDupA0000000000001',$,'Pset_A',$,${refList});`);
    dedupLines.push(`#60002=IFCPROPERTYSET('0PsetDupB0000000000002',$,'Pset_B',$,${refList});`);
    dedupLines.push(`#60003=IFCPROPERTYSET('0PsetDistinct000000003',$,'Pset_C',$,(#50000));`);
    const dedupFile = new SparseVirtualFile(1024 * 1024);
    const dedupLen = dedupFile.put(0, dedupLines.join('\n'));
    const dedupBlocks = new EntityBlockIndex();
    dedupBlocks.appendBatch(new Uint32Array([1]), new Uint32Array([60003]), new Uint32Array([0]), new Uint32Array([0]), new Uint32Array([dedupLen]));
    dedupBlocks.finalize();
    const dedupStore = new UnboundedDataStore(dedupFile, dedupBlocks, {
      lookupGuid: async () => [],
      lookupEntityRels: async () => ({ psetIds: [60001, 60002, 60003], typeIds: [] }),
    });
    dedupStore.updateIndex(dedupBlocks, 2000, 1);
    const deduped = await dedupStore.hydrateEntityAsync(1);
    assert.equal(
      deduped?.propertySets.find((s) => s.name === 'Pset_C')?.properties[0]?.value,
      'Retained',
      'distinct property in third set must survive shared 1024x2 duplicates in earlier sets',
    );
    // Regression (#13194): shared child property records are decoded once and reused by reference across sets.
    const setA = deduped?.propertySets.find((s) => s.name === 'Pset_A');
    const setB = deduped?.propertySets.find((s) => s.name === 'Pset_B');
    assert.ok(setA && setB && setA.properties.length === 1024 && setB.properties.length === 1024);
    assert.strictEqual(setA.properties[0], setB.properties[0], 'shared property child must be decoded once per hydration');
  });
});
