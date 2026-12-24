/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer's geometry edits in a file whose projects have different units
 * (#14634): an edit converts with the first project's unit, so it is refused
 * for the other projects' elements, and nothing is written.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { runTransaction } from '@/lib/commands/modeling/transaction';
import type { ModelingCommand } from '@/lib/commands/modeling/types';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { idIn, METRE, MILLIMETRE, mixedUnitsStore, STOREY, WALL } from '../../../../../packages/create/src/in-store/__test__/mixed-units.oracle';
import { setElementProfile } from './mutation-element-profile.js';

const MODEL = 'mixed-units';
const REFUSED = /belongs to a project in other units/;
const store = useViewerStore.getState;
let view: MutablePropertyView;

beforeEach(async () => {
  const mixed = await mixedUnitsStore([METRE, MILLIMETRE]);
  view = mixed.view;
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const geometryResult: GeometryResult = {
    meshes: [], totalTriangles: 0, totalVertices: 0,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false },
  };
  const model: FederatedModel = { ...fixtureModel(MODEL), ifcDataStore: mixed.store, geometryResult };
  useViewerStore.setState({
    ...fixtureModels(model), geometryResult, editEnabled: true,
    mutationViews: new Map([[MODEL, view]]), storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(),
  });
});

const EDITS: [string, (project: number) => { ok: boolean; reason?: string } | { error: string } | { expressId: number }][] = [
  ['move', (p) => store().translateEntity(MODEL, idIn(p, WALL), [1, 0, 0])],
  ['position', (p) => store().setEntityPosition(MODEL, idIn(p, WALL), [1, 0, 0])],
  ['turn', (p) => store().rotateEntity(MODEL, idIn(p, WALL), 0.5)],
  ['profile', (p) => setElementProfile(store, MODEL, idIn(p, WALL), { Type: 'Rectangle', XDim: 1, YDim: 1 })],
  ['new wall', (p) => store().addWall(MODEL, idIn(p, STOREY), { Start: [0, 5, 0], End: [4, 5, 0], Thickness: 0.2, Height: 3 })],
];

const reasonOf = (outcome: ReturnType<(typeof EDITS)[number][1]>) =>
  ('error' in outcome ? outcome.error : 'reason' in outcome ? outcome.reason : undefined) ?? '';

describe('geometry edits in a file with projects in different units (#14634)', () => {
  for (const [name, edit] of EDITS) {
    it(`${name}: refused in the second project, not in the first`, () => {
      assert.match(reasonOf(edit(1)), REFUSED);
      assert.deepEqual(view.getMutations(), []);
      assert.doesNotMatch(reasonOf(edit(0)), REFUSED);
    });
  }

  it('says so in the chosen language where the viewer itself refuses', () => {
    const expected = { labelKey: 'editRefusal.otherUnits', params: { id: idIn(1, WALL) } };
    for (const [name, edit] of EDITS.slice(0, 4)) {
      const outcome = edit(1);
      assert.deepEqual('message' in outcome ? outcome.message : undefined, expected, name);
    }
  });

  it('reverts a command that touched an element of the second project', () => {
    const command = (project: number): ModelingCommand => ({
      id: 'test.units', labelKey: 'modelingCommand.closeAria', hud: {}, snap: 'modeling',
      init: () => null, pointerMove: (g) => g, pointerDown: (g) => g,
      commit: (_g, tx) => {
        tx.store.setProperty(MODEL, idIn(project, WALL), 'Pset_Test', 'A', 'a');
        return { created: [], deleted: [], remesh: [idIn(project, WALL)] };
      },
    });
    const run = (project: number) => runTransaction(useViewerStore, command(project), null, { get: store, modelId: MODEL, storeyId: null, workplane: null });
    const refused = run(1);
    assert.ok(!refused.ok);
    assert.match(refused.reason, REFUSED);
    assert.equal(refused.message?.labelKey, 'editRefusal.otherUnits');
    assert.equal(store().undoStacks.get(MODEL)?.length ?? 0, 0);
    assert.equal(run(0).ok, true);
  });
});
