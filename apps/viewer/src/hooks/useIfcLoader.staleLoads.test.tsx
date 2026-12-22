/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A load that was cancelled, replaced or removed while it awaited writes nothing afterwards
 * (#14229), including during the lazy import of its format branch (#14249). All of it runs
 * through the real `loadFile`; each await is held open by hand, never by a timer.
 */
import 'fake-indexeddb/auto';
import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { computeSourceFingerprint } from '@ifc-lite/cache';
import { GeometryProcessor, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { resolveLoadTessellationTier } from '@/store/constants.js';
import { ended } from '@/test/hung-renderer';
import { deferred, type Deferred } from '@/test/race.js';
import { scanTestRenderer } from '@/test/scan-federation';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { CACHE_SIZE_THRESHOLD } from '@/utils/ifcConfig.js';
import { getCached, setCached } from '../services/cacheService.js';
import { buildGeometryCacheKey } from './geometryCacheKey.js';
import { useIfcLoader } from './useIfcLoader.js';

type Branch = 'glb' | 'ifcx' | 'pointCloud';

/** A real file per branch. The IFCX one needs its header: the preflight refuses other small JSON as not a model. */
const FILES: Record<Branch, () => File> = {
  glb: () => new File([buildTriangleGlb(7)], 'triangle.glb'),
  ifcx: () => new File([readFileSync(new URL('../../public/samples/hello-wall.ifcx', import.meta.url))], 'hello-wall.ifcx'),
  pointCloud: () => new File(['0 0 0\n1 1 1\n'], 'scan.xyz'),
};
const BRANCHES: Branch[] = ['glb', 'ifcx', 'pointCloud'];

/** Read by the module `holdBranchImport` puts in front of a branch, which imports this file. */
export let pauseBranch: (branch: string) => Promise<void> = () => Promise.resolve();
let importSerial = 0;
const cleanups: Array<() => void> = [];

/**
 * Holds the loader's `import()` of `branch` open until `release` settles; rejecting it rejects the import.
 * Matches the file name, so it holds wherever in `hooks/` the import is written. A fresh URL per import
 * also holds a branch an earlier test already loaded.
 */
function holdBranchImport(branch: Branch): { entered: Deferred<void>; release: Deferred<void> } {
  const entered = deferred(), release = deferred();
  const next = pauseBranch;
  pauseBranch = (name) => {
    if (name !== branch) return next(name);
    entered.resolve();
    return release.promise;
  };
  const alias = registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (!specifier.startsWith('./') || !specifier.endsWith(`/${branch}ModelLoad.js`)) return resolved;
      const source = `export * from ${JSON.stringify(resolved.url)};
        import { pauseBranch } from ${JSON.stringify(import.meta.url)};
        await pauseBranch(${JSON.stringify(branch)});`;
      return { shortCircuit: true, format: 'module', url: `data:text/javascript,${encodeURIComponent(source)}#${++importSerial}` };
    },
  });
  cleanups.push(() => { alias.deregister(); pauseBranch = next; });
  return { entered, release };
}

const state = () => useViewerStore.getState();

/** Every later write to what a load shows, even one that is overwritten again. */
function recordWrites(): string[] {
  const writes: string[] = [];
  cleanups.push(useViewerStore.subscribe((now, before) => {
    for (const key of ['progress', 'error', 'geometryResult', 'ifcDataStore', 'models', 'loading'] as const) {
      if (now[key] !== before[key]) writes.push(key === 'progress' ? `progress: ${now.progress?.phase}` : key);
    }
  }));
  return writes;
}

/** Waits until `load` is inside the held import; a load that ends first never reached its branch. */
async function reachImport(entered: Deferred<void>, load: Promise<void>): Promise<void> {
  await Promise.race([entered.promise, load]);
  assert.ok(entered.settled(), 'the load must reach its branch import');
}

function cancelLoad(): void {
  const cancel = state().activeLoadCanceller;
  assert.ok(cancel, 'the load can be cancelled');
  cancel();
}

function assertEmptyAndSettled(): void {
  assert.equal(state().progress, null);
  assert.equal(state().error, null);
  assert.equal(state().geometryResult, null);
  assert.equal(state().models.size, 0);
  assert.equal(state().loading, false);
}

let loader: ReturnType<typeof useIfcLoader> | null = null;
let root: Root;
function Probe(): null { loader = useIfcLoader(); return null; }
const start = (file: File, modelId: string) => ended(loader!.loadFile(file, { kind: 'primary', modelId }));

const reset = () => {
  setGlobalRendererRef(null);
  state().resetViewerState();
  state().clearAllModels();
};

beforeEach(async () => {
  reset();
  mock.method(console, 'error', () => undefined);
  mock.method(console, 'warn', () => undefined);
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<Probe />); });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  await act(async () => { root.unmount(); });
  reset();
  mock.restoreAll();
});

for (const branch of BRANCHES) {
  // For a point cloud this pins the outcome only: `pointCloudRenderer` checks staleness again before
  // anything is written, so the check right after the import is not separately observable.
  it(`#14249 a load cancelled during the ${branch} branch import writes nothing`, async () => {
    if (branch === 'pointCloud') {
      const { renderer } = scanTestRenderer();
      renderer.whenReady = async () => {};
      setGlobalRendererRef({ current: renderer });
    }
    const held = holdBranchImport(branch);
    let writes: string[] = [];
    await act(async () => {
      const load = start(FILES[branch](), 'cancelled');
      await reachImport(held.entered, load);
      cancelLoad();
      writes = recordWrites();
      held.release.resolve();
      await load;
    });
    assert.deepEqual(writes, []);
    assertEmptyAndSettled();
  });

  it(`#14249 a rejected ${branch} branch import ends the load with an error`, async () => {
    const held = holdBranchImport(branch);
    await act(async () => {
      const load = start(FILES[branch](), 'rejected');
      await reachImport(held.entered, load);
      held.release.reject(new Error('branch chunk is broken'));
      await load;
    });
    assert.match(state().error ?? '', /branch chunk is broken/);
    assert.equal(state().loading, false);
    assert.equal(state().progress, null);
    assert.equal(state().activeLoadCanceller, null);
    assert.equal(state().geometryResult, null);
  });
}

it('#14249 an IFCX branch import that resolves late leaves the newer GLB load alone', async () => {
  const ifcx = holdBranchImport('ifcx'), glb = holdBranchImport('glb');
  let writes: string[] = [];
  await act(async () => {
    const older = start(FILES.ifcx(), 'older');
    await reachImport(ifcx.entered, older);
    const newer = start(FILES.glb(), 'newer');
    await reachImport(glb.entered, newer);
    assert.deepEqual([...state().models.keys()], ['newer'], 'the GLB load owns the viewer');
    assert.equal(state().loading, true, 'and is still running');
    writes = recordWrites();
    ifcx.release.resolve();
    await older;
    assert.deepEqual(writes, [], 'the stale IFCX load wrote over the running GLB load');
    glb.release.resolve();
    await newer;
  });
  assert.equal(writes.some((write) => write.includes('IFCX')), false);
  assert.deepEqual([...state().models.keys()], ['newer']);
  assert.equal(state().models.get('newer')?.loadState, 'complete');
  assert.equal(state().geometryResult?.meshes[0]?.expressId, 7);
  assert.equal(state().progress?.phase, 'Complete');
  assert.equal(state().error, null);
  assert.equal(state().loading, false);
});

it('#14229 an IFCX parse cancelled while it runs writes no further progress', async () => {
  let cancelled = false;
  let afterCancel: Array<string | undefined> | undefined;
  // One listener for both steps: one added inside this callback would also see the report that triggered it.
  cleanups.push(useViewerStore.subscribe((now, before) => {
    if (now.progress === before.progress) return;
    if (afterCancel) afterCancel.push(now.progress?.phase);
    else if (!cancelled && now.progress?.phase.startsWith('IFCX ')) { // the parser's first report, with more to come
      cancelled = true;
      cancelLoad();
      afterCancel = [];
    }
  }));
  await act(async () => { await start(FILES.ifcx(), 'superseded'); });
  assert.ok(cancelled, 'the parse must report progress, which cancels the load');
  assert.deepEqual(afterCancel, []);
  assertEmptyAndSettled();
});

// Another modification time fails the source check; the same one passes it, and the entry then fails to decode.
for (const [entry, mtimeOffset] of [['outdated', 5000], ['unreadable', 0]] as const) it(`#14229 a model removed while its ${entry} cache entry is deleted is not parsed again`, async () => {
  const bytes = new Uint8Array(CACHE_SIZE_THRESHOLD).fill(0x20); // the smallest cache-eligible size
  bytes.set(new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"));
  const file = new File([bytes], 'edited.ifc');
  const { mergeLayers, geometryMode } = state();
  const key = buildGeometryCacheKey(bytes.byteLength, computeSourceFingerprint(bytes.buffer).hex, mergeLayers, undefined,
    geometryMode === 'fast', resolveLoadTessellationTier(bytes.byteLength / (1024 * 1024), geometryMode), false);
  await setCached(key, new ArrayBuffer(8), file.name, bytes.byteLength, bytes.buffer, { lastModified: file.lastModified + mtimeOffset });

  const realDelete = IDBObjectStore.prototype.delete;
  const deleted: unknown[] = [];
  mock.method(IDBObjectStore.prototype, 'delete', function (this: IDBObjectStore, query: IDBValidKey) {
    deleted.push(query);
    state().removeModel('removed'); // lands inside the loader's await of this delete
    return realDelete.call(this, query);
  });
  let streams = 0;
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (): AsyncGenerator<StreamingGeometryEvent> {
    streams++;
    yield { type: 'start', totalEstimate: 0 };
  });
  const phases: Array<string | undefined> = [];
  cleanups.push(useViewerStore.subscribe((now, before) => { if (now.progress !== before.progress) phases.push(now.progress?.phase); }));

  await act(async () => { await start(file, 'removed'); });

  assert.deepEqual(deleted, [key], 'the unusable entry was deleted');
  assert.equal(await getCached(key), null);
  assert.equal(phases.includes('Starting geometry streaming'), false, 'the removed model went on to a parse');
  assert.equal(streams, 0);
  assertEmptyAndSettled();
});
