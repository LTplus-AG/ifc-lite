/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: what asks "which elements does this model draw" must count the ordinary shapes a reopened
 * model keeps in its stored copy, and sharing a model must carry them.
 *
 * Imports only symbols that exist on main, so the revert oracle can run it on reverted production code.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import { GraphicOverrideEngine } from '@ifc-lite/drawing-2d';
import type { MeshData } from '@ifc-lite/geometry';
import { ToolErrorCode } from '@ifc-lite/mcp/browser';
import type { Renderer } from '@ifc-lite/renderer';
import { resolveCutPolygonStyle } from '../components/viewer/drawing/cut-polygon-style.js';
import { registerMountedFileHost } from '../components/viewer/toolbar/mounted-file-host.js';
import { ShareDialog } from '../components/viewer/ShareDialog.js';
import { computeSceneFitBounds } from '../components/viewer/viewport/viewport-bounds-resolution.js';
import { coordinationCollabOperations } from '../lib/agent-tools/operations/coordination-collab.js';
import { setCollabEnabledOverride } from '../lib/collab/config.js';
import { useCollabShareReview } from '../lib/collab/share-review.js';
import { prepareShareSeed } from '../lib/collab/share-scope.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { emptyPlacementState } from '../lib/model-placement/state.js';
import { representativeElementId } from '../lib/tours/tours/welcome.js';
import { isVisibleResultEmpty } from '../lib/visibility/effective-empty.js';
import { applyStoreyContext, drawableEntityIds } from '../lib/visibility/storey-context.js';
import { getVisibleBasketEntityRefsFromStore, invalidateVisibleBasketCache } from '../store/basketVisibleSet.js';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import { useViewerStore } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { cleanup, click, render } from '../test/render.js';
import {
  addStoredModel, editable, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, roomAndOpening, wall,
} from '../test/reopened-model-fixture.js';

const state = () => useViewerStore.getState();
const initial = state();
before(installBrowser);
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  modelRotationBaker.clear();
  invalidateVisibleBasketCache();
  useViewerStore.setState({
    mutationViews: new Map(), modelPlacement: emptyPlacementState(), hiddenEntities: new Set(), isolatedEntities: null,
    collabRoomId: null, collabRole: null, collabRoomModels: new Map(), collabSeedFailure: null,
  });
});
afterEach(() => {
  cleanup();
  useViewerStore.setState({ startCollab: initial.startCollab, typeVisibility: initial.typeVisibility, hiddenEntities: new Set(), isolatedEntities: null });
});

/** `read` after the first opening, and again once the model was opened from its stored copy. */
async function bothOpenings<T>(read: (scene: Awaited<ReturnType<typeof reopen>>) => T | Promise<T>, occurrences = OCCURRENCES, more: MeshData[] = []) {
  const first = await read(await firstOpening(occurrences, more));
  invalidateVisibleBasketCache();
  return { first, again: await read(await reopen()) };
}
const byNumber = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b);
const visibleIds = () => byNumber(getVisibleBasketEntityRefsFromStore().map((ref) => ref.expressId));
const toggles = (shown: boolean) => useViewerStore.setState({ typeVisibility: { ...state().typeVisibility, spaces: shown, openings: shown } });

it('the visible elements include the stored ones, by class toggle, isolation and hiding', async () => {
  const { first, again } = await bothOpenings(() => {
    const seen: number[][] = [];
    toggles(true);
    seen.push(visibleIds());
    toggles(false);
    seen.push(visibleIds());
    useViewerStore.setState({ isolatedEntities: new Set([1, 3, 6]) });
    seen.push(visibleIds());
    useViewerStore.setState({ isolatedEntities: null, hiddenEntities: new Set([2]) });
    seen.push(visibleIds());
    useViewerStore.setState({ hiddenEntities: new Set() });
    return seen;
  }, OCCURRENCES, roomAndOpening());
  assert.deepEqual(first, [[1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5], [1, 3], [1, 3, 4, 5]]);
  assert.deepEqual(again, first);
});

it('a deleted stored element and one of a hidden model are not visible', async () => {
  await firstOpening();
  await reopen();
  addStoredModel('shown', [wall(1, 0, [1, 0, 0, 1])]);
  addStoredModel('hidden', [wall(2, 0, [1, 0, 0, 1])], false);
  assert.ok(editable().deleteEntity(1));
  invalidateVisibleBasketCache();
  const refs = getVisibleBasketEntityRefsFromStore().map(({ modelId, expressId }) => `${modelId}:${expressId}`).sort();
  assert.deepEqual(refs, [`${MODEL}:2`, `${MODEL}:3`, `${MODEL}:4`, `${MODEL}:5`, 'shown:1']);
});

it('ghosting the storeys above leaves the stored elements of the others as they are', async () => {
  const none = { hidden: new Set<number>(), ghostExcept: null };
  const { first, again } = await bothOpenings(() =>
    byNumber(applyStoreyContext(none, 'ghost', new Set([2]), () => drawableEntityIds(state().models)).ghostExcept ?? []), []);
  assert.deepEqual(first, [1, 5]);
  assert.deepEqual(again, first);
});

it('the "nothing visible" notice knows the stored elements', async () => {
  const { first, again } = await bothOpenings(() => {
    const house = state().models.get(MODEL), geometry = house?.geometryResult;
    assert.ok(house && geometry);
    const empty = (isolatedIds: Set<number> | null, repeated: number[]) => {
      const geometryResult = { ...geometry, instancedGeometryHashes: new Map(repeated.map((id) => [id, 1n])) };
      return isVisibleResultEmpty({ ...state(), models: new Map([[MODEL, { ...house, geometryResult }]]) }, { meshes: geometry.meshes, pointClouds: [], isolatedIds });
    };
    // A wall beside repeated shapes that are not isolated; then an element without any shape.
    return [empty(new Set([1]), [3, 4]), empty(new Set([900]), [3, 4]), empty(new Set([900]), []), empty(null, [])];
  });
  assert.deepEqual(first, [false, true, true, false]);
  assert.deepEqual(again, first);
});

it('the notice stops at the first visible stored element', async () => {
  await firstOpening();
  await reopen();
  addStoredModel('large', []);
  const large = state().models.get('large'), store = large?.ifcDataStore, geometry = large?.geometryResult;
  assert.ok(large && store && geometry);
  let rows = 0;
  setOpfsAnalysisBacking(store, { readMeshes: async () => [], flatEvidence: { *[Symbol.iterator]() {
    for (let expressId = 1; expressId <= 5; expressId++) { rows++; yield { expressId }; }
  } } });
  const geometryResult = { ...geometry, totalTriangles: 12, instancedGeometryHashes: new Map([[900, 1n]]) };
  const empty = isVisibleResultEmpty({ ...state(), models: new Map([['large', { ...large, geometryResult }]]) },
    { meshes: [], pointClouds: [], isolatedIds: new Set([large.idOffset + 1]) });
  assert.equal(empty, false);
  assert.equal(rows, 1, 'the other rows were not read');
});

it('Fit All frames an isolated element that is in the stored copy', async () => {
  const whole = { min: { x: -100, y: -100, z: -100 }, max: { x: 100, y: 100, z: 100 } };
  const { first, again } = await bothOpenings((scene) => {
    const ref = <T,>(current: T) => ({ current });
    const renderer = { getScene: () => scene, gaussianSplats: { getBounds: () => null } } as unknown as Renderer;
    return computeSceneFitBounds({
      rendererRef: ref(renderer), geometryRef: ref(state().models.get(MODEL)?.geometryResult?.meshes ?? []), typeHiddenRef: ref(undefined),
      geometryBoundsRef: ref(whole), hiddenEntitiesRef: ref(new Set<number>()), isolatedEntitiesRef: ref(new Set([2])),
      ifcDataStoreRef: ref(state().models.get(MODEL)?.ifcDataStore ?? null),
    }, renderer, true);
  });
  assert.deepEqual(first, { min: { x: 0.5, y: 0, z: 0 }, max: { x: 1.5, y: 1, z: 1 } });
  assert.deepEqual(again, first);
});

it('a drawing in IFC colours fills an element that has no mesh in memory with the colour it was cut with', () => {
  const style = (known: [number, number, number, number][]) => {
    const polygon = { entityId: 1, ifcType: 'IfcWall', sourceColor: [1, 0, 0, 0.5] as [number, number, number, number] };
    return resolveCutPolygonStyle(polygon, {
      useIfcMaterials: true, entityColorMap: new Map(known.map((color) => [1, color])), overridesEnabled: false,
      overrideEngine: new GraphicOverrideEngine(), getElementProperties: () => undefined,
    });
  };
  const read = ({ fillColor, fillOpacity }: ReturnType<typeof style>) => [fillColor.toLowerCase(), fillOpacity];
  assert.deepEqual(read(style([])), ['#ff0000', 0.5]);
  assert.deepEqual(read(style([[0, 0, 1, 1]])), ['#0000ff', 1], 'a colour in memory wins: it follows edits');
});

it('the welcome tour finds a wall in the stored copy', async () => {
  const { first, again } = await bothOpenings(() => representativeElementId(useViewerStore), [], roomAndOpening());
  assert.equal(first, 1);
  assert.equal(again, first);
});

const shapeOf = ({ expressId, color, positions, origin, indices }: MeshData) => JSON.stringify([
  expressId, color.map((c) => Math.round(c * 100)), Array.from(positions, (p, i) => Math.round((p + (origin?.[i % 3] ?? 0)) * 1000)), indices.length,
]);
const seedShapes = async () => (await prepareShareSeed(state().models, state().mutationViews, MODEL, 'all')).models
  .map(({ modelId, meshes }) => [modelId, (meshes ?? []).map(shapeOf).sort()]);

it('sharing a reopened model carries the ordinary shapes the first opening shares', async () => {
  const { first, again } = await bothOpenings(seedShapes);
  assert.equal(first[0][1].length, 3);
  assert.deepEqual(again, first);
  assert.equal(state().models.get(MODEL)?.geometryResult?.meshes.length, 0, 'the model itself still keeps them in its copy');

  addStoredModel('second', [wall(1, 3, [1, 0, 0, 1])]);
  const offset = state().models.get('second')?.idOffset ?? 0;
  assert.ok(offset > 0);
  assert.deepEqual(await seedShapes(), [...first, ['second', [shapeOf(wall(1 + offset, 3, [1, 0, 0, 1]))]]], 'in global ids');
});

it('a model whose stored shapes cannot be read is not shared without them, and the dialog says so', async () => {
  await firstOpening();
  await reopen();
  addStoredModel('broken', null);
  const starts: string[] = [];
  useViewerStore.setState({ startCollab: async ({ roomId, role }) => { starts.push(roomId); useViewerStore.setState({ collabRoomId: roomId, collabRole: role }); } });
  render(<ShareDialog open onOpenChange={() => {}} />);
  const createLink = () => Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Create link');
  const create = createLink();
  assert.ok(create);
  click(create);
  const said = () => /could not be read/.test(document.body.textContent ?? '');
  for (let i = 0; i < 100 && !said() && starts.length === 0; i++) {
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
  }
  assert.deepEqual(starts, [], 'no room was started');
  assert.ok(said(), 'the dialog names the reason');
  assert.ok(createLink(), 'and offers to try again');
});

it('an agent that prepares such a share gets a typed refusal, not an internal error', async (t) => {
  await firstOpening();
  await reopen();
  setCollabEnabledOverride(true);
  const retire = registerMountedFileHost({
    openFiles() {}, addModel() {}, async refreshModels() {}, async preloadShareDialog() {}, openShareDialog() { assert.fail('nothing to approve'); },
  });
  const review = useCollabShareReview.getState();
  t.after(() => { setCollabEnabledOverride(null); retire(); useCollabShareReview.setState(review); });
  const op = coordinationCollabOperations.find(({ id }) => id === 'collab.prepareRoom');
  assert.ok(op);
  const prepare = () => op.execute(
    { scope: 'all', role: 'viewer', expected_mutation_version: state().mutationVersion, expected_geometry_version: state().geometryContentVersion },
    { checkpoint() {}, commit: <T,>(write: () => T) => write() } as unknown as Parameters<typeof op.execute>[1],
  );

  addStoredModel('broken', null);
  await assert.rejects(prepare(), { code: ToolErrorCode.UNSUPPORTED_OPERATION, details: { reason: 'unavailable' }, message: /could not be read/ });

  addStoredModel('broken', [wall(1, 0, [1, 0, 0, 1])]);
  const store = state().models.get('broken')?.ifcDataStore, backing = store && getOpfsAnalysisBacking(store);
  assert.ok(store && backing);
  const { readMeshes } = backing;
  // The copy is replaced while it is read.
  backing.readMeshes = async (options) => { setOpfsAnalysisBacking(store, { ...backing }); return readMeshes(options); };
  await assert.rejects(prepare(), { code: ToolErrorCode.STATE_CHANGED, details: { reason: 'stale' } });
});
