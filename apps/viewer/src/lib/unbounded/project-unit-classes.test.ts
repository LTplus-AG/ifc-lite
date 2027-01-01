/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { requiredModule } from '@/i18n/__tests__/required-module.js';

const classes = () => requiredModule(() => import('./project-unit-classes.js'), 'read-only streaming keeps the unit of each project');
const METRES = { lengthScale: 1, planeAngleToRadians: 1 }, MILLIMETRES = { lengthScale: 0.001, planeAngleToRadians: Math.PI / 180 };

/** 10 and 11 belong to the first project, 20 to 30 and 50 to the second. */
async function units(maxRuns?: number) {
  const { ProductUnits } = await classes();
  return ProductUnits.of({ ids: Uint32Array.of(10, 11, 20, 30, 40, 50), classes: Uint16Array.of(0, 0, 1, 1, 0, 1) }, [METRES, MILLIMETRES], maxRuns);
}

describe('the unit of each element of a streamed file (#14634)', () => {
  it('keeps one entry for each change between projects, and gives the same answer as the scan', async () => {
    const { unitsOfElement } = await classes(), products = (await units())!;
    // 25 and 26 lie between objects of the second project, but no relation names them.
    const seen = [5, 10, 11, 20, 25, 26, 30, 40, 45, 50, 51, 4_000_000_000], scanned = seen.map(id => products.classOf(id));
    assert.deepEqual(scanned, [0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]);
    const projectUnits = products.table();
    assert.deepEqual([[...projectUnits.starts], [...projectUnits.classes]],
      [[20, 25, 27, 40, 50, 51, 52, 4_000_000_000, 4_000_000_001], [1, 0, 1, 0, 1, 0, 1, 0, 1]]);
    assert.deepEqual(seen.map(id => unitsOfElement({ ...METRES, projectUnits }, id)), scanned.map(unit => unit ? MILLIMETRES : METRES));
  });

  it('converts places and points of the other project only, and leaves the scanned arrays alone', async () => {
    const products = (await units())!, scanned = {
      prodIds: Uint32Array.of(10, 20), prodRgba8: Uint32Array.of(1, 1), prodUnresolvedParent: Uint32Array.of(0, 0), prodWorldXyz: Float32Array.of(1, 2, 3, 4000, 5000, 6000),
      prodPoints: Float32Array.from([...Array(9).fill(7), ...Array(9).fill(8000)]),
    };
    const { prodWorldXyz, prodPoints } = products.inFrameUnits(scanned);
    assert.deepEqual([...prodWorldXyz], [1, 2, 3, 4, 5, 6]);
    assert.deepEqual([...prodPoints!], [...Array(9).fill(7), ...Array(9).fill(8)]);
    assert.equal(scanned.prodWorldXyz[3], 4000);
  });

  it('draws a tile of one unit in one piece, and one where projects meet in a piece for each', async () => {
    const { groupByUnits } = await classes(), ids = Uint32Array.of(50, 10, 20), projectUnits = (await units())!.table();
    assert.equal(groupByUnits(ids, METRES)[0]!.productIds, ids);
    assert.deepEqual(groupByUnits(ids, { ...METRES, projectUnits }), [
      { ...MILLIMETRES, productIds: Uint32Array.of(50, 20) }, { ...METRES, productIds: Uint32Array.of(10) },
    ]);
  });

  it('gives up when the projects alternate too often', async () => {
    assert.ok(await units(3));
    assert.equal(await units(2), null);
  });

  it('takes from a saved index only what it can have written', async () => {
    const { restoreUnitClasses, saveUnitClasses } = await classes(), table = (await units())!.table();
    const saved = JSON.parse(JSON.stringify(saveUnitClasses(table))) as ReturnType<typeof saveUnitClasses>;
    assert.deepEqual(restoreUnitClasses(saved, METRES), table);
    for (const damaged of [null, 7, {}, { ...saved, scales: [] }, { ...saved, scales: [METRES, { lengthScale: 0, planeAngleToRadians: 1 }] },
      { ...saved, scales: [METRES] }, { ...saved, starts: saved.starts.slice(1) }, { ...saved, starts: [...saved.starts].reverse() },
      { ...saved, starts: saved.starts.map(id => id - 20.5) }, { ...saved, classes: saved.classes.map(() => -1) },
      { ...saved, scales: [METRES, ...Array<typeof METRES>(2 ** 16).fill(MILLIMETRES)] }]) {
      assert.ok(restoreUnitClasses(damaged, METRES) === null, JSON.stringify(damaged).slice(0, 300));
    }
    assert.equal(restoreUnitClasses(saved, MILLIMETRES), null, 'the first project has the units of the frame');
  });
});
