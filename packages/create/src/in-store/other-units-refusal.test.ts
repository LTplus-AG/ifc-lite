/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import { describe, expect, it } from 'vitest';
import type { SpatialAnchor } from './anchor.js';
import { copyBatchInStore } from './copy-batch.js';
import { translateProduct } from './edit/placement-core.js';
import { otherUnitsRefusal } from './edit/other-units-refusal.js';
import { setElementSizeInStore } from './element-size-edit.js';
import { transformElementsInStore } from './element-transform-edit.js';
import {
  BUILDING, COVERING, DECLARED_ASSEMBLY, DECLARED_PART, DOOR, idIn, METRE, MILLIMETRE, mixedUnitsFile, mixedUnitsStore, OPENING, openMixed,
  PROJECTION, ROOM, ROOM_COVERING, STOREY, SURFACE_FEATURE, WALL, withLengthUnit,
} from './__test__/mixed-units.oracle.js';
import { projectUnitsInFile, sameUnit } from './project-units-in-file.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { resolveHostAnchor } from './resolve-host.js';
import { addStoreyInStore } from './storey/storey-add.js';
import { applyStoreyLevelEdit } from './storey/storey-level-apply.js';
import { planStoreyLevelEdit } from './storey/storey-level-plan.js';
import { readStoreyInventory } from './storey/storey-model.js';
import { resizeWallInStore } from './wall-size-edit.js';

const REFUSED = /belongs to a project in other units/;

type Session = Awaited<ReturnType<typeof mixedUnitsStore>>;
/** Every way to write a length into the project with index `p`; throws or returns why it is refused. */
const EDITS: [string, (s: Session, p: number) => unknown][] = [
  ['a new element on its storey', ({ store, view }, p) => resolveSpatialAnchor(store, idIn(p, STOREY), view) satisfies SpatialAnchor],
  ['a new opening in its wall', ({ store, view }, p) => resolveHostAnchor(store, idIn(p, WALL), view)],
  ['a move', ({ store, view, editor }, p) => translateProduct(store, view, editor, idIn(p, WALL), [1, 0, 0])],
  ['a transform', ({ store, view, editor }, p) => transformElementsInStore({
    dataStore: store, view, editor, selected: [idIn(p, WALL)], op: { kind: 'move', delta: [1, 0] },
  })],
  ['a thickness', ({ store, view, editor }, p) => setElementSizeInStore({ dataStore: store, view, editor }, idIn(p, WALL), { kind: 'wall', thickness: 0.5 })],
  ['a wall length', ({ store, view, editor }, p) => resizeWallInStore({ dataStore: store, view, editor }, idIn(p, WALL), [0, 0, 0], [6, 0, 0])],
  ['a copy', ({ store, editor }, p) => copyBatchInStore(store, editor, [idIn(p, WALL)], [{ offset: [1, 0, 0] }])],
  ['a storey level', ({ store, editor }, p) => applyStoreyLevelEdit(store, editor, { kind: 'elevation', storeyId: idIn(p, STOREY), Elevation: 1 })],
  ['a new storey', ({ store, editor }, p) => addStoreyInStore(store, editor, { Name: 'N', Elevation: 9, buildingId: idIn(p, BUILDING) })],
];

/** The reason an edit gives, thrown or returned; '' when it went through or had another. */
function refusalOf(edit: () => unknown): string {
  try {
    const outcome = edit() as { ok?: boolean; reason?: string } | undefined;
    return outcome?.ok === false ? outcome.reason ?? '' : '';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe('geometry edits in a project with other units than the first (#14634)', () => {
  for (const [name, edit] of EDITS) {
    it(`refuses ${name} and writes nothing`, async () => {
      const session = await mixedUnitsStore([METRE, MILLIMETRE]);
      expect(refusalOf(() => edit(session, 1))).toMatch(REFUSED);
      expect(session.view.getMutations()).toEqual([]);
      expect(session.view.getNewEntities()).toEqual([]);
    });

    it(`does not refuse ${name} for its units in the first project, nor where all units are equal`, async () => {
      const [mixed, equal] = [await mixedUnitsStore([METRE, MILLIMETRE]), await mixedUnitsStore([MILLIMETRE, MILLIMETRE])];
      expect(refusalOf(() => edit(mixed, 0))).not.toMatch(REFUSED);
      expect(refusalOf(() => edit(equal, 1))).not.toMatch(REFUSED);
    });
  }

  it('names the units in the reviewed plan of a storey level already', async () => {
    const { store, view } = await mixedUnitsStore([METRE, MILLIMETRE]);
    const refusals = (p: number) => planStoreyLevelEdit(readStoreyInventory(store, view), { kind: 'elevation', storeyId: idIn(p, STOREY), Elevation: 1 })
      .refusals.map((refusal) => refusal.message).join();
    expect(refusals(1)).toMatch(REFUSED);
    expect(refusals(0)).not.toMatch(REFUSED);
  });

  it('takes openings, features and coverings from their host, and what stands nowhere from its declaration', async () => {
    const { store, view } = await mixedUnitsStore([MILLIMETRE, METRE]);
    for (const offset of [WALL, OPENING, DOOR, STOREY, BUILDING, COVERING, SURFACE_FEATURE, PROJECTION, ROOM_COVERING, DECLARED_ASSEMBLY, DECLARED_PART]) {
      expect(otherUnitsRefusal(store, view, [idIn(1, offset)]), `+${offset}`).toMatch(REFUSED);
      expect(otherUnitsRefusal(store, view, [idIn(0, offset)]), `+${offset}`).toBeNull();
    }
    expect(otherUnitsRefusal(store, view, [idIn(0, WALL), idIn(1, WALL)])).toContain(`#${idIn(1, WALL)} `);
  });

  it('refuses a covering on a wall and a room when either is in other units, whichever relationship comes first', async () => {
    const [covering, onWall, inRoom] = [9000, 9001, 9002];
    for (const [wallIn, roomIn] of [[0, 1], [1, 0], [0, 0]] as const) {
      const relationships = [
        `#${onWall}=IFCRELCOVERSBLDGELEMENTS('${'1'.padStart(22, '9')}',$,$,$,#${idIn(wallIn, WALL)},(#${covering}));`,
        `#${inRoom}=IFCRELCOVERSSPACES('${'2'.padStart(22, '9')}',$,$,$,#${idIn(roomIn, ROOM)},(#${covering}));`,
      ];
      for (const inOrder of [relationships, [...relationships].reverse()]) {
        const lines = [`#${covering}=IFCCOVERING('${'0'.padStart(22, '9')}',$,'C',$,$,#${idIn(0, 11)},$,$,$);`, ...inOrder];
        const { store, view } = await openMixed(mixedUnitsFile([METRE, MILLIMETRE]).replace('\nENDSEC;\nEND-ISO', `\n${lines.join('\n')}\nENDSEC;\nEND-ISO`));
        expect(store.relationships.getRelated(covering, RelationshipType.CoversBldgElements, 'inverse')).toEqual([idIn(wallIn, WALL)]);
        expect(store.relationships.getRelated(covering, RelationshipType.CoversSpaces, 'inverse')).toEqual([idIn(roomIn, ROOM)]);
        const refusal = otherUnitsRefusal(store, view, [covering]);
        if (wallIn === roomIn) expect(refusal).toBeNull();
        else expect(refusal, `wall in ${wallIn}, first ${inOrder[0]}`).toMatch(REFUSED);
      }
    }
  });

  it('refuses units a reader would call one but the engine draws apart', async () => {
    const refusalAt = async (metres: string) => {
      const { store, view } = await openMixed(withLengthUnit(mixedUnitsFile([METRE, METRE]), 1, metres));
      const [first, second] = projectUnitsInFile(store).map(({ units }) => units.length);
      expect(sameUnit('length', first, second), metres).toBe(true);
      return otherUnitsRefusal(store, view, [idIn(1, WALL)]);
    };
    // 0.5 mm in a kilometre, and only another rounding of the same factor.
    expect(await refusalAt('1.0000005')).toMatch(REFUSED);
    expect(await refusalAt('1.000000001')).toBeNull();
  });
});
