/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Renderer } from './index.js';
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import type { ReleasedSceneRebuildContext } from './released-scene-recovery.js';
import type { Scene } from './scene.js';

(globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

function canvas(): HTMLCanvasElement {
  return { width: 64, height: 64, getBoundingClientRect: () => ({ width: 64, height: 64 }) } as unknown as HTMLCanvasElement;
}

/** A lost renderer whose scene released its CPU geometry. */
function lostReleasedRenderer() {
  const renderer = new Renderer(canvas());
  const calls: string[] = [];
  renderer['deviceLost'] = true;
  renderer['deviceLostGeneration'] = renderer['initGeneration'];
  renderer['scene']['prepareDeviceRecovery'] = () => ({ ok: false, reason: 'cpu-geometry-released' }) as never;
  renderer['scene']['discardGpuResourcesForRecovery'] = () => { calls.push('discard'); };
  renderer['scene']['resetReleasedForRebuild'] = () => { calls.push('reset'); };
  renderer['scene']['restoreGpuResourcesAfterRecovery'] = () => { throw new Error('a released scene has no CPU pieces to restore'); };
  renderer['refreshPlacementBounds'] = () => { calls.push('bounds'); };
  renderer['teardown'] = () => { renderer['ready'] = false; renderer['pipeline'] = null; };
  renderer['initOnce'] = async (generation: number) => {
    renderer['recovery'].initStartedGeneration = generation; // as the real initOnce records
    calls.push('init');
    renderer['pipeline'] = { replacement: true } as never;
    const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
    device.device = { replacement: true } as unknown as GPUDevice;
    device.context = {} as GPUCanvasContext;
  };
  return { renderer, calls };
}

/** The scene holds templates of `held` models until the discard empties the list, as the real discard does. */
function heldTemplates(renderer: Renderer, held: number[]): void {
  let templates = held;
  (renderer.getScene() as unknown as { getInstancedModelIndices: () => number[] }).getInstancedModelIndices = () => templates;
  renderer['scene']['discardGpuResourcesForRecovery'] = () => { templates = []; };
}

/** A gate the test opens, and a signal that the code under test reached it. */
function gate() {
  let open!: () => void, reached!: () => void;
  const opened = new Promise<void>((done) => { open = done; });
  const arrived = new Promise<void>((done) => { reached = done; });
  return { open, arrived, wait: () => { reached(); return opened; } };
}

describe('released scene device recovery (#10264)', () => {
  it('is refused without a registered rebuild, as before', async () => {
    const { renderer } = lostReleasedRenderer();
    assert.deepStrictEqual(await renderer.recoverDevice(), { ok: false, reason: 'cpu-geometry-released' });
  });

  it('rebuilds through the replacement device before readiness, keeping placements', async () => {
    const { renderer, calls } = lostReleasedRenderer();
    let seen: ReleasedSceneRebuildContext | undefined;
    let readyDuringRebuild: boolean | undefined;
    renderer.setReleasedSceneRebuild(async (context) => {
      seen = context;
      readyDuringRebuild = renderer.isReady();
      calls.push('rebuild');
      return context.isCurrent();
    });
    const result = await renderer.recoverDevice();
    assert.deepStrictEqual(result, { ok: true, omissions: [] });
    assert.deepStrictEqual(calls, ['discard', 'init', 'reset', 'rebuild', 'bounds'], 'reset (not clear) runs after the new device, before the rebuild');
    assert.equal(readyDuringRebuild, false, 'nothing may draw or pick a half-rebuilt scene');
    assert.deepStrictEqual(seen?.device, { replacement: true }, 'the rebuild uploads through the replacement device');
    assert.deepStrictEqual(seen?.pipeline, { replacement: true });
    assert.equal(seen?.scene, renderer.getScene());
    assert.equal(renderer.isDeviceLost(), false);
    assert.equal(renderer.isReady(), true);
  });

  it('keeps no restaged instance template vertices on the CPU', async () => {
    const { renderer } = lostReleasedRenderer();
    const template = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3) };
    renderer.setReleasedSceneRebuild(async () => {
      (renderer.getScene() as unknown as { instancedTemplateCpu: unknown[] }).instancedTemplateCpu = [template];
      return true;
    });
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.equal(template.positions.length + template.normals.length + template.indices.length, 0, 'released like the original release did');
  });

  it('#10937 a rebuild that restages model A, then fails on model B, leaves nothing of A behind', async () => {
    const { renderer, calls } = lostReleasedRenderer();
    const scene = renderer.getScene() as unknown as { instancedTemplateCpu: unknown[] };
    renderer['scene']['resetReleasedForRebuild'] = () => { calls.push('reset'); scene.instancedTemplateCpu = []; }; // as the real reset drops templates
    renderer.setReleasedSceneRebuild(async () => {
      calls.push('rebuild');
      scene.instancedTemplateCpu = [{ positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3) }]; // A restaged
      return false; // B's backing was incomplete
    });
    assert.equal((await renderer.recoverDevice()).ok, false);
    assert.deepStrictEqual(calls.slice(-2), ['rebuild', 'reset'], 'the failed attempt resets what it restaged');
    assert.deepStrictEqual(scene.instancedTemplateCpu, [], "no restaged template (or its CPU vertices) of A survives the failure");
  });

  it('#10937 a clear and a new load during the rebuild: the stale failure never resets the new load away', async () => {
    const { renderer, calls } = lostReleasedRenderer();
    const scene = renderer.getScene() as unknown as { instancedTemplateCpu: unknown[]; replayEpoch: number };
    renderer['scene']['resetReleasedForRebuild'] = () => { calls.push('reset'); scene.instancedTemplateCpu = []; }; // as the real reset drops templates
    const newLoad = { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3) };
    renderer.setReleasedSceneRebuild(async (context) => {
      calls.push('rebuild');
      scene.replayEpoch++; // a scene.clear() during the storage await...
      scene.instancedTemplateCpu = [newLoad]; // ...and a new load's geometry
      return context.isCurrent();
    });
    assert.equal((await renderer.recoverDevice()).ok, false, 'the stale rebuild fails');
    assert.deepStrictEqual(calls.slice(-1), ['rebuild'], 'no reset after a clear moved the scene on');
    assert.deepStrictEqual(scene.instancedTemplateCpu, [newLoad], "the new load's geometry survives the stale failure");
  });

  it('#10937 an incomplete first attempt, then a complete retry, restores the ORIGINAL pre-loss instanced membership', async () => {
    const { renderer } = lostReleasedRenderer();
    const scene = renderer.getScene() as unknown as { getInstancedModelIndices: () => number[] };
    let templates = [0, 2]; // the scene drew instancing of models 0 and 2 before the loss
    scene.getInstancedModelIndices = () => templates;
    renderer['scene']['resetReleasedForRebuild'] = () => { templates = []; }; // the failed attempt's reset removes them
    const seen: number[][] = [];
    let complete = false;
    renderer.setReleasedSceneRebuild(async (context) => { seen.push([...context.instancedModelIndices].sort()); return complete; });
    assert.equal((await renderer.recoverDevice()).ok, false, 'the backing was incomplete');
    complete = true;
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.deepStrictEqual(seen, [[0, 2], [0, 2]], 'the retry restages what the scene drew before the loss, never the emptied set');
    templates = [5];
    (renderer.getScene() as unknown as { clear: () => void }).clear(); // a successor scene: new content
    renderer['deviceLost'] = true;
    renderer['deviceLostGeneration'] = renderer['initGeneration'];
    await renderer.recoverDevice();
    assert.deepStrictEqual(seen.at(-1), [5], 'after a successful recovery and a successor, the membership is captured fresh');
  });

  for (const whole of [true, false]) {
    it(`#10937 a stale recovery (rebuild ${whole ? 'whole' : 'incomplete'}) whose newer init already built never tears that init down`, async () => {
      const { renderer } = lostReleasedRenderer();
      const backing = gate();
      renderer.setReleasedSceneRebuild(async () => { await backing.wait(); return whole; });
      const recovering = renderer.recoverDevice();
      await backing.arrived; // the rebuild awaits its backing
      // A newer public init starts and completes while the old recovery waits.
      const newer = ++renderer['initGeneration'];
      await renderer['initOnce'](newer);
      const built = { newer: true };
      renderer['pipeline'] = built as never;
      renderer['deviceLost'] = false;
      renderer['ready'] = true;
      let teardowns = 0;
      renderer['teardown'] = () => { teardowns++; renderer['ready'] = false; renderer['pipeline'] = null; };
      backing.open();
      const result = await recovering;
      assert.equal(result.ok, false, 'the stale recovery is superseded');
      assert.equal(teardowns, 0, "it never tears down the newer init's state");
      assert.equal(renderer['pipeline'], built, "the newer init's pipeline survives");
      assert.equal(renderer.isReady(), true, 'and stays ready');
      assert.equal(renderer.isDeviceLost(), false, 'never latched lost by the stale recovery');
    });
  }

  it('#10937 scene.clear() during the awaited instanced read: no restage, no readiness, and the successor content is never torn down', async () => {
    const { renderer } = lostReleasedRenderer();
    const backing = gate();
    let restaged = 0, clearingTeardowns = 0;
    renderer['teardown'] = (clearScene = true) => { if (clearScene) clearingTeardowns++; renderer['ready'] = false; renderer['pipeline'] = null; };
    renderer.setReleasedSceneRebuild(async (context) => {
      await backing.wait(); // reading the backing's instanced shards
      if (!context.isCurrent()) return false; // the host stops at the fence
      restaged++;
      return true;
    });
    const recovering = renderer.recoverDevice();
    await backing.arrived;
    renderer.getScene().clear(); // a new load (successor content) clears the same scene object
    backing.open();
    const result = await recovering;
    assert.equal(result.ok, false, 'the rebuild of the old content is stale');
    assert.equal(restaged, 0, 'the removed model is never restaged');
    assert.equal(renderer.isReady(), false, 'never published ready for the cleared content');
    assert.equal(clearingTeardowns, 0, "the successor's scene content is never torn down");
  });

  it('#10937 an incomplete recovery, then a reshape that drops model B: the retry never resurrects B', async () => {
    const { renderer } = lostReleasedRenderer();
    const scene = renderer.getScene() as unknown as { getInstancedModelIndices: () => number[]; clearFlatGeometryForRebuild(g: unknown[], present: ReadonlySet<number>): void };
    let templates = [0, 2]; // A (0) and B (2) drew instancing before the loss
    scene.getInstancedModelIndices = () => templates;
    renderer['scene']['resetReleasedForRebuild'] = () => { templates = []; }; // the failed attempt's reset
    const seen: number[][] = [];
    let complete = false;
    renderer.setReleasedSceneRebuild(async (context) => { seen.push([...context.instancedModelIndices].sort()); return complete; });
    assert.equal((await renderer.recoverDevice()).ok, false, 'the first attempt is incomplete');
    // A reshape (B hidden, still in the store) keeps only A's templates. B's are already gone, so its
    // removal loop finds nothing to remove: only the reshape's present set says B left.
    scene.clearFlatGeometryForRebuild([], new Set([0]));
    complete = true;
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.deepStrictEqual(seen, [[0, 2], [0]], 'the retry restages A only; B is not resurrected');
  });

  it('#10937 a direct template removal of model 2 during the awaited shard read: no resurrection, no readiness; the retry restages without it', async () => {
    const { renderer } = lostReleasedRenderer();
    heldTemplates(renderer, [0, 2]);
    const backing = gate();
    const restaged: number[] = [];
    const seen: number[][] = [];
    let attempt = 0;
    renderer.setReleasedSceneRebuild(async (context) => {
      seen.push([...context.instancedModelIndices].sort());
      if (++attempt === 1) await backing.wait(); // storing / reading the backed shards
      for (const index of context.instancedModelIndices) { if (!context.isCurrent()) return false; restaged.push(index); }
      return true;
    });
    const recovering = renderer.recoverDevice();
    await backing.arrived;
    renderer.getScene().removeInstancedTemplatesForModel(2); // model 2 removed while the rebuild awaits
    backing.open();
    const result = await recovering;
    assert.equal(result.ok, false, 'the rebuild over the stale membership is not whole');
    assert.equal(renderer.isReady(), false, 'never published ready');
    assert.deepEqual(restaged, [], 'nothing restaged over the stale membership, model 2 least of all');
    assert.equal((await renderer.recoverDevice()).ok, true, 'a retry over the current membership succeeds');
    assert.deepEqual(seen.at(-1), [0], 'and never resurrects model 2');
    assert.deepEqual(restaged, [0]);
  });

  for (const change of ['removal', 'reshape', 'clear'] as const) {
    it(`#10937 a ${change} while the replacement device initializes`, async () => {
      const { renderer } = lostReleasedRenderer();
      const scene = renderer.getScene();
      heldTemplates(renderer, [0, 2]);
      const init = renderer['initOnce'];
      const replacement = gate();
      renderer['initOnce'] = async (generation: number) => { await replacement.wait(); return init(generation); };
      const seen: number[][] = [];
      renderer.setReleasedSceneRebuild(async (context) => { seen.push([...context.instancedModelIndices].sort()); return context.isCurrent(); });
      const recovering = renderer.recoverDevice();
      await replacement.arrived; // membership kept, the replacement device not yet up
      if (change === 'removal') scene.removeInstancedTemplatesForModel(2);
      else if (change === 'reshape') (scene as unknown as { clearFlatGeometryForRebuild(g: unknown[], present: ReadonlySet<number>): void }).clearFlatGeometryForRebuild([], new Set([0])); // model 2 hidden
      else scene.clear();
      replacement.open();
      const result = await recovering;
      if (change === 'clear') {
        assert.equal(result.ok, false, 'new content: the released recovery is stale');
        assert.deepStrictEqual(seen, [], 'nothing is restaged onto it');
        assert.equal(renderer.isReady(), false, 'never published ready');
      } else {
        // Failing here would send the retry to the ordinary CPU restore, which uploads the released templates empty.
        assert.equal(result.ok, true, 'the released rebuild goes on over the updated membership');
        assert.deepStrictEqual(seen, [[0]], 'model 2 is never restaged');
      }
    });
  }

  it('an incomplete rebuild leaves the renderer lost and reports a retryable failure', async () => {
    const { renderer } = lostReleasedRenderer();
    renderer.setReleasedSceneRebuild(async () => false);
    const result = await renderer.recoverDevice();
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.reason, 'scene-restore-failed');
    assert.equal(renderer.isDeviceLost(), true);
    assert.equal(renderer.isReady(), false);
  });

  it('a loss of the replacement device during the rebuild fences it and fails', async () => {
    const { renderer } = lostReleasedRenderer();
    let currentAfterLoss: boolean | undefined;
    renderer.setReleasedSceneRebuild(async (context) => {
      renderer['deviceLossSequence']++; // the replacement's own device.lost settled
      currentAfterLoss = context.isCurrent();
      return true;
    });
    const result = await renderer.recoverDevice();
    assert.equal(currentAfterLoss, false, 'every later batch sees the fence');
    assert.equal(result.ok, false);
    assert.equal(renderer.isReady(), false);
  });

  it('a destroy during the rebuild supersedes it without publishing readiness', async () => {
    const { renderer } = lostReleasedRenderer();
    renderer.setReleasedSceneRebuild(async () => { renderer['destroyed'] = true; return true; });
    const result = await renderer.recoverDevice();
    assert.deepStrictEqual(result, { ok: false, reason: 'renderer-destroyed' });
    assert.equal(renderer.isReady(), false);
  });

  for (const by of ['init', 'destroy'] as const) {
    it(`a rebuild that REJECTS after a newer ${by} is superseded, not a failure of the newer lifecycle`, async () => {
      const { renderer } = lostReleasedRenderer();
      let teardownsAfterSupersede = 0;
      renderer.setReleasedSceneRebuild(async () => {
        await Promise.resolve();
        if (by === 'init') renderer['initGeneration']++; else renderer['destroyed'] = true;
        const teardown = renderer['teardown'];
        renderer['teardown'] = (clear?: boolean) => { if (!clear) teardownsAfterSupersede++; teardown(clear); };
        throw new Error('backing read failed after the recovery was superseded');
      });
      const result = await renderer.recoverDevice();
      assert.equal(result.ok, false);
      assert.equal(!result.ok && result.reason, 'renderer-destroyed', 'superseded, never scene-restore-failed');
      if (by === 'init') assert.equal(!result.ok && result.superseded, true);
      assert.equal(teardownsAfterSupersede, 0, 'no failure teardown of the newer lifecycle');
    });
  }

  it('#10937 hands the rebuild exactly the instanced model indices the scene held before the loss', async () => {
    const { renderer } = lostReleasedRenderer();
    let held = [2, 5];
    renderer['scene']['getInstancedModelIndices'] = () => held;
    renderer['scene']['discardGpuResourcesForRecovery'] = () => { held = []; }; // the discard empties the template list
    let seen: ReadonlySet<number> | undefined;
    renderer.setReleasedSceneRebuild(async (context) => { seen = context.instancedModelIndices; return true; });
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.deepStrictEqual([...(seen ?? [])].sort(), [2, 5], 'captured before the discard, so a hidden model stays out');
  });

  // The window between the released verdict and recoverReleasedScene is the lazy import in device-recovery.ts.
  // A microtask queued from inside prepareDeviceRecovery runs at that await, before the import's continuation
  // can (FIFO), so the mutation lands in the window without any timer; `calls` proves the recovery had not begun.
  for (const change of ['removal', 'clear', 'flat clear'] as const) {
    it(`#10937 a template ${change} while the recovery module loads`, async () => {
      const { renderer, calls } = lostReleasedRenderer();
      const scene = renderer.getScene();
      const host = scene as unknown as { geometryReleased: boolean; getInstancedModelIndices: () => number[] };
      host.geometryReleased = true;
      let templates = [0, 2];
      host.getInstancedModelIndices = () => templates;
      const remove = scene.removeInstancedTemplatesForModel.bind(scene);
      scene.removeInstancedTemplatesForModel = (index) => { templates = templates.filter((t) => t !== index); return remove(index); };
      let callsAtMutation: string[] | undefined;
      renderer['scene']['prepareDeviceRecovery'] = () => {
        if (!callsAtMutation) queueMicrotask(() => {
          callsAtMutation = [...calls];
          if (change === 'removal') scene.removeInstancedTemplatesForModel(2);
          else if (change === 'clear') { scene.clear(); templates = []; }
          else scene.clearFlatGeometry(); // snapshot hydrate/abandon: flat only, the released templates stay
        });
        // As prepareSceneDeviceRecovery reads it. A flat clear resets the flag although its templates keep no CPU vertices.
        return (host.geometryReleased ? { ok: false, reason: 'cpu-geometry-released' } : { ok: true }) as never;
      };
      let cpuRestores = 0;
      renderer['scene']['restoreGpuResourcesAfterRecovery'] = () => { cpuRestores++; throw new Error('fixture: no CPU restore'); };
      const seen: number[][] = [];
      renderer.setReleasedSceneRebuild(async (context) => { seen.push([...context.instancedModelIndices].sort()); return true; });
      const result = await renderer.recoverDevice();
      assert.deepStrictEqual(callsAtMutation, [], 'the mutation landed before the released recovery began');
      if (change === 'removal') {
        assert.equal(result.ok, true, 'a removal is read live: the scene is still released');
        assert.deepStrictEqual(seen, [[0]], 'model 2 is not restaged');
      } else if (change === 'flat clear') {
        assert.equal(result.ok, true, 'the released rebuild still owns a flat-cleared scene: its reset clears flat state anyway');
        assert.deepStrictEqual(seen, [[0, 2]]);
        assert.equal(cpuRestores, 0, 'never the CPU restore, which would upload the released templates empty');
      } else {
        assert.deepStrictEqual(seen, [], 'a cleared scene is no longer released: the backing is never replayed onto it');
        assert.equal(cpuRestores, 1, 'the verdict is re-taken, so the cleared scene takes the ordinary CPU restore');
        assert.equal(renderer.isReady(), false);
      }
    });
  }

  it('clearing the rebuild refuses again', async () => {
    const { renderer } = lostReleasedRenderer();
    renderer.setReleasedSceneRebuild(async () => true);
    renderer.setReleasedSceneRebuild(null);
    assert.deepStrictEqual(await renderer.recoverDevice(), { ok: false, reason: 'cpu-geometry-released' });
  });
});

(globalThis as Record<string, unknown>).GPUBufferUsage ??= { COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64 };

/** A fake GPU device for real template uploads. */
function fakeGpu(): GPUDevice {
  const buffer = (size: number) => ({ size, destroy() {} });
  return {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: (desc: { size: number }) => buffer(desc.size),
    createBindGroup: () => ({}),
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
}

/** One instanced template with one occurrence. */
function oneTemplateShard(entityId: number): DecodedInstancedShard {
  return {
    templates: [{ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]), origin: [0, 0, 0] }],
    instances: [{ templateIndex: 0, entityId, color: [0.4, 0.5, 0.6, 1], transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }],
    carriesItemIds: false,
  };
}

/** The fixture with the scene's own preparation, discard and reset in place of its stubs. */
function lostReleasedRealScene() {
  const fixture = lostReleasedRenderer();
  const scene = fixture.renderer.getScene() as unknown as Record<string, unknown> & { geometryReleased: boolean };
  for (const stub of ['prepareDeviceRecovery', 'discardGpuResourcesForRecovery', 'resetReleasedForRebuild']) delete scene[stub];
  scene.geometryReleased = true; // as releaseGeometryData() leaves it
  let cpuRestores = 0;
  scene.restoreGpuResourcesAfterRecovery = () => { cpuRestores++; }; // an empty scene restores "fine"
  return { ...fixture, cpuRestores: () => cpuRestores };
}

describe('released recovery retry and device-init templates (deferred from #12210)', () => {
  it('a retry after a failed attempt reset the scene rebuilds it again, never an ok CPU restore of the empty scene', async () => {
    const { renderer, cpuRestores } = lostReleasedRealScene();
    let attempts = 0, complete = false;
    renderer.setReleasedSceneRebuild(async () => { attempts++; return complete; });
    assert.equal((await renderer.recoverDevice()).ok, false, 'the backing was incomplete');
    complete = true;
    const retry = await renderer.recoverDevice();
    assert.equal(cpuRestores(), 0, 'the reset scene has no CPU pieces: the ordinary restore would draw nothing');
    assert.equal(attempts, 2, 'the retry rebuilds from the backing');
    assert.deepStrictEqual(retry, { ok: true, omissions: [] });
  });

  it('a retry after a failed attempt reset the scene, with the rebuild unregistered, is refused', async () => {
    const { renderer, cpuRestores } = lostReleasedRealScene();
    renderer.setReleasedSceneRebuild(async () => false);
    assert.equal((await renderer.recoverDevice()).ok, false);
    renderer.setReleasedSceneRebuild(null);
    assert.deepStrictEqual(await renderer.recoverDevice(), { ok: false, reason: 'cpu-geometry-released' });
    assert.equal(cpuRestores(), 0);
  });

  it('a reshape after a failed attempt (it clears the released flag) still leaves the retry to the rebuild', async () => {
    const { renderer, cpuRestores } = lostReleasedRealScene();
    let attempts = 0, complete = false;
    renderer.setReleasedSceneRebuild(async () => { attempts++; return complete; });
    assert.equal((await renderer.recoverDevice()).ok, false);
    (renderer.getScene() as unknown as { clearFlatGeometryForRebuild(g: unknown[], present: ReadonlySet<number>): void }).clearFlatGeometryForRebuild([], new Set([0]));
    complete = true;
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.equal(attempts, 2);
    assert.equal(cpuRestores(), 0);
  });

  it('#12259 a scene awaiting its rebuild reads released, after a failed attempt and after a reshape between attempts', async () => {
    const { renderer } = lostReleasedRealScene();
    const scene = renderer.getScene() as unknown as Scene;
    let complete = false;
    renderer.setReleasedSceneRebuild(async () => complete);
    assert.equal((await renderer.recoverDevice()).ok, false);
    assert.equal(scene.isGeometryDataReleased(), true, 'the failed attempt reset the scene: it has no CPU piece');
    (scene as unknown as { clearFlatGeometryForRebuild(g: unknown[], present: ReadonlySet<number>): void }).clearFlatGeometryForRebuild([], new Set([0]));
    assert.equal(scene.isGeometryDataReleased(), true, 'a reshape restores no CPU piece of the released content');
    const resident = { expressId: 9, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] };
    const reshape = () => (scene as unknown as { clearFlatGeometryForRebuild(g: unknown[], present: ReadonlySet<number>): void }).clearFlatGeometryForRebuild([], new Set([0]));
    // A CPU piece added since is resident, so a later release must really release it.
    scene.addMeshData(resident as unknown as Parameters<Scene['addMeshData']>[0]);
    assert.equal(scene.isGeometryDataReleased(), false, 'a CPU mesh');
    reshape();
    scene.queueMeshes([resident as unknown as Parameters<Scene['addMeshData']>[0]]);
    assert.equal(scene.isGeometryDataReleased(), false, 'a queued CPU mesh');
    reshape();
    scene.addInstancedShard(fakeGpu(), oneTemplateShard(42), 0);
    assert.equal(scene.isGeometryDataReleased(), false, 'an instanced template with CPU vertices');
    scene.releaseInstancedCpuGeometry();
    assert.equal(scene.isGeometryDataReleased(), true, 'its vertices released');
    const holder = scene as unknown as { compact?: { hasQueued: boolean; meshCount: number } };
    for (const compact of [{ hasQueued: true, meshCount: 0 }, { hasQueued: false, meshCount: 1 }]) {
      holder.compact = compact;
      assert.equal(scene.isGeometryDataReleased(), false, `compact pages queued or drawn: ${JSON.stringify(compact)}`);
    }
    holder.compact = undefined;
    complete = true;
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.equal(scene.isGeometryDataReleased(), true);
    scene.clear();
    assert.equal(scene.isGeometryDataReleased(), false, 'a clear() hands the scene to new content');
  });

  it('a rebuild with no flat fragment leaves the scene released for the next loss; a rebuild may still release its own CPU pieces', async () => {
    const { renderer } = lostReleasedRealScene();
    const scene = renderer.getScene() as unknown as Scene;
    let releasedDuringRebuild: boolean | undefined, readsReleasedDuringRebuild: boolean | undefined;
    renderer.setReleasedSceneRebuild(async ({ device }) => {
      releasedDuringRebuild = (scene as unknown as { geometryReleased: boolean }).geometryReleased; // the flag releaseGeometryData() returns early on
      readsReleasedDuringRebuild = scene.isGeometryDataReleased();
      scene.addInstancedShard(fakeGpu(), oneTemplateShard(42), 0); // instancing only
      return device !== undefined;
    });
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.equal(releasedDuringRebuild, false, 'a host that re-adds CPU meshes can still call releaseGeometryData()');
    assert.equal(readsReleasedDuringRebuild, true, 'callers see no CPU piece in the reset scene (#12259)');
    assert.equal(scene.isGeometryDataReleased(), true, 'no CPU piece kept: the next loss is a released recovery, not a CPU restore of vertex-less templates');
  });

  it('with GPU-driven instancing, a rebuild frees the restaged template arrays the pool grouped (#11373)', async () => {
    const { setFlagsFromString } = await import('node:v8');
    const { runInNewContext } = await import('node:vm');
    setFlagsFromString('--expose_gc');
    const gc = runInNewContext('gc') as () => void;
    (globalThis as Record<string, unknown>).GPUBufferUsage = { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
    const pooledGpu = {
      limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
      createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
      createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}), createComputePipeline: () => ({}),
      createBindGroup: () => ({}), pushErrorScope() {}, popErrorScope: async () => null,
      createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
      queue: { submit() {}, writeBuffer() {} },
    } as unknown as GPUDevice;
    const { renderer } = lostReleasedRealScene();
    const scene = renderer.getScene() as unknown as Scene;
    assert.equal(scene.setGpuInstancing(true), true);
    let refs: WeakRef<object>[] = [];
    renderer.setReleasedSceneRebuild(async () => {
      const restaged = oneTemplateShard(42), template = restaged.templates[0]!;
      refs = [new WeakRef(template.positions), new WeakRef(template.normals), new WeakRef(template.indices)];
      scene.addInstancedShard(pooledGpu, restaged, 0); // instancing only: the replay leaves no flat fragment
      return true;
    });
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.notEqual(scene.getGpuInstancePool(), null, 'the pool holds the restaged template');
    let live = refs.length;
    for (let round = 0; round < 10 && live > 0; round++) {
      await new Promise((resolve) => setTimeout(resolve, 0)); // WeakRef targets survive the current job
      gc();
      live = refs.filter((ref) => ref.deref() !== undefined).length;
    }
    assert.equal(live, 0, 'released like releaseGeometryData() releases them');
    assert.equal(scene.isGeometryDataReleased(), true);
  });

  it('a clear() after a failed attempt hands the scene to new content: the retry takes the ordinary restore', async () => {
    const { renderer, cpuRestores } = lostReleasedRealScene();
    let attempts = 0;
    renderer.setReleasedSceneRebuild(async () => { attempts++; return false; });
    assert.equal((await renderer.recoverDevice()).ok, false);
    renderer.getScene().clear();
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.equal(attempts, 1, 'the old backing is never replayed onto the new content');
    assert.equal(cpuRestores(), 1);
  });

  it('a template added during device init survives an attempt that fails before its reset', async () => {
    const { renderer } = lostReleasedRealScene();
    const scene = renderer.getScene();
    scene.addInstancedShard(fakeGpu(), oneTemplateShard(42), 0);
    const init = renderer['initOnce'];
    let first = true;
    renderer['initOnce'] = async (generation: number) => {
      await init(generation);
      if (!first) return;
      first = false;
      scene.addInstancedShard(fakeGpu(), oneTemplateShard(43), 3); // drained during init...
      renderer['deviceLossSequence']++; // ...then the replacement device is lost
    };
    const seen: number[][] = [];
    renderer.setReleasedSceneRebuild(async (context) => { seen.push([...context.instancedModelIndices].sort()); return true; });
    assert.equal((await renderer.recoverDevice()).ok, false, 'the replacement was lost before the reset');
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.deepStrictEqual(seen, [[0, 3]], 'the retry restages model 3');
  });

  it('templates added while the replacement device initializes are restaged, on the first attempt and on a retry', async () => {
    const { renderer } = lostReleasedRealScene();
    const scene = renderer.getScene();
    scene.addInstancedShard(fakeGpu(), oneTemplateShard(42), 0); // drawn before the loss
    const init = renderer['initOnce'];
    const replacement = gate();
    let gated = true;
    renderer['initOnce'] = async (generation: number) => { if (gated) await replacement.wait(); return init(generation); };
    const seen: number[][] = [];
    let complete = false;
    renderer.setReleasedSceneRebuild(async (context) => { seen.push([...context.instancedModelIndices].sort()); return complete; });
    const recovering = renderer.recoverDevice();
    await replacement.arrived; // the old templates discarded, the replacement device not yet up
    scene.addInstancedShard(fakeGpu(), oneTemplateShard(43), 3); // a shard drained meanwhile
    replacement.open();
    assert.equal((await recovering).ok, false);
    gated = false; complete = true;
    assert.equal((await renderer.recoverDevice()).ok, true);
    assert.deepStrictEqual(seen, [[0, 3], [0, 3]], 'model 3 is restaged, not reset away');
  });
});

describe('Scene.resetReleasedForRebuild (#10264)', () => {
  it('drops flat and instanced state but keeps per-model placements', async () => {
    const { Scene } = await import('./scene.js');
    const scene = new Scene();
    assert.equal(scene.setModelTranslation(2, [5, 0, -3]), true);
    const before = JSON.stringify(scene.getModelTranslation(2));
    scene.setEphemeralStreamingMode(true);
    scene.resetReleasedForRebuild();
    assert.equal(JSON.stringify(scene.getModelTranslation(2)), before, 'placements survive: the rebuild re-places by model index');
    assert.equal(scene.isEphemeralStreaming(), false, 'the rebuild starts its own streaming pass');
    assert.deepStrictEqual(scene.getInstancedModelIndices(), []);
    scene.clear();
    assert.notEqual(JSON.stringify(scene.getModelTranslation(2)), before, 'whereas a full clear forgets them');
  });
});
