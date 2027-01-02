/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `parseColumnar` with a WASM engine reads the records as number columns. The
 * result has to be the one the record scans give, in file order; a file the
 * columns cannot be proven for goes to the record scan.
 *
 * The first part drives the scan with a small stand-in for the engine, the
 * second runs the real one (skipped when the runtime is not built).
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcParser, type IfcDataStore, type ParseOptions, type WasmScanApi } from './index.js';

const gid = (n: number) => String(n).padStart(22, '0');
/** Ids descend, a property atom stands first, and one keyword has two spellings. */
const RECORDS = [
  "#90=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('a;''b'),$);",
  `#80=IFCPROPERTYSET('${gid(80)}',$,'Pset_B',$,(#90));`,
  `#70=IFCWALL('${gid(70)}',$,'Wall 70',$,$,$,$,$,$);`,
  `#71=IfcWall('${gid(71)}',$,'Wall 71',$,$,$,$,$,$);`,
  `#60=IFCRELDEFINESBYPROPERTIES('${gid(60)}',$,$,$,(#70,#71),#80);`,
  '#61=IFCPROPERTYSINGLEVALUE(\'Load\',$,IFCBOOLEAN(.T.),$);',
  `#50=IFCPROPERTYSET('${gid(50)}',$,'Pset_A',$,(#61));`,
  `#40=IFCRELDEFINESBYPROPERTIES('${gid(40)}',$,$,$,(#70),#50);`,
  `#30=IFCPROJECT('${gid(30)}',$,'Second',$,$,$,$,$,#10);`,
  `#20=IFCPROJECT('${gid(20)}',$,'First by id',$,$,$,$,$,#12);`,
  '#10=IFCUNITASSIGNMENT((#11));', '#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  '#12=IFCUNITASSIGNMENT((#13));', '#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
];
const HEAD = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('a','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const TAIL = '\nENDSEC;\nEND-ISO-10303-21;\n';
const fileOf = (records: string[], separator = '\n') => HEAD + records.join(separator) + TAIL;
const encode = (text: string) => new TextEncoder().encode(text);

/** Stand-in for `IfcAPI.scanEntityIndexShard`: whole records of one line each. */
function standIn(change: (block: Record<string, unknown>) => unknown = (block) => block) {
  return {
    scanEntityIndexShard(data: Uint8Array, from: number, to: number): unknown {
      const text = new TextDecoder('latin1').decode(data);
      const found = [...text.matchAll(/#(\d+)=\s*(?:\/\*[\s\S]*?\*\/\s*)*(\w+)[^\n]*;/g)]
        .map((m) => ({ id: Number(m[1]), name: m[2], start: m.index, length: m[0].length }));
      const own = found.filter((r) => r.start >= from && r.start < to);
      const typeStrings = [...new Set(own.map((r) => r.name))];
      return change({
        ids: Uint32Array.from(own, (r) => r.id), starts: Uint32Array.from(own, (r) => r.start), lengths: Uint32Array.from(own, (r) => r.length),
        typeIndices: Uint16Array.from(own, (r) => typeStrings.indexOf(r.name)), typeStrings,
        handoff: found.find((r) => r.start >= to)?.start ?? -1,
        oversizedIdStarts: new Uint32Array(0), malformedStarts: new Uint32Array(0),
      });
    },
  };
}

const liveWasmHandles: Array<{ free(): void }> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const handle of liveWasmHandles.splice(0)) handle.free();
});

describe('parseColumnar column scan with stand-in engine', () => {
  const bytes = encode(fileOf(RECORDS));

  it('keeps the file order and names one type for two spellings', async () => {
    const old = await read(bytes);
    const fast = await read(bytes, standIn() as WasmScanApi);
    expect(fast.path).toBe('wasm');
    expect(fast.facts).toEqual(old.facts);
    expect(fast.facts.byType.find(([t]) => t === 'IFCWALL')?.[1]).toEqual([70, 71]);
  });

  // Two full parses of a >16 MiB file: ~1.3 s locally, and past the 5 s default
  // on a contended CI runner (#16236). The timeout only keeps that from being
  // reported as a hang; the assertions still require the 16 MiB border and the
  // >256 KiB gap.
  it('reads across a 16 MiB block border and grows the margin past a long gap', { timeout: 30_000 }, async () => {
    // Pad the first wall so the block boundary (16 MiB) lands mid-record, and put a >256 KiB gap before the next record.
    const longWall = `#70=IFCWALL('${gid(70)}',$,'Wall 70','${'x'.repeat((16 << 20) + 1024)}',$,$,$,$,$);`;
    const gap = `\n${' '.repeat((1 << 18) + 4096)}\n`;
    const big = encode(HEAD + [RECORDS[0], RECORDS[1], longWall].join('\n') + gap + RECORDS.slice(3).join('\n') + TAIL);
    const api = standIn();
    const calls = vi.spyOn(api, 'scanEntityIndexShard');
    const fast = await read(big, api as WasmScanApi);
    expect(fast.path).toBe('wasm');
    expect(calls.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(fast.facts).toEqual((await read(big)).facts);
  });

  it.each([
    ['a refused id', { oversizedIdStarts: Uint32Array.of(5) }],
    ['a malformed record', { malformedStarts: Uint32Array.of(5) }],
    ['no refusal columns (an older engine)', { malformedStarts: undefined }],
    ['no type names (too many keywords)', { typeStrings: undefined }],
    ['columns of different length', { starts: new Uint32Array(1) }],
  ])('falls back to the tokenizer for %s', async (_, change) => {
    const result = await read(bytes, standIn((block) => ({ ...block, ...change })) as WasmScanApi);
    expect(result.path).toBe('tokenizer');
    expect(result.facts).toEqual((await read(bytes)).facts);
  });

  it('falls back without the method, and warns once when the engine throws', async () => {
    const withoutApi = await read(bytes, undefined);
    const emptyApi = await read(bytes, {});
    expect(withoutApi.path).toBe('tokenizer');
    expect(emptyApi.path).toBe('tokenizer');
    expect(emptyApi.said).toEqual(withoutApi.said);
    expect(withoutApi.said.filter((line) => line.includes('WASM column scan'))).toEqual([]);

    const thrown = await read(bytes, standIn(() => { throw new Error('trap'); }) as WasmScanApi);
    expect(thrown.path).toBe('tokenizer');
    expect(thrown.facts).toEqual(withoutApi.facts);
    expect(thrown.said.filter((line) => line.includes('WASM column scan failed'))).toHaveLength(1);
  });

  it.each<[string, string, number[], boolean]>([
    [
      "a comment with '(' after '=' followed by non-'(' after the keyword",
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);\n#1=/*(*/AB x($);",
      [10, 1],
      false,
    ],
    [
      "an unbalanced record with a trailing comment before ';'",
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);\n#2=IFCWALL((1) /* c */ ;",
      [10, 2],
      true,
    ],
    [
      "a multi-group record with a trailing comment before ';'",
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);\n#2=IFCWALL(1)(2) /* c */ ;",
      [10, 2],
      true,
    ],
  ])('falls back to the tokenizer on record 2+ for %s', async (_, body, mockedIds, expectsScanDiag) => {
    const text = HEAD + body + TAIL;
    const api = standIn();
    const scan = vi.spyOn(api, 'scanEntityIndexShard');
    const old = await read(text);
    const fast = await read(text, api as WasmScanApi);
    expect(scan).toHaveBeenCalled();
    expect([...(scan.mock.results[0].value as { ids: Uint32Array }).ids]).toEqual(mockedIds);
    expect(fast).toEqual(old);
    expect(fast.path).toBe('tokenizer');
    expect(fast.facts.count).toBe(1);
    expect(fast.facts.table).toEqual([10]);
    expect(fast.said.some((line) => line.startsWith('scan: '))).toBe(expectsScanDiag);
  });

  it("keeps the fast path for whitespace between ')' and ';'", async () => {
    const text = fileOf([
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);",
      "#2=IFCWALL('0000000000000000000002',$,'W2',$,$,$,$,$,$)   ;",
    ]);
    const old = await read(text);
    const fast = await read(text, standIn() as WasmScanApi);
    expect(fast.path).toBe('wasm');
    expect(fast.facts).toEqual(old.facts);
    expect(fast.said).toEqual(old.said);
  });

  it('rejects a repeating zero handoff instead of looping or duplicating records', async () => {
    const text = fileOf([
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);",
      "#2=IFCWALL('0000000000000000000002',$,'W2',$,$,$,$,$,$);",
    ]);
    const handoffs = [0, 0, -1];
    let step = 0;
    const api = standIn((block) => ({ ...block, handoff: handoffs[Math.min(step++, handoffs.length - 1)] }));
    const scan = vi.spyOn(api, 'scanEntityIndexShard');
    const old = await read(text);
    const fast = await read(text, api as WasmScanApi);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(fast.path).toBe('tokenizer');
    expect(fast.facts.table).toEqual([10, 2]);
    expect(fast.facts).toEqual(old.facts);
  });

  it.each<[string, (data: Uint8Array, block: Record<string, unknown>) => number]>([
    ['handoff past slice.length', (data) => data.length + 1],
    ['handoff equal to slice.length', (data) => data.length],
    ['handoff before recordEnd', (_data, block) => (block.starts as Uint32Array)[0]],
    ['negative handoff other than -1', () => -2],
    ['NaN handoff', () => Number.NaN],
    ['infinite handoff', () => Number.POSITIVE_INFINITY],
    ['fractional handoff', () => 1.5],
  ])('rejects invalid %s and falls back without duplicating records', async (_, badHandoff) => {
    const text = fileOf([
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);",
      "#2=IFCWALL('0000000000000000000002',$,'W2',$,$,$,$,$,$);",
    ]);
    const base = standIn();
    const api = {
      scanEntityIndexShard(data: Uint8Array, from: number, to: number) {
        const block = base.scanEntityIndexShard(data, from, to) as Record<string, unknown>;
        return { ...block, handoff: badHandoff(data, block) };
      },
    };
    const scan = vi.spyOn(api, 'scanEntityIndexShard');
    const old = await read(text);
    const fast = await read(text, api as WasmScanApi);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(fast.path).toBe('tokenizer');
    expect(fast.facts.table).toEqual([10, 2]);
    expect(fast.facts).toEqual(old.facts);
  });

  it('rejects a handoff that reaches rangeEnd yet rewinds before a crossing recordEnd', { timeout: 30_000 }, async () => {
    const prefix = `${HEAD}#10=IFCWALL('0000000000000000000010',$,'W','`;
    const beforeBorder = (16 << 20) - prefix.length;
    // Place '#' exactly at the 16 MiB border inside #10's string so only the recordEnd guard rejects handoff = rangeEnd.
    const big = encode(
      `${prefix}${'x'.repeat(beforeBorder)}#${'x'.repeat(1024)}',$,$,$,$,$);\n`
      + `#2=IFCWALL('0000000000000000000002',$,'W2',$,$,$,$,$,$);${TAIL}`,
    );
    const base = standIn();
    let calls = 0;
    const api = {
      scanEntityIndexShard(data: Uint8Array, from: number, to: number) {
        const block = base.scanEntityIndexShard(data, from, to) as Record<string, unknown>;
        return { ...block, handoff: calls++ === 0 ? to : -1 };
      },
    };
    const scan = vi.spyOn(api, 'scanEntityIndexShard');
    const fast = await read(big, api as WasmScanApi);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(fast.path).toBe('tokenizer');
    expect(fast.facts.table).toEqual([10, 2]);
    expect(fast.facts.count).toBe(2);
  });
});

const WASM = fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const WASM_BUILT = existsSync(WASM) && existsSync(fileURLToPath(new URL('../../wasm/pkg/ifc-lite.js', import.meta.url)));

async function engine() {
  const { IfcAPI, initSync } = await import('@ifc-lite/wasm');
  initSync({ module: readFileSync(WASM) });
  const api = new IfcAPI();
  liveWasmHandles.push(api);
  const columnsOnly: WasmScanApi & Pick<typeof api, 'scanEntityIndexShard'> = { scanEntityIndexShard: api.scanEntityIndexShard.bind(api) };
  const records = vi.fn(api.scanEntitiesFastBytes.bind(api));
  return { columnsOnly, both: { ...columnsOnly, scanEntitiesFastBytes: records }, recordsOnly: { scanEntitiesFastBytes: api.scanEntitiesFastBytes.bind(api) }, records };
}

async function read(text: string | Uint8Array, wasmApi?: WasmScanApi, options: ParseOptions = {}) {
  const bytes = typeof text === 'string' ? encode(text) : text;
  const said: string[] = [];
  // Restore before returning: a later `read` in the same test spies again, and
  // a timed-out parse must not keep writing into this call's `said` (#16236).
  const warn = vi.spyOn(console, 'warn').mockImplementation((...parts) => { said.push(parts.join(' ')); });
  let path: string | undefined;
  try {
    const store = await new IfcParser().parseColumnar(bytes.slice().buffer, {
      disableWorkerScan: true, wasmApi, ...options,
      onDiagnostic: (m) => { if (/^(scan|schema|units): /.test(m)) said.push(m); },
      onScanReport: (report) => { path = report.scanPath; },
    });
    return { path, facts: facts(store), said };
  } finally {
    warn.mockRestore();
  }
}

function facts(store: IfcDataStore) {
  return {
    byId: [...store.entityIndex.byId.entries()], byType: [...store.entityIndex.byType], plainMap: store.entityIndex.byType.constructor.name,
    deferred: store.deferredEntityIndex && [...store.deferredEntityIndex.entries()],
    table: [...store.entities.expressId], names: [...store.entities.expressId].map((id) => store.entities.getName(id)),
    properties: [70, 71].map((id) => store.getProperties(id)), count: store.entityCount, census: store.dropCensus,
    scale: store.lengthUnitScale, project: store.spatialHierarchy?.project.expressId,
  };
}

it.each<[string, WasmScanApi]>([['wasm', standIn() as WasmScanApi], ['tokenizer', {}]])('parseColumnar follows options a class inherits: %s', async (path, wasmApi) => {
  const heard: string[] = [];
  class Options {
    get wasmApi() { return wasmApi; }
    get deferPropertyAtomIndex() { return true; }
    get lazyIndexes() { return true; }
    onProgress({ phase }: { phase: string }) { heard.push(phase); }
    onSpatialReady() { heard.push('ready'); }
    onScanReport({ scanPath }: { scanPath: string }) { heard.push(scanPath); }
  }
  const store = await new IfcParser().parseColumnar(encode(fileOf(RECORDS)).buffer, new Options());
  expect(heard).toEqual(expect.arrayContaining(['scanning', path, 'building', 'ready', 'complete']));
  expect([...store.deferredEntityIndex?.keys() ?? []].sort()).toEqual([61, 90]);
  expect(store.entityIndex.byType.constructor).toBe(Map);
});

describe.skipIf(!WASM_BUILT)('parseColumnar reads columns from the real engine', () => {
  it.each<[string, ParseOptions]>([
    ['as is', {}], ['with property atoms deferred', { deferPropertyAtomIndex: true }], ['with lazy indexes asked for', { lazyIndexes: true }],
  ])('gives the result of both record scans, %s', async (_, options) => {
    const { both, columnsOnly, recordsOnly, records } = await engine();
    const text = fileOf(RECORDS);
    const old = await read(text, undefined, options);
    const fast = await read(text, both, options);
    expect(fast.path).toBe('wasm');
    expect(records).not.toHaveBeenCalled();
    expect(fast.facts).toEqual(old.facts);
    expect(fast.facts).toEqual((await read(text, recordsOnly, options)).facts);
    expect((await read(text, columnsOnly, options)).path).toBe('wasm');
    // The project that stands first in the file, not the one with the lowest id.
    expect(fast.facts.project).toBe(30);
    expect(fast.facts.scale).toBe(0.001);
  });

  it.each([false, true])('keeps the last of two records with one id, property atoms deferred: %s', async (deferPropertyAtomIndex) => {
    const text = fileOf([...RECORDS, `#70=IFCDOOR('${gid(1)}',$,'Later',$,$,$,$,$,$,$,$,$,$);`, "#61=IFCPROPERTYSINGLEVALUE('Later',$,$,$);"]);
    const fast = await read(text, (await engine()).both, { deferPropertyAtomIndex });
    expect(fast).toEqual({ ...(await read(text, undefined, { deferPropertyAtomIndex })), path: 'wasm' });
    expect(fast.facts.names).toContain('Later');
  });

  // Each of these the two record scans read differently, or report on.
  it.each<[string, string]>([
    ['a record without its semicolon', fileOf(RECORDS).replace('$,$,$,$,$,$);\n#71', '$,$,$,$,$,$)\n#71')],
    ['an id above 32 bits', fileOf(['#4294967297=IFCWALL($,$,$,$,$,$,$,$,$);', ...RECORDS])],
    ['an id above 32 bits as the last record', fileOf([...RECORDS, '#4294967297=IFCWALL($,$,$,$,$,$,$,$,$);'])],
    ['a commented-out record', fileOf(RECORDS).replace('\n#71', '\n/*#5=IFCWALL($,$,$,$,$,$,$,$,$);*/\n#71')],
    ["an apostrophe between records", fileOf(RECORDS).replace('\n#71', "\n/* the architect's wall */\n#71")],
    ['a file cut in the middle of a record', fileOf(RECORDS).slice(0, fileOf(RECORDS).indexOf('#40=') + 4)],
    ['a complex record', fileOf([...RECORDS, '#5=(IFCLENGTHMEASURE(1.)IFCLABEL(\'x\'));'])],
    ['text between keyword and bracket', fileOf(RECORDS).replace('#71=IfcWall(', '#71=IfcWall x(')],
    ['a user-defined keyword', fileOf([...RECORDS, "#5=!MYWALL('x');"])],
    ['a record inside the header', fileOf(RECORDS).replace('ENDSEC;\nDATA;', "#7=IFCLABEL('x');\nENDSEC;\nDATA;")],
    ['a header that never ends', fileOf(RECORDS).replace("'2;1'", "'2;1")],
    ["a comment with '(' after '=' and text before '(' on record 2+", fileOf(["#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);", '#1=/*(*/AB x($);'])],
    ["an unbalanced record with a trailing comment before ';' on record 2+", fileOf(["#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);", '#2=IFCWALL((1) /* c */ ;'])],
    ["a multi-group record with a trailing comment before ';' on record 2+", fileOf(["#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);", '#2=IFCWALL(1)(2) /* c */ ;'])],
  ])('leaves %s to the record scan, with its messages', async (_, text) => {
    const { columnsOnly, both, recordsOnly, records } = await engine();
    const old = await read(text);
    expect(await read(text, columnsOnly)).toEqual(old);
    expect(old.path).toBe('tokenizer');
    expect(await read(text, both)).toEqual(await read(text, recordsOnly));
    expect(records).toHaveBeenCalledTimes(1);
  });

  it('leaves a keyword that is not UTF-8 to the record scan', async () => {
    const bytes = encode(fileOf(RECORDS));
    bytes[fileOf(RECORDS).indexOf('#70=IFCWALL') + 5] = 0xff; // as long as the scanner's own name for it, UNKNOWN
    const { columnsOnly } = await engine();
    expect(await read(bytes, columnsOnly)).toEqual(await read(bytes));
  });

  it('takes comments without a quote or a number sign', async () => {
    const text = fileOf(RECORDS).replace('DATA;\n', 'DATA;\n/* walls */\n').replace('#71=', '/* next */ #71 /* id */ = ');
    const { columnsOnly } = await engine();
    expect(await read(text, columnsOnly)).toEqual({ ...(await read(text)), path: 'wasm' });
  });

  it("keeps the fast path for whitespace between ')' and ';'", async () => {
    const text = fileOf([
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);",
      "#2=IFCWALL('0000000000000000000002',$,'W2',$,$,$,$,$,$)   ;",
    ]);
    const { columnsOnly } = await engine();
    expect(await read(text, columnsOnly)).toEqual({ ...(await read(text)), path: 'wasm' });
  });

  it('rejects invalid handoffs returned by a wrapper around the real engine without duplicating records', async () => {
    const text = fileOf([
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);",
      "#2=IFCWALL('0000000000000000000002',$,'W2',$,$,$,$,$,$);",
    ]);
    const old = await read(text);
    const { columnsOnly, records } = await engine();
    const cases: Array<() => (data: Uint8Array, block: Record<string, unknown>) => number> = [
      () => {
        const seq = [0, 0, -1];
        let step = 0;
        return () => seq[Math.min(step++, seq.length - 1)];
      },
      () => (data) => data.length + 1,
      () => (_data, block) => (block.starts as Uint32Array)[0],
    ];
    for (const makeBadHandoff of cases) {
      for (const withRecords of [false, true]) {
        const badHandoff = makeBadHandoff();
        const scan = vi.fn((data: Uint8Array, from: number, to: number, withTypes?: boolean) => {
          const block = columnsOnly.scanEntityIndexShard(data, from, to, withTypes) as Record<string, unknown>;
          return { ...block, handoff: badHandoff(data, block) };
        });
        records.mockClear();
        const wrapped: WasmScanApi & { scanEntityIndexShard: typeof scan } = withRecords
          ? { scanEntityIndexShard: scan, scanEntitiesFastBytes: records }
          : { scanEntityIndexShard: scan };
        const result = await read(text, wrapped);
        expect(scan).toHaveBeenCalledTimes(1);
        expect(records).toHaveBeenCalledTimes(withRecords ? 1 : 0);
        expect(result.path).toBe(withRecords ? 'wasm' : 'tokenizer');
        expect(result.facts.table).toEqual([10, 2]);
        expect(result.facts).toEqual(old.facts);
      }
    }
  });
});
