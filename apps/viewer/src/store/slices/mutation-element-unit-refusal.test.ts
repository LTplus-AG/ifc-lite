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
import { applyAuthoredDefaults } from '@/lib/commands/modeling/authored-defaults';
import type { AuthoringTransaction } from '@/lib/commands/modeling/types';
import { writeSpaceEnvelope } from '@/lib/rooms/space-envelope-write';
import { modelEditTarget } from './mutation-modelling-records';
import { ensureStoreyPlacement } from './storeyPlacement';

const store = () => useViewerStore.getState();
const [METRE, MILLIMETRE] = WALL_UNITS;

/** Puts the storey of the wall under a second project (#2, unit `own`), next to a first one in `first`. */
const underSecondProject = (own: string, first: string = METRE.unit) => (step: string) => {
  const rewritten = step
    .replace('#1,(#40)', '#2,(#40)')
    .replace(/^#31=.*$/m, () => `#31=${first};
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
      for (const [own, first] of [[MILLIMETRE, METRE], [METRE, MILLIMETRE]]) {
        await seedRectangleWall(own.unit, own.scale, underSecondProject(own.unit, first.unit));
        const result = edit();
        assert.equal(result.ok, false, `${first.unit} first: ${JSON.stringify(result)}`);
        assert.match(result.ok ? '' : result.reason, /length unit/);
        assert.equal(store().mutationViews.get(WALL_MODEL)!.hasPendingChanges(), false);
        assert.equal(store().undoStacks.get(WALL_MODEL)?.length ?? 0, 0);
      }
    });

    it(`${name} works on a wall of a second project in the same length unit`, async () => {
      await seedRectangleWall(METRE.unit, METRE.scale, underSecondProject(METRE.unit));
      const result = edit();
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(store().mutationViews.get(WALL_MODEL)!.hasPendingChanges(), true);
    });
  }
});

const pending = () => store().mutationViews.get(WALL_MODEL)!.hasPendingChanges();
/** Runs `edit` in a file whose second project is in `own`, after `change` to its text. */
const seeded = (own: (typeof WALL_UNITS)[number], change: (step: string) => string) =>
  seedRectangleWall(own.unit, own.scale, (step) => {
    const text = underSecondProject(own.unit)(step), changed = change(text);
    assert.notEqual(changed, text);
    return changed;
  });

describe('other edits in a file with two projects (#14634)', () => {
  const asSpace = (step: string) => step.replace(/#50=IFCWALL\((.*),#80,\$,\.STANDARD\.\);/, '#50=IFCSPACE($1,#80,$,.ELEMENT.,.INTERNAL.,$);');
  const raise = () => writeSpaceEnvelope({ store: store(), api: useViewerStore, batchId: 'b' } as unknown as AuthoringTransaction,
    WALL_MODEL, WALL, { floor: 0, ceiling: [{ a: 0, b: 0, c: 4 }] });

  it('refuses the envelope of a room of a project in another length unit, says why and writes nothing', async () => {
    await seeded(MILLIMETRE, asSpace);
    assert.throws(raise, /length unit/);
    assert.equal(pending(), false);
  });

  it('writes the envelope of a room of a second project in the same length unit', async () => {
    await seeded(METRE, asSpace);
    // A partly loaded model has a stand-in root, and then an edit brings in the storeys of every project.
    const view = store().mutationViews.get(WALL_MODEL)!;
    store().models.get(WALL_MODEL)!.ifcDataStore!.spatialHierarchy!.project.expressId = 0;
    view.setAttribute(WALL, 'Name', 'Edited');
    raise();
    assert.ok(view.getNewEntities().some(({ type }) => type.toUpperCase() === 'IFCEXTRUDEDAREASOLID'));
  });

  const unplaced = (step: string) => step.replace("'L0',$,$,#41,", "'L0',$,$,$,").replace('#41,#52', '$,#52');
  const place = () => {
    const { dataStore, editor } = modelEditTarget(store(), WALL_MODEL)!;
    return ensureStoreyPlacement(dataStore, editor, 40, store().models.get(WALL_MODEL));
  };

  it('places no storey of a project in another length unit', async () => {
    await seeded(MILLIMETRE, unplaced);
    assert.throws(place, /length unit/);
    assert.equal(pending(), false);
  });

  it('places a storey of a second project in the same length unit', async () => {
    await seeded(METRE, unplaced);
    assert.equal(place(), true);
  });

  /** A new wall in the first project, and a layer set on the wall of the second one as the default for walls. */
  const LAYERS = `#90=IFCMATERIALLAYER($,0.3,$,$,$,$,$);
#91=IFCMATERIALLAYERSET((#90),$,$);
#92=IFCRELASSOCIATESMATERIAL('0kTvXnbbzCWw8lcMd1dR4p',$,$,$,(#50),#91);
#95=IFCWALL('3cUkl32yn9qRSPvBJVyWYq',$,'First',$,$,$,$,$,.STANDARD.);
ENDSEC;
END-ISO`;
  const applied = () => {
    store().setAuthoringDefaults({ typeIds: {}, layerSetIds: { wall: { modelId: WALL_MODEL, expressId: 91 } } });
    applyAuthoredDefaults(useViewerStore, WALL_MODEL, [95]);
    return pending();
  };

  for (const [own, takes] of [[MILLIMETRE, false], [METRE, true]] as const) {
    it(`${takes ? 'gives' : 'does not give'} a new wall the default layers of a second project in ${own.name}s`, async () => {
      await seeded(own, (step) => step.replace('ENDSEC;\nEND-ISO', LAYERS));
      assert.equal(applied(), takes);
    });
  }
});
