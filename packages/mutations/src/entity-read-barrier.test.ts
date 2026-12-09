// SPDX-License-Identifier: MPL-2.0
import { expect, it, vi } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';
import { NewEntityMap } from './new-entity-map.js';
import { observeEntityAttributes, readEntitySnapshot } from './entity-read-barrier.js';
import type { NewEntity } from './types.js';

it('#12459, #12460, #12461 snapshots carry entity data without live Map metadata that WebKit clones', () => {
  const view = new MutablePropertyView(null, 'inspection');
  view.setAttribute(42, 'Name', 'Edited wall', 'Old wall');
  const point = view.createEntity('IfcCartesianPoint', [[1, 2, 3]]);
  const clone = globalThis.structuredClone;
  const cloneSpy = vi.spyOn(globalThis, 'structuredClone').mockImplementation((value, options) => {
    if (value && typeof value === 'object') {
      for (const field of Object.values(value)) {
        if (field instanceof Map) expect(Object.keys(field)).toEqual([]);
      }
    }
    return clone(value, options);
  });

  const snapshot = (() => {
    try { return view.snapshotForInspection(); }
    finally { cloneSpy.mockRestore(); }
  })();
  view.setAttribute(42, 'Name', 'Later edit', 'Edited wall');
  point.attributes[0] = [4, 5, 6];
  expect(snapshot.getNewEntity(point.expressId)?.attributes).toEqual([[1, 2, 3]]);
  expect(snapshot.getAttributeMutationsForEntity(42)).toEqual([{ name: 'Name', value: 'Edited wall' }]);
});

it('#8452 keeps the number of retained attribute accessor functions independent of authored row count', () => {
  const view = new MutablePropertyView(null, 'accessor-budget');
  const getters = new Set<unknown>(), setters = new Set<unknown>();
  for (let i = 0; i < 1000; i++) {
    const row = view.createEntity('IfcCartesianPoint', [[i, 0, 0]]);
    const descriptor = Object.getOwnPropertyDescriptor(row, 'attributes')!;
    getters.add(descriptor.get); setters.add(descriptor.set);
    expect(structuredClone(row).attributes).toEqual([[i, 0, 0]]);
  }
  // An allocation invariant: no getter/setter closure retained per IFC record.
  expect(getters.size).toBe(1); expect(setters.size).toBe(1);
});

it('#8452 notifies every owning map when one row is shared, invalidating borrowed arrays and reference buckets', () => {
  const row: NewEntity = { expressId: 1, type: 'IfcRelAggregates', attributes: [null, null, null, null, '#10', ['#20']] };
  const a = new NewEntityMap([[1, row]]), b = new NewEntityMap([[1, row]]);
  const before = readEntitySnapshot(row);
  row.attributes[4] = '#30';
  expect(readEntitySnapshot(row).attributes[4]).toBe('#30');
  expect(before.attributes[4]).toBe('#10');
  for (const map of [a, b]) {
    expect([...map.referencing(10)]).toEqual([]);
    expect([...map.referencing(30)].map(item => item.expressId)).toEqual([1]);
  }
});

it('#8452 preserves caller accessor descriptors and nonwritable data while observing attributes', () => {
  const row: NewEntity = { expressId: 1, type: 'IfcCartesianPoint', attributes: [] };
  let data: NewEntity['attributes'] = [[1, 2, 3]], reads = 0, writes = 0;
  Object.defineProperty(row, 'attributes', { configurable: true, enumerable: true,
    get() { expect(this).toBe(row); reads++; return data; },
    set(next: NewEntity['attributes']) { expect(this).toBe(row); writes++; data = next; },
  });
  let exposed = 0;
  observeEntityAttributes(row, () => { exposed++; });
  expect(exposed).toBe(1); // #10420 caller getters can change before any external read.
  row.attributes = [[4, 5, 6]];
  expect(row.attributes).toEqual([[4, 5, 6]]);
  expect(writes).toBe(1); expect(reads).toBeGreaterThan(0); expect(exposed).toBe(3);
  const fixed: NewEntity = { expressId: 2, type: 'IfcCartesianPoint', attributes: [] };
  Object.defineProperty(fixed, 'attributes', { value: [[7, 8, 9]], writable: false, configurable: true });
  observeEntityAttributes(fixed, () => { exposed++; });
  expect(() => { fixed.attributes = []; }).toThrow(TypeError);
  expect(structuredClone(fixed).attributes).toEqual([[7, 8, 9]]);
});

it('#8452 evicts cold borrowed copies without changing a held snapshot or a mutable source alias', () => {
  const first: NewEntity = { expressId: 1, type: 'IfcCartesianPoint', attributes: [[1, 2, 3]] };
  const notify = () => {};
  observeEntityAttributes(first, notify);
  const held = readEntitySnapshot(first);
  // The memo has a finite 64K-row budget, independent of session size.
  for (let i = 0; i < 65_536; i++) {
    const row: NewEntity = { expressId: i + 2, type: 'IfcCartesianPoint', attributes: [[i, 0, 0]] };
    observeEntityAttributes(row, notify); readEntitySnapshot(row);
  }
  const again = readEntitySnapshot(first);
  expect(again).not.toBe(held);
  expect(again).toEqual(held);
  first.attributes[0] = [4, 5, 6];
  expect(held.attributes).toEqual([[1, 2, 3]]);
  expect(readEntitySnapshot(first).attributes).toEqual([[4, 5, 6]]);
});

it('#8452 rereads a caller accessor whose value changes independently of the observed setter', () => {
  let attributes: NewEntity['attributes'] = [[1, 2, 3]];
  const row: NewEntity = { expressId: 1, type: 'IfcCartesianPoint', attributes: [] };
  Object.defineProperty(row, 'attributes', { configurable: true, enumerable: true, get() { return attributes; } });
  observeEntityAttributes(row, () => {});
  const held = readEntitySnapshot(row);
  attributes = [[4, 5, 6]];
  expect(readEntitySnapshot(row).attributes).toEqual([[4, 5, 6]]);
  expect(held.attributes).toEqual([[1, 2, 3]]);
});


it('#8452 keeps record-owned barriers out of clones and does not inherit another record barrier', () => {
  const original: NewEntity = { expressId: 1, type: 'IfcCartesianPoint', attributes: [[1, 2, 3]] };
  let originalExposures = 0, cloneExposures = 0;
  observeEntityAttributes(original, () => { originalExposures++; });
  const clone = structuredClone(original);
  const spread = { ...original };
  const before = originalExposures;
  observeEntityAttributes(clone, () => { cloneExposures++; });
  const held = readEntitySnapshot(clone);
  clone.attributes[0] = [4, 5, 6];
  expect(readEntitySnapshot(clone).attributes).toEqual([[4, 5, 6]]);
  expect(held.attributes).toEqual([[1, 2, 3]]);
  expect(originalExposures).toBe(before);
  expect(cloneExposures).toBe(1);
  expect(spread).toEqual({ expressId: 1, type: 'IfcCartesianPoint', attributes: [[1, 2, 3]] });
  expect(Object.keys(original)).toEqual(['expressId', 'type', 'attributes']);
  const child: NewEntity = Object.create(original);
  Object.defineProperty(child, 'attributes', { value: [[7, 8, 9]], configurable: true, enumerable: true });
  let childExposures = 0;
  observeEntityAttributes(child, () => { childExposures++; });
  expect(child.attributes).toEqual([[7, 8, 9]]);
  expect(childExposures).toBe(1);
  expect(originalExposures).toBe(before);
});


it('#8452 observes fresh rows without inserting into a process-wide weak table', () => {
  const rows: NewEntity[] = Array.from({ length: 1000 }, (_, i) => ({
    expressId: i + 1, type: 'IfcCartesianPoint', attributes: [[i, 0, 0]],
  }));
  const original = WeakMap.prototype.set;
  let insertions = 0;
  WeakMap.prototype.set = function<K extends WeakKey, V>(this: WeakMap<K, V>, key: K, value: V): WeakMap<K, V> {
    insertions++;
    return original.call(this, key, value);
  };
  try { for (const row of rows) observeEntityAttributes(row, () => {}); }
  finally { WeakMap.prototype.set = original; }
  // The bounded first edit must not maintain a table containing all old rows.
  expect(insertions).toBe(0);
});
