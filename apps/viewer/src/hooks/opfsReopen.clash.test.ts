/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14760, #14759: a model opened a second time is drawn from the browser's stored copy, without
 * meshes in memory. Compares clash detection's input and the triangle total with the first opening
 * (`test/reopened-model-fixture.ts`).
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { Rule } from '@ifc-lite/rules';
import type { Renderer } from '@ifc-lite/renderer';
import type { Scene } from '../../../../packages/renderer/src/scene.js';
import { tellPartMissing } from '../components/viewer/tell-part-missing.js';
import { buildClashCatalog } from '../lib/clash/clash-catalog.js';
import { createClashDetection } from '../lib/clash/clash-native-detection.js';
import { createNativeClashRuntime } from '../lib/clash/clash-native-runtime.js';
import { ClashRunInterruptedError } from '../lib/clash/one-storey-height.js';
import { runRequestOf } from '../lib/clash/run-request.js';
import { gatherReleasedElements } from '../lib/clash/clash-released-shapes.js';
import { gatherClashElements } from '../lib/clash/gather-elements.js';
import { readStoredFlatMeshes } from '../lib/geometry-backing/stored-flat-meshes.js';
import { geometryWithAppearance } from '../lib/appearance/command-geometry.js';
import { analysisStampOf, isAnalysisStale } from './useAnalysisStaleness.js';
import { useViewerStore } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { heldLocks } from '../lib/storage/in-use-lock.js';
import { storedModelLock } from '../services/stored-model-lock.js';
import { FolderOpfs } from '../test/folder-opfs.js';
import { waitFor } from '../test/render.js';
import { addStoredModel, disk, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, show, tryReopen, wall, withReleasedScene } from '../test/reopened-model-fixture.js';
import { fixtureModels } from '../test/store-fixture.js';
import type { ServedCacheHit } from './ingest/cacheRevalidation.js';

/** Everything clash detection computes from, per shape. */
async function clashInput() {
  const { count, keys, refs, tags, aabbs, approxTris, kind } = await buildClashCatalog();
  return Array.from({ length: count }, (_, i) => ({
    key: keys[i], ref: refs[i], tag: tags[i], kind: kind[i], triangles: approxTris[i], box: [...aabbs.subarray(i * 6, i * 6 + 6)],
  })).sort((a, b) => a.ref - b.ref || a.kind - b.kind);
}
const triangles = (scene: Scene) => [...scene.getTriangleCounts() ?? []].sort(([a], [b]) => a - b);

before(installBrowser);
after(restoreBrowser);
beforeEach(() => { discardInstancedShards(); useViewerStore.setState({ clashResult: null, clashError: null, mutationViews: new Map() }); });

it('#14760 clash detection gets the same shapes, and #14759 the total the same triangles, when the file is opened again', async () => {
  const first = await firstOpening();
  const expected = await clashInput();
  assert.deepEqual(expected.map(({ ref, triangles: t }) => [ref, t]), [[1, 12], [2, 12], [3, 12], [4, 12], [5, 12], [5, 12]]);
  const counted = triangles(first);
  assert.deepEqual(counted, [[1, 12], [2, 12], [3, 12], [4, 12], [5, 24]]);

  const again = await reopen();
  assert.deepEqual(triangles(again), counted);
  assert.deepEqual(await clashInput(), expected);
});

const gatheredRefs = async () => (await gatherReleasedElements()).elements.map(({ ref }) => ref).sort();

it('#14752 clash detection asked for between the drawn scene and its data has every shape', async () => {
  await firstOpening();
  const expected = [await clashInput(), await gatheredRefs()];
  let early: Promise<unknown[]> | undefined;
  await reopen({ inGap() { early = Promise.all([clashInput(), gatheredRefs()]); } });
  assert.deepEqual(await early, expected);
});

it('#14752 so has one whose instanced shapes are read back, as the scene released them meanwhile', async (t) => {
  // A shape that was read back has a key of its own, and the box of its placed corners instead of a rounded-out one.
  const shapes = (input: Awaited<ReturnType<typeof clashInput>>) => input.map(({ ref, tag, triangles: t, box }) =>
    [ref, tag, t, ...box.map((v) => Math.round(v * 1000) / 1000 + 0)].join(' ')).sort();
  await firstOpening();
  const expected = shapes(await clashInput());
  let early: ReturnType<typeof clashInput> | undefined, readStored = () => {};
  const held = new Promise<void>((read) => { readStored = read; }), post = Worker.prototype.postMessage;
  t.after(() => { Worker.prototype.postMessage = post; });
  Worker.prototype.postMessage = function (this: Worker, request: { files?: string[] }) { // the ordinary shapes, which only the clash check reads
    if (request.files?.includes('cpu.bin')) void held.then(() => post.call(this, request)); else post.call(this, request);
  } as typeof post;
  const scene = await reopen({ inGap() { early = clashInput(); } });
  await withReleasedScene(scene, OCCURRENCES, async () => {
    readStored();
    const input = await early ?? [];
    assert.deepEqual(shapes(input), expected);
    assert.equal(input.filter(({ key }) => key.includes(':readback:')).length, OCCURRENCES.length);
  });
});

const clashRuns = () => {
  const walls = [{ combinator: 'AND' as const, rules: [Rule.ifcType(['IfcWall'])] }];
  useViewerStore.setState({ clashPresets: [{ id: 'walls', name: 'Walls', enabled: true, a: '*', b: '*', filterA: walls, filterB: walls }] as never });
  const runtime = createNativeClashRuntime({ runEpochRef: { current: 0 }, runAbortRef: { current: null } });
  const { runAll, runMatrix, runDuplicates } = runtime;
  return { runtime, runs: { runAll, runMatrix, runDuplicates } };
};

it('#14752 a run started in between shows as running, finds the clashes of the first opening, and is not out of date', async () => {
  const { runs } = clashRuns();
  const found = () => {
    const state = useViewerStore.getState(), { clashResult, clashError } = state;
    assert.equal(clashError, null);
    const stamp = analysisStampOf(clashResult);
    assert.ok(stamp, 'without a stamp no later change would show the result as out of date');
    assert.equal(isAnalysisStale(stamp, state), false);
    return clashResult?.clashes.map(({ a, b }) => [a.ref, b.ref].sort()).sort();
  };
  for (const [name, run] of Object.entries(runs)) {
    await firstOpening([[3, 0], [5, 0]], [wall(4, 0, [1, 0, 0, 1])]); // 1 and 4 stand in the same place, and so do the instanced 3 and 5
    await run();
    const expected = found();
    if (name === 'runDuplicates') assert.deepEqual(expected, [[1, 4], [3, 5]]); else assert.ok(expected?.length, name);
    useViewerStore.setState({ clashResult: null });
    let early: Promise<void> | undefined;
    await reopen({ inGap() {
      early = run();
      const { clashRunning, bumpGeometryContentVersion } = useViewerStore.getState();
      assert.equal(clashRunning, true, name);
      bumpGeometryContentVersion(); // as turning or realigning the model does: the run reads what is there afterwards
    } });
    await early;
    assert.deepEqual(found(), expected, name);
    assert.equal(useViewerStore.getState().clashRunning, false, name);
  }
});

/** The results that are published while `work` runs. */
async function published(work: () => Promise<void>): Promise<(string | undefined)[]> {
  const kinds: (string | undefined)[] = [];
  const stop = useViewerStore.subscribe((now, before) => { if (now.clashResult && now.clashResult !== before.clashResult) kinds.push(runRequestOf(now.clashResult)?.kind); });
  try { await work(); } finally { stop(); }
  return kinds;
}
const REQUESTS = { runAll: 'all', runMatrix: 'matrix', runDuplicates: 'duplicates' } as const;

it('#14752 a run started in between that is cancelled, cleared or torn down before the data is there publishes nothing', async () => {
  const { runtime, runs } = clashRuns();
  const ends = { cancelled: runtime.cancelRun, cleared: runtime.clearAll,
    'torn down': () => useViewerStore.setState(({ analysisRunGeneration }) => ({ analysisRunGeneration: analysisRunGeneration + 1 })) }; // as a session reset does
  for (const [name, run] of Object.entries(runs)) for (const [how, end] of Object.entries(ends)) {
    await firstOpening();
    let early: Promise<void> | undefined;
    const kinds = await published(async () => {
      await reopen({ async inGap() {
        early = run();
        end();
        await Promise.resolve();
        assert.equal(useViewerStore.getState().clashRunning, false, `${name} ${how}: at once`);
        assert.equal(await Promise.race([early.then(() => 'ended'), new Promise((late) => { setTimeout(late, 1000, 'still waits'); })]), 'ended', `${name} ${how}: before the data is there`);
      } });
    });
    const { clashResult, clashError, clashRunning } = useViewerStore.getState();
    assert.deepEqual([kinds, clashResult, clashError, clashRunning], [[], null, null, false], `${name} ${how}`);
  }
});

it('#14752 a run started just before the scene is drawn does not wait for the data either once it is cancelled', async () => {
  const { runtime, runs } = clashRuns();
  for (const [name, run] of Object.entries(runs)) {
    await firstOpening();
    let early: Promise<void> | undefined;
    const kinds = await published(async () => {
      await reopen({ beforeDraw(scene) {
        Object.assign(scene, { getInstancedClashSnapshot: undefined }); // no clash workers: only the main thread gathers this way
        early = run();
      }, async inGap() {
        await new Promise((passed) => { setTimeout(passed, 400); }); // past the run's frame wait, so it gathers and waits there
        assert.equal(useViewerStore.getState().clashRunning, true, `${name}: waits`);
        runtime.cancelRun();
        assert.equal(await Promise.race([early!.then(() => 'ended'), new Promise((late) => { setTimeout(late, 1000, 'still waits'); })]), 'ended', name);
      } });
    });
    const { clashResult, clashError, clashRunning } = useViewerStore.getState();
    assert.deepEqual([kinds, clashResult, clashError, clashRunning], [[], null, null, false], name);
  }
});

it('#14752 a run started in between refuses when the stored copy turns out unreadable, also when the file is loaded right after', async () => {
  for (const [name, run] of Object.entries(clashRuns().runs)) {
    const scene = await firstOpening();
    const { models } = useViewerStore.getState();
    let early: Promise<void> | undefined;
    const kinds = await published(async () => {
      await assert.rejects(reopen({ inGap() { disk.files.set('meta.bin', new ArrayBuffer(64)); early = run(); } }), /the stored copy was used/);
      show(scene); useViewerStore.setState({ models }); // read from the file: a set filter resolved before this has no members
      await early;
    });
    const { clashResult, clashError, clashErrorKind, clashRunning } = useViewerStore.getState();
    assert.deepEqual([kinds, clashResult, clashErrorKind, clashRunning], [[], null, 'unavailable', false], name);
    assert.match(clashError ?? '', /The model changed while the result was being prepared/, name);
  }
});

it('#14752 a run started in between ends with a message when a second file finishes while its set filters are evaluated', async (t) => {
  const { runMatrix } = clashRuns().runs;
  const { toGlobalId } = useViewerStore.getState();
  t.after(() => { useViewerStore.setState({ toGlobalId }); });
  await firstOpening();
  let early: Promise<void> | undefined, added = 0;
  const kinds = await published(async () => {
    await reopen({ inGap() {
      early = runMatrix();
      useViewerStore.setState({ toGlobalId(modelId, expressId) { // asked for each element a filter matched, so the rules are half made
        if (added++ === 0) addStoredModel('second', [wall(1, 0, [1, 0, 0, 1])]);
        return toGlobalId(modelId, expressId);
      } });
    } });
    await early;
  });
  assert.ok(added > 0, 'the filters were evaluated');
  assert.equal(useViewerStore.getState().models.size, 2);
  const { clashResult, clashError, clashErrorKind, clashRunning } = useViewerStore.getState();
  assert.deepEqual([kinds, clashResult, clashErrorKind, clashRunning], [[], null, 'unavailable', false]);
  assert.equal(clashError, new ClashRunInterruptedError('modelsChanged').message);
});

it('#14752 of two runs started in between only the later one publishes, whichever they are', async () => {
  const { runs } = clashRuns();
  const names = Object.keys(REQUESTS) as (keyof typeof REQUESTS)[];
  for (const first of names) for (const second of names) {
    await firstOpening();
    let both: Promise<unknown> | undefined;
    const kinds = await published(async () => {
      await reopen({ inGap() { both = Promise.all([runs[first](), runs[second]()]); } });
      await both;
    });
    assert.deepEqual([kinds, useViewerStore.getState().clashRunning], [[REQUESTS[second]], false], `${first}, then ${second}`);
  }
});

it('#14860 a stored copy without a full hash is not taken for the contents of the file', async () => {
  await firstOpening();
  for (const drawFirst of [true, false]) {
    const hits: ServedCacheHit[] = [];
    let early = -1;
    await reopen({ drawFirst, revalidate: (hit) => { hits.push(hit); }, inGap: drawFirst ? () => { early = hits.length; } : undefined });
    await waitFor(() => hits.length > 0, 'the served copy is handed on to be confirmed');
    assert.deepEqual(hits.map(({ modelId, expectedHash }) => [modelId, expectedHash]), [[MODEL, undefined]]);
    assert.equal(early, drawFirst ? 0 : -1, 'not before the model has its data, which is what is marked as not confirmed');
  }
});

it('#14760 a stored copy that cannot be read refuses the run instead of reporting no clashes', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  await assert.rejects(buildClashCatalog(), /“house” could not be read/);

  const detection = createClashDetection({ runEpochRef: { current: 0 }, runAbortRef: { current: null }, discardSolidPresentation() {} });
  for (const run of [detection.runAll, detection.runDuplicates]) {
    useViewerStore.setState({ clashError: null, clashErrorKind: null });
    await run();
    const { clashResult, clashError, clashErrorKind } = useViewerStore.getState();
    assert.equal(clashResult, null, 'no result, so no "0 clashes"');
    assert.match(clashError ?? '', /“house” could not be read/);
    assert.equal(clashErrorKind, 'unavailable');
  }
});

it('#14787 a stored copy found damaged as the run ends is named and deleted all the same, a sound one stays', async () => {
  const damaged = new RangeError('Offset is outside the bounds of the DataView');
  for (const [what, damage] of [['sound', undefined], ['missing', () => null], ['damaged', () => { throw damaged; }]] as const) {
    await firstOpening();
    disk.deleted.length = 0;
    await reopen();
    const run = new AbortController(), file = disk.files.get('cpu.bin')!, copy = file.slice(0);
    // The run ends while the disk is read, before the read has said how it went.
    Object.defineProperty(file, 'slice', { configurable: true, value: () => { run.abort(); return damage ? damage() : copy; } });
    const read = readStoredFlatMeshes(useViewerStore.getState().models.get(MODEL)!, { signal: run.signal });
    await assert.rejects(read, damage ? /“house” could not be read/ : (error) => error === run.signal.reason, what);
    assert.equal(disk.deleted.length, damage ? 1 : 0, what);
  }
});

it('#14760 a model that is only partly readable refuses the run too', async () => {
  await firstOpening();
  const scene = await reopen();
  assert.equal((await clashInput()).length, 6, 'complete before the loss');
  scene.removeInstancedTemplatesForModel(0);
  for (const gather of [buildClashCatalog, gatherClashElements]) await assert.rejects(gather(), /“house” could not be read/);

  await firstOpening();
  tellPartMissing(MODEL); // as the upload does when a part of a first opening fails
  for (const gather of [buildClashCatalog, gatherClashElements]) await assert.rejects(gather(), /“house” could not be read/);
});

it('#14760 an element\'s own mesh does not stand in for its lost instanced shape', async () => {
  const mixed: [number, number][] = [[5, -0.5]];
  await firstOpening(mixed);
  const scene = await reopen();
  assert.deepEqual((await clashInput()).filter(({ ref }) => ref === 5).map(({ box }) => Math.round(box[0] * 10) / 10), [20, -0.5], 'both kinds of wall 5');
  scene.removeInstancedTemplatesForModel(0);
  for (const gather of [buildClashCatalog, gatherClashElements]) await assert.rejects(gather(), /“house” could not be read/);

  // Meshed again: all of its pieces are in memory now, and the occurrence is meant to be gone.
  useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[5, [wall(5, 30, [1, 0, 0, 1])]]]));
  assert.deepEqual((await clashInput()).filter(({ ref }) => ref === 5).map(({ box }) => box[0]), [30]);
  assert.equal((await gatherClashElements()).elements.length, 3);
});

it('#14760 a deleted element is not missing', async () => {
  await firstOpening([[5, -0.5]]);
  const scene = await reopen();
  const model = useViewerStore.getState().models.get(MODEL);
  const edits = new MutablePropertyView(model?.ifcDataStore?.properties ?? null, MODEL);
  useViewerStore.setState({ mutationViews: new Map([[MODEL, edits]]) });
  assert.ok(edits.deleteEntity(5));
  scene.removeMeshesForEntity(5);
  assert.deepEqual((await clashInput()).map(({ ref }) => ref), [1, 2]);
  assert.deepEqual((await gatherClashElements()).elements.map(({ ref }) => ref), [1, 2]);
});

it('#14760 a see-through occurrence, which only the flat mesh draws, is not missing', async () => {
  await firstOpening([[3, 0], [2, 0.5, 0.4]]);
  await reopen();
  assert.deepEqual((await clashInput()).map(({ ref }) => ref), [1, 2, 3, 5]);
  assert.deepEqual((await gatherClashElements()).elements.map(({ ref }) => ref).sort(), [1, 2, 3, 5]);
});

it('#14760 an active appearance preview refuses the run and says so; applied, undone, meshed again or deleted, the element does not', async () => {
  for (const id of [3, 5]) { // instanced only, and with its own mesh as well
    await firstOpening([[3, 0], [5, -0.5]]);
    const scene = await reopen();
    const shapesOf = async () => {
      const boxes = (await clashInput()).filter(({ ref }) => ref === id).map(({ box }) => Math.round(box[0] * 10) / 10);
      assert.equal((await gatherClashElements()).elements.filter(({ ref }) => ref === id).length, boxes.length, 'both readers agree');
      return boxes;
    };
    const original = await shapesOf();
    const preview = scene.retainInstancedOccurrence(id, 0);
    preview.setSuppressed(true);
    for (const gather of [buildClashCatalog, gatherClashElements]) {
      await assert.rejects(gather(), /“house” could not be read.* If an appearance preview is open, apply or cancel it first\. Otherwise open the file again/);
    }
    preview.setSuppressed(false);
    assert.deepEqual(await shapesOf(), original, 'cancelled');

    // What applying and undoing an appearance command do: the store takes the replacement, or drops it again.
    const publish = (instanced: boolean) => {
      const replacement = wall(id, 30, [1, 0, 0, 1]);
      const group = { globalId: id, modelIndex: 0, parts: [replacement], materializedOriginals: [replacement], instanced };
      const geometryResult = geometryWithAppearance(MODEL, [group], { getScene: () => scene } as unknown as Renderer);
      useViewerStore.setState(({ models }) => ({ models: new Map(models).set(MODEL, { ...models.get(MODEL)!, geometryResult }) }));
      preview.setSuppressed(!instanced);
    };
    publish(false);
    assert.deepEqual(await shapesOf(), [30], 'applied');
    publish(true);
    assert.deepEqual(await shapesOf(), original, 'undone');

    preview.setSuppressed(true);
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[id, [wall(id, 40, [1, 0, 0, 1])]]]));
    assert.deepEqual(await shapesOf(), [40], 'meshed again');

    const edits = new MutablePropertyView(useViewerStore.getState().models.get(MODEL)?.ifcDataStore?.properties ?? null, MODEL);
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[id, []]]));
    useViewerStore.setState({ mutationViews: new Map([[MODEL, edits]]) });
    assert.ok(edits.deleteEntity(id));
    assert.deepEqual(await shapesOf(), [], 'deleted');
    useViewerStore.setState({ mutationViews: new Map() });
  }
});

it('#14851 no tab can clear any copy of the file from before it is shown until it is closed, and a reopen that fails lets go', async t => {
  const opfs = new FolderOpfs(), page = opfs.env({});
  const others = Object.getOwnPropertyDescriptor(navigator, 'locks')!;
  t.after(() => { Object.defineProperty(navigator, 'locks', others); });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: page.locks });
  await firstOpening();
  const [key] = Object.keys(disk.entries) as [string];
  const isHeld = async () => {
    await new Promise(resolve => setTimeout(resolve));
    return (await heldLocks(page.locks)).has(storedModelLock(key));
  };
  const during: boolean[] = [], look = async () => { during.push(await isHeld()); };
  for (const [how, expected] of [
    [{ inGap: look, whileFinalizing: look }, [true, true]], // drawn first, then the rest is read (#14752)
    [{ drawFirst: false, whileFinalizing: look }, [true]],
  ] as const) {
    during.length = 0;
    const { outcome } = await tryReopen(how);
    assert.deepEqual([outcome, during, await isHeld()], ['served', expected, true]);
    useViewerStore.setState(fixtureModels());
    assert.equal(await isHeld(), false, 'closed');
  }

  opfs.onLock = name => { if (name === storedModelLock(key)) throw new Error('refused'); };
  for (const drawFirst of [true, false]) {
    disk.deleted.length = 0;
    assert.equal((await tryReopen({ drawFirst })).outcome, 'miss', 'nothing is shown from a copy that another tab may be clearing');
    assert.deepEqual(disk.deleted, [], 'the copy itself is good');
  }
  opfs.onLock = undefined;

  disk.files.delete('meta.bin');
  assert.equal((await tryReopen({ drawFirst: false })).outcome, 'miss');
  assert.equal(await isHeld(), false, 'not opened');
});
