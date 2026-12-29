/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { StepTokenizer } from '../src/tokenizer.js';
import { ColumnarParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '../src/columnar-parser.js';
import { COMPLEX_PROPERTY_BUDGET_MARKER, complexPropertyOutputBudget } from '../src/property-complex-value.js';
import { complexPropertyCuts } from '../src/complex-property-store.js';
import { createNamedSetReader, createSourceSetReader } from '../src/named-set-reader.js';

/**
 * #7675, #7718 round-2 review finding 2: the bulk paths (lists, IDS, compare,
 * collab seed, rules) call `extractPropertiesOnDemand` once per entity. With a
 * budget per call, one set shared by N walls was walked N times: 60 walls of
 * an 18.6 KB file held 2.08 GB of heap, 200 walls ran out of memory, and 1000
 * walls (78 KB) built 1.05 GB in 115 s. The store resolves each listing once,
 * against one budget relative to the input, and every wall shares the value.
 */
const WALLS = 1000;

function sharedSetFile(walls: number): string {
  const ids = Array.from({ length: walls }, (_, i) => 100 + i);
  return [
    "#1=IFCPROJECT('Proj0000000000000007675',$,'P',$,$,$,$,$,$);",
    `#20=IFCPROPERTYSINGLEVALUE('Long',$,IFCLABEL('${'u'.repeat(10240)}'),$);`,
    `#22=IFCCOMPLEXPROPERTY('Wide',$,'WideUsage',(${Array(1100).fill('#20').join(',')}));`,
    "#30=IFCPROPERTYSET('Pset0000000000000007678',$,'Pset_Shared',$,(#22));",
    ...ids.map(id => `#${id}=IFCWALL('W${String(id).padStart(21, '0')}',$,'W',$,$,$,$,$,$);`),
    `#40=IFCRELDEFINESBYPROPERTIES('Rel00000000000000007678',$,$,$,(${ids.map(id => `#${id}`).join(',')}),#30);`,
  ].join('\n');
}

async function parse(text: string): Promise<IfcDataStore> {
  const source = new TextEncoder().encode(text);
  const entityRefs = [...new StepTokenizer(source).scanEntitiesFast()].map(ref => ({
    expressId: ref.expressId,
    type: ref.type,
    byteOffset: ref.offset,
    byteLength: ref.length,
    lineNumber: ref.line,
  }));
  return new ColumnarParser().parseLite(source.buffer.slice(0), entityRefs, {});
}

describe('a complex property shared by many entities (#7675)', () => {
  it('is resolved once per store, so retained heap does not grow with the entity count', async () => {
    const text = sharedSetFile(WALLS);
    const store = await parse(text);
    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();
    const retained = Array.from({ length: WALLS }, (_, i) => extractPropertiesOnDemand(store, 100 + i));
    const elapsedMs = performance.now() - started;
    const heapGrowth = process.memoryUsage().heapUsed - heapBefore;

    const first = retained[0][0].properties[0];
    for (const sets of retained) {
      const wide = sets[0].properties[0];
      expect(wide.value).toBe(first.value);
      // The same arrays, not copies: one materialisation for every wall.
      expect(wide.members).toBe(first.members);
      expect(wide.values).toBe(first.values);
    }
    const valueBytes = Buffer.byteLength(String(first.value), 'utf8');
    expect(valueBytes).toBeLessThanOrEqual(complexPropertyOutputBudget(text.length));
    // Was 1.05 GB built over 115 s; one value plus the walls' small entries.
    expect(heapGrowth, `${(heapGrowth / 2 ** 20).toFixed(1)} MiB retained`).toBeLessThan(64 * 2 ** 20);
    expect(elapsedMs).toBeLessThan(10_000);
  });

  it('marks the cut in members and values, and counts it (D3)', async () => {
    const store = await parse(sharedSetFile(3));
    const wide = extractPropertiesOnDemand(store, 100)[0].properties[0];
    expect(String(wide.value).endsWith(COMPLEX_PROPERTY_BUDGET_MARKER)).toBe(true);
    // A member past the cut reads as truncated, not absent.
    expect(wide.values?.at(-1)).toBe(COMPLEX_PROPERTY_BUDGET_MARKER);
    expect(wide.members?.at(-1)).toMatchObject({ name: COMPLEX_PROPERTY_BUDGET_MARKER, value: COMPLEX_PROPERTY_BUDGET_MARKER });
    expect(wide.members!.length).toBeLessThan(1100);
    expect(complexPropertyCuts(store)).toBe(1);
  });

  it('is shared with a reader for one set name, so that a repeated filter does not resolve the model again', async () => {
    const store = await parse(sharedSetFile(3));
    const [set] = extractPropertiesOnDemand(store, 100);
    for (let query = 0; query < 2; query++) {
      const [asked] = createNamedSetReader(store)!.propertySets!(100, set.name);
      expect(asked).toEqual(set);
      expect(asked.properties[0].values).toBe(set.properties[0].values);
    }
  });

  /** Walls 1, 2, ..., each with a property set and a quantity set of every name in its list. */
  const wallsWith = (...walls: string[][]) => parse(["#900=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);", "#901=IFCQUANTITYLENGTH('Q',$,$,1.,$);",
    ...walls.flatMap((names, w) => [
      `#${w + 1}=IFCWALL('W${String(w).padStart(21, '0')}',$,'W',$,$,$,$,$,$);`,
      ...names.flatMap((name, i) => {
        const id = 100 * (w + 1) + 4 * i;
        return [`#${id}=IFCPROPERTYSET('P${String(id).padStart(21, '0')}',$,'${name}',$,(#900));`,
          `#${id + 1}=IFCELEMENTQUANTITY('Q${String(id).padStart(21, '0')}',$,'${name}',$,$,(#901));`,
          `#${id + 2}=IFCRELDEFINESBYPROPERTIES('R${String(id).padStart(21, '0')}',$,$,$,(#${w + 1}),#${id});`,
          `#${id + 3}=IFCRELDEFINESBYPROPERTIES('S${String(id).padStart(21, '0')}',$,$,$,(#${w + 1}),#${id + 1});`];
      }),
    ])].join('\n'));

  it('has a reader of one kind of set, by name or by a test of names, from the file whatever is on the store (#15259)', async () => {
    const names = ['Pset_WallCommon', 'Pset_DoorCommon', 'Other'];
    const store = await wallsWith(names);
    store.getProperties = store.getQuantities = () => [];
    expect(createNamedSetReader(store)).toBeUndefined();
    const properties = createSourceSetReader(store, 'propertySets')!, quantities = createSourceSetReader(store, 'quantitySets')!;
    const common = (name: string) => name.endsWith('Common');
    // Several rounds: whether it looks at the name first depends on the sets before.
    for (let round = 0; round < 6; round++) {
      expect(properties(1, common)).toEqual(extractPropertiesOnDemand(store, 1).slice(0, 2));
      expect(quantities(1, common).map((set) => set.name)).toEqual(names.slice(0, 2));
      for (const read of [properties, quantities]) {
        expect(read(1, 'Other').map((set) => set.name)).toEqual(['Other']);
        expect(read(1, () => true).map((set) => set.name)).toEqual(names);
        expect(read(1, 'Nowhere')).toEqual([]);
        expect(read(2, 'Other')).toEqual([]);
      }
    }
    // Nothing is kept.
    expect(properties(1, 'Other')[0]).not.toBe(properties(1, 'Other')[0]);
  });

  it('gives a set without a GlobalId as a full read does, and its type says so', async () => {
    const store = await parse([
      "#1=IFCWALL('W000000000000000000001',$,'W',$,$,$,$,$,$);",
      "#2=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);", '#3=IFCPROPERTYSET($,$,\'S\',$,(#2));',
      "#4=IFCQUANTITYLENGTH('L',$,$,1.,$);", '#5=IFCELEMENTQUANTITY($,$,\'S\',$,$,(#4));',
      "#6=IFCRELDEFINESBYPROPERTIES('R000000000000000000006',$,$,$,(#1),#3);", "#7=IFCRELDEFINESBYPROPERTIES('R000000000000000000007',$,$,$,(#1),#5);",
    ].join('\n'));
    const [properties] = createSourceSetReader(store, 'propertySets')!(1, 'S'), [quantities] = createSourceSetReader(store, 'quantitySets')!(1, 'S');
    expect(properties).toEqual(extractPropertiesOnDemand(store, 1)[0]);
    expect(quantities).toEqual(extractQuantitiesOnDemand(store, 1)[0]);
    // @ts-expect-error a property set may have no GlobalId
    const ofProperties: string = properties.globalId;
    // @ts-expect-error a quantity set may have none either
    const ofQuantities: string = quantities.globalId;
    expect([ofProperties, ofQuantities]).toEqual([undefined, undefined]);
  });

  it('reads one kind of set without building the map of the other', async () => {
    const store = await wallsWith(['S']);
    Object.defineProperty(store, 'onDemandQuantityMap', { get: () => { throw new Error('built'); } });
    expect(createSourceSetReader(store, 'propertySets')!(1, 'S')).toHaveLength(1);
    store.onDemandPropertyMap = new Map();
    expect(createSourceSetReader(store, 'propertySets')).toBeUndefined();
  });

  it('replaces an out-of-range \\S\\ escape with U+FFFD and passes over it when asking for another set', async () => {
    const store = await wallsWith([`\\S\\${String.fromCodePoint(0x10ffff)}`, 'S'], ['S']);
    expect(extractPropertiesOnDemand(store, 1).map((set) => set.name)).toEqual(['\uFFFD', 'S']);
    const named = createNamedSetReader(store)!;
    for (const read of [named.propertySets!, named.quantitySets!, createSourceSetReader(store, 'propertySets')!, createSourceSetReader(store, 'quantitySets')!]) {
      for (const wall of [1, 2, 2, 2, 1]) expect(read(wall, 'S').map((set) => set.name)).toEqual(['S']);
    }
  });
});
