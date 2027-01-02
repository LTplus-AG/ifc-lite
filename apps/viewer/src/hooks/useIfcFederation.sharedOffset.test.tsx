/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a model added during the primary's load ends up. Each file has one wall at a known world
 * position. The kernel is replaced by the frame rule every mesh path shares (`resolveRtcFrame`), so
 * a test can hold the primary before its frame is known; the loader, the federation and the store
 * are real. Two models are placed right when their distance on screen is their distance in the world.
 */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcCreator } from '@ifc-lite/create';
import { decodeInstancedShard, encodeInstancedShard, GeometryProcessor, type CoordinateInfo, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { ifcToViewerAxes } from '@ifc-lite/geometry/world-frame';
import { IfcServerClient, type ParquetParseResponse } from '@ifc-lite/server-client';
import { useViewerStore } from '@/store';
import { discardInstancedShards, subscribeInstancedShards } from '@/store/instancedShardQueue';
import { deferred, type Deferred } from '@/test/race.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { propertyModelBuffer } from '../../../../packages/server-client/test/fixtures/property-model.js';
import { resolveRtcFrame } from '../../../../packages/geometry/src/rtc-frame.js';
import { setProcessingServerUrl } from '@/lib/processed-model';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';

type Point = readonly [number, number, number]; // IFC metres, Z-up
type Kind = 'flat' | 'instanced' | 'repeated';
const SITE: Point = [2_600_000, 1_200_000, 400];
const NEIGHBOUR: Point = [2_600_500, 1_199_700, 410]; // the same site: 500 m east, 300 m south, 10 m up
const LOCAL: Point = [20, 30, 0];

interface Scene { at: Point; kind: Kind; /** Before the kernel knows the frame. */ frame?: Deferred<void>; /** Before the last event. */ end?: Deferred<void>; opened: Deferred<void>; meshed: Deferred<void> }
const scenes = new Map<string, Scene>();
const state = () => useViewerStore.getState();

function scene(name: string, at: Point, kind: Kind, gates: Pick<Scene, 'frame' | 'end'> = {}): Scene {
  const entry = { at, kind, ...gates, opened: deferred(), meshed: deferred() };
  scenes.set(name, entry);
  return entry;
}

function ifc(name: string): File {
  const creator = new IfcCreator({ Name: name });
  creator.addIfcBuildingStorey({ Name: 'Level 1', Elevation: 0 });
  return new File([creator.toIfc().content], `${name}.ifc`);
}

/** What the kernel does with one wall at `scene.at`: subtract the shared offset, or its own past the large-coordinate threshold. */
async function* kernel(this: GeometryProcessor, bytes: Uint8Array, options?: { sharedRtcOffset?: { x: number; y: number; z: number } }): AsyncGenerator<StreamingGeometryEvent> {
  const text = new TextDecoder().decode(new Uint8Array(bytes));
  const model = [...scenes].find(([name]) => text.includes(`'${name}'`))![1];
  model.opened.resolve();
  yield { type: 'start', totalEstimate: 1 };
  await model.frame?.promise;
  const [x, y, z] = model.at;
  const rtc = resolveRtcFrame({ rtcOffset: model.at, needsShift: Math.abs(x) > 10_000 }, options?.sharedRtcOffset);
  const used = rtc.needsShift ? rtc : { x: 0, y: 0, z: 0 };
  const local = [x - used.x, y - used.y, z - used.z] as const;
  yield { type: 'rtcOffset', rtcOffset: { x: used.x, y: used.y, z: used.z }, hasRtc: rtc.needsShift };
  const p = ifcToViewerAxes({ x: local[0], y: local[1], z: local[2] });
  const box = { min: p, max: { x: p.x + 1, y: p.y + 1, z: p.z } };
  const coordinateInfo: CoordinateInfo = {
    originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false,
    wasmRtcFrame: { ...used, needsShift: rtc.needsShift },
    ...(rtc.needsShift ? { wasmRtcOffset: { x: used.x, y: used.y, z: used.z } } : {}),
  };
  const triangle = { positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2) };
  if (model.kind === 'flat') {
    yield { type: 'batch', meshes: [{ expressId: 1, ...triangle, origin: [p.x, p.y, p.z], color: [1, 1, 1, 1] }], coordinateInfo, totalSoFar: 1 };
  } else {
    const shard = encodeInstancedShard([{ ...triangle, origin: [0, 0, 0] }],
      (model.kind === 'repeated' ? [0, 2] : [0]).map(dx => ({
        templateIndex: 0, entityId: 1, color: [1, 1, 1, 1] as const,
        transform: [1, 0, 0, local[0] + dx, 0, 1, 0, local[1], 0, 0, 1, local[2], 0, 0, 0, 1],
      })));
    yield { type: 'batch', meshes: [], instancedShards: [shard], coordinateInfo, totalSoFar: 1 };
  }
  model.meshed.resolve();
  await model.end?.promise;
  yield { type: 'complete', totalMeshes: 1, coordinateInfo };
}

type Loader = ReturnType<typeof useIfcLoader>;
let toolbar: Loader, panel: Loader, federation: ReturnType<typeof useIfcFederation>, root: Root;
/** New in every test: the viewer remembers which ids ever had instanced geometry, and never reuses one. */
let PRIMARY: string, ADDED: string, test = 0;
let cancelPrimary: () => void;
let shardAt: Map<string, Point>, stopShards: () => void;
function Toolbar(): null { toolbar = useIfcLoader(); return null; }
function Panel(): null { panel = useIfcLoader(); federation = useIfcFederation(panel.loadFile, panel.loadProcessedModel); return null; }

beforeEach(async () => {
  state().resetViewerState(); state().clearAllModels();
  test += 1; PRIMARY = `primary-${test}`; ADDED = `added-${test}`;
  scenes.clear(); shardAt = new Map();
  for (const level of ['log', 'info', 'warn', 'error'] as const) mock.method(console, level, () => undefined);
  mock.method(GeometryProcessor.prototype, 'init', async () => undefined);
  mock.method(GeometryProcessor.prototype, 'processAdaptive', kernel);
  setProcessingServerUrl('http://localhost:9999');
  mock.method(IfcServerClient.prototype, 'health', async () => ({ status: 'ok' }));
  mock.method(IfcServerClient.prototype, 'isParquetSupported', async () => true);
  stopShards = subscribeInstancedShards((event) => {
    if (event.kind !== 'enqueued') return;
    for (const { modelId, bytes } of event.shards ?? []) {
      const t = decodeInstancedShard(bytes).instances[0].transform;
      shardAt.set(modelId, [t[3], t[7], t[11]]);
    }
  });
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<><Toolbar /><Panel /></>); });
});

afterEach(async () => {
  state().activeLoadCanceller?.();
  for (const { frame, end } of scenes.values()) { frame?.resolve(); end?.resolve(); }
  await act(async () => { root.unmount(); });
  stopShards(); discardInstancedShards();
  state().resetViewerState(); state().clearAllModels();
  mock.restoreAll();
});

/** The wall's place on screen, Y-up. */
function rendered(modelId: string): number[] {
  const shard = shardAt.get(modelId);
  if (shard) { const p = ifcToViewerAxes({ x: shard[0], y: shard[1], z: shard[2] }); return [p.x, p.y, p.z]; }
  const mesh = state().models.get(modelId)!.geometryResult!.meshes[0];
  return [0, 1, 2].map((axis) => (mesh.origin?.[axis] ?? 0) + mesh.positions[axis]);
}

function assertPlaced(first: Point, second: Point): void {
  assert.deepEqual([...state().models.keys()].sort(), [ADDED, PRIMARY].sort());
  assertApart([PRIMARY, first], [ADDED, second]);
}

function assertApart([from, first]: readonly [string, Point], [to, second]: readonly [string, Point]): void {
  const a = rendered(from), b = rendered(to);
  const world = ifcToViewerAxes({ x: second[0] - first[0], y: second[1] - first[1], z: second[2] - first[2] });
  assert.deepEqual(b.map((v, axis) => Math.round((v - a[axis]) * 100) / 100 + 0), [world.x + 0, world.y + 0, world.z + 0], `metres from ${from} to ${to}`);
}

/** Fails, rather than hanging the file, when a load never ends. */
async function ends<T>(load: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error('a load never ended')), 8000); });
  try { return await Promise.race([load, hung]); } finally { clearTimeout(timer); }
}
/** Long enough for a load that nothing holds back to get to its next step. */
const giveTime = async () => { for (let turn = 0; turn < 40; turn++) await new Promise((done) => setTimeout(done, 5)); };

const openPrimary = () => toolbar.loadFile(ifc('primary'), { kind: 'primary', modelId: PRIMARY });
const addIfc = () => federation.addModel(ifc('added'), { modelId: ADDED });

for (const kind of ['flat', 'instanced'] as const) for (const [size, at] of [['the same site', NEIGHBOUR], ['small coordinates', LOCAL]] as const) {
  it(`${kind}, ${size}: added after the primary`, async () => {
    scene('primary', SITE, kind); scene('added', at, kind);
    await act(async () => { await ends(openPrimary()); await ends(addIfc()); });
    assertPlaced(SITE, at);
  });
  for (const first of ['added', 'primary'] as const) {
    it(`${kind}, ${size}: added while the primary has no frame yet, the ${first} model finishing first`, async () => {
      const frame = deferred(), end = deferred();
      const primary = scene('primary', SITE, kind, first === 'added' ? { frame, end } : { frame });
      const added = scene('added', at, kind, first === 'primary' ? { end } : {});
      await act(async () => {
        const opening = openPrimary();
        await ends(primary.opened.promise);
        const adding = addIfc();
        await giveTime();
        frame.resolve();
        if (first === 'added') await ends(added.meshed.promise); // beside the primary, which is still loading
        else await ends(opening);
        assert.equal(end.settled(), false);
        end.resolve();
        await ends(Promise.all([opening, adding]));
      });
      assertPlaced(SITE, at);
    });
  }
}

it('an instanced model is meshed beside the primary once the frame is known, not after it', async () => {
  const frame = deferred(), end = deferred();
  const primary = scene('primary', SITE, 'instanced', { frame, end }), added = scene('added', NEIGHBOUR, 'instanced');
  await act(async () => {
    const opening = openPrimary();
    await ends(primary.opened.promise);
    const adding = addIfc();
    await giveTime();
    assert.equal(added.opened.settled(), false, 'waits while the primary has no frame');
    frame.resolve();
    await ends(added.meshed.promise);
    assert.equal(state().models.get(PRIMARY)?.loadState, 'streaming-geometry');
    end.resolve();
    await ends(Promise.all([opening, adding]));
  });
  assertPlaced(SITE, NEIGHBOUR);
});

it('a primary without large coordinates leaves the added model its own frame, as when added afterwards', async () => {
  const frame = deferred();
  const primary = scene('primary', LOCAL, 'flat', { frame });
  scene('added', NEIGHBOUR, 'instanced');
  await act(async () => {
    const opening = openPrimary();
    await ends(primary.opened.promise);
    const adding = addIfc();
    await giveTime();
    frame.resolve();
    await ends(Promise.all([opening, adding]));
  });
  assertPlaced(LOCAL, NEIGHBOUR);
});

it('a model added while the primary shows its preview is meshed against the final offset, not the preview\'s', async () => {
  const frame = deferred(), end = deferred();
  const primary = scene('primary', SITE, 'instanced', { frame, end }), added = scene('added', NEIGHBOUR, 'instanced');
  await act(async () => {
    const opening = openPrimary();
    await ends(primary.opened.promise);
    const none = { x: 0, y: 0, z: 0 };
    state().setGeometryResult(PRIMARY, { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: { originShift: none, originalBounds: { min: none, max: none },
      shiftedBounds: { min: none, max: none }, hasLargeCoordinates: false, wasmRtcOffset: { x: SITE[0] - 22, y: SITE[1] - 5, z: SITE[2] } } });
    assert.ok(state().models.get(PRIMARY)?.geometryResult);
    const adding = addIfc();
    await giveTime();
    frame.resolve();
    await ends(added.meshed.promise);
    end.resolve();
    await ends(Promise.all([opening, adding]));
  });
  assertPlaced(SITE, NEIGHBOUR);
});

it('a model added while its scene is being replaced ignores the old scene\'s frame', async () => {
  scene('old', [500_000, 200_000, 0], 'instanced');
  await act(async () => { await ends(toolbar.loadFile(ifc('old'), { kind: 'primary', modelId: `old-${test}` })); });
  scene('primary', SITE, 'instanced'); scene('added', NEIGHBOUR, 'instanced');
  await act(async () => {
    // The same component opens and adds: the add starts while the old model is still in the store.
    const opening = panel.loadFile(ifc('primary'), { kind: 'primary', modelId: PRIMARY });
    assert.ok(state().models.has(`old-${test}`));
    const adding = addIfc();
    await ends(Promise.all([opening, adding]));
  });
  assertPlaced(SITE, NEIGHBOUR);
});

it('a primary that fails before it has a frame releases the added model', async () => {
  const frame = deferred();
  const primary = scene('primary', SITE, 'instanced', { frame });
  scene('added', NEIGHBOUR, 'instanced');
  await act(async () => {
    const opening = openPrimary();
    await ends(primary.opened.promise);
    const adding = addIfc();
    await giveTime();
    frame.reject(new Error('the kernel failed'));
    await ends(Promise.all([opening, adding]));
  });
  assert.equal(state().models.get(PRIMARY)?.loadState, 'error');
  assert.ok(state().models.get(ADDED)?.geometryResult);
});

for (const kind of ['flat', 'instanced'] as const) for (const when of ['while it loads', 'after it failed'] as const) {
  it(`a primary that fails after drawing something, ${kind}: a model added ${when} lands beside what is left`, async () => {
    const end = deferred(), primary = scene('primary', SITE, kind, { end });
    scene('added', NEIGHBOUR, kind);
    await act(async () => {
      const opening = openPrimary();
      await ends(primary.meshed.promise);
      await giveTime();
      const early = when === 'while it loads' ? addIfc() : null;
      await giveTime();
      end.reject(new Error('the kernel failed'));
      await ends(opening);
      await ends(early ?? addIfc());
    });
    assert.equal(state().models.get(PRIMARY)?.loadState, 'error');
    assertPlaced(SITE, NEIGHBOUR);
  });
}

for (const [what, stop, left] of [
  ['cancelling the primary', () => cancelPrimary(), () => []],
  ['cancelling the added model', () => state().activeLoadCanceller!(), () => [PRIMARY]],
] as const) {
  it(`${what} ends an added model that waits for the frame`, async () => {
    const frame = deferred();
    const primary = scene('primary', SITE, 'instanced', { frame }), added = scene('added', NEIGHBOUR, 'instanced');
    await act(async () => {
      const opening = openPrimary();
      await ends(primary.opened.promise);
      cancelPrimary = state().activeLoadCanceller!;
      const adding = addIfc();
      await giveTime();
      stop();
      assert.equal(await ends(adding), null);
      assert.equal(added.opened.settled(), false, 'its geometry never started');
      frame.resolve();
      await ends(opening);
    });
    assert.deepEqual([...state().models.keys()], left());
    assert.equal(state().loading, false);
  });
}

it('a primary that is no IFC does not hold the added IFC back', async () => {
  const glb = new File([buildTriangleGlb(1)], 'primary.glb'), reading = deferred(), release = deferred();
  const arrayBuffer = glb.arrayBuffer.bind(glb);
  glb.arrayBuffer = async () => { reading.resolve(); await release.promise; return arrayBuffer(); };
  const added = scene('added', NEIGHBOUR, 'instanced');
  await act(async () => {
    const opening = toolbar.loadFile(glb, { kind: 'primary', modelId: PRIMARY });
    await ends(reading.promise);
    const adding = addIfc();
    await ends(added.meshed.promise);
    release.resolve();
    await ends(Promise.all([opening, adding]));
  });
  assert.equal(state().models.size, 2);
});

/** The server's answer for a wall at `at`: it picks its own shift, here the wall's position less 1 m. */
const stored = (at: Point): ParquetParseResponse => ({
  meshes: [{ express_id: 1, ifc_type: 'IFCWALL', positions: Float32Array.of(1, 0, 0, 2, 0, 0, 1, 1, 0), normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1] }],
  cache_key: 'key',
  metadata: { schema_version: 'IFC4', entity_count: 2, geometry_entity_count: 1, coordinate_info: { origin_shift: [at[0] - 1, at[1], at[2]], is_geo_referenced: false } },
  stats: { total_meshes: 1, total_vertices: 3, total_triangles: 1, parse_time_ms: 1, geometry_time_ms: 1, total_time_ms: 2, from_cache: true },
  parquet_stats: { payload_size: 0, decode_time_ms: 0 },
  data_model: propertyModelBuffer(),
});
const addServed = () => federation.addProcessedModel({ sha256: 'b'.repeat(64), bytes: 1000, name: 'added.ifc' }, { modelId: ADDED });

it('server model: added after the primary', async () => {
  scene('primary', SITE, 'instanced');
  mock.method(IfcServerClient.prototype, 'parseParquet', async () => stored(NEIGHBOUR));
  await act(async () => { await ends(openPrimary()); await ends(addServed()); });
  assertPlaced(SITE, NEIGHBOUR);
});

for (const first of ['added', 'primary'] as const) {
  it(`server model: added while the primary has no frame yet, the ${first} model finishing first`, async () => {
    const frame = deferred(), answer = deferred();
    const primary = scene('primary', SITE, 'instanced', { frame });
    mock.method(IfcServerClient.prototype, 'parseParquet', async () => { await answer.promise; return stored(NEIGHBOUR); });
    await act(async () => {
      const opening = openPrimary();
      await ends(primary.opened.promise);
      const adding = addServed();
      if (first === 'added') answer.resolve();
      await giveTime();
      frame.resolve();
      if (first === 'primary') { await ends(opening); answer.resolve(); }
      await ends(Promise.all([opening, adding]));
    });
    assertPlaced(SITE, NEIGHBOUR);
  });
}

/** Models added while an earlier add still loads, to an open model that has no offset to share (#14647). */
const OTHER: Point = [2_600_900, 1_199_900, 405], THIRD: Point = [2_599_700, 1_200_250, 398];
const idOf = (name: string) => `${name}-${test}`;
const addNamed = (name: string) => federation.addModel(ifc(name), { modelId: idOf(name) });
const openLocal = async (kind: Kind) => { scene('primary', LOCAL, kind); await act(async () => { await ends(openPrimary()); }); };

for (const open of ['flat', 'instanced'] as const) for (const kinds of [['instanced', 'instanced'], ['flat', 'instanced'], ['instanced', 'flat'], ['flat', 'flat']] as const) {
  for (const how of ['one after another', 'overlapping, the first ending first', 'overlapping, the second ending first'] as const) {
    it(`${open} model open, ${kinds.join(' then ')} added ${how}`, async () => {
      await openLocal(open);
      const gates = [deferred(), deferred()], overlapping = how !== 'one after another';
      const a = scene('one', NEIGHBOUR, kinds[0], { end: gates[0] }), b = scene('two', OTHER, kinds[1], { end: gates[1] });
      if (!overlapping) for (const gate of gates) gate.resolve();
      await act(async () => {
        const one = addNamed('one');
        if (!overlapping) await ends(one);
        const two = addNamed('two'), loads = [one, two];
        if (overlapping) {
          await ends(Promise.all([a.meshed.promise, b.meshed.promise])); // side by side: neither has ended
          for (const index of how.includes('first ending') ? [0, 1] : [1, 0]) { gates[index].resolve(); await ends(loads[index]); }
        }
        await ends(two);
      });
      assert.equal(state().models.size, 3);
      assertApart([idOf('one'), NEIGHBOUR], [idOf('two'), OTHER]);
      // An instanced model without an offset cannot follow the added ones into theirs; the viewer says so.
      if (open === 'flat') assertApart([PRIMARY, LOCAL], [idOf('one'), NEIGHBOUR]);
    });
  }
}

it('an add waits only until the earlier one has its offset; one without an offset leaves the choice to the next', async () => {
  await openLocal('flat');
  const frame = deferred(), end = deferred(), nextFrame = deferred();
  const one = scene('one', [40, 50, 0], 'flat', { frame, end }), two = scene('two', OTHER, 'instanced', { frame: nextFrame }), three = scene('three', THIRD, 'instanced');
  await act(async () => {
    const loads = [addNamed('one')];
    await ends(one.opened.promise);
    loads.push(addNamed('two')); await giveTime();
    loads.push(addNamed('three')); await giveTime();
    assert.deepEqual([two.opened.settled(), three.opened.settled()], [false, false], 'both wait for the first');
    frame.resolve();
    await ends(two.opened.promise); await giveTime();
    assert.equal(three.opened.settled(), false, 'waits for the second');
    nextFrame.resolve();
    await ends(three.meshed.promise);
    assert.equal(end.settled(), false, 'the first has not ended');
    end.resolve();
    await ends(Promise.all(loads));
  });
  assertApart([idOf('two'), OTHER], [idOf('three'), THIRD]);
  assertApart([idOf('one'), [40, 50, 0]], [idOf('two'), OTHER]);
});

for (const [what, stop] of [['fails', (gate: Deferred<void>) => gate.reject(new Error('the kernel failed'))], ['is cancelled', () => cancelPrimary()]] as const) {
  it(`an add that ${what} before it has an offset releases the ones waiting for it, which then share one`, async () => {
    await openLocal('flat');
    const frame = deferred(), one = scene('one', NEIGHBOUR, 'instanced', { frame });
    const waiting = [scene('two', OTHER, 'instanced'), scene('three', THIRD, 'instanced')];
    await act(async () => {
      const first = addNamed('one');
      await ends(one.opened.promise);
      cancelPrimary = state().activeLoadCanceller!;
      const loads = [addNamed('two')]; await giveTime();
      loads.push(addNamed('three')); await giveTime();
      assert.deepEqual(waiting.map((entry) => entry.opened.settled()), [false, false]);
      stop(frame);
      assert.deepEqual(await ends(Promise.all(loads)), [idOf('two'), idOf('three')]);
      frame.resolve();
      assert.equal(await ends(first), null);
    });
    assertApart([idOf('two'), OTHER], [idOf('three'), THIRD]);
    assertApart([PRIMARY, LOCAL], [idOf('two'), OTHER]);
  });

  it(`an add that ${what} after it had an offset leaves it to the one meshed against it and to a later one`, async () => {
    await openLocal('flat');
    const end = deferred(), held = deferred();
    const one = scene('one', NEIGHBOUR, 'instanced', { end }), two = scene('two', OTHER, 'instanced', { end: held });
    scene('three', THIRD, 'instanced');
    await act(async () => {
      const first = addNamed('one');
      await ends(one.meshed.promise);
      cancelPrimary = state().activeLoadCanceller!;
      const second = addNamed('two');
      await ends(two.meshed.promise);
      stop(end);
      end.resolve(); // lets the cancelled kernel return
      assert.equal(await ends(first), null);
      assert.equal(await ends(addNamed('three')), idOf('three')); // the second is not registered yet
      held.resolve();
      assert.equal(await ends(second), idOf('two'));
    });
    assertApart([idOf('two'), OTHER], [idOf('three'), THIRD]);
    assertApart([PRIMARY, LOCAL], [idOf('two'), OTHER]);
  });
}

it('cancelling an add that waits for an earlier one ends it and nothing else', async () => {
  await openLocal('flat');
  const frame = deferred(), one = scene('one', NEIGHBOUR, 'instanced', { frame }), two = scene('two', OTHER, 'instanced');
  await act(async () => {
    const first = addNamed('one');
    await ends(one.opened.promise);
    const second = addNamed('two'); await giveTime();
    state().activeLoadCanceller!();
    assert.equal(await ends(second), null);
    assert.equal(two.opened.settled(), false, 'its geometry never started');
    frame.resolve();
    assert.equal(await ends(first), idOf('one'));
  });
  assertApart([PRIMARY, LOCAL], [idOf('one'), NEIGHBOUR]);
});

it('an add to a new scene does not take the offset of one still loading into the old scene', async () => {
  await openLocal('flat');
  const end = deferred(), one = scene('one', [500_000, 200_000, 0], 'instanced', { end });
  scene('next', [30, 40, 0], 'flat'); scene('added', NEIGHBOUR, 'instanced');
  await act(async () => {
    const old = addNamed('one');
    await ends(one.meshed.promise);
    const opening = toolbar.loadFile(ifc('next'), { kind: 'primary', modelId: idOf('next') });
    await ends(opening);
    assert.equal(await ends(addIfc()), ADDED);
    end.resolve();
    assert.equal(await ends(old), null);
  });
  assertApart([idOf('next'), [30, 40, 0]], [ADDED, NEIGHBOUR]);
  const offset = state().models.get(ADDED)!.geometryResult!.coordinateInfo.wasmRtcOffset!;
  assert.deepEqual([offset.x, offset.y, offset.z], NEIGHBOUR);
});

function heldIfcx(hasMesh = true) {
  const [x, y, z] = SITE;
  const file = new File([JSON.stringify({
    header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {},
    data: [{ path: 'primary', attributes: {
      'bsi::ifc::class': { code: 'IfcWall' },
      ...(hasMesh ? { 'usd::usdgeom::mesh': {
        points: [SITE, [x + 1, y, z], [x, y + 1, z]], faceVertexIndices: [0, 1, 2],
      } } : {}),
    } }],
  })], 'primary.ifcx');
  const reading = deferred(), release = deferred();
  const read = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => { reading.resolve(); await release.promise; return read(); };
  return { file, reading, release };
}

for (const hasMesh of [true, false]) {
  it(`#16156 repeated STEP parts wait for a distant IFCX primary that ${hasMesh ? 'sets the frame' : 'fails to load'}`, async () => {
    const { file, reading, release } = heldIfcx(hasMesh);
    const added = scene('added', NEIGHBOUR, 'repeated');
    await act(async () => {
      const opening = toolbar.loadFile(file, { kind: 'primary', modelId: PRIMARY });
      await ends(reading.promise);
      const adding = addIfc();
      try {
        await giveTime();
        assert.equal(added.opened.settled(), false, 'cannot mesh STEP before the IFCX frame is known');
      } finally {
        release.resolve();
      }
      await ends(Promise.all([opening, adding]));
    });
    assert.ok(shardAt.has(ADDED));
    if (hasMesh) {
      assertPlaced(SITE, NEIGHBOUR);
      assert.deepEqual(shardAt.get(ADDED), [499.5, -300.5, 10]);
    } else {
      assert.equal(state().models.has(PRIMARY), false, 'the failed primary leaves no empty row');
      assert.deepEqual(shardAt.get(ADDED), [0, 0, 0]);
    }
  });
}

it('#16156 a federated IFCX reserves its frame while reading beside a repeated STEP add', async () => {
  await openLocal('flat');
  const { file, reading, release } = heldIfcx();
  const added = scene('added', NEIGHBOUR, 'repeated');
  const far = idOf('far');
  await act(async () => {
    const first = federation.addModel(file, { modelId: far });
    await ends(reading.promise);
    const second = addIfc();
    try {
      await giveTime();
      assert.equal(added.opened.settled(), false, 'the earlier IFCX add still has no offset');
    } finally {
      release.resolve();
    }
    assert.deepEqual(await ends(Promise.all([first, second])), [far, ADDED]);
  });
  assert.deepEqual(shardAt.get(ADDED), [499.5, -300.5, 10]);
  assertApart([far, SITE], [ADDED, NEIGHBOUR]);
});

for (const format of ['IFCX', 'STEP'] as const) {
  it(`#16156 removing a pending ${format} primary releases STEP without its distant offset`, async () => {
    const { file, reading, release } = heldIfcx();
    const primary = format === 'STEP' ? scene('primary', SITE, 'instanced', { frame: release }) : null;
    const added = scene('added', LOCAL, 'repeated');
    await act(async () => {
      const opening = primary ? openPrimary() : toolbar.loadFile(file, { kind: 'primary', modelId: PRIMARY });
      await ends((primary?.opened ?? reading).promise);
      const adding = addIfc();
      try {
        await giveTime();
        assert.equal(added.opened.settled(), false);
        assert.ok(state().models.has(PRIMARY));
        federation.removeModel(PRIMARY);
        // A slow read or worker can still be pending when the add starts.
        await ends(added.meshed.promise);
      } finally {
        release.resolve();
      }
      await ends(Promise.all([opening, adding]));
    });
    assert.deepEqual([...state().models.keys()], [ADDED]);
    assert.deepEqual(shardAt.get(ADDED), LOCAL);
    assert.equal(state().models.get(ADDED)?.geometryResult?.coordinateInfo.wasmRtcOffset, undefined);
  });
}
