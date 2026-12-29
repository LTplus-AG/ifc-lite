/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: the tools that still missed the ordinary shapes of a model opened again from the browser's stored copy: list
 * coordinates, LCA colours, the assistant's clash run, BCF topics, orbiting, hiding, Duplicate and the modeling commands.
 * Each gives the answer of the first opening. Only modules that exist without the fix are imported, so it can be reverted under this file.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { BCFTopic } from '@ifc-lite/bcf';
import type { MeshData } from '@ifc-lite/geometry';
import type { Factors, IndicatorKey, LcaResult } from '@ifc-lite/lca';
import { federationRegistry, type Renderer } from '@ifc-lite/renderer';
import { useLcaImpactColours } from '@/components/viewer/lca/useLcaImpactColours';
import { resolveOrbitPivotOnDown, type OrbitPivotDownArgs } from '@/components/viewer/mouseControlHelpers';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { adapterFor } from '@/lib/assistant/adapters/registry';
import { sourceActionAvailability } from '@/lib/assistant/adapters/actions';
import { getCommandRuntime } from '@/lib/commands/modeling/runtime';
import type { AlignGesture } from '@/lib/commands/modeling/align-gesture';
import { readTransformSelection, selectionRenderCentre } from '@/lib/commands/modeling/commands/element-transform-shared';
import '@/lib/commands/modeling/builtin';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes';
import { LCA_OVERLAY_LAYER_ID, NOT_ASSESSED_COLOUR } from '@/lib/lca/impact-colours';
import { prepareListProviders } from '@/lib/lists/prepare-providers';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { seedSharedMeshedIds } from '@/lib/object-count';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { modelHiddenEntities } from '@/lib/visibility/model-hidden-entities';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store';
import { noteInstancedShardsWithdrawn } from '@/store/instancedShardModels';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { GROUND_STOREY, SAMPLE_MODEL, seedAuthoringSample } from '@/test/authoring-sample-fixture';
import { cleanup, render } from '@/test/render';
import { holdReads, modelNamed } from '@/test/reopened-model-control';
import { addStoredModel, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, roomAndOpening, wall } from '@/test/reopened-model-fixture';
import { useBCF } from './useBCF';

const state = () => useViewerStore.getState();
const tick = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5); }); });
/** Give `done` time to come true. It does not throw, so that what is missing is named by the assertion after it. */
async function settle(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await tick();
}

before(installBrowser);
after(restoreBrowser);
beforeEach(() => {
  noteInstancedShardsWithdrawn(MODEL);
  discardInstancedShards();
  modelRotationBaker.clear();
  for (const { id } of getToasts()) dismiss(id);
  useViewerStore.setState({
    editEnabled: false, hiddenEntities: new Set(), selectedEntityId: null, selectedEntityIds: new Set(), mutationViews: new Map(),
    modelPlacement: emptyPlacementState(), lcaColoursShown: false, overlayLayers: new Map(), clashRunning: false, workspaceMode: 'view', session: null, activeTool: 'select',
  });
});
afterEach(() => { cleanup(); state().exitModelWorkspace(); });

/** What `read` answers on the first opening and on the reopened model. */
async function bothOpenings<T>(read: () => T | Promise<T>, more: MeshData[] = [], occurrences = OCCURRENCES): Promise<{ first: T; again: T }> {
  await firstOpening(occurrences, more);
  const first = await read();
  cleanup();
  await reopen();
  assert.ok(keepsFlatMeshesStored(modelNamed(MODEL)), 'setup: the ordinary shapes are only in the stored copy');
  return { first, again: await read() };
}

it('lists fill World X, Y and Z of an ordinary element', async () => {
  const { first, again } = await bothOpenings(() => {
    const [provider] = prepareListProviders(state(), {}).providers;
    return [1, 2, 5].map((id) => provider.getWorldPosition?.(id) ?? null);
  });
  assert.deepEqual(first, [{ x: 0.5, y: -0.5, z: 0.5 }, { x: 1, y: -0.5, z: 0.5 }, { x: 20.5, y: -0.5, z: 0.5 }]);
  assert.deepEqual(again, first);
});

function lcaResult(): LcaResult {
  const factors: Factors = { total: 0, production: 0, disposal: 0 };
  const totals = { gwp: factors, ubp21: factors, pe: factors, peRenewable: factors, peNonRenewable: factors } as Record<IndicatorKey, Factors>;
  return { datasetVersion: 'v', byMaterial: [], totals, incompleteRows: 1,
    rows: [{ elementId: 3, materialName: 'Beton', code: null, quantity: null, impacts: null, issue: 'incomplete' }] };
}
const LCA_RESULT = lcaResult();
function Colours(): null { useLcaImpactColours(LCA_RESULT, 'gwp'); return null; }
const isGrey = (id: number) => state().overlayLayers.get(LCA_OVERLAY_LAYER_ID)?.colorOverrides?.get(id) === NOT_ASSESSED_COLOUR;

it('LCA colours paint the ordinary elements outside the assessment grey, but not a room or an opening', async () => {
  const { first, again } = await bothOpenings(async () => {
    useViewerStore.setState({ lcaColoursShown: true });
    render(<Colours />);
    const grey = () => [1, 2, 5, 6, 7].filter(isGrey);
    await settle(() => grey().length >= 3);
    return grey();
  }, roomAndOpening());
  assert.deepEqual(first, [1, 2, 5]);
  assert.deepEqual(again, first);
  assert.ok(keepsFlatMeshesStored(modelNamed(MODEL)), 'the shapes themselves are not kept');
});

it('a copy that cannot be read does not keep the models after it from turning grey', async () => {
  await firstOpening();
  await reopen();
  addStoredModel('broken', null);
  addStoredModel('sound', [wall(1, 3, [1, 0, 0, 1])]);
  const id = modelNamed('sound').idOffset + 1;
  useViewerStore.setState({ lcaColoursShown: true });
  render(<Colours />);
  await settle(() => isGrey(id));
  assert.ok(isGrey(id));
});

it('the assistant can run a clash check on a model without repeated shapes', async () => {
  const { first, again } = await bothOpenings(() => sourceActionAvailability(adapterFor('clash'), state()).run, [], []);
  assert.deepEqual(first, { available: true, reasonKey: null });
  assert.deepEqual(again, first);
});

it('hiding the model hides all its ordinary shapes', async () => {
  const { first, again } = await bothOpenings(() => {
    const hidden = modelHiddenEntities(new Map([[MODEL, { ...modelNamed(MODEL), visible: false }]]), new Set(), state().toGlobalId);
    return [1, 2, 5, 6, 7].filter((id) => hidden.has(id));
  }, roomAndOpening());
  assert.deepEqual(first, [1, 2, 5, 6, 7]);
  assert.deepEqual(again, first);
});

it('a BCF topic about an ordinary element zooms to that element', async () => {
  const { first, again } = await bothOpenings(() => {
    type Corner = { x: number; y: number; z: number };
    const framed: number[][] = [];
    const frameBounds = (...corners: Corner[]) => { framed.push(corners.flatMap(({ x, y, z }) => [x, y, z].map((v) => Math.round(v * 1000) || 0))); };
    const camera = new Proxy({}, { get: (_, name) => name === 'frameBounds' ? frameBounds : () => 10 });
    const renderer = getGlobalRenderer();
    assert.ok(renderer);
    const seen = { ...renderer, getCamera: () => camera } as unknown as Renderer;
    let zoom: ReturnType<typeof useBCF>['zoomToTopic'] | undefined;
    function Panel(): null { zoom = useBCF({ rendererRef: { current: seen } }).zoomToTopic; return null; }
    render(<Panel />);
    const topic: BCFTopic = { guid: 'topic', title: 'Wall 2', comments: [], viewpoints: [{ guid: 'view', components: { selection: [{ ifcGuid: `0${'2'.repeat(21)}` }] } }] };
    act(() => zoom?.(topic));
    return framed;
  });
  assert.deepEqual(first, [[500, 0, 0, 1500, 1000, 1000]]);
  assert.deepEqual(again, first);
});

it('orbiting beside the model turns around the selected ordinary element', async () => {
  const { first, again } = await bothOpenings(() => {
    const pivots: unknown[] = [];
    const canvas = document.createElement('canvas');
    resolveOrbitPivotOnDown({
      e: { clientX: 1, clientY: 1 }, canvas, camera: { setOrbitCenter: (pivot: unknown) => { pivots.push(pivot); }, getTarget: () => ({ x: 9, y: 9, z: 9 }) },
      pickSurface: () => null, p: { selectedEntityIdRef: { current: 1 }, geometryRef: { current: modelNamed(MODEL).geometryResult?.meshes ?? null } },
      isDisposed: () => false, setPending() {}, isPendingCurrent: () => false,
    } as unknown as OrbitPivotDownArgs);
    return pivots;
  });
  assert.deepEqual(first, [{ x: 0.5, y: 0.5, z: 0.5 }]);
  assert.deepEqual(again, first);
});

const BACK_WALL = 291, PLUMBING_WALL = 353; // both on the ground floor of the sample
/** Two boxes at x = 0 and x = 10, 4 m and 1 m long. */
function sampleShapes(): MeshData[] {
  const long = wall(BACK_WALL, 0, [1, 0, 0, 1]);
  for (let i = 0; i < long.positions.length; i += 3) long.positions[i] *= 4;
  return [{ ...long, geometryAabb: { min: [0, 0, 0], max: [4, 1, 1] } }, wall(PLUMBING_WALL, 10, [0, 0, 1, 1])];
}
/** The sample house with the shapes in memory, or only in its stored copy. */
async function openSample(stored: boolean): Promise<void> {
  const { dataStore } = await seedAuthoringSample();
  const meshes = sampleShapes(), opened = modelNamed(SAMPLE_MODEL), counts = { totalVertices: 16, totalTriangles: 24 };
  assert.ok(opened.geometryResult);
  const geometryResult = { ...opened.geometryResult, ...counts, meshes: stored ? [] : meshes };
  if (stored) {
    seedSharedMeshedIds(geometryResult, new Set([BACK_WALL, PLUMBING_WALL]));
    setOpfsAnalysisBacking(dataStore, { flatEvidence: sampleShapes(), coordinateInfo: geometryResult.coordinateInfo, readMeshes: async () => sampleShapes() });
  }
  useViewerStore.setState({ models: new Map([[SAMPLE_MODEL, { ...opened, geometryResult }]]), geometryResult });
}
function enterGroundFloor(modelId = SAMPLE_MODEL): void {
  const { entities } = modelNamed(modelId).ifcDataStore ?? assert.fail('the sample is parsed');
  const storeyId = Array.from(entities.expressId).find((id) => entities.getGlobalId(id) === GROUND_STOREY);
  assert.ok(storeyId !== undefined && state().enterModelWorkspace({ modelId, storeyId }));
  state().setSelectedEntityIds([BACK_WALL, PLUMBING_WALL]);
}

it('Duplicate places the copy beside the element, by its real length', async () => {
  const pointsOfCopy = async (stored: boolean) => {
    await openSample(stored);
    const copy = state().duplicateEntity(SAMPLE_MODEL, BACK_WALL, '+X');
    assert.ok(!('error' in copy), JSON.stringify(copy));
    const points = state().mutationViews.get(SAMPLE_MODEL)?.getNewEntities()
      .filter(({ type }) => type.toUpperCase() === 'IFCCARTESIANPOINT').map(({ attributes }) => attributes) ?? [];
    await tick();
    return points;
  };
  const first = await pointsOfCopy(false);
  assert.ok(first.length > 0, 'setup: the copy has a place of its own');
  assert.deepEqual(await pointsOfCopy(true), first);
});

const aligned = () => Array.from((getCommandRuntime().gesture as AlignGesture | null)?.boxes?.keys() ?? []).sort((a, b) => a - b);

it('Align reads the shapes it lines up, and starts with them', async () => {
  await openSample(true);
  enterGroundFloor();
  const read = holdReads(SAMPLE_MODEL);
  await state().startCommand('element.align');
  assert.equal(getCommandRuntime().command?.id, 'element.align');
  assert.deepEqual([aligned(), read.reads], [[], 1], 'the shapes are asked for as the command starts');
  read.release();
  await settle(() => aligned().length > 0);
  assert.deepEqual(aligned(), [BACK_WALL, PLUMBING_WALL]);
  assert.deepEqual([state().session?.activeCommandId, read.reads, keepsFlatMeshesStored(modelNamed(SAMPLE_MODEL))], ['element.align', 1, false]);
});

it('a command on the selection reads the model of the selection, not the one the session is on', async () => {
  const OTHER = 'other';
  const readsOf = async (command: string) => {
    await openSample(true);
    const sample = modelNamed(SAMPLE_MODEL);
    assert.ok(sample.ifcDataStore && sample.geometryResult);
    federationRegistry.clear();
    assert.equal(federationRegistry.registerModel(SAMPLE_MODEL, sample.maxExpressId), 0);
    const idOffset = federationRegistry.registerModel(OTHER, sample.maxExpressId);
    const ifcDataStore = { ...sample.ifcDataStore }, geometryResult = { ...sample.geometryResult };
    seedSharedMeshedIds(geometryResult, new Set([BACK_WALL + idOffset, PLUMBING_WALL + idOffset]));
    setOpfsAnalysisBacking(ifcDataStore, { flatEvidence: sampleShapes(), coordinateInfo: geometryResult.coordinateInfo, readMeshes: async () => sampleShapes() });
    const other = { ...sample, id: OTHER, name: OTHER, idOffset, ifcDataStore, geometryResult };
    useViewerStore.setState({ models: new Map([[SAMPLE_MODEL, sample], [OTHER, other]]) });
    enterGroundFloor(OTHER);
    assert.equal(state().session?.modelId, OTHER);
    state().setSelectedEntityIds([BACK_WALL]); // of the sample
    const selected = holdReads(SAMPLE_MODEL), session = holdReads(OTHER);
    await state().startCommand(command);
    const reads = [selected.reads, session.reads];
    selected.release();
    session.release();
    await settle(() => !keepsFlatMeshesStored(modelNamed(reads[0] ? SAMPLE_MODEL : OTHER)));
    const stored = [SAMPLE_MODEL, OTHER].map((id) => keepsFlatMeshesStored(modelNamed(id)));
    state().exitModelWorkspace();
    return { reads, stored };
  };
  for (const command of ['element.move', 'element.rotate', 'element.mirror', 'element.offset', 'element.array']) {
    assert.deepEqual(await readsOf(command), { reads: [1, 0], stored: [false, true] }, command);
  }
  assert.deepEqual(await readsOf('element.align'), { reads: [0, 1], stored: [true, false] }, 'Align works on the storey of the session');
});

it('a command that ends before its shapes are read leaves the model as light as it was', async () => {
  await openSample(true);
  enterGroundFloor();
  const read = holdReads(SAMPLE_MODEL);
  await state().startCommand('element.move');
  assert.equal(read.reads, 1);
  state().endCommand('cancel');
  read.release();
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(keepsFlatMeshesStored(modelNamed(SAMPLE_MODEL)), true);
  assert.equal(state().session?.activeCommandId, null);
  assert.deepEqual(getToasts().filter(({ type }) => type === 'error'), []);
});

it('drawing a new wall reads no shapes', async () => {
  await openSample(true);
  enterGroundFloor();
  const read = holdReads(SAMPLE_MODEL);
  await state().startCommand('wall.place');
  await tick();
  assert.equal(getCommandRuntime().command?.id, 'wall.place');
  assert.equal(read.reads, 0);
});

it('the move handles stand at the centre of a stored element', async () => {
  const centre = async (stored: boolean) => {
    await openSample(stored);
    state().setSelectedEntityIds([BACK_WALL]);
    const selection = readTransformSelection(state());
    assert.ok(selection);
    return selectionRenderCentre(state(), selection);
  };
  const first = await centre(false);
  assert.deepEqual(first, [2, 0.5, 0.5]);
  assert.deepEqual(await centre(true), first);
});
