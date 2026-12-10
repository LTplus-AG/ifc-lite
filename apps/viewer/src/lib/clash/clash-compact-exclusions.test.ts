/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { isExcluded, qualifiedKey, type ClashElement } from '@ifc-lite/clash';
import { buildStepExclusions } from '@ifc-lite/clash/step';
import { CompactStepExclusions } from './clash-compact-exclusions';

function mockStore(edges: {
  forward: Record<string, number[]>;
  inverse: Record<string, number[]>;
}): IfcDataStore {
  return {
    relationships: {
      getRelated(id: number, type: number, dir: 'forward' | 'inverse') {
        const key = `${id}:${type}`;
        return (dir === 'forward' ? edges.forward[key] : edges.inverse[key]) ?? [];
      },
    },
  } as IfcDataStore;
}

describe('CompactStepExclusions — 100% parity with buildStepExclusions', () => {
  it('matches host->unmeshed-opening->filler, multi-parent aggregates, and repeated GlobalId aliasing', async () => {
    const V = RelationshipType.VoidsElement;
    const F = RelationshipType.FillsElement;
    const A = RelationshipType.Aggregates;

    // 1 = wall (host), 2 = unmeshed opening (NOT in surviving map!), 3 = door (filler)
    // 10, 11, 12 = aggregate children; 11 has TWO inverse parents (100, 200), while 12 has first parent 200!
    // 30 = unrelated flat element sharing repeated GlobalId 'DUP_GUID' with 3 (door)
    const store = mockStore({
      forward: {
        [`1:${V}`]: [2],
        [`2:${F}`]: [3],
        [`100:${A}`]: [10, 11],
        [`200:${A}`]: [11, 12],
      },
      inverse: {
        [`10:${A}`]: [100],
        [`11:${A}`]: [100, 200],
        [`12:${A}`]: [200],
      },
    });

    const surviving = new Map<number, string[]>([
      [1, ['WALL_1']],
      [3, ['DUP_GUID']],
      [10, ['CHILD_10']],
      [11, ['CHILD_11']],
      [12, ['CHILD_12']],
      [30, ['DUP_GUID']], // Repeated GlobalId on unrelated expressId!
      [40, ['OTHER_40']],
    ]);

    const byExpressId = new Map<number, ClashElement[]>(
      [...surviving.entries()].map(([ref, keys]) => [
        ref,
        keys.map((key) => ({
          model: 'm1', key, ref, tag: 'IfcWall',
          bounds: { min: [0, 0, 0], max: [1, 1, 1] },
          positions: new Float32Array(0),
          indices: new Uint32Array(0),
        })),
      ]),
    );

    const legacy = buildStepExclusions(store, byExpressId);
    const compact = new CompactStepExclusions();
    compact.addModel('m1', store, surviving);

    const allRefs = [...surviving.entries()].flatMap(([ref, keys]) =>
      keys.map((key) => ({ ref, key })),
    );

    for (const a of allRefs) {
      for (const b of allRefs) {
        if (a.ref === b.ref) continue;
        const expected = isExcluded(legacy, qualifiedKey('m1', a.key), qualifiedKey('m1', b.key));
        const actual = compact.isExcluded('m1', a.key, a.ref, 'm1', b.key, b.ref);
        assert.equal(actual, expected, `mismatch for (${a.ref}:${a.key}, ${b.ref}:${b.key})`);
      }
    }

    // Explicitly pin empty openings, multi-parent aggregates, and GlobalId aliasing:
    // 1. Host (1) vs filler (3) through unmeshed opening (2) -> excluded!
    assert.equal(compact.isExcluded('m1', 'WALL_1', 1, 'm1', 'DUP_GUID', 3), true);
    // 2. Multi-parent child (11, first parent 100) vs sibling via second parent 200 (12, first parent 200) -> excluded!
    assert.equal(compact.isExcluded('m1', 'CHILD_11', 11, 'm1', 'CHILD_12', 12), true);
    // 3. Repeated GlobalId aliasing: unrelated ref 30 shares 'DUP_GUID' with door 3 -> aliases host (1) exclusion!
    assert.equal(compact.isExcluded('m1', 'WALL_1', 1, 'm1', 'DUP_GUID', 30), true);
    // 4. Unrelated pair -> NOT excluded
    assert.equal(compact.isExcluded('m1', 'WALL_1', 1, 'm1', 'OTHER_40', 40), false);
    // 5. Lazy legacy materialization matches legacy set identically
    assert.deepEqual([...compact.toLegacyExclusionSet()].sort(), [...legacy].sort());

    // 6. addModelSliced fails immediately on a pre-aborted AbortSignal even for small models
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => compact.addModelSliced('m2', store, surviving, ac.signal), { name: 'AbortError' });
  });
});
