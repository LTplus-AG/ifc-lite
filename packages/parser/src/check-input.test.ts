/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import {
  assertParsedEntities,
  compressSource,
  compressSourceInPlace,
  contiguousSourceBytes,
  EMPTY_SOURCE_BYTES,
  IfcInputError,
  IfcParser,
} from './index.js';
import { fromTransport, toTransport } from './data-store-transport.js';

const wall = "#1=IFCWALL('0Project0000000000000a',$,'Wall',$,$,$,$,$,$);";

it('hard-refuses whole-file ambiguity and preserves structured unread records gently across transport', async () => {
  const cases = [
    ['ordinary', '', false, []],
    ['text', '/*\0*/', true, []],
    ['repeated-id', wall, false, [{ expressId: 1, entityType: 'IFCWALL' }]],
    ['oversized-id', '#999999999999=IFCDOOR(\'0000000000000000000002\',$,\'Door\',$,$,$,$,$,$);', false, [{ expressId: 999999999999, entityType: 'IFCDOOR' }]],
    ['malformed-recovered', "#2=IFCDOOR('0000000000000000000002',$,'Door',$,$,$,$,$,$)\n", false, [{ expressId: 2, entityType: 'IFCDOOR' }]],
    ['malformed-unbalanced', "#2=IFCA(2 #3=IFCSITE('0Site0000000000000002',$,'S',$,$,$,$,$,$,$,$,$,$,$););\n", false, [{ expressId: null, entityType: null }]],
  ] as const;

  for (const [, extra, hardRefuse, expectedUnread] of cases) {
    const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
${wall}
${extra}
ENDSEC;
END-ISO-10303-21;`);
    const diagnostics: string[] = [];
    const store = await new IfcParser().parseColumnar(bytes.buffer, {
      disableWorkerScan: true,
      onDiagnostic: line => diagnostics.push(line),
    });
    const { payload } = toTransport(store);
    for (const model of [store, fromTransport(structuredClone(payload), store.source)]) {
      expect(() => assertParsedEntities(model, bytes)).not.toThrow();
      const check = () => assertParsedEntities(model, 'check');
      if (hardRefuse) {
        expect(check).toThrow(IfcInputError);
        expect(check).toThrow(/NOT EVALUATED/);
      } else {
        expect(check).not.toThrow();
      }
      expect(model.scanWarnings ?? []).toEqual(diagnostics.filter(line => line.startsWith('scan: ')));
      const unread = model.unreadRecords ?? [];
      expect(unread.length).toBe(expectedUnread.length);
      for (let i = 0; i < expectedUnread.length; i++) {
        expect(unread[i]).toMatchObject(expectedUnread[i]);
        expect(unread[i].reason.length).toBeGreaterThan(0);
      }
    }
  }
});

it('fails closed when a non-empty STEP store drops its retained source bytes', async () => {
  const bytes = new TextEncoder().encode(`ISO-10303-21;\nHEADER;FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n${wall}\nENDSEC;\nEND-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const { payload } = toTransport(store);
  for (const model of [{ ...store, source: EMPTY_SOURCE_BYTES }, fromTransport(structuredClone(payload), EMPTY_SOURCE_BYTES)]) {
    expect(() => assertParsedEntities(model, 'check')).toThrow(/NOT EVALUATED.*no retained STEP source/);
  }
  expect(() => assertParsedEntities({ entityCount: 0, source: EMPTY_SOURCE_BYTES, sourceKind: 'step' }, 'check')).not.toThrow();
  expect(() => assertParsedEntities({ entityCount: 1, source: EMPTY_SOURCE_BYTES, sourceKind: 'tabular' }, 'check')).not.toThrow();
});

it.each(['{', 'glTF', '3D Geometry File Format 70'])('refuses prefixed STEP stores parsed by parseColumnar (%s)', async prefix => {
  const bytes = new TextEncoder().encode(`${prefix}ISO-10303-21;\nHEADER;FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n${wall}\n/*/ a */\nENDSEC;\nEND-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  expect(() => assertParsedEntities(store, 'check')).toThrow(/NOT EVALUATED/);
});

it('allows tabular IFCX JSON stores containing ISO-10303-21 text', () => {
  const bytes = new TextEncoder().encode('{"header":{"id":"1"},"data":[{"note":"ISO-10303-21;/*/"}]}');
  expect(() => assertParsedEntities({ entityCount: 1, source: bytes, sourceKind: 'tabular' }, 'check')).not.toThrow();
  const gltf = new TextEncoder().encode('glTF\x02\x00\x00\x00');
  expect(() => assertParsedEntities({ entityCount: 1, source: gltf }, 'check')).not.toThrow();
});

it('refuses recovery-loaded STEP stores that are truncated or missing DATA while allowing valid empty STEP', async () => {
  const truncated = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n"
    + "#1=IFCWALL('0000000000000000000001',$,'Recovered wall',$,$,$,$,$,$);";
  const noData = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nEND-ISO-10303-21;";
  const emptyValid = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;";

  for (const [text, code, pattern] of [
    [truncated, 'TRUNCATED_STEP', /NOT EVALUATED.*truncated/],
    [noData, 'MISSING_DATA', /NOT EVALUATED.*no DATA section/],
  ] as const) {
    const bytes = new TextEncoder().encode(text);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const { payload } = toTransport(store);
    for (const model of [store, fromTransport(structuredClone(payload), store.source)]) {
      expect(() => assertParsedEntities(model, 'check')).toThrow(IfcInputError);
      try {
        assertParsedEntities(model, 'check');
      } catch (error) {
        expect(error).toMatchObject({ name: 'IfcInputError', code });
        expect((error as Error).message).toMatch(pattern);
      }
    }
  }

  const validEmpty = await new IfcParser().parseColumnar(new TextEncoder().encode(emptyValid).buffer as ArrayBuffer, { disableWorkerScan: true });
  expect(() => assertParsedEntities(validEmpty, 'check')).not.toThrow();
});

it('retains structured unread records for too-wide records without hard-refusing the whole model', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const wide = `#11=IFCDOOR('0aBcDeFgHiJkLmNoPqRsT2',$,'Wide door',$,$,$,$,$,$${',$'.repeat(260)});`;
    const bytes = new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${wall}\n${wide}\nENDSEC;\nEND-ISO-10303-21;\n`);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const { payload } = toTransport(store);
    for (const model of [store, fromTransport(structuredClone(payload), store.source)]) {
      expect(model.scanWarnings).toContain('refused: 1 record is too wide to build');
      expect(() => assertParsedEntities(model, 'check')).not.toThrow();
      expect(model.unreadRecords).toEqual([
        { expressId: 11, entityType: 'IFCDOOR', reason: 'Record #11 is too wide to build' },
      ]);
    }
  } finally {
    spy.mockRestore();
  }
});

it('captures damaged header and unreported pre-scan counts with null entityType', async () => {
  const damagedHeader = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('it's broken'),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${wall}\nENDSEC;\nEND-ISO-10303-21;\n`;
  const damagedStore = await new IfcParser().parseColumnar(new TextEncoder().encode(damagedHeader).buffer as ArrayBuffer, { disableWorkerScan: true });
  expect(() => assertParsedEntities(damagedStore, 'check')).not.toThrow();
  expect(damagedStore.unreadRecords).toEqual([
    expect.objectContaining({ expressId: null, entityType: null, reason: expect.stringMatching(/header is damaged/i) }),
  ]);

  const clean = new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${wall}\nENDSEC;\nEND-ISO-10303-21;\n`);
  const unreportedStore = await new IfcParser().parseColumnar(clean.buffer as ArrayBuffer, {
    disableWorkerScan: true,
    preScannedEntityIndex: {
      ids: new Uint32Array([1]),
      starts: new Uint32Array([clean.indexOf(0x23)]),
      lengths: new Uint32Array([wall.length]),
    },
  });
  expect(() => assertParsedEntities(unreportedStore, 'check')).not.toThrow();
  expect(unreportedStore.unreadRecords).toEqual([
    expect.objectContaining({ expressId: null, entityType: null, reason: expect.stringMatching(/does not report refused/i) }),
  ]);
});

it('accepts STEP Part 21 Edition 3 parameterized DATA sections', async () => {
  const ed3 = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    wall,
    'ENDSEC;',
    "data /* second */ ( 'b' , ( 'IFC4' ) ) ;",
    "#2=IFCWALL('0Project0000000000000b',$,'Wall 2',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
  const bytes = new TextEncoder().encode(ed3);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  expect(() => assertParsedEntities(store, 'check')).not.toThrow();

  const truncatedEd3 = ed3.replace('\nEND-ISO-10303-21;', '');
  const truncatedStore = await new IfcParser().parseColumnar(
    new TextEncoder().encode(truncatedEd3).buffer as ArrayBuffer,
    { disableWorkerScan: true },
  );
  expect(() => assertParsedEntities(truncatedStore, 'check')).toThrow(/NOT EVALUATED.*truncated/);
});

it('inspects compressed and chunked STEP sources without whole-file materialization', async () => {
  const ed3 = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA('a',('IFC4'));\n${wall}\nENDSEC;\nEND-ISO-10303-21;\n`;
  const bytes = new TextEncoder().encode(ed3);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  compressSourceInPlace(store.source, compressSource(bytes, 64));
  expect(store.source.isResident).toBe(false);

  const materializeSpy = vi.spyOn(store.source, 'materialize');
  const withMaterializedSpy = vi.spyOn(store.source, 'withMaterialized');
  expect(() => assertParsedEntities(store, 'check')).not.toThrow();
  expect(materializeSpy).not.toHaveBeenCalled();
  expect(withMaterializedSpy).not.toHaveBeenCalled();

  const chunkedSource = (raw: Uint8Array, maxChunk: number) => ({
    byteLength: raw.byteLength,
    isResident: false,
    slice(start: number, end: number) {
      expect(end - start).toBeLessThanOrEqual(1 << 20);
      return raw.subarray(start, Math.min(end, start + maxChunk));
    },
    materialize() {
      throw new Error('must not materialize whole file');
    },
    withMaterialized() {
      throw new Error('must not materialize whole file');
    },
  });

  // 7-byte chunks split every keyword, comment, string, and footer boundary.
  expect(() => assertParsedEntities({ entityCount: 1, source: chunkedSource(bytes, 7), sourceKind: 'step' }, 'check')).not.toThrow();
  const ambiguous = new TextEncoder().encode(ed3.replace(wall, `${wall}\n/*\0*/`));
  expect(() => assertParsedEntities({ entityCount: 1, source: chunkedSource(ambiguous, 7), sourceKind: 'step' }, 'check')).toThrow(/NOT EVALUATED.*(?:zero byte|NUL)/i);
  const truncated = new TextEncoder().encode(ed3.replace('END-ISO-10303-21;\n', ''));
  expect(() => assertParsedEntities({ entityCount: 1, source: chunkedSource(truncated, 7), sourceKind: 'step' }, 'check')).toThrow(/NOT EVALUATED.*truncated/);
  const noData = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nEND-ISO-10303-21;\n");
  expect(() => assertParsedEntities({ entityCount: 0, source: chunkedSource(noData, 7), sourceKind: 'step' }, 'check')).toThrow(/NOT EVALUATED.*no DATA section/);

  // decodeUtf8-only source where 'é' (0xC3 0xA9) straddles the 256 KiB envelope chunk boundary right before ';'.
  const boundary = 256 * 1024;
  const prefix = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCWALL('");
  const suffix = new TextEncoder().encode("',$,'W',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n");
  const padded = new Uint8Array(boundary + 1 + suffix.byteLength).fill(0x61);
  padded.set(prefix, 0);
  padded[boundary - 1] = 0xc3;
  padded[boundary] = 0xa9;
  padded.set(suffix, boundary + 1);
  const decoder = new TextDecoder('utf-8');
  const utf8Only = {
    byteLength: padded.byteLength,
    decodeUtf8: (start: number, end: number) => decoder.decode(padded.subarray(start, end)),
  };
  expect(() => assertParsedEntities({ entityCount: 1, source: utf8Only, sourceKind: 'step' }, 'check')).not.toThrow();

  // decodeUtf8-only source WITHOUT byteLength must still run envelope validation.
  const truncatedUtf8 = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n" + wall);
  const utf8NoLen = {
    decodeUtf8: (start: number, end: number) => decoder.decode(truncatedUtf8.subarray(start, Math.min(end, truncatedUtf8.byteLength))),
  };
  expect(() => assertParsedEntities({ entityCount: 1, source: utf8NoLen, sourceKind: 'step' }, 'check')).toThrow(/NOT EVALUATED.*truncated/);

  // Compressed / chunked STEP with a damaged HEADER (unescaped apostrophe) must recover across DATA; instead of reporting TRUNCATED_STEP.
  const damagedPayload = `${wall}\n${'/* pad */\n'.repeat(30_000)}`;
  const damagedCompressed = new TextEncoder().encode(
    `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('it's broken'),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${damagedPayload}ENDSEC;\nEND-ISO-10303-21;\n`,
  );
  const damagedStore = await new IfcParser().parseColumnar(damagedCompressed.buffer as ArrayBuffer, { disableWorkerScan: true });
  compressSourceInPlace(damagedStore.source, compressSource(damagedCompressed, 16 * 1024));
  expect(damagedStore.source.isResident).toBe(false);
  expect(() => assertParsedEntities(damagedStore, 'check')).not.toThrow();

  const damagedTruncated = new TextEncoder().encode(
    `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('it's broken'),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${damagedPayload}`,
  );
  expect(() => assertParsedEntities({ entityCount: 1, source: chunkedSource(damagedTruncated, 4096), sourceKind: 'step' }, 'check')).toThrow(/NOT EVALUATED.*truncated/);

  // Damaged header with unescaped apostrophe followed by >256 KiB header comment before DATA; must still recover across blocks.
  const longHeaderComment = `/* ${'x'.repeat(270 * 1024)} */\n`;
  const longDamagedHeader = new TextEncoder().encode(
    `ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's.ifc','2027-01-01T00:00:00',(''),(''),'','','');\n${longHeaderComment}FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${wall}\nENDSEC;\nEND-ISO-10303-21;\n`,
  );
  const longDamagedStore = await new IfcParser().parseColumnar(longDamagedHeader.buffer as ArrayBuffer, { disableWorkerScan: true });
  compressSourceInPlace(longDamagedStore.source, compressSource(longDamagedHeader, 16 * 1024));
  expect(longDamagedStore.source.isResident).toBe(false);
  expect(() => assertParsedEntities(longDamagedStore, 'check')).not.toThrow();

  // Zero-progress short read before declared byteLength must fail closed as truncated instead of returning undefined.
  const shortReadSource = {
    byteLength: bytes.byteLength,
    isResident: false,
    slice: () => new Uint8Array(0),
  };
  expect(() => assertParsedEntities({ entityCount: 1, source: shortReadSource, sourceKind: 'step' }, 'check')).toThrow(/NOT EVALUATED.*truncated/);

  // Damaged header detection runs consistently across WASM and compressed pre-scanned paths too.
  const damagedMini = new TextEncoder().encode(
    `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('it's broken'),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${wall}\nENDSEC;\nEND-ISO-10303-21;\n`,
  );
  const wallOffset = damagedMini.indexOf(0x23);
  const wasmRefs = Object.assign(
    [{ expressId: 1, type: 'IFCWALL', byteOffset: wallOffset, byteLength: wall.length, lineNumber: 6 }],
    { oversizedIdCount: 0, malformedRecordCount: 0 },
  );
  const wasmDamagedStore = await new IfcParser().parseColumnar(damagedMini.buffer as ArrayBuffer, {
    disableWorkerScan: true,
    wasmApi: { scanEntitiesFastBytes: () => wasmRefs },
  });
  expect(wasmDamagedStore.unreadRecords).toEqual([
    expect.objectContaining({ expressId: null, entityType: null, reason: expect.stringMatching(/header is damaged/i) }),
  ]);
  const preScannedCompressed = contiguousSourceBytes(damagedMini);
  compressSourceInPlace(preScannedCompressed, compressSource(damagedMini, 64));
  expect(preScannedCompressed.isResident).toBe(false);
  const preScanDamagedStore = await new IfcParser().parseColumnar(preScannedCompressed, {
    disableWorkerScan: true,
    preScannedEntityIndex: {
      ids: new Uint32Array([1]),
      starts: new Uint32Array([wallOffset]),
      lengths: new Uint32Array([wall.length]),
      oversizedIdCount: 0,
      malformedRecordCount: 0,
    },
  });
  expect(preScanDamagedStore.unreadRecords).toEqual([
    expect.objectContaining({ expressId: null, entityType: null, reason: expect.stringMatching(/header is damaged/i) }),
  ]);
});
