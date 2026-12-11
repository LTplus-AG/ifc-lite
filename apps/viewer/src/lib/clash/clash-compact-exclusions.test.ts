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
  it('matches host->unmeshed-opening->filler, first-parent aggregate symmetry, and repeated GlobalId aliasing', async () => {
    const V = RelationshipType.VoidsElement;
    const F = RelationshipType.FillsElement;
    const A = RelationshipType.Aggregates;

    // 1 = wall (host), 2 = unmeshed opening, 3 = door (filler)
    // 10/11/12/13/50 = aggregate children mirroring EntityNode.decomposedBy() (first inverse parent only):
    //   11 lists [100, 200], 12 lists [200] (asymmetric match via 200), 13 lists [300, 200] (neither lists 200 first -> false)
    //   50 has 2 instanced occurrence keys ['INST_A', 'INST_B'] (must not self-exclude under parent 100)
    // 30 = unrelated flat element sharing repeated GlobalId 'DUP_GUID' with 3 (door)
    const store = mockStore({
      forward: {
        [`1:${V}`]: [2],
        [`2:${F}`]: [3],
        [`100:${A}`]: [10, 11, 50],
        [`200:${A}`]: [11, 12, 13],
        [`300:${A}`]: [13],
      },
      inverse: {
        [`10:${A}`]: [100],
        [`11:${A}`]: [100, 200],
        [`12:${A}`]: [200],
        [`13:${A}`]: [300, 200],
        [`50:${A}`]: [100],
      },
    });

    const surviving = new Map<number, string[]>([
      [1, ['WALL_1']],
      [3, ['DUP_GUID']],
      [10, ['CHILD_10']],
      [11, ['CHILD_11']],
      [12, ['CHILD_12']],
      [13, ['CHILD_13']],
      [50, ['INST_A', 'INST_B']],
      [30, ['DUP_GUID']],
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
        if (a.ref === b.ref && a.key === b.key) continue;
        const expected = isExcluded(legacy, qualifiedKey('m1', a.key), qualifiedKey('m1', b.key));
        const actual = compact.isExcluded('m1', a.key, a.ref, 'm1', b.key, b.ref);
        assert.equal(actual, expected, `mismatch for (${a.ref}:${a.key}, ${b.ref}:${b.key})`);
      }
    }

    assert.equal(compact.isExcluded('m1', 'WALL_1', 1, 'm1', 'DUP_GUID', 3), true);
    assert.equal(compact.isExcluded('m1', 'CHILD_11', 11, 'm1', 'CHILD_12', 12), true);
    assert.equal(compact.isExcluded('m1', 'CHILD_11', 11, 'm1', 'CHILD_13', 13), false);
    assert.equal(compact.isExcluded('m1', 'INST_A', 50, 'm1', 'INST_B', 50), false);
    assert.equal(compact.isExcluded('m1', 'INST_A', 50, 'm1', 'CHILD_10', 10), true);
    assert.equal(compact.isExcluded('m1', 'WALL_1', 1, 'm1', 'DUP_GUID', 30), true);
    assert.equal(compact.isExcluded('m1', 'WALL_1', 1, 'm1', 'OTHER_40', 40), false);
    assert.deepEqual([...compact.toLegacyExclusionSet()].sort(), [...legacy].sort());

    // 2,000 unrelated refs sharing one key stay O(1) at registration and query.
    const mass = new Map<number, string[]>();
    for (let id = 1000; id < 3000; id += 1) mass.set(id, ['DUP_MASS']);
    compact.addModel('m-mass', mockStore({ forward: {}, inverse: {} }), mass);
    assert.equal(compact.isExcluded('m-mass', 'DUP_MASS', 1000, 'm-mass', 'DUP_MASS', 1001), false);

    // 800 host x 800 filler occurrence keys index linearly (no 640k Cartesian key-pair expansion) and share-key voids work.
    const vfKeysA = Array.from({ length: 800 }, (_, i) => `H_${i}`);
    const vfKeysB = Array.from({ length: 800 }, (_, i) => `F_${i}`);
    vfKeysA.push('SHARED_VF'); vfKeysB.push('SHARED_VF');
    const vfStore = mockStore({ forward: { [`1:${V}`]: [2], [`2:${F}`]: [3] }, inverse: {} });
    await compact.addModelSliced('m-vf', vfStore, new Map([[1, vfKeysA], [3, vfKeysB]]));
    assert.equal(compact.isExcluded('m-vf', 'H_0', 1, 'm-vf', 'F_799', 3), true);
    assert.equal(compact.isExcluded('m-vf', 'H_0', 1, 'm-vf', 'H_799', 1), false);
    assert.equal(compact.isExcluded('m-vf', 'F_0', 3, 'm-vf', 'F_799', 3), false);
    assert.equal(compact.isExcluded('m-vf', 'SHARED_VF', 1, 'm-vf', 'SHARED_VF', 3), true);

    // addModelSliced fails immediately on a pre-aborted AbortSignal even for small models.
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => compact.addModelSliced('m2', store, surviving, ac.signal), { name: 'AbortError' });
  });
});
