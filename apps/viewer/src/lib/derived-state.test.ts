/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { EntityExtractor } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { rectangularGridAxes, transformElementsInStore } from '@ifc-lite/create';
import { useViewerStore } from '@/store';
import { MODEL_ID, STOREY, UPPER_STOREY, fixtureStep, seedModelingSession } from '@/test/modeling-session-fixture';
import { modelEditTarget, recordModellingEdit, recordModellingCommit } from '@/store/slices/mutation-modelling-records';
import { addGridIn } from '@/store/slices/mutation-curtain-grid';
import { effectiveSpatialProject } from '@/components/viewer/hierarchy/effectiveStoreyNodes';
import { modelStoreys } from '@/lib/commands/modeling/workspace-storeys';
import { storeyAttachmentDisplay } from '@/lib/actions/storey-attachment-display';
import { storeyGridAxes } from '@/lib/snap/sources/ifc-grid-store';
import { storeyWallAxes } from '@/lib/snap/sources/semantic-walls';
import { setRequestRemesh } from '@/lib/commands/modeling/transaction';

let restore = () => {};
let column: number;
beforeEach(async () => {
  await seedModelingSession();
  restore = setRequestRemesh(() => {});
  const made = useViewerStore.getState().addColumn(MODEL_ID, STOREY, { Position: [1, 1, 0], Width: 0.3, Depth: 0.3, Height: 3 });
  assert.ok('expressId' in made);
  column = made.expressId;
  const grid = addGridIn(useViewerStore, MODEL_ID, STOREY, { Position: [0, 0, 0], ...rectangularGridAxes({ UOffsets: [0, 6], VOffsets: [0, 4] }) });
  assert.ok('expressId' in grid);
});
afterEach(() => { restore(); mock.restoreAll(); });
const target = () => modelEditTarget(useViewerStore.getState(), MODEL_ID)!;
const grids = () => { const t = target(); return storeyGridAxes(t.dataStore, t.view, STOREY); };
const walls = () => { const t = target(); return storeyWallAxes(t.dataStore, t.view, STOREY); };
const levels = () => modelStoreys(useViewerStore.getState(), MODEL_ID);
const spatial = () => { const t = target(); return effectiveSpatialProject(t.dataStore, t.view); };
const attachment = () => storeyAttachmentDisplay(useViewerStore.getState(), MODEL_ID, column, '2hQBAVPOr5VxhS3Jl0O47i');

it('#8452 read-only spatial derivations keep dependency tracking without subscribing an ephemeral view', () => {
  const t = target(), spy = mock.method(t.view, 'trackEntityChanges');
  spatial();
  assert.equal(spy.mock.callCount(), 0, 'read-only inventories must not retain mutation subscriptions');
  const made = useViewerStore.getState().addColumn(MODEL_ID, STOREY, { Position: [3, 3, 0], Width: 0.3, Depth: 0.3, Height: 2.5 });
  assert.ok('expressId' in made);
  spy.mock.resetCalls();
  const project = spatial();
  const ids = new Set<number>();
  const queue = project ? [project] : [];
  while (queue.length) { const node = queue.pop()!; for (const id of node.elements ?? []) ids.add(id); queue.push(...node.children); }
  assert.ok(ids.has(made.expressId), 'the real newly contained product invalidates and reaches the tree');
  assert.equal(spy.mock.callCount(), 0);
});

for (const [name, derive] of [['grids', grids], ['wall axes', walls], ['storeys', levels], ['spatial tree', spatial], ['storey attachment inventory', attachment]] as const) {
  it(`#9296 column Move and Undo do not reparse ${name}`, () => {
    const spy = mock.method(EntityExtractor.prototype, 'extractEntity');
    const before = derive();
    spy.mock.resetCalls();
    assert.ok(useViewerStore.getState().translateEntity(MODEL_ID, column, [0.5, 0, 0]).ok);
    spy.mock.resetCalls(); // count the actual derivation, not the Move planner
    assert.deepEqual(derive(), before);
    if (name !== 'storey attachment inventory') assert.strictEqual(derive(), before, 'reuse the derivation itself');
    assert.equal(spy.mock.callCount(), 0, 'unrelated edit reuses derived IFC state');
    useViewerStore.getState().undo(MODEL_ID);
    spy.mock.resetCalls();
    assert.deepEqual(derive(), before);
    if (name !== 'storey attachment inventory') assert.strictEqual(derive(), before, 'reuse the derivation itself');
    assert.equal(spy.mock.callCount(), 0, 'unrelated undo reuses derived IFC state');
  });
}

it('#9296 a grid axis edit, undo and redo update the cached output', () => {
  const before = grids();
  const axis = before[0].axisId;
  recordModellingEdit(useViewerStore, MODEL_ID, (_m, draft) => draft.setPositionalAttribute(axis, 0, 'Changed'));
  assert.equal(grids().find(x => x.axisId === axis)?.AxisTag, 'Changed');
  useViewerStore.getState().undo(MODEL_ID);
  assert.deepEqual(grids(), before);
  useViewerStore.getState().redo(MODEL_ID);
  assert.equal(grids().find(x => x.axisId === axis)?.AxisTag, 'Changed');
});

it('#9296 storey edits and their undo update names and attachment display', () => {
  const before = levels();
  const oldDisplay = attachment();
  recordModellingEdit(useViewerStore, MODEL_ID, (_m, draft) => draft.setPositionalAttribute(50, 2, 'Renamed'));
  assert.equal(levels().find(x => x.expressId === 50)?.name, 'Renamed');
  assert.notDeepEqual(attachment(), oldDisplay);
  useViewerStore.getState().undo(MODEL_ID);
  assert.deepEqual(levels(), before);
  assert.deepEqual(attachment(), oldDisplay);
});

it('#9296 wall placement edits and undo update axes used by workplane bounds and joins', () => {
  const before = walls();
  recordModellingEdit(useViewerStore, MODEL_ID, (_m, draft) => draft.setPositionalAttribute(133, 0, [2, 5, 0]));
  assert.notDeepEqual(walls(), before);
  useViewerStore.getState().undo(MODEL_ID);
  assert.deepEqual(walls(), before);
});

it('#9296 cached negative grid results discover a new grid and undo/redo it', () => {
  // Remove the pre-existing sibling grid before the first read so the negative cache starts truly empty.
  useViewerStore.getState().undo(MODEL_ID);
  const t = target();
  const read = () => storeyGridAxes(t.dataStore, t.view, UPPER_STOREY);
  assert.equal(read().length, 0);
  const made = addGridIn(useViewerStore, MODEL_ID, UPPER_STOREY, { Position: [20, 0, 0], ...rectangularGridAxes({ UOffsets: [0, 2], VOffsets: [0, 3] }) });
  assert.ok('expressId' in made);
  assert.equal(read().length, 4);
  useViewerStore.getState().undo(MODEL_ID);
  assert.equal(read().length, 0);
  useViewerStore.getState().redo(MODEL_ID);
  assert.equal(read().length, 4);
});

it('#12775 sibling-storey grid inherits through each storey placement with matching world coordinates and invalidates on add/undo/redo', async () => {
  // L0 (#40) is placed at (1, 2, 0) m; give L1 (#50) a distinct XY placement at (5, -1, 3) m.
  const step = fixtureStep({ storeyOffset: [1, 2] }).replace(
    '#51=IFCLOCALPLACEMENT($,#42);',
    '#53=IFCCARTESIANPOINT((5.,-1.,3.));\n#52=IFCAXIS2PLACEMENT3D(#53,$,$);\n#51=IFCLOCALPLACEMENT($,#52);',
  );
  await seedModelingSession({ step });
  const t = target();
  const readL0 = () => storeyGridAxes(t.dataStore, t.view, STOREY);
  const readL1 = () => storeyGridAxes(t.dataStore, t.view, UPPER_STOREY);
  const round = (p: readonly [number, number]): [number, number] => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
  const byKey = (axes: ReturnType<typeof readL0>) => Object.fromEntries(
    axes.map((axis) => [`${axis.family}${axis.AxisTag}`, [round(axis.a), round(axis.b)] as const]),
  );
  const toWorld = (axes: ReturnType<typeof readL0>, origin: readonly [number, number]) => Object.fromEntries(
    axes.map((axis) => [
      `${axis.family}${axis.AxisTag}`,
      [round([axis.a[0] + origin[0], axis.a[1] + origin[1]]), round([axis.b[0] + origin[0], axis.b[1] + origin[1]])] as const,
    ]),
  );

  // Both storeys start cached empty.
  assert.equal(readL0().length, 0);
  assert.equal(readL1().length, 0);

  // Author a grid on L1 (#50) at local (2, 1) m with 0 overhang.
  const made = addGridIn(useViewerStore, MODEL_ID, UPPER_STOREY, {
    Position: [2, 1, 0],
    ...rectangularGridAxes({ UOffsets: [0, 6], VOffsets: [0, 4], Overhang: 0 }),
  });
  assert.ok('expressId' in made);

  const l1Axes = readL1();
  const l0Axes = readL0();
  assert.equal(l1Axes.length, 4);
  assert.equal(l0Axes.length, 4);

  // Independently calculated storey-local endpoints: L1 sits at (+4, -3) m relative to L0.
  assert.deepEqual(byKey(l1Axes), {
    U1: [[2, 1], [2, 5]],
    U2: [[8, 1], [8, 5]],
    VA: [[2, 1], [8, 1]],
    VB: [[2, 5], [8, 5]],
  });
  assert.deepEqual(byKey(l0Axes), {
    U1: [[6, -2], [6, 2]],
    U2: [[12, -2], [12, 2]],
    VA: [[6, -2], [12, -2]],
    VB: [[6, 2], [12, 2]],
  });
  // Both storeys resolve to the exact same world coordinates.
  assert.deepEqual(toWorld(l0Axes, [1, 2]), toWorld(l1Axes, [5, -1]));

  useViewerStore.getState().undo(MODEL_ID);
  assert.equal(readL0().length, 0);
  assert.equal(readL1().length, 0);

  useViewerStore.getState().redo(MODEL_ID);
  assert.deepEqual(byKey(readL1()), byKey(l1Axes));
  assert.deepEqual(byKey(readL0()), byKey(l0Axes));
});

it('#9296 placement leaves changed without history still invalidate grid geometry', () => {
  const before = grids();
  const t = target();
  const axis = t.view.readNewEntity(before[0].axisId)!;
  const curveId = Number(String(axis.attributes[1]).replace('#', ''));
  const curve = t.view.readNewEntity(curveId)!;
  const pointId = Number(String((curve.attributes[0] as string[])[0]).replace('#', ''));
  t.view.setPositionalAttribute(pointId, 0, [30, 40, 0], true);
  assert.notDeepEqual(grids(), before);
});

it('#9296 failed atomic drafts preserve cached axes; publications and rollback update them', () => {
  const before = grids();
  const t = target();
  const axis = before[0].axisId;
  assert.throws(() => t.view.runAtomic(draft => {
    draft.setPositionalAttribute(axis, 0, 'Failed');
    throw new Error('abort');
  }), /abort/);
  assert.strictEqual(grids(), before);
  const prepared = t.view.prepareAtomic(draft => draft.setPositionalAttribute(axis, 0, 'Published'));
  assert.strictEqual(grids(), before, 'uncommitted drafts stay private');
  prepared.commit();
  assert.equal(grids()[0].AxisTag, 'Published');
  prepared.rollback();
  assert.deepEqual(grids(), before);
});


it('#9296 moving a column reads attachments only for explicitly refit products', () => {
  const spy = mock.method(MutablePropertyView.prototype, 'getPropertyValue');
  const result = recordModellingCommit(useViewerStore, MODEL_ID, editor => transformElementsInStore({
    ...target(), editor, view: editor.getMutationView(), selected: [column], op: { kind: 'move', delta: [0.5, 0] },
  }));
  assert.deepEqual(result.remesh, [column]);
  const unrelated = spy.mock.calls.map(call => call.arguments[0]).filter(id => id !== column);
  assert.deepEqual(unrelated, [], 'moving a non-target cannot change another element top');
  useViewerStore.getState().undo(MODEL_ID);
});
