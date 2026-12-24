/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Refusals that reach the user on a second path (#14832): a sentence that
 * quotes the reason, the rows of a review card, a drawing plane, a grid column
 * and the target of Trim / Extend.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, it, type TestContext } from 'node:test';
import { act } from 'react';
import { rectangularGridAxes } from '@ifc-lite/create';
import { AnchorEntityReader } from '../../../../../packages/create/src/in-store/resolve-anchor.js';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { parseModelAuthoringBatch } from '@/lib/actions/model-authoring';
import { ELEMENT_TRIM_EXTEND, type TrimExtendGesture } from '@/lib/commands/modeling/commands/trim-extend';
import { buildStoreyWorkplane, isWorkplane } from '@/lib/commands/modeling/workplane';
import type { CommandContext } from '@/lib/commands/modeling/types';
import { setRequestRemesh } from '@/lib/commands/modeling/transaction';
import { shownRefusal, type Refusal } from '@/lib/refusal';
import { useViewerStore } from '@/store';
import { addGridIn } from '@/store/slices/mutation-curtain-grid';
import { addGridColumnIn } from '@/store/slices/mutation-grid-column';
import { GROUND_STOREY, SAMPLE_MODEL, seedAuthoringSample } from '@/test/authoring-sample-fixture';
import { MESH_WALL, MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { cleanup, render, settle } from '@/test/render.js';
import { Toaster } from '@/components/ui/toast';
import { ModelAuthoringReview } from './actions/ModelAuthoringReview.js';
import { ModelChangeReview } from './actions/ModelChangeReview.js';
import { CopyToStoreys } from './model/storeys/CopyToStoreys.js';
import { TrimExtendBar } from './tools/command/TrimExtendBar.js';

const s = () => useViewerStore.getState();
const original = s();
const german = (refused: Refusal): string => { setLocale('de'); return shownRefusal(refused); };

before(async () => { registerLocale('de', (await import('@/i18n/locales/de')).default); });
let restoreRemesh: () => void;
beforeEach(() => { restoreRemesh = setRequestRemesh(() => {}); });
afterEach(() => {
  cleanup();
  act(() => setLocale('en'));
  restoreRemesh();
  useViewerStore.setState(original);
});

it('#14832 Copy to storeys says in words why it is read-only', async () => {
  await seedModelingSession();
  const wall = s().addWall(MODEL_ID, STOREY, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3 });
  assert.ok('expressId' in wall);
  act(() => { s().setSelectedEntityId(wall.expressId); s().setSelectedEntity({ modelId: MODEL_ID, expressId: wall.expressId }); setLocale('de'); });
  const root = render(<CopyToStoreys />);
  await settle();
  act(() => useViewerStore.setState({ canCollabEdit: () => false }));
  const shown = root.textContent ?? '';
  assert.ok(shown.includes(resolve('mutationPermission.roleRequired')), shown);
  assert.doesNotMatch(shown, /mutationPermission\./);
});

it('#14832 a reviewed change says why it is denied in the chosen language', async () => {
  const { dataStore } = await seedAuthoringSample();
  act(() => { s().setEditEnabled(false); setLocale('de'); });
  const id = dataStore.entityIndex.byType.get('IFCBUILDINGSTOREY')?.[0];
  assert.ok(id);
  const root = render(<ModelChangeReview origin="test" batch={{ version: 1, kind: 'model.changes', title: 'x', changes: [
    { op: 'attribute.set', target: { globalId: dataStore.entities.getGlobalId(id), modelId: SAMPLE_MODEL }, name: 'Name', expected: dataStore.entities.getName(id), value: 'Neu' },
  ] }} />);
  const row = () => root.querySelector('li')?.textContent ?? '';
  assert.ok(row().includes(resolve('mutationPermission.editModeRequired')), row());
  act(() => setLocale('en'));
  assert.ok(row().includes(resolve('mutationPermission.editModeRequired')), row());
});

it('#14832 a reviewed authoring row says why it is denied in the chosen language', async () => {
  await seedAuthoringSample();
  act(() => { s().setEditEnabled(false); setLocale('de'); });
  const batch = parseModelAuthoringBatch(JSON.stringify({ version: 1, kind: 'model.authoring', title: 'x', units: 'm', frame: 'storey-local', operations: [
    { op: 'grid.create', ref: 'g', storey: { modelId: SAMPLE_MODEL, globalId: GROUND_STOREY },
      params: { Position: [0, 0, 0], Direction: 0, Name: 'g', ...rectangularGridAxes({ UOffsets: [0, 6], VOffsets: [0, 4], Overhang: 1 }) } },
  ] }));
  const root = render(<ModelAuthoringReview batch={batch} origin="test" />);
  const row = () => root.querySelector('li')?.textContent ?? '';
  assert.ok(row().includes(resolve('mutationPermission.editModeRequired')), row());
  act(() => setLocale('en'));
  assert.ok(row().includes(resolve('mutationPermission.editModeRequired')), row());
});

it('#14832 a drawing plane that cannot be made does not ask for a storey', async () => {
  const registry = await import('@/lib/commands/modeling/registry?unregistered' as string) as typeof import('@/lib/commands/modeling/registry');
  await import('@/lib/commands/modeling/builtin-resolvers');
  const { resolveWorkplane } = await import('@/lib/commands/modeling/registry');
  const section = resolveWorkplane(s(), MODEL_ID, { kind: 'section' } as never);
  const early = registry.resolveWorkplane(s(), MODEL_ID, { kind: 'storey', storeyId: STOREY, offset: 0 });
  assert.ok('refused' in section && 'refused' in early);
  assert.equal(section.refused.reason, 'Section workplanes are not supported yet.');
  assert.match(early.refused.reason, /resolver/);
  const shown = [german(section.refused), german(early.refused)];
  assert.match(shown[0], /Schnitt/);
  assert.equal(shown[1], resolve('notices.edit.toolsLoading'));
  assert.ok(!shown.includes(resolve('modelingCommand.noPlane')));
});

it('#14832 a grid column whose height cannot be read is refused in the chosen language', async (t: TestContext) => {
  const view = await seedModelingSession();
  const grid = addGridIn(useViewerStore, MODEL_ID, STOREY, { Position: [0, 0, 0], ...rectangularGridAxes({ UOffsets: [0, 6], VOffsets: [0, 4], Overhang: 1 }) });
  assert.ok('expressId' in grid, JSON.stringify(grid));
  const axis = (tag: string) => view.getNewEntities().find((row) => row.type.toUpperCase() === 'IFCGRIDAXIS' && row.attributes[0] === tag)?.expressId ?? 0;
  // Only the height check reads through this copy of the reader; the builder has its own.
  const entity = AnchorEntityReader.prototype.entity;
  t.mock.method(AnchorEntityReader.prototype, 'entity', function (this: AnchorEntityReader, id: number) {
    const found = entity.call(this, id);
    return found?.type.toUpperCase() === 'IFCEXTRUDEDAREASOLID' ? null : found;
  });
  const outcome = addGridColumnIn(useViewerStore, MODEL_ID, STOREY, { Position: [6, 4, 0], Width: 0.4, Depth: 0.2, Height: 3 },
    { GridId: grid.expressId, IntersectingAxes: [axis('2'), axis('B')] });
  assert.ok('error' in outcome);
  assert.equal(outcome.error, 'The grid column height cannot be read after fitting its top');
  assert.match(german({ reason: outcome.error, message: outcome.message }), /^Die Höhe der Rasterstütze/);
});

it('#14832 Trim / Extend says why it refuses a wall in the language at the time of the click', async () => {
  await seedModelingSession();
  const plane = buildStoreyWorkplane(s(), MODEL_ID, STOREY, 0);
  assert.ok(isWorkplane(plane));
  const ctx: CommandContext = { get: s, modelId: MODEL_ID, storeyId: STOREY, workplane: plane };
  const started = ELEMENT_TRIM_EXTEND.init(ctx);
  assert.ok('model' in started);
  const target = started.model.targets.find((candidate) => candidate.expressId === MESH_WALL);
  assert.ok(target, 'the mesh wall is offered, to be refused with its reason');
  const { previewFor } = await import('@/lib/commands/modeling/commands/trim-extend-plan');
  const boundary = { kind: 'line', ref: null, wall: null, label: '', a: [5, -9], b: [5, 9], tMin: 0, tMax: 1, reach: 0 } as const;
  const preview = previewFor(s(), target, boundary, 'trim', [0, 5]);
  const gesture: TrimExtendGesture = { ...started, boundary, preview };
  const root = render(<><TrimExtendBar gesture={gesture} ctx={ctx} /><Toaster /></>);
  const bar = () => root.querySelector('[data-trim-extend="refused"]')?.textContent;
  assert.equal(bar(), resolve('splitTool.unavailable.mesh'));
  act(() => setLocale('de'));
  assert.equal(bar(), resolve('splitTool.unavailable.mesh'));
  act(() => { ELEMENT_TRIM_EXTEND.pointerDown?.(gesture, { local: [0, 5] } as never, ctx); });
  const toasts = [...root.querySelectorAll('[data-toast-seq] span')].map((toast) => toast.textContent);
  assert.ok(toasts.includes(resolve('splitTool.unavailable.mesh')), toasts.join(' | '));
});
