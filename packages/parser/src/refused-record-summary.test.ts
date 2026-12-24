/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a load says about the records it refused (#14738): the drop census and
 * the `refused: …` line, from a direct parse and from the real parser worker.
 *
 * `parser.worker.ts` assigns `self.onmessage` when it is imported, so `self`
 * and `postMessage` stand in here, as in `parser-worker-malformed-handoff.test.ts`.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IfcParser, extractGeoreferencingOnDemand, type IfcDataStore } from './index.js';
import { fromTransport, toTransport, type DataStoreTransport } from './data-store-transport.js';
import { contiguousSourceBytes } from './source-bytes.js';

const pad = (count: number) => ',$'.repeat(count);
const file = (...records: string[]) => `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,(#4),$);
#2=IFCWALL('0aBcDeFgHiJkLmNoPqRsT1',$,'W',$,$,$,$,$,$);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#5=IFCAXIS2PLACEMENT3D(#6,$,$);
#6=IFCCARTESIANPOINT((0.,0.,0.));
${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;

const aggregates = (id: number, extra: number) =>
  `#${id}=IFCRELAGGREGATES('0aBcDeFgHiJkLmNoPqRs${id}',$,$,$,#1,(#2)${pad(extra)});`;
/** A coordinate operation, which only the georeferencing step reads. */
const georeference = (extra: number) => file("#3=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);",
  `#7=IFCRIGIDOPERATION(#4,#3,IFCLENGTHMEASURE(1.),IFCLENGTHMEASURE(2.),$${pad(extra)});`);

interface Load { store: IfcDataStore; refused: string[] }

async function direct(text: string): Promise<Load> {
  const messages: string[] = [];
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer,
    { disableWorkerScan: true, onDiagnostic: (message) => messages.push(message) });
  return { store, refused: messages.filter((message) => message.startsWith('refused: ')) };
}

interface Posted { type: string; message?: string; payload?: DataStoreTransport }
let posted: Posted[] = [];
const realm = globalThis as Record<string, unknown>;
const original = { self: realm.self, postMessage: realm.postMessage };

/** The same load through `parser.worker.ts`, with the index the geometry pre-pass hands it. */
async function inWorker(text: string, deferPropertyAtomIndex: boolean): Promise<Load> {
  posted = [];
  const bytes = new TextEncoder().encode(text);
  const source = new SharedArrayBuffer(bytes.length);
  new Uint8Array(source).set(bytes);
  const records = [...text.matchAll(/#(\d+)=[^;]+;/g)];
  const post = (data: unknown) => (self as unknown as Worker).onmessage!({ data } as MessageEvent);
  post({ type: 'set-entity-index', ids: Uint32Array.from(records, (r) => Number(r[1])),
    starts: Uint32Array.from(records, (r) => r.index), lengths: Uint32Array.from(records, (r) => r[0].length) });
  post({ type: 'parse', id: 'load', source, waitForEntityIndex: true, deferPropertyAtomIndex });
  await vi.waitFor(() => {
    if (!posted.some(({ type }) => type === 'complete' || type === 'error')) throw new Error('the worker has not settled');
  }, { timeout: 20_000, interval: 1 });
  const failed = posted.find(({ type }) => type === 'error');
  if (failed) throw new Error(`worker: ${failed.message}`);
  const { payload } = posted.find(({ type }) => type === 'complete')!;
  return {
    store: fromTransport(structuredClone(payload!), contiguousSourceBytes(new Uint8Array(source))),
    refused: posted.filter(({ type, message }) => type === 'diagnostic' && message!.startsWith('refused: ')).map(({ message }) => message!),
  };
}

beforeAll(async () => {
  realm.self = globalThis;
  realm.postMessage = (message: Posted) => { posted.push(message); };
  await import('./parser.worker.js');
}, 60_000);
afterAll(() => Object.assign(realm, original));

// Each refusal is logged too, which refused-record-load.test.ts checks.
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe('the drop census of a load that refused records (#14738)', () => {
  it.each([0, 260])('is the same from the worker as from a direct parse (%s extra attributes)', async (extra) => {
    const text = file(aggregates(10, extra));
    const { dropCensus } = (await direct(text)).store;
    expect(dropCensus?.ran).toBe(true);
    expect((await inWorker(text, false)).store.dropCensus).toEqual(dropCensus);
  });

  it('stays unknown after the hand-over when the store has none', async () => {
    const { store } = await direct(file());
    const { payload } = toTransport({ ...store, dropCensus: undefined });
    expect(fromTransport(structuredClone(payload), store.source).dropCensus).toBeUndefined();
  });

  it('counts a relationship class as indexed only while one of its records is', async () => {
    const census = async (...records: string[]) => {
      const { dropCensus } = (await direct(file(...records))).store;
      return [dropCensus!.relClassesSeen, dropCensus!.relClassesIndexed, dropCensus!.unindexedRelClasses.map(({ type }) => type)];
    };
    expect(await census(aggregates(10, 0))).toEqual([1, 1, []]);
    expect(await census(aggregates(10, 0), aggregates(11, 260))).toEqual([1, 1, []]);
    expect(await census(aggregates(10, 260), aggregates(11, 260))).toEqual([1, 0, ['IFCRELAGGREGATES']]);
  });
});

describe('the refused line of a load whose georeference is too wide (#14738)', () => {
  const ONE = ['refused: 1 record is too wide to build'];

  it.each([false, true])('is sent by the worker (deferred: %s)', async (deferred) => {
    expect((await inWorker(georeference(0), deferred)).refused).toEqual([]);
    expect((await inWorker(georeference(260), deferred)).refused).toEqual(ONE);
  });

  it('is sent by a direct parse, which logs the record once', async () => {
    const { store, refused } = await direct(georeference(260));
    extractGeoreferencingOnDemand(store);
    expect(vi.mocked(console.error).mock.calls).toHaveLength(1);
    expect(refused).toEqual(ONE);
  });

  // Units that only the georeferencing step reads: one of a CRS, one of the project.
  const wide = pad(260);
  const mapUnit = (record: string) => file("#3=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#8);", `#8=${record};`);
  const units: Array<[string, string]> = [
    ['a map unit with an offset', mapUnit(`IFCCONVERSIONBASEDUNITWITHOFFSET($,.LENGTHUNIT.,'FOOT',$,0.${wide})`)],
    ['a context dependent map unit', mapUnit(`IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'STEP'${wide})`)],
    ['the currency beside the plane angle unit', file("#3=IFCGEOGRAPHICCRS('EPSG:4326',$,$,$,$,$);",
      '#7=IFCRIGIDOPERATION(#4,#3,IFCPLANEANGLEMEASURE(1.),IFCPLANEANGLEMEASURE(2.),$);',
      '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', // The load reads the units up to this one.
      '#9=IFCUNITASSIGNMENT((#8,#11));', `#11=IFCMONETARYUNIT('CHF'${wide});`).replace('(#4),$);', '(#4),#9);')],
  ];

  it.each(units)('counts %s', async (_name, text) => {
    expect((await inWorker(text, true)).refused).toEqual(ONE);
    vi.mocked(console.error).mockClear();
    const { store, refused } = await direct(text);
    extractGeoreferencingOnDemand(store);
    expect(vi.mocked(console.error).mock.calls).toHaveLength(1);
    expect(refused).toEqual(ONE);
  });

  // A map unit that points to a person by mistake: no list of types names this one.
  const person = "#3=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#8);";
  const widePerson = `#8=IFCPERSON($,'A'${wide});`;

  it('is sent by the worker for a record of any type that it finds late', async () => {
    expect((await inWorker(file(person, widePerson), true)).refused).toEqual(ONE);
  });

  it('names an early and a late refusal once each, and neither again after the hand-over', async () => {
    const { store, refused } = await inWorker(file(person, widePerson, aggregates(10, 260)), true);
    expect(refused).toEqual([...ONE, 'refused: 1 more record is too wide to build']);
    expect(vi.mocked(console.error).mock.calls).toHaveLength(2);
    store.getEntity(8);
    store.getEntity(10);
    expect(vi.mocked(console.error).mock.calls).toHaveLength(2);
  });
});
