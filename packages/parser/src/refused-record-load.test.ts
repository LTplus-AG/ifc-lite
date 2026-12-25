/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcTypeEnumToString, SPATIAL_STRUCTURE_TYPE_ENUMS } from '@ifc-lite/data';
import { refuseTooWideAtLoad } from './columnar-source-read.js';
import { EntityExtractor, IfcParser } from './index.js';
import { fromTransport, toTransport } from './data-store-transport.js';
import { compressSourceInPlace, contiguousSourceBytes } from './source-bytes.js';
import { compressSource } from './source-compress.js';

const pad = (count: number) => ',$'.repeat(count);

/** One good wall, then records of every bucket the loader fills, each wider than 256 attributes. */
const step = (extra: number) => `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
#10=IFCWALL('0aBcDeFgHiJkLmNoPqRsT1',$,'Good',$,$,$,$,$,$);
#11=IFCWALL('0aBcDeFgHiJkLmNoPqRsT2',$,'Wide wall',$,$,$,$,$,$${pad(extra)});
#12=IFCBUILDINGSTOREY('0aBcDeFgHiJkLmNoPqRsT3',$,'Wide storey',$,$,$,$,$,.ELEMENT.,3.${pad(extra)});
#13=IFCWALLTYPE('0aBcDeFgHiJkLmNoPqRsT4',$,'Wide type',$,$,$,$,$,$,.SOLIDWALL.${pad(extra)});
#14=IFCZONE('0aBcDeFgHiJkLmNoPqRsT5',$,'Wide zone',$,$,$${pad(extra)});
#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);
#24=IFCPROPERTYSINGLEVALUE('Wide',$,IFCLABEL('x'),$${pad(extra)});
#25=IFCCOMPLEXPROPERTY('Wide',$,'U',(#20)${pad(extra)});
#26=IFCPHYSICALCOMPLEXQUANTITY('Wide',$,(#27),'D',$,$${pad(extra)});
#27=IFCQUANTITYLENGTH('L',$,$,1.,$);
#21=IFCPROPERTYSET('0aBcDeFgHiJkLmNoPqRsT6',$,'Wide set',$,(#20)${pad(extra)});
#22=IFCRELDEFINESBYPROPERTIES('0aBcDeFgHiJkLmNoPqRsT7',$,$,$,(#10),#21${pad(extra)});
#23=IFCRELAGGREGATES('0aBcDeFgHiJkLmNoPqRsT8',$,$,$,#1,(#10)${pad(extra)});
ENDSEC;\nEND-ISO-10303-21;\n`;
const WIDE = [11, 12, 13, 14, 24, 25, 26, 21, 22, 23];
/** The one container among them, which keeps its row. */
const STOREY = 12;

const load = (text: string, deferPropertyAtomIndex = false) => new IfcParser().parseColumnar(
  new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true, deferPropertyAtomIndex });

/** The ids the load reported as too wide, one per message. */
function spyOnRefusals(): () => number[] {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  return () => spy.mock.calls.map((call) => call.map(String).join(' '))
    .filter((message) => message.includes('record holds more than'))
    .map((message) => Number(/#(\d+): record holds more than 256 attributes/.exec(message)?.[1]));
}

afterEach(() => vi.restoreAllMocks());

describe('a record too wide to build, when a file loads (#14546)', () => {
  // The viewer sets single properties aside (`deferPropertyAtomIndex`).
  it.each([false, true])('is reported once and is no row of the entity table (deferred: %s)', async (deferred) => {
    const refusals = spyOnRefusals();
    const store = await load(step(260), deferred);
    expect(refusals()).toEqual(WIDE);
    for (const id of WIDE.filter((wide) => wide !== STOREY)) {
      expect(store.entities.getGlobalId(id), `#${id}`).toBe('');
      expect(store.entities.getTypeName(id), `#${id}`).toBe('Unknown');
    }
    expect(store.entities.getTypeName(STOREY)).toBe('IfcBuildingStorey');
    expect(store.entities.getName(10)).toBe('Good');
    // An export writes the file's records back from the id index.
    expect(store.entityIndex.byId.has(11)).toBe(true);
  });

  // The storey keeps its row and the property set its links; the wall, the wall
  // type, the zone, the property and the two relationships are in nothing.
  it.each([false, true])('is not counted as retained, unless something still holds it (deferred: %s)', async (deferred) => {
    spyOnRefusals();
    const census = async (extra: number) => (await load(step(extra), deferred)).dropCensus!;
    const [ordinary, wide] = [await census(0), await census(260)];
    expect(wide.totalScanned).toBe(ordinary.totalScanned);
    expect(wide.totalSkipped).toBe(ordinary.totalSkipped + 6);
    expect(wide.totalRetained).toBe(ordinary.totalRetained - 6);
    const retained = (type: string) => wide.byClass.find((entry) => entry.type === type)?.retained;
    expect(['IFCWALL', 'IFCZONE', 'IFCPROPERTYSINGLEVALUE', 'IFCBUILDINGSTOREY', 'IFCPROPERTYSET'].map(retained))
      .toEqual([1, 0, 1, 1, 1]);
  });

  // Without the container's row, the valid records under it left the hierarchy.
  // The list is the hierarchy's own, so a container added there is tested here.
  it.each(SPATIAL_STRUCTURE_TYPE_ENUMS.map((type) => IfcTypeEnumToString(type)))('keeps what is under a refused %s in the hierarchy', async (type) => {
    const refusals = spyOnRefusals();
    const project = type === 'IfcProject';
    const contained = async (extra: number) => {
      const store = await load(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3'));\nENDSEC;\nDATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$${pad(project ? extra : 0)});
#2=${project ? 'IFCSITE' : type.toUpperCase()}('0aBcDeFgHiJkLmNoPqRsT1',$,'C',$,$,$,$,$,$,$${pad(project ? 0 : extra)});
#10=IFCWALL('0aBcDeFgHiJkLmNoPqRsT3',$,'Good',$,$,$,$,$,$);
#20=IFCRELAGGREGATES('0aBcDeFgHiJkLmNoPqRsT4',$,$,$,#1,(#2));
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0aBcDeFgHiJkLmNoPqRsT5',$,$,$,(#10),#2);
ENDSEC;\nEND-ISO-10303-21;\n`);
      return store.spatialHierarchy?.project.children.map((node) => [node.expressId, node.elements]);
    };
    expect(await contained(0)).toEqual([[2, [10]]]);
    expect(await contained(260)).toEqual([[2, [10]]]);
    expect(refusals()).toEqual([project ? 1 : 2]);
  });

  // The length unit is read from the id index again, after the check at load.
  it('is reported once when the same load reads it again', async () => {
    const refusals = spyOnRefusals();
    const units = `#2=IFCUNITASSIGNMENT((#3)${pad(260)});\n#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\nENDSEC;\nEND-`;
    await load(step(0).replace("'P',$,$,$,$,$,$);", "'P',$,$,$,$,$,#2);").replace('ENDSEC;\nEND-', units));
    expect(refusals()).toEqual([2]);
  });

  // The store reads through its own source object, and a worker hands its store
  // to a thread with another one. Both know what the load has reported.
  it('is not reported again by a lookup after the load', async () => {
    const refusals = spyOnRefusals();
    const text = step(260);
    const store = await load(text);
    const { payload } = toTransport(store);
    const received = fromTransport(structuredClone(payload), new TextEncoder().encode(text));
    for (const opened of [store, received]) {
      for (const id of WIDE) expect(opened.getEntity(id), `#${id}`).toBeNull();
      expect(opened.getEntity(10)?.expressId).toBe(10);
    }
    expect(refusals()).toEqual(WIDE);
  });

  // A second load of the same source is a load like the first: only lookups on
  // a loaded store stay quiet.
  it.each([
    ['one after the other', 'resident'], ['at the same time', 'resident'],
    ['one after the other', 'compressed'], ['at the same time', 'compressed'],
  ])('is reported by each load of one source, %s (%s)', async (order, storage) => {
    const refusals = spyOnRefusals();
    const bytes = new TextEncoder().encode(step(260));
    const source = contiguousSourceBytes(bytes);
    if (storage === 'compressed') compressSourceInPlace(source, compressSource(bytes, 256));
    const open = () => new IfcParser().parseColumnar(source, { disableWorkerScan: true });
    const stores = order === 'at the same time' ? await Promise.all([open(), open()]) : [await open(), await open()];
    const each = [...WIDE, ...WIDE].sort((a, b) => a - b);
    expect(refusals().sort((a, b) => a - b)).toEqual(each);
    for (const store of stores) for (const id of WIDE) expect(store.getEntity(id), `#${id}`).toBeNull();
    expect(refusals()).toHaveLength(each.length);
  });

  // The viewer does not cache such a load: a cached copy lacks the record and
  // would not say so.
  it('is told to the caller, which may not keep the result', async () => {
    spyOnRefusals();
    const told = async (extra: number) => {
      const messages: string[] = [];
      await new IfcParser().parseColumnar(new TextEncoder().encode(step(extra)).buffer as ArrayBuffer,
        { disableWorkerScan: true, onDiagnostic: (message) => messages.push(message) });
      return messages.filter((message) => message.startsWith('refused: '));
    };
    expect(await told(0)).toEqual([]);
    expect(await told(260)).toEqual([`refused: ${WIDE.length} records are too wide to build`]);
  });

  // A cache rebuilds this list from the relationship and the id index, which
  // both keep a refused set. Its values are missing either way.
  it.each([
    ['IFCPROPERTYSET', '(#20)', 'onDemandPropertyMap', { name: 'A', value: 'x' }],
    ['IFCELEMENTQUANTITY', '$,(#27)', 'onDemandQuantityMap', { name: 'L', value: 1 }],
  ] as const)('stays linked to its element as a refused %s, without its values', async (type, members, map, member) => {
    const refusals = spyOnRefusals();
    const read = async (extra: number) => {
      const sets = `#30=${type}('0aBcDeFgHiJkLmNoPqRsT9',$,'Set',$,${members}${pad(extra)});
#31=IFCRELDEFINESBYPROPERTIES('0aBcDeFgHiJkLmNoPqRsTA',$,$,$,(#10),#30);\nENDSEC;\nEND-`;
      const store = await load(step(0).replace('ENDSEC;\nEND-', sets));
      expect(store[map]?.get(10)).toContain(30);
      return [
        ...store.getProperties(10).flatMap((set) => set.name === 'Set' ? set.properties : []),
        ...store.getQuantities(10).flatMap((set) => set.name === 'Set' ? set.quantities : []),
      ];
    };
    // The same set of ordinary size gives its value, so an empty answer means refused.
    expect(await read(0)).toEqual([expect.objectContaining(member)]);
    expect(refusals()).toEqual([]);
    expect(await read(260)).toEqual([]);
    expect(refusals()).toEqual([30]);
  });

  it('says nothing about a file of ordinary records', async () => {
    const refusals = spyOnRefusals();
    const store = await load(step(0));
    expect(refusals()).toEqual([]);
    expect(store.entities.getName(11)).toBe('Wide wall');
  });

  it('counts attributes, not list members, text or comments', () => {
    const refusals = spyOnRefusals();
    const refused = (attributes: string) => {
      const bytes = new TextEncoder().encode(`#7 = IFCWALL /* ( */ (${attributes});`);
      const ref = { expressId: 7, type: 'IFCWALL', byteOffset: 0, byteLength: bytes.length, lineNumber: 1 };
      const answers = [bytes, contiguousSourceBytes(bytes)].map((source) => refuseTooWideAtLoad(source, ref));
      expect(answers[0]).toBe(answers[1]);
      return answers[0];
    };
    const list = (count: number, value: string) => Array(count).fill(value).join(',');
    for (const value of ['$', "'ä,(b'", '/* , */ 1', '(1,2)', "IFCLABEL('x')"]) {
      expect(refused(list(256, value)), value).toBe(false);
      expect(refused(list(257, value)), value).toBe(true);
    }
    expect(refused(`(${list(5000, '#1')}),#2`)).toBe(false);
    expect(refusals()).toEqual(Array(10).fill(7));
  });

  // A model without its file has no source, and its readers are still made.
  it('leaves a reader without a source alone', () => {
    expect(() => new EntityExtractor(undefined as never)).not.toThrow();
  });
});
