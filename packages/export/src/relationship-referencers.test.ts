// SPDX-License-Identifier: MPL-2.0
import v8 from 'node:v8';
import vm from 'node:vm';
import { expect, it, vi } from 'vitest';
import {
  IfcParser,
  compressSource,
  compressSourceInPlace,
  sourceBlockStats,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveReferencers, sourceReferencers } from './edit-ownership.js';

const file = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('project',$,'Project',$,$,$,$,$,$);
#2=IFCOPENINGELEMENT('opening',$,$,$,$,$,$,$,.OPENING.);
#3=IFCDOOR('door',$,$,$,$,$,$,$,$,$,$,$,$);
#30=IFCRELVOIDSELEMENT('ignore',$,$,$,#2,#3);
#8=IFCRELFILLSELEMENT('one',$,$,$,#2,#3);
#20=ifcrelfillselement('two',$,'#30',$,#2,#3);
#8=IFCRELFILLSELEMENT('three',$,$,$,#2,#3);
#9=IFCRELFILLSELEMENT('four',$,$,$,#2,#3);
ENDSEC;
END-ISO-10303-21;`;

it('#15259 scoped inverse preserves the full index order and duplicate multiplicity, even with a deferred index', async () => {
  const parsed = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const fill = 'IfcRelFillsElement';
  const view = new MutablePropertyView(null, 'm');
  const refs = [...parsed.entityIndex.byId];
  const split = {
    ...parsed,
    entityIndex: { ...parsed.entityIndex, byId: new Map(refs.filter(([id]) => id !== 9)) },
    deferredEntityIndex: new Map(refs.filter(([id]) => id === 9)),
  };
  for (const store of [parsed, split]) {
    const scoped = sourceReferencers(store, fill);
    const full = sourceReferencers(store);
    const typed = effectiveReferencers(store, view, fill);
    const live = effectiveReferencers(store, view);
    for (const id of [2, 3, 30, 999]) {
      expect(scoped(id)).toEqual(full(id).filter(parent => parent !== 30));
      expect(typed(id)).toEqual(live(id).filter(parent => parent !== 30));
    }
    expect(full(2)).toContain(30);
    expect(scoped(2)).toEqual(store === parsed ? [8, 8, 9, 20] : [8, 20, 9]);
    expect(sourceReferencers(store, 'IFCRELVOIDSELEMENT')(2)).toEqual([30]);
    expect(sourceReferencers(store, 'IFCRELASSOCIATES')(2)).toEqual([]);
  }
});

it('#15259 both readers still work as `map` callbacks, whose index is no class', async () => {
  const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const stores = [await parse(), await parse()];
  for (const [i, referencing] of stores.map(sourceReferencers).entries()) {
    expect(referencing(2)).toEqual(sourceReferencers(stores[i])(2));
    expect(referencing(2)).toContain(30);
  }
  const views = [new MutablePropertyView(null, 'a'), new MutablePropertyView(null, 'b')];
  views[1].deleteEntity(8);
  const live = views.map(effectiveReferencers.bind(null, stores[0]));
  expect(live.map(referencing => referencing(2))).toEqual(views.map(view => effectiveReferencers(stores[0], view)(2)));
  expect(live[1](2)).toEqual([9, 20, 30]);
});

// Declared without the function form, so this file also typechecks against a version that lacks it.
type Lookup = (id: number) => readonly number[];
const sourceBy = sourceReferencers as (store: IfcDataStore, scope?: unknown) => Lookup;
const effectiveBy = effectiveReferencers as (store: IfcDataStore, view: MutablePropertyView, scope?: unknown) => Lookup;

it('#15459 a class test reads only the records it accepts, once per function', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const deferred = {
    ...store,
    entityIndex: { ...store.entityIndex, byId: new Map([...store.entityIndex.byId].filter(([id]) => id !== 9)) },
    deferredEntityIndex: new Map([...store.entityIndex.byId].filter(([id]) => id === 9)),
  };
  const view = new MutablePropertyView(null, 'm');
  for (const model of [store, deferred]) {
    const asked: string[] = [];
    const fills = (type: string) => { asked.push(type); return type === 'IFCRELFILLSELEMENT'; };
    for (const id of [2, 3, 30, 999]) {
      expect(sourceBy(model, fills)(id)).toEqual(sourceReferencers(model, 'IfcRelFillsElement')(id));
      expect(effectiveBy(model, view, fills)(id)).toEqual(effectiveReferencers(model, view, 'IfcRelFillsElement')(id));
    }
    // One answer per class spelling of the file, and none for the repeated lookups.
    expect(asked.filter(type => type === 'IFCOPENINGELEMENT')).toHaveLength(1);
    expect(sourceBy(model, (type: string) => type.startsWith('IFCREL'))(2)).toEqual(sourceReferencers(model)(2));
  }
});

it('#15459 a class test written inline is released while the model stays open', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const scanOnce = () => {
    const inline = (type: string) => type.startsWith('IFCREL');
    expect(sourceBy(store, inline)(2)).toEqual(sourceReferencers(store)(2));
    return new WeakRef(inline);
  };
  const inline = scanOnce();
  v8.setFlagsFromString('--expose-gc');
  const gc: () => void = vm.runInNewContext('gc');
  for (let round = 0; round < 10 && inline.deref(); round++) {
    await new Promise(resolve => setTimeout(resolve, 0)); // a WeakRef holds its target until the current job ends
    gc();
  }
  expect(inline.deref()).toBeUndefined();
  expect(sourceReferencers(store)(2)).toContain(30);
});

it('#15459 block-compressed targeted lookup preserves exact order, duplicates, deferred index, and low inflates', async () => {
  const filler = Array.from({ length: 420 }, (_, i) => {
    const id = 1000 + i * 2;
    return `#${id}=IFCCARTESIANPOINT((${i}.0,0.,0.));\n#${id + 1}=IFCPOLYLOOP((#${id},#${id}));`;
  }).join('\n');
  const big = file.replace('ENDSEC;\nEND-ISO-10303-21;', `${filler}\nENDSEC;\nEND-ISO-10303-21;`);
  const bytes = new TextEncoder().encode(big);
  const resident = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const compressed = await new IfcParser().parseColumnar(bytes.buffer.slice(0), { disableWorkerScan: true });
  const payload = compressSource(compressed.source.materialize(), 512);
  expect(payload.storedMask.length).toBeGreaterThanOrEqual(60);
  expect(compressSourceInPlace(compressed.source, payload)).toBe(true);

  const view = new MutablePropertyView(null, 'm');
  const fill = 'IfcRelFillsElement';
  const pred = (type: string) => type === 'IFCRELFILLSELEMENT';
  for (const id of [2, 3, 30, 999]) {
    expect(sourceReferencers(compressed)(id)).toEqual(sourceReferencers(resident)(id));
    expect(sourceReferencers(compressed, fill)(id)).toEqual(sourceReferencers(resident, fill)(id));
    expect(sourceBy(compressed, pred)(id)).toEqual(sourceReferencers(resident, fill)(id));
    expect(effectiveReferencers(compressed, view)(id)).toEqual(effectiveReferencers(resident, view)(id));
    expect(effectiveReferencers(compressed, view, fill)(id)).toEqual(effectiveReferencers(resident, view, fill)(id));
  }
  expect(sourceReferencers(compressed, fill)(2)).toEqual([8, 8, 9, 20]);
  expect(sourceBlockStats(compressed.source)!.counters.inflates).toBeLessThanOrEqual(15);
});

/** Reads of `size` bytes or more that `run` asks of the source: one per pass over a file, or one per block. */
function wideReads(store: IfcDataStore, size: number, run: () => void): number {
  const slices = vi.spyOn(store.source, 'slice');
  try {
    run();
    return slices.mock.calls.filter(([start, end]) => end - start >= size).length;
  } finally {
    slices.mockRestore();
  }
}

it('#15459 many ids asked one lookup at a time do not each read a large resident file', async () => {
  const points = Array.from({ length: 200 }, (_, i) => 1000 + i);
  const loops = Array.from({ length: 4000 }, (_, i) => `#${5000 + i}=IFCPOLYLOOP((#${points[i % 200]},#${points[(i + 7) % 200]},#${points[(i + 31) % 200]}));`);
  const text = file.replace('ENDSEC;\nEND-ISO', () => `${points.map(id => `#${id}=IFCCARTESIANPOINT((${id}.,0.,0.));`).join('\n')}\n${loops.join('\n')}\n/*${' '.repeat(120_000)}*/\nENDSEC;\nEND-ISO`);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  expect(store.source.byteLength).toBeGreaterThanOrEqual(256 * 1024);
  const view = new MutablePropertyView(null, 'm');
  const passes = wideReads(store, store.source.byteLength, () => {
    points.forEach((id, i) => {
      const holders = loops.flatMap((_, n) => [0, 7, 31].some(step => (n + step) % 200 === i) ? [5000 + n] : []);
      // A new reader for every id, as `retireProductShape` makes them.
      expect(effectiveReferencers(store, view)(id)).toEqual(holders);
    });
  });
  expect(passes).toBeLessThanOrEqual(4);
});

it('#15459 ids named all over a compressed file do not each inflate and read every block', async () => {
  const shared = Array.from({ length: 20 }, (_, i) => 100 + i);
  const loops = Array.from({ length: 400 }, (_, i) => `#${1000 + i}=IFCPOLYLOOP((${shared.map(id => `#${id}`).join()}));`);
  const text = file.replace('ENDSEC;\nEND-ISO', () => `${shared.map(id => `#${id}=IFCCARTESIANPOINT((${id}.,0.,0.));`).join('\n')}\n${loops.join('\n')}\nENDSEC;\nEND-ISO`);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const payload = compressSource(store.source.materialize(), 512);
  expect(compressSourceInPlace(store.source, payload)).toBe(true);
  const view = new MutablePropertyView(null, 'm');
  const everyLoop = loops.map((_, i) => 1000 + i);
  const blocksRead = wideReads(store, 512, () => {
    for (const id of shared) expect(effectiveReferencers(store, view)(id)).toEqual(everyLoop);
  });
  expect(blocksRead).toBeLessThanOrEqual(3 * payload.storedMask.length);
});

it('#15459 large resident source builds and reuses the full reverse index immediately without repeated passes', async () => {
  const longPad = 'a'.repeat(5000);
  const filler = Array.from({ length: 3400 }, (_, i) => {
    const id = 2000 + i * 2;
    return `#${id}=IFCCARTESIANPOINT((${i}.0,1.0,2.0));\n#${id + 1}=IFCPOLYLOOP((#${id},#${id},#${id}));`;
  }).join('\n');
  const extras = [
    `#40=IFCRELVOIDSELEMENT('${longPad}',$,'it''s #2',/* #2 */$,#02,#3);`,
    `#41=IFCRELFILLSELEMENT('string-only',$,'not a ref #2',/* #2 */$,#3,#3);`,
    filler,
  ].join('\n');
  const big = file.replace('ENDSEC;\nEND-ISO-10303-21;', `${extras}\nENDSEC;\nEND-ISO-10303-21;`);
  const bytes = new TextEncoder().encode(big);
  expect(bytes.byteLength).toBeGreaterThanOrEqual(256 * 1024);

  const parsed = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const refs = Array.from(parsed.entityIndex.byId);
  const split = {
    ...parsed,
    entityIndex: { ...parsed.entityIndex, byId: new Map(refs.filter(([id]) => id !== 9 && id !== 40)) },
    deferredEntityIndex: new Map(refs.filter(([id]) => id === 9 || id === 40)),
  };

  // First lookup builds the cached reverse index with zero whole-file targeted scan passes.
  expect(wideReads(parsed, parsed.source.byteLength, () => {
    expect(sourceReferencers(parsed)(2)).toEqual([8, 8, 9, 20, 30, 40]);
  })).toBe(0);

  // Subsequent lookups for other ids and narrowed scopes reuse the cached index with zero source slices.
  const sliceSpy = vi.spyOn(parsed.source, 'slice');
  try {
    expect(sourceReferencers(parsed, 'IfcRelFillsElement')(2)).toEqual([8, 8, 9, 20]);
    expect(sourceReferencers(parsed, 'IfcRelVoidsElement')(2)).toEqual([30, 40]);
    expect(sourceReferencers(parsed)(2000)).toEqual([2001]);
    expect(sourceReferencers(parsed)(2002)).toEqual([2003]);
    expect(sliceSpy.mock.calls.length).toBe(0);
  } finally {
    sliceSpy.mockRestore();
  }

  expect(sourceReferencers(split)(2)).toEqual([8, 20, 30, 9, 40]);
  expect(sourceReferencers(split, 'IfcRelFillsElement')(2)).toEqual([8, 20, 9]);
  expect(sourceReferencers(split, 'IfcRelVoidsElement')(2)).toEqual([30, 40]);

  // Compressed lookup also handles >4 KiB entities, leading zeros, strings/comments, and deferred indexes.
  const compressed = await new IfcParser().parseColumnar(bytes.buffer.slice(0), { disableWorkerScan: true });
  expect(compressSourceInPlace(compressed.source, compressSource(compressed.source.materialize(), 1024))).toBe(true);
  expect(sourceReferencers(compressed)(2)).toEqual([8, 8, 9, 20, 30, 40]);
  expect(sourceReferencers(compressed, 'IfcRelFillsElement')(2)).toEqual([8, 8, 9, 20]);
  expect(sourceReferencers(compressed, 'IfcRelVoidsElement')(2)).toEqual([30, 40]);
});
