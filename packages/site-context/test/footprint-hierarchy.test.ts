/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { createFootprintHierarchy, type HierarchyNode } from '../src/footprint-hierarchy.js';

function countedPlans(entries: Array<[string, HierarchyNode]>): {
  plans: ReadonlyMap<string, HierarchyNode>;
  getAccesses(): number;
  resetAccesses(): void;
} {
  const raw = new Map<string, HierarchyNode>(entries);
  let accesses = 0;
  const wrapIterable = <T>(iterable: Iterable<T>): Iterable<T> => ({
    *[Symbol.iterator]() {
      for (const item of iterable) {
        accesses++;
        yield item;
      }
    },
  });
  const plans = new Proxy(raw, {
    get(target, prop) {
      if (prop === 'get') return (key: string) => { accesses++; return target.get(key); };
      if (prop === 'has') return (key: string) => { accesses++; return target.has(key); };
      if (prop === 'values') return () => wrapIterable(target.values());
      if (prop === 'keys') return () => wrapIterable(target.keys());
      if (prop === 'entries') return () => wrapIterable(target.entries());
      if (prop === Symbol.iterator) return () => wrapIterable(target)[Symbol.iterator]();
      if (prop === 'forEach') {
        return (cb: (value: HierarchyNode, key: string, map: Map<string, HierarchyNode>) => void, thisArg?: unknown) => {
          target.forEach((value, key, map) => { accesses++; cb.call(thisArg, value, key, map); });
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return {
    plans,
    getAccesses: () => accesses,
    resetAccesses: () => { accesses = 0; },
  };
}

describe('footprint hierarchy incremental propagation', () => {
  it('bounds cumulative plan accesses linearly across deep all-refused fallback chains', () => {
    for (const n of [32, 64, 128, 256, 512]) {
      const entries: Array<[string, HierarchyNode]> = Array.from({ length: n }, (_, i) => [
        String(i),
        { featureIndex: i, featureId: String(i), hasRequests: true, selectedChildren: i + 1 < n ? [String(i + 1)] : [] },
      ]);
      const { plans, getAccesses, resetAccesses } = countedPlans(entries);
      const hierarchy = createFootprintHierarchy(plans);
      const buildAccesses = getAccesses();
      resetAccesses();

      const extruded = new Map<string, unknown>();
      let ready = hierarchy.settleInitial(extruded);
      let waves = 0;
      while (ready.length > 0) {
        waves++;
        ready = hierarchy.settleWave(ready, extruded);
      }
      const waveAccesses = getAccesses();
      const suppressed = hierarchy.collectSuppressed(extruded);
      const totalAccesses = buildAccesses + getAccesses();

      expect(waves).toBe(n - 1);
      // Incremental parent notification visits each ancestor at most once across all waves (O(V + E), never O(V^2)).
      expect(waveAccesses).toBeLessThanOrEqual(n);
      expect(totalAccesses).toBeLessThanOrEqual(5 * n);
      expect(suppressed.size).toBe(0);
    }
  });

  it('resolves leaf success and root fallback on deep chains with linear plan accesses', () => {
    const n = 256;
    const entries: Array<[string, HierarchyNode]> = Array.from({ length: n }, (_, i) => [
      String(i),
      { featureIndex: i, featureId: String(i), hasRequests: true, selectedChildren: i + 1 < n ? [String(i + 1)] : [] },
    ]);

    // Leaf succeeds in primary: zero fallback waves and all ancestors suppressed.
    const leafCase = countedPlans(entries);
    const leafHierarchy = createFootprintHierarchy(leafCase.plans);
    const leafExtruded = new Map<string, unknown>([[String(n - 1), true]]);
    expect(leafHierarchy.settleInitial(leafExtruded)).toEqual([]);
    const leafSuppressed = leafHierarchy.collectSuppressed(leafExtruded);
    expect(leafSuppressed.size).toBe(n - 1);
    expect(leafSuppressed.has(String(n - 1))).toBe(false);
    expect(leafCase.getAccesses()).toBeLessThanOrEqual(5 * n);

    // Every descendant refused, root succeeds on final wave: linear accesses, zero stray suppressions.
    const rootCase = countedPlans(entries);
    const rootHierarchy = createFootprintHierarchy(rootCase.plans);
    const rootExtruded = new Map<string, unknown>();
    let ready = rootHierarchy.settleInitial(rootExtruded);
    let waves = 0;
    while (ready.length > 0) {
      waves++;
      if (ready.includes('0')) rootExtruded.set('0', true);
      ready = rootHierarchy.settleWave(ready, rootExtruded);
    }
    expect(waves).toBe(n - 1);
    const rootSuppressed = rootHierarchy.collectSuppressed(rootExtruded);
    expect(rootSuppressed.size).toBe(0);
    expect(rootCase.getAccesses()).toBeLessThanOrEqual(5 * n);
  });
});
