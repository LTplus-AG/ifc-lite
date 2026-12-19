/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The merge battery's seeded base model, pinned on its own so the check stays
 * fast: merge-battery.test.ts pins the battery's counts, which take minutes.
 */

import { describe, expect, it } from 'vitest';
import { aabbFromMesh, type Aabb } from '../src/footprint.js';
import { buildBaseModel, mulberry32 } from '../src/merge-battery.js';
import type { EntityState } from '../src/merge-model.js';

/** The battery's default seed (merge-battery.test.ts `SEED`). */
const SEED = 20260724;

describe('buildBaseModel', () => {
  /** Bounds of an entity's single mesh (the base model never cuts or
   *  multi-meshes). */
  const boundsOf = (entity: EntityState): Aabb => aabbFromMesh([...entity.meshes.values()][0]!);

  it('lays out 2 storeys x 12 grid elements, every other one hosting an opening strictly inside it (B4.2; pinned for the #13375 workload move)', () => {
    const base = buildBaseModel(mulberry32(SEED));
    expect(base.storeyIds).toEqual(['S0', 'S1']);

    const entities = [...base.entities.entries()];
    // One mesh each, which keeps merge-model-footprint.ts's multi-mesh host
    // rule (and so the published B4.2 numbers) out of the battery's reach.
    for (const [, entity] of entities) expect(entity.meshes.size).toBe(1);
    const gridElements = entities.filter(([, e]) => e.hostId === undefined);
    const openings = entities.filter(([, e]) => e.hostId !== undefined);
    expect(gridElements).toHaveLength(24);
    expect(openings.map(([id]) => id)).toEqual(
      [0, 1].flatMap((s) => [0, 2, 4, 6, 8, 10].map((e) => `element:${s}-${e}-void`)),
    );

    // 3 m grid, 4 columns, 3 m storeys.
    expect(boundsOf(base.entities.get('element:0-5')!).min).toEqual([3, 3, 0]);
    expect(boundsOf(base.entities.get('element:1-11')!).min).toEqual([9, 6, 3]);

    for (const [id, opening] of openings) {
      expect(opening.ifcType).toBe('IfcOpeningElement');
      expect(opening.hostId).toBe(id.replace(/-void$/, ''));
      const host = base.entities.get(opening.hostId!);
      expect(host).toBeDefined();
      expect(host!.hostId).toBeUndefined();
      expect(opening.storeyId).toBe(host!.storeyId);
      const inner = boundsOf(opening);
      const outer = boundsOf(host!);
      for (const axis of [0, 1] as const) {
        expect(inner.min[axis]).toBeGreaterThan(outer.min[axis]);
        expect(inner.max[axis]).toBeLessThan(outer.max[axis]);
      }
      // Both meshes are flat, on the host's storey plane.
      expect([inner.min[2], inner.max[2]]).toEqual([outer.min[2], outer.max[2]]);
    }
  });
});
