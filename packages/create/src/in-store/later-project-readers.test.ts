/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Readers of the native toolkit in a file with several projects (#14634).
 * One millimetre model and the same records declared as metres are joined, in
 * both orders. What a reader finds in the later project must be what it finds
 * when that project is alone in its file.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { inMetres, joinProjects, LATER, ownIds } from '../../../parser/test/support/joined-projects.js';
import { parse, session, THIRD_PARTY } from './__test__/storey-fixtures.oracle.js';
import { deriveBaseQuantitySet } from './base-quantities.js';
import { addColumnToStore } from './column.js';
import { extractGridAxesForStorey } from './extract-grids.js';
import { extractWallSegmentsForStorey } from './extract-walls.js';
import { listStoreys } from './generate-spaces-all.js';
import { addGridToStore, rectangularGridAxes } from './grid.js';
import { addHostedElementInStore } from './hosted-element.js';
import { readHostedElementSize } from './hosted-element-edit.js';
import { hostPlanFrame, readHostedFill, readHostedOpeningBatch } from './hosted-fill-read.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { effectiveStoreyElevation } from './room-storey-elevation.js';
import { existingSpaceFootprintsByStorey } from './space-footprints.js';
import { addSpaceToStore } from './space.js';
import { addStairToStore } from './stair.js';
import { readStairDimensions } from './stair-edit.js';
import { storeyFloorWorld } from './storey/storey-floor-frame.js';
import { readStoreyInventory } from './storey/storey-model.js';
import { storeyPlanFrame } from './storey-plan-frame.js';
import { structuralPhysicalAxes } from './structural-check-axes.js';
import { readStructuralDerivationFacts } from './structural-derive-facts.js';
import { addWallToStore } from './wall.js';

/** Level 2 of the fixture: 3000 up, at (4000, 7000) in plan. */
const STOREY = 42;

/** Millimetres: walls, a window, a stair, a column and a grid on that storey, as a file. */
async function millimetreModel(): Promise<string> {
  const s = session(await parse(THIRD_PARTY.replace('#43=IFCCARTESIANPOINT((0.,0.,3000.));', '#43=IFCCARTESIANPOINT((4000.,7000.,3000.));')));
  const anchor = resolveSpatialAnchor(s.store, STOREY, s.view);
  const { wallId } = addWallToStore(s.editor, anchor, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3 });
  addWallToStore(s.editor, anchor, { Start: [5, 0, 0], End: [5, 4, 0], Thickness: 0.2, Height: 3 });
  addHostedElementInStore(s.store, s.editor, wallId, { kind: 'window', params: { Offset: 2, Width: 0.6, Height: 1.2, Sill: 0.9 } });
  addSpaceToStore(s.editor, anchor, { Profile: 'polygon', OuterCurve: [[0.1, 0.1], [4.9, 0.1], [4.9, 3.9]], Position: [0, 0, 0], Height: 2.5, Name: 'Room' });
  addStairToStore(s.editor, anchor, { Position: [1, 1, 0], NumberOfRisers: 10, RiserHeight: 0.17, TreadLength: 0.28, Width: 1.2 });
  addColumnToStore(s.editor, anchor, { Position: [3, 3, 0], Width: 0.3, Depth: 0.3, Height: 3 });
  addGridToStore(s.editor, anchor, { Position: [2, 3, 0], ...rectangularGridAxes({ UOffsets: [0, 6], VOffsets: [0, 4], Overhang: 1 }) });
  return s.text();
}

const viewOf = () => new MutablePropertyView(null, 'm');
/** The first element of `type` in the project whose ids start at `from`. */
const idOf = (store: IfcDataStore, type: string, from: number, last = false): number => {
  const ids = (store.entityIndex.byType.get(type) ?? []).filter(id => Math.floor(id / LATER) * LATER === from);
  const id = last ? ids.at(-1) : ids[0];
  if (id === undefined) throw new Error(`no ${type}`);
  return id;
};

type Reader = [name: string, read: (store: IfcDataStore, from: number) => unknown];

const READERS: Reader[] = [
  ['the plan frame of a storey', (store, from) => storeyPlanFrame(store, from + STOREY)],
  ['the walls of a storey', (store, from) => extractWallSegmentsForStorey(store, from + STOREY).segments],
  ['the grid axes of a storey', (store, from) => extractGridAxesForStorey(store, from + STOREY).axes],
  ['the elevation of a storey', (store, from) => effectiveStoreyElevation(store, viewOf(), from + STOREY)],
  ['the elevation of a storey without a session', (store, from) => effectiveStoreyElevation(store, null, from + STOREY)],
  ['the elevation in the list of storeys', (store, from) => listStoreys(store).find(({ id }) => id === from + STOREY)?.elevation],
  ['the floor of a storey', (store, from) => {
    const inventory = readStoreyInventory(store, viewOf());
    const storey = inventory.storeys.find(({ expressId }) => expressId === from + STOREY);
    return storey && storeyFloorWorld(inventory, storey);
  }],
  ['the rooms of a storey', (store, from) => existingSpaceFootprintsByStorey(store).get(from + STOREY)],
  ['a wall in plan', (store, from) => hostPlanFrame(store, idOf(store, 'IFCWALL', from, true), from + STOREY)],
  ['the place of a window in its wall', (store, from) => readHostedFill(store, idOf(store, 'IFCWINDOW', from))],
  ['the places of several openings', (store, from) => {
    const opening = idOf(store, 'IFCOPENINGELEMENT', from);
    return readHostedOpeningBatch(store, new Set([opening])).get(opening);
  }],
  ['the axis of a column', (store, from) => structuralPhysicalAxes(store).get(idOf(store, 'IFCCOLUMN', from, true))],
  ['the facts for a structural model', (store, from) => {
    const column = idOf(store, 'IFCCOLUMN', from, true);
    return readStructuralDerivationFacts(store, session(store).editor).elements.find(({ expressId }) => expressId === column)?.prism;
  }],
];

/** Readers whose numbers go into an edit, which converts with the unit of the first project. */
const EDIT_READERS: Reader[] = [
  ['the size of a window', (store, from) => readHostedElementSize(store, idOf(store, 'IFCWINDOW', from))],
  ['the dimensions of a stair', (store, from) => readStairDimensions(store, idOf(store, 'IFCSTAIR', from))],
  ['the base quantities of a wall', (store, from) => deriveBaseQuantitySet(store, viewOf(), idOf(store, 'IFCWALL', from))],
];

describe('readers in a file with several projects (#14634)', () => {
  let files: { name: string; alone: IfcDataStore; both: IfcDataStore }[];
  beforeAll(async () => {
    const millimetres = await millimetreModel();
    const metres = inMetres(millimetres);
    files = await Promise.all([['metres', millimetres, metres], ['millimetres', metres, millimetres]].map(async ([name, first, later]) => (
      { name, alone: await parse(later), both: await parse(joinProjects(first, later)) })));
  });

  it.each(READERS)('%s is in the units of its own project', (_name, read) => {
    for (const { name, alone, both } of files) {
      const expected = read(alone, 0);
      expect(expected, name).toBeTruthy();
      expect(expected, name).not.toEqual([]);
      expect(ownIds(read(both, LATER)), name).toEqual(ownIds(expected));
    }
  });

  it.each(EDIT_READERS)('%s is not offered in a unit no edit can write', (_name, read) => {
    for (const { name, alone, both } of files) {
      expect(read(alone, 0), name).toBeTruthy();
      expect(read(both, 0), `${name}, first project`).toBeTruthy();
      expect(read(both, LATER), name).toBeNull();
    }
  });

  it('nothing is measured where the unit of the later project cannot be read', async () => {
    const [{ alone }] = files;
    const text = new TextDecoder().decode(alone.source.slice(0, alone.source.byteLength));
    const broken = text.replace(/IFCUNITASSIGNMENT\(\(#\d+/, 'IFCUNITASSIGNMENT((#999999');
    expect(broken).not.toBe(text);
    const store = await parse(joinProjects(text, broken));
    expect(structuralPhysicalAxes(store).has(idOf(store, 'IFCCOLUMN', LATER, true))).toBe(false);
    expect(structuralPhysicalAxes(store).has(idOf(store, 'IFCCOLUMN', 0, true))).toBe(true);
    expect(storeyPlanFrame(store, LATER + STOREY)).toBeNull();
    expect([STOREY, LATER + STOREY].map(id => effectiveStoreyElevation(store, viewOf(), id))).toEqual([3000, 0]);
    const inventory = readStoreyInventory(store, viewOf());
    const floor = (id: number) => storeyFloorWorld(inventory, inventory.storeys.find(({ expressId }) => expressId === id)!);
    expect(floor(STOREY)).toBeCloseTo(3000, 6);
    expect(() => floor(LATER + STOREY)).toThrow(/length unit/);
    expect(extractGridAxesForStorey(store, LATER + STOREY).axes).toEqual([]);
    expect(extractWallSegmentsForStorey(store, LATER + STOREY).segments).toEqual([]);
    expect([...existingSpaceFootprintsByStorey(store).keys()]).toEqual([STOREY]);
    expect(readHostedFill(store, idOf(store, 'IFCWINDOW', LATER))).toBeNull();
    expect(readHostedFill(store, idOf(store, 'IFCWINDOW', 0))).toBeTruthy();
  });
});
