/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The plain `parseColumnar(buffer)` in a browser: its inline worker answers
 * with number columns, and the store is built from them without one object or
 * one string per record. The result has to be the one the main thread's own
 * scan gives, for damaged files too.
 *
 * The worker here runs the real worker source in this thread; its messages are
 * cloned and transferred as between threads.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompactEntityIndex } from './compact-entity-index.js';
import { scanColumnarEntities } from './entity-scanner.js';
import { IfcParser, scanIfcEntities, type IfcDataStore, type ParseOptions } from './index.js';

interface ScanMessage { ids: ArrayBuffer; count: number; typeIndices: Uint16Array | Uint32Array; typeStrings: string[] }

/** What the worker sent, as the main thread received it. */
let received: ScanMessage[] = [];
let sources: string[] = [];

class InThreadWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  private readonly scope: { onmessage?: (event: { data: unknown }) => void; postMessage: (data: ScanMessage, transfer: ArrayBuffer[]) => void };
  constructor() {
    this.scope = {
      postMessage: (data, transfer) => {
        const message = structuredClone(data, { transfer });
        received.push(message);
        queueMicrotask(() => this.onmessage?.({ data: message }));
      },
    };
    new Function('self', sources[0])(this.scope);
  }
  postMessage(data: unknown) { this.scope.onmessage?.({ data: structuredClone(data) }); }
  terminate() { /* nothing runs on */ }
}

beforeEach(() => {
  received = [];
  const RealBlob = globalThis.Blob;
  vi.stubGlobal('Worker', InThreadWorker);
  vi.stubGlobal('Blob', class extends RealBlob {
    constructor(parts: string[]) { super(parts); sources = parts; }
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const gid = (n: number) => String(n).padStart(22, '0');
const wall = (id: number | string, name = `Wall ${id}`) => `#${id}=IFCWALL('${gid(Number(id) % 1e9)}',$,'${name}',$,$,$,$,$,$);`;
/** Ids descend, a property atom stands first, and one keyword has two spellings. */
const RECORDS = [
  "#90=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('a;''b'),$);",
  `#80=IFCPROPERTYSET('${gid(80)}',$,'Pset_B',$,(#90));`,
  wall(70), wall(71).replace('IFCWALL', 'IfcWall'),
  `#60=IFCRELDEFINESBYPROPERTIES('${gid(60)}',$,$,$,(#70,#71),#80);`,
  `#30=IFCPROJECT('${gid(30)}',$,'Second',$,$,$,$,$,#10);`,
  `#20=IFCPROJECT('${gid(20)}',$,'First by id',$,$,$,$,$,#12);`,
  '#10=IFCUNITASSIGNMENT((#11));', '#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  '#12=IFCUNITASSIGNMENT((#13));', '#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
];
const ASCENDING = [...RECORDS].sort((a, b) => parseInt(a.slice(1), 10) - parseInt(b.slice(1), 10));
const HEAD = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('a','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const fileOf = (records: string[]) => `${HEAD}${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
const bufferOf = (text: string): ArrayBuffer => Uint8Array.from(new TextEncoder().encode(text)).buffer;

/** The id index as a cache or a transfer to another thread takes it, names without a record included. */
const indexColumns = (byId: object) => byId instanceof CompactEntityIndex ? byId.getColumns() : undefined;

/** Everything a reader of the store sees, in its order. */
function facts(store: IfcDataStore) {
  const ids = [...store.entities.expressId];
  return {
    byId: [...store.entityIndex.byId.entries()], index: indexColumns(store.entityIndex.byId), byType: [...store.entityIndex.byType], mapKind: store.entityIndex.byType.constructor.name,
    deferred: store.deferredEntityIndex && [...store.deferredEntityIndex.entries()],
    rows: ids.map((id) => [id, store.entities.getTypeName(id), store.entities.getGlobalId(id), store.entities.getName(id)]),
    sets: ids.map((id) => [store.getProperties(id), store.getQuantities(id)]),
    edges: [...store.relationships.forward.edgeTargets], count: store.entityCount, census: store.dropCensus,
    scale: store.lengthUnitScale, project: store.spatialHierarchy?.project.expressId, size: store.fileSize,
  };
}

async function read(text: string, options: ParseOptions = {}) {
  const said: string[] = [];
  const spy = vi.spyOn(console, 'warn').mockImplementation((...parts) => { said.push(parts.join(' ')); });
  const progress: string[] = [];
  let report: unknown, path: string | undefined, error: string | undefined, store: IfcDataStore | undefined;
  try {
    store = await new IfcParser().parseColumnar(bufferOf(text), {
      ...options,
      onDiagnostic: (message) => { if (/^(scan|schema|units): /.test(message)) said.push(message); },
      onProgress: ({ phase, percent }) => { if (phase !== 'scanning' || percent === 0 || percent === 100) progress.push(`${phase} ${percent}`); },
      onScanReport: ({ scanPath, ...rest }) => { path = scanPath; report = rest; },
    });
  } catch (thrown) { error = String(thrown); }
  spy.mockRestore();
  return { path, seen: { facts: store && facts(store), said, progress, report, error } };
}

describe('the plain parseColumnar reads the scan worker\'s number columns', () => {
  it('gets one string per type and one number per record', async () => {
    const walls = Array.from({ length: 500 }, (_, i) => wall(100 + i));
    const { path, seen } = await read(fileOf([...RECORDS, ...walls]));
    expect(path).toBe('worker');
    expect(seen.facts?.count).toBe(RECORDS.length + 500);
    expect(received).toHaveLength(1);
    const [{ typeIndices, typeStrings, count }] = received;
    expect(typeIndices).toBeInstanceOf(Uint16Array);
    expect(typeIndices).toHaveLength(count);
    expect(typeStrings).toEqual(['IFCPROPERTYSINGLEVALUE', 'IFCPROPERTYSET', 'IFCWALL', 'IFCRELDEFINESBYPROPERTIES', 'IFCPROJECT', 'IFCUNITASSIGNMENT', 'IFCSIUNIT']);
  });

  const text = fileOf(RECORDS);
  const long = '(1.,2.,3.),'.repeat(40_000);
  // `records` is how many the file holds for both scans; 0 leaves the worker's answer empty.
  it.each<[string, string, string?]>([
    ['as is', text],
    ['ascending ids', fileOf(ASCENDING)],
    ['a stray apostrophe in a name', text.replace('Wall 70', "Wall's 70")],
    ['a stray apostrophe between records', text.replace('\n#71', "\n'\n#71")],
    ['an apostrophe in a comment', text.replace('\n#71', "\n/* the architect's wall; #5=IFCWALL( */\n#71")],
    ['comments in the head of a record', text.replace('#71=IfcWall(', '#71 /* id */ = /* type */ IfcWall /* ; */ (')],
    ['a comment with a semicolon inside a record', text.replace("'Wall 70'", "/* it's; #5=IFCWALL( */ 'Wall 70'")],
    ['a comment that never closes', text.replace('\n#60', '\n/* open\n#60')],
    ['a page directive before an apostrophe', text.replace('Wall 70', "\\S\\'")],
    ['an encoded name', text.replace('Wall 70', '\\X2\\00E9\\X0\\ Zürich')],
    ['repeated ids', fileOf([...RECORDS, wall(70, 'Later'), "#90=IFCPROPERTYSINGLEVALUE('Later',$,$,$);"])],
    ['an id of exactly 32 bits', fileOf([...RECORDS, wall(4294967295)])],
    ['ids above 31 bits', fileOf([wall(3000000000), ...RECORDS, wall(2147483648)])],
    ['an id above 32 bits', fileOf([wall(4294967297), ...RECORDS])],
    ['only an id above 32 bits', fileOf([wall(4294967297)]), 'tokenizer'],
    ['an empty DATA section', fileOf([]), 'tokenizer'],
    ['an empty file', '', 'tokenizer'],
    ['a record of half a megabyte', fileOf([...RECORDS, `#99=IFCCARTESIANPOINTLIST3D((${long}(0.,0.,0.)));`, wall(98)])],
    ['a text of half a megabyte', fileOf([...RECORDS, `#99=IFCLABEL('${"it''s #1=IFCWALL(1); /* ".repeat(20_000)}');`, wall(98)])],
    ['a record without its semicolon', text.replace('$,$,$,$,$,$);\n#71', '$,$,$,$,$,$)\n#71')],
    ['a damaged record of a type of its own, ascending ids', fileOf(ASCENDING).replace('\n#80', '\n#72=IFCDOOR($,$\n#80')],
    ['a file cut inside a record', text.slice(0, text.indexOf('#60=') + 30)],
    ['a header that never ends', text.replace("'2;1'", "'2;1")],
    ['no header', text.slice(text.indexOf('#90'))],
    ['a complex record and a user-defined keyword', fileOf([...RECORDS, "#5=(IFCA(1.)IFCB('x'));", "#6=!MYWALL('x');"])],
    ['names that share a slot', fileOf([...RECORDS, '#1=IFCSTRUCTURALLINEARACTION($);', '#2=IFCSTRUCTURALPLANARACTION($);', '#3=IFCSTRUCTURALLINEARACTION($);'])],
  ])('gives the store and the messages of the main thread\'s scan: %s', async (_, file, path = 'worker') => {
    for (const options of [{}, { deferPropertyAtomIndex: true }, { lazyIndexes: true }]) {
      const plain = await read(file, options);
      const main = await read(file, { ...options, disableWorkerScan: true });
      expect(main.path).toBe('tokenizer');
      expect(plain.path).toBe(path);
      expect(plain.seen).toEqual(main.seen);
    }
  });

  it('hands on columns without one object per record, also with more types than 16 bits can number', async () => {
    const count = 0x10000 + 3;
    const names = Array.from({ length: count }, (_, i) => `IFCX${i.toString(36)}`.toUpperCase());
    const buffer = bufferOf(fileOf(names.map((name, i) => `#${i + 1}=${name}($);`)));
    const few = await scanColumnarEntities(bufferOf(text));
    expect(few.entityColumns?.typeIndices).toBeInstanceOf(Uint16Array);
    expect(few.entityColumns?.expressIds).toHaveLength(RECORDS.length);
    const { scanPath, processed, entityRefs, entityColumns } = await scanColumnarEntities(buffer);
    expect({ scanPath, processed, objects: entityRefs.length }).toEqual({ scanPath: 'worker', processed: count, objects: 0 });
    expect(entityColumns?.typeIndices).toBeInstanceOf(Uint32Array);
    expect(Array.from(entityColumns?.typeIndices ?? [], (index) => entityColumns?.typeStrings[index])).toEqual(names);
  });

  it.each([['worker', false], ['tokenizer', true]] as const)('reads options a class inherits: %s', async (path, onMainThread) => {
    const heard: string[] = [];
    class Options {
      get disableWorkerScan() { return onMainThread; }
      get deferPropertyAtomIndex() { return true; }
      get lazyIndexes() { return true; }
      onProgress({ phase }: { phase: string }) { heard.push(phase); }
      onSpatialReady() { heard.push('ready'); }
      onScanReport({ scanPath }: { scanPath: string }) { heard.push(scanPath); }
    }
    const store = await new IfcParser().parseColumnar(bufferOf(text), new Options());
    expect(heard).toEqual(expect.arrayContaining(['scanning', path, 'building', 'ready', 'complete']));
    expect([...store.deferredEntityIndex?.keys() ?? []]).toEqual([90]);
    expect(store.entityIndex.byType.constructor).toBe(Map);
  });

  it('leaves the caller\'s buffer usable and the public scan\'s records as they were', async () => {
    const buffer = bufferOf(text);
    await new IfcParser().parseColumnar(buffer);
    expect(buffer.byteLength).toBe(text.length);
    const severalLines = bufferOf(text.replaceAll(',$,', ',\n$,'));
    const worker = await scanIfcEntities(severalLines);
    const main = await scanIfcEntities(severalLines, { disableWorkerScan: true });
    expect(worker.scanPath).toBe('worker');
    expect(worker.entityRefs).toEqual(main.entityRefs);
    expect(worker.entityRefs).toHaveLength(RECORDS.length);
  });
});
