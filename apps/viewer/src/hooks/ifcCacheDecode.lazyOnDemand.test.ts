/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reopen lane: a cache hit's on-demand property/quantity/material maps are built
// on first read, not before the load is interactive. The first read must return
// exactly what the eager build returned.
import { describe, it } from 'node:test';
import v8 from 'node:v8';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { StringTable, EntityTableBuilder, PropertyTableBuilder, QuantityTableBuilder, RelationshipGraphBuilder, RelationshipType } from '@ifc-lite/data';
import { BinaryCacheWriter, toCacheDataStore, type CacheDataStore } from '@ifc-lite/cache';
import { IfcParser } from '@ifc-lite/parser';
import { NOOP_LOAD_TRACE, type LoadTrace } from '@ifc-lite/load-trace';
import { decodeCachedMetadata } from './ifcCacheDecode.js';
import { rebuildOnDemandMaps } from '../utils/spatialHierarchy.js';

const WALLS = [10, 11, 12, 13];
const PSETS = [50, 51];
const QSET = 60;

async function entry() {
  const strings = new StringTable();
  const entities = new EntityTableBuilder(16, strings);
  const relationships = new RelationshipGraphBuilder();
  entities.add(1, 'IfcProject', 'p', 'Project', '', '', false, false);
  for (const id of WALLS) entities.add(id, 'IfcWall', `w${id}`, `Wall ${id}`, '', '', true, false);
  // pset 50 -> walls 10, 11; pset 51 -> walls 11, 12; qset 60 -> wall 13
  relationships.addEdge(50, 10, RelationshipType.DefinesByProperties, 100);
  relationships.addEdge(50, 11, RelationshipType.DefinesByProperties, 100);
  relationships.addEdge(51, 11, RelationshipType.DefinesByProperties, 101);
  relationships.addEdge(51, 12, RelationshipType.DefinesByProperties, 101);
  relationships.addEdge(QSET, 13, RelationshipType.DefinesByProperties, 102);
  const store: CacheDataStore = { schema: 1, entityCount: 5, strings, entities: entities.build(), properties: new PropertyTableBuilder(strings).build(),
    quantities: new QuantityTableBuilder(strings).build(), relationships: relationships.build() };
  const source = ['ISO-10303-21;', 'HEADER;', 'ENDSEC;', 'DATA;', "#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,$);",
    ...WALLS.map((id) => `#${id}=IFCWALL('w${id}',$,'Wall ${id}',$,$,$,$,$);`),
    ...PSETS.map((id) => `#${id}=IFCPROPERTYSET('ps${id}',$,'Pset_${id}',$,());`),
    `#${QSET}=IFCELEMENTQUANTITY('q',$,'Qto',$,$,());`, 'ENDSEC;', 'END-ISO-10303-21;'].join('\n');
  const sourceBuffer = new TextEncoder().encode(source).buffer as ArrayBuffer;
  const buffer = await new BinaryCacheWriter().write(store, undefined, sourceBuffer, { includeGeometry: false, omitSourceHash: true });
  return { buffer, sourceBuffer };
}

function counting(): { trace: LoadTrace; builds: () => number } {
  let builds = 0;
  const trace = { ...NOOP_LOAD_TRACE, enabled: false, loadId: 't', start: 0,
    span<T>(name: string, fn: () => T): T { if (name === 'cache.onDemandMaps.lazy') builds++; return fn(); },
    begin: () => -1, end: () => {}, record: () => {}, milestone: () => 0, setAttrs: () => {}, merge: () => {}, finish: () => 0, snapshot: () => null } as LoadTrace;
  return { trace, builds: () => builds };
}

const sorted = (m: Map<number, number[]> | undefined) => [...(m ?? new Map())].map(([k, v]) => `${k}:${[...v].sort((a, b) => a - b).join(',')}`).sort();

describe('cache hit on-demand maps', () => {
  it('are built on first read, once, with the eager build\'s contents', async () => {
    const { trace, builds } = counting();
    const { dataStore } = await decodeCachedMetadata(await entry(), undefined, trace);
    assert.equal(builds(), 0, 'nothing is built while the hit decodes');

    const expected = rebuildOnDemandMaps(dataStore.entities, dataStore.relationships, dataStore.entityIndex);
    assert.ok(expected.onDemandPropertyMap.size > 0 && expected.onDemandQuantityMap.size > 0, 'the fixture has property and quantity links');

    assert.deepEqual(sorted(dataStore.onDemandPropertyMap), sorted(expected.onDemandPropertyMap), 'first read: properties');
    assert.equal(builds(), 1);
    assert.deepEqual(sorted(dataStore.onDemandQuantityMap), sorted(expected.onDemandQuantityMap));
    assert.deepEqual(sorted(dataStore.onDemandMaterialMap), sorted(expected.onDemandMaterialMap));
    assert.deepEqual(sorted(dataStore.onDemandPropertyMap), ['10:50', '11:50,51', '12:51']);
    assert.equal(builds(), 1, 'one build serves all three maps and every later read');
    assert.equal(dataStore.onDemandPropertyMap, dataStore.onDemandPropertyMap, 'a stable value');
  });

  it('a property read through the store accessor triggers the build and answers', async () => {
    const { trace, builds } = counting();
    const { dataStore } = await decodeCachedMetadata(await entry(), undefined, trace);
    dataStore.getProperties(11);
    assert.equal(builds(), 1);
    assert.deepEqual(dataStore.onDemandPropertyMap?.get(11)?.slice().sort(), [50, 51]);
  });

  it('list the sets of an element in the order of the fresh parse, not by number (#14624)', async () => {
    const source = ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('o.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);",
      "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);",
      "#11=IFCWALL('0000000000000000000011',$,'V',$,$,$,$,$,$);",
      ...[20, 22, 24].map((id) => `#${id}=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('v${id}'),$);`),
      ...[21, 23, 25].map((id) => `#${id}=IFCPROPERTYSET('00000000000000000000${id}',$,'Same',$,(#${id - 1}));`),
      ...[31, 33].map((id) => `#${id}=IFCELEMENTQUANTITY('00000000000000000000${id}',$,'Qto',$,$,());`),
      // Linked as 25, 21, 23 and 33, 31; #44 repeats a link and must not list #21 again.
      "#50=IFCRELDEFINESBYPROPERTIES('0000000000000000000050',$,$,$,(#10,#11),#25);",
      "#40=IFCRELDEFINESBYPROPERTIES('0000000000000000000040',$,$,$,(#10),IFCPROPERTYSETDEFINITIONSET((#21,#23)));",
      "#44=IFCRELDEFINESBYPROPERTIES('0000000000000000000044',$,$,$,(#10),#21);",
      "#52=IFCRELDEFINESBYPROPERTIES('0000000000000000000052',$,$,$,(#10),#33);",
      "#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000042',$,$,$,(#10),#31);",
      'ENDSEC;', 'END-ISO-10303-21;'].join('\n');
    const sourceBuffer = new TextEncoder().encode(source).buffer as ArrayBuffer;
    const fresh = await new IfcParser().parseColumnar(sourceBuffer, { disableWorkerScan: true });
    const buffer = await new BinaryCacheWriter().write(toCacheDataStore(fresh), undefined, sourceBuffer, { includeGeometry: false, omitSourceHash: true });
    const { dataStore } = await decodeCachedMetadata({ buffer, sourceBuffer }, undefined, counting().trace);
    assert.deepEqual(fresh.onDemandPropertyMap?.get(10), [25, 21, 23]);
    assert.deepEqual(dataStore.onDemandPropertyMap?.get(10), [25, 21, 23]);
    assert.deepEqual(dataStore.onDemandPropertyMap?.get(11), [25]);
    assert.deepEqual(fresh.onDemandQuantityMap?.get(10), [33, 31]);
    assert.deepEqual(dataStore.onDemandQuantityMap?.get(10), [33, 31]);
    const values = (store: { getProperties(id: number): Array<{ properties: Array<{ value: unknown }> }> }) => store.getProperties(10).map((set) => set.properties[0]?.value);
    assert.deepEqual(values(dataStore), values(fresh));
    assert.deepEqual(values(dataStore), ['v24', 'v20', 'v22'], 'the values of #25, #21 and #23');
  });

  it('an assignment replaces a map as a plain field', async () => {
    const { trace } = counting();
    const { dataStore } = await decodeCachedMetadata(await entry(), undefined, trace);
    const replacement = new Map([[10, [99]]]);
    dataStore.onDemandPropertyMap = replacement;
    assert.equal(dataStore.onDemandPropertyMap, replacement);
    assert.ok((dataStore.onDemandQuantityMap?.size ?? 0) > 0, 'the others keep their built values');
    assert.ok(Object.keys(dataStore).includes('onDemandMaterialMap'), 'still enumerable (store transport and spreads see it)');
  });

  it('a hit without a source keeps the three keys as own, undefined fields', async () => {
    const { trace, builds } = counting();
    const { buffer } = await entry();
    const { dataStore } = await decodeCachedMetadata({ buffer }, undefined, trace);
    for (const key of ['onDemandPropertyMap', 'onDemandQuantityMap', 'onDemandMaterialMap'] as const) {
      assert.ok(Object.prototype.hasOwnProperty.call(dataStore, key), `${key} is an own field`);
      assert.equal(dataStore[key], undefined);
    }
    assert.equal(builds(), 0);
  });

  it('does not keep the decoded cache entry alive while the maps are unread', async () => {
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc') as () => void;
    const { trace } = counting();
    let entryRef!: WeakRef<ArrayBuffer>;
    let dataStore!: Awaited<ReturnType<typeof decodeCachedMetadata>>['dataStore'];
    await (async () => {
      const { buffer, sourceBuffer } = await entry();
      // A disk-backed entry, as the web cache stores it: the decode materialises its own buffer.
      const decoded = await decodeCachedMetadata({ buffer: new Blob([buffer]), sourceBuffer } as never, undefined, trace);
      entryRef = new WeakRef(decoded.cacheBuffer);
      dataStore = decoded.dataStore;
    })();
    for (let i = 0; i < 10 && entryRef.deref(); i++) { await new Promise((r) => setTimeout(r, 0)); gc(); }
    assert.equal(entryRef.deref(), undefined, 'the decoded entry is collectable while the maps are unread');
    assert.ok((dataStore.onDemandPropertyMap?.size ?? 0) > 0, 'and the maps still build on first read');
  });

  it('a failed build is reported once and leaves the maps absent; property reads fall back', async () => {
    const { trace, builds } = counting();
    const { dataStore } = await decodeCachedMetadata(await entry(), undefined, trace);
    dataStore.relationships.getRelated = () => { throw new Error('corrupt relationship graph'); };
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      assert.doesNotThrow(() => dataStore.getProperties(11));
      assert.equal(dataStore.onDemandPropertyMap, undefined);
      assert.equal(dataStore.onDemandQuantityMap, undefined);
      assert.ok(Object.prototype.hasOwnProperty.call(dataStore, 'onDemandMaterialMap'));
    } finally {
      console.warn = warn;
    }
    assert.equal(builds(), 1, 'tried once, not on every read');
    assert.equal(warnings.length, 1, 'reported once');
  });
});
