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
import { scanColumnsWithWasm } from './wasm-column-scan.js';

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
      const found = [...text.matchAll(/#(\d+)=(\w+)\(.*\);/g)].map((m) => ({ id: Number(m[1]), name: m[2], start: m.index, length: m[0].length }));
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

afterEach(() => vi.restoreAllMocks());

describe('scanColumnsWithWasm', () => {
  const bytes = encode(fileOf(RECORDS));

  it('keeps the file order and names one type for two spellings', () => {
    const columns = scanColumnsWithWasm(standIn(), bytes);
    expect([...columns!.expressIds]).toEqual(RECORDS.map((r) => Number(r.slice(1, r.indexOf('=')))));
    expect(RECORDS.map((_, i) => new TextDecoder().decode(bytes.subarray(columns!.byteOffsets[i], columns!.byteOffsets[i] + columns!.byteLengths[i])))).toEqual(RECORDS);
    expect([...columns!.typeIndices].map((i) => columns!.typeStrings[i])).toEqual(RECORDS.map((r) => r.slice(r.indexOf('=') + 1, r.indexOf('(')).toUpperCase()));
    expect(new Set(columns!.typeStrings).size).toBe(columns!.typeStrings.length);
  });

  it('reads the same columns in blocks, wherever a border falls', () => {
    const whole = scanColumnsWithWasm(standIn(), bytes);
    const firstEnd = HEAD.length + RECORDS[0].length;
    for (let block = firstEnd; block < bytes.length + 3; block++) {
      expect(scanColumnsWithWasm(standIn(), bytes, block, 7), `block of ${block} bytes`).toEqual(whole);
    }
  });

  it('reads on for the next record when a gap is longer than the margin', () => {
    const gap = encode(fileOf(RECORDS, `\n${' '.repeat(600)}\n`));
    expect(scanColumnsWithWasm(standIn(), gap, HEAD.length + RECORDS[0].length + 50, 16)?.expressIds.length).toBe(RECORDS.length);
  });

  it.each([
    ['a refused id', { oversizedIdStarts: Uint32Array.of(5) }],
    ['a malformed record', { malformedStarts: Uint32Array.of(5) }],
    ['no refusal columns (an older engine)', { malformedStarts: undefined }],
    ['no type names (too many keywords)', { typeStrings: undefined }],
    ['columns of different length', { starts: new Uint32Array(1) }],
  ])('answers nothing for %s', (_, change) => {
    expect(scanColumnsWithWasm(standIn((block) => ({ ...block, ...change })), bytes)).toBeNull();
  });

  it('answers nothing without the method, and says so when the engine throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(scanColumnsWithWasm(undefined, bytes)).toBeNull();
    expect(scanColumnsWithWasm({}, bytes)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(scanColumnsWithWasm(standIn(() => { throw new Error('trap'); }), bytes)).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });
});

const WASM = fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const WASM_BUILT = existsSync(WASM) && existsSync(fileURLToPath(new URL('../../wasm/pkg/ifc-lite.js', import.meta.url)));

async function engine() {
  const { IfcAPI, initSync } = await import('@ifc-lite/wasm');
  initSync({ module: readFileSync(WASM) });
  const api = new IfcAPI();
  const columnsOnly: WasmScanApi & Pick<typeof api, 'scanEntityIndexShard'> = { scanEntityIndexShard: api.scanEntityIndexShard.bind(api) };
  const records = vi.fn(api.scanEntitiesFastBytes.bind(api));
  return { columnsOnly, both: { ...columnsOnly, scanEntitiesFastBytes: records }, recordsOnly: { scanEntitiesFastBytes: api.scanEntitiesFastBytes.bind(api) }, records };
}

async function read(text: string | Uint8Array, wasmApi?: WasmScanApi, options: ParseOptions = {}) {
  const bytes = typeof text === 'string' ? encode(text) : text;
  const said: string[] = [];
  vi.spyOn(console, 'warn').mockImplementation((...parts) => { said.push(parts.join(' ')); });
  let path: string | undefined;
  const store = await new IfcParser().parseColumnar(bytes.slice().buffer, {
    disableWorkerScan: true, wasmApi, ...options,
    onDiagnostic: (m) => { if (/^(scan|schema|units): /.test(m)) said.push(m); },
    onScanReport: (report) => { path = report.scanPath; },
  });
  return { path, facts: facts(store), said };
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
});
