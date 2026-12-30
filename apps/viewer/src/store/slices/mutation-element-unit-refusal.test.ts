/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A wall of a second project of the file is edited in the length unit of the
 * first (#14634): refused where the two units differ, moved where they agree.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';

const store = () => useViewerStore.getState();
const [METRE, MILLIMETRE] = WALL_UNITS;

/** Puts the storey of the wall under a second project (#2, unit `own`), next to a first one in metres. */
const underSecondProject = (own: string) => (step: string) => {
  const rewritten = step
    .replace('#1,(#40)', '#2,(#40)')
    .replace(/^#31=.*$/m, () => `#31=${METRE.unit};
#2=IFCPROJECT('1YvctVUKr0kugbFTf53O9L',$,'Q',$,$,$,$,(#20),#32);
#32=IFCUNITASSIGNMENT((#33));
#33=${own};`);
  assert.ok(rewritten.includes('#2,(#40)') && rewritten.includes('#33='), 'the fixture was rewritten');
  return rewritten;
};

const EDITS = [
  ['translateEntity', () => store().translateEntity(WALL_MODEL, WALL, [1, 0, 0])],
  ['setEntityPosition', () => store().setEntityPosition(WALL_MODEL, WALL, [5, 0, 0])],
  ['rotateEntity', () => store().rotateEntity(WALL_MODEL, WALL, Math.PI / 2)],
] as const;

describe('placement edits in a file with two projects (#14634)', () => {
  for (const [name, edit] of EDITS) {
    it(`${name} refuses a wall of a project in another length unit and writes nothing`, async () => {
      await seedRectangleWall(MILLIMETRE.unit, MILLIMETRE.scale, underSecondProject(MILLIMETRE.unit));
      const result = edit();
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.match(result.ok ? '' : result.reason, /length unit/);
      assert.equal(store().mutationViews.get(WALL_MODEL)!.hasPendingChanges(), false);
      assert.equal(store().undoStacks.get(WALL_MODEL)?.length ?? 0, 0);
    });

    it(`${name} works on a wall of a second project in the same length unit`, async () => {
      await seedRectangleWall(METRE.unit, METRE.scale, underSecondProject(METRE.unit));
      const result = edit();
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(store().mutationViews.get(WALL_MODEL)!.hasPendingChanges(), true);
    });
  }
});
