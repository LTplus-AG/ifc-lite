/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import type { MeshData } from '@ifc-lite/geometry';
import { setOpfsAnalysisBacking, type OpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store';
import { captureLifecycle } from '@/test/capture-lifecycle';
import { MODEL_ID, seedModelingSession } from '@/test/modeling-session-fixture';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { DEFAULT_PHOTOREAL_SETTINGS } from '../photoreal/photoreal-settings';
import { captureBlocker, captureShot, restoreShotCamera, shotStatus } from './capture';
import { describeLight } from './guide';

const options = { trace: false, selection: false, framing: 'current' } as const;

it('compares Live grids by replacement without serializing their pixels', async () => {
  const h = await captureLifecycle(1);
  const restore = installCopy();
  try {
    await act(async () => { await seedModelingSession(); });
    const light = new Uint8Array(96 ** 3 * 4);
    Object.defineProperty(light, 'toJSON', { value: () => assert.fail('read the light grid') });
    const grid = { origin: [0, 0, 0], size: 1, light };
    h.params.environmentRef.current = { daylightVolume: grid };
    h.step();
    const pending = captureShot(new AbortController().signal, options);
    await h.flush();
    h.step();
    const shot = await pending;
    assert.equal(shotStatus(shot), 'ready');
    h.params.environmentRef.current = { daylightVolume: { ...grid } };
    h.step();
    assert.equal(shotStatus(shot), 'changed');
  } finally {
    restore();
    await h.dispose();
  }
});

it('refuses World, provider clipping remaining after exit, and site layers even outside World', async () => {
  const h = await captureLifecycle(1);
  try {
    act(() => useViewerStore.setState({ ...fixtureModels(fixtureModel('A')), cesiumEnabled: true }));
    assert.match(captureBlocker() ?? '', /World/);
    act(() => useViewerStore.setState({ cesiumEnabled: false }));
    h.params.terrainClipYRef.current = 0;
    assert.match(captureBlocker() ?? '', /terrain imagery/);
    h.params.terrainClipYRef.current = null;
    assert.equal(captureBlocker(), null);
    await assert.rejects(captureShot(new AbortController().signal, { ...options, trace: true }), /Start Render/);
    act(() => useViewerStore.setState({ siteContextModels: new Map([['terrain', {
      kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0],
    }]]) }));
    await assert.rejects(captureShot(new AbortController().signal, options), /site context/);
    assert.equal(h.captures.length, 0);
  } finally { await h.dispose(); }
});

function installCopy() {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  // Exercise the renderer and presentation lifecycle. Stub only the offscreen copy
  // boundary, recording its source before the GPU test harness discards the frame.
  class Copy {
    constructor(readonly width: number, readonly height: number) {}
    getContext() { return { fillRect() {}, drawImage(canvas: HTMLCanvasElement) { canvas.toDataURL(); } }; }
    async convertToBlob() { return new Blob(['copy']); }
  }
  Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: Copy });
  return () => {
    if (saved) Object.defineProperty(globalThis, 'OffscreenCanvas', saved);
    else Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
  };
}

it('a failed visibility pick is distinct from a successful empty pick (#13352)', async t => {
  const h = await captureLifecycle(1);
  const restore = installCopy();
  try {
    act(() => useViewerStore.setState(fixtureModels(fixtureModel('A'))));
    h.params.selectedEntityIdRef.current = 7;
    h.step();
    let fail = true;
    t.mock.method(h.renderer, 'pickRect', async () => {
      if (fail) throw new Error('device readback failed');
      return new Set<number>();
    });
    const take = async (selection: boolean) => {
      const pending = captureShot(new AbortController().signal, { ...options, selection });
      await h.flush();
      h.step();
      return pending;
    };
    await assert.rejects(take(true), /could not check visibility/i);
    const degraded = await take(false);
    assert.equal(degraded.materialPickFailed, true);
    assert.deepEqual(degraded.materials, []);
    fail = false;
    await assert.rejects(take(true), /Bring the selection into view/);
    assert.equal((await take(false)).materialPickFailed, false);
  } finally {
    restore();
    await h.dispose();
  }
});

it('refuses subject bounds containing a fully transparent object even without a guide (#13352)', async () => {
  const h = await captureLifecycle(1);
  const restore = installCopy();
  try {
    let boundsReads = 0;
    act(() => useViewerStore.setState({
      ...fixtureModels(fixtureModel('A')),
      elementOpacity: new Map([[7, 0]]),
      cameraCallbacks: { selectionBounds() {
        boundsReads++;
        return { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } };
      } },
    }));
    h.params.selectedEntityIdRef.current = 7;
    h.step();
    const take = async () => {
      const pending = captureShot(new AbortController().signal, { ...options, framing: 'subject' });
      await h.flush();
      h.step();
      return pending;
    };
    await assert.rejects(take(), /Select visible objects/);
    h.params.selectedEntityIdsRef.current = new Set([7, 8]);
    await assert.rejects(take(), /Select visible objects/);
    assert.equal(boundsReads, 0);
    act(() => useViewerStore.setState({ elementOpacity: new Map([[7, 0.5]]) }));
    const shot = await take();
    assert.equal(boundsReads, 1);
    assert.equal(shotStatus(shot), 'ready');
  } finally {
    restore();
    await h.dispose();
  }
});

it('blocks a stale guide when only a secondary selection changes in place (#13352)', async t => {
  const h = await captureLifecycle(1);
  const restore = installCopy();
  try {
    act(() => useViewerStore.setState(fixtureModels(fixtureModel('A'))));
    const ids = new Set([7, 8]);
    h.params.selectedEntityIdRef.current = 7;
    h.params.selectedEntityIdsRef.current = ids;
    t.mock.method(h.renderer, 'pickRect', async () => new Set([7, 8, 9]));
    h.step();
    const pending = captureShot(new AbortController().signal, { ...options, selection: true });
    // Present the clean image and the highlighted guide on separate frames.
    await h.flush();
    h.step();
    await setImmediate();
    h.step();
    const shot = await pending;
    assert.ok(shot.guide);
    assert.equal(shotStatus(shot), 'ready');
    ids.delete(8);
    ids.add(9);
    assert.equal(shotStatus(shot), 'blocked');
    h.params.selectedEntityIdsRef.current = new Set([8, 7]);
    assert.equal(shotStatus(shot), 'ready');
  } finally {
    restore();
    await h.dispose();
  }
});

it('blocks reuse and camera restore after a same-ID model replacement (#13352)', async () => {
  const h = await captureLifecycle(1);
  const restore = installCopy();
  try {
    await act(async () => { await seedModelingSession(); });
    const { models, updateModel } = useViewerStore.getState();
    const original = models.get(MODEL_ID)!;
    const geometry = original.geometryResult;
    assert.ok(geometry);
    const second = { ...fixtureModel('B'), loadedAt: 123 };
    act(() => useViewerStore.setState({
      ...fixtureModels(original, second),
      cameraCallbacks: { applyViewpoint: () => assert.fail('camera applied to a replacement') },
    }));
    h.step();
    const pending = captureShot(new AbortController().signal, options);
    await h.flush();
    h.step();
    const shot = await pending;
    act(() => updateModel('B', { name: 'Renamed' }));
    assert.equal(shotStatus(shot), 'ready');
    act(() => updateModel('B', { ifcDataStore: fixtureModel('B').ifcDataStore }));
    assert.equal(shotStatus(shot), 'blocked');
    assert.equal(restoreShotCamera(shot), false);
    act(() => updateModel('B', { ifcDataStore: second.ifcDataStore }));
    assert.equal(shotStatus(shot), 'ready');
    act(() => updateModel(MODEL_ID, { geometryResult: { ...geometry } }));
    assert.equal(shotStatus(shot), 'blocked');
    assert.equal(restoreShotCamera(shot), false);
  } finally {
    restore();
    await h.dispose();
  }
});

it('captures a wider margin without moving the live camera, and rejects changed scenes', async () => {
  const h = await captureLifecycle(1);
  const restore = installCopy();
  try {
    act(() => useViewerStore.setState(fixtureModels(fixtureModel('A'))));
    h.params.selectedEntityIdRef.current = 7;
    h.params.hiddenEntitiesRef.current = new Set([33]);
    h.step();
    const camera = h.renderer.getCamera();
    camera.setTarget(0, 0, 0);
    camera.setPosition(0, 0, 10);
    const pending = captureShot(new AbortController().signal, { ...options, framing: 'context' });
    await h.flush();
    const owned = h.frames.at(-1);
    h.step();
    const shot = await pending;
    assert.equal(owned?.selectedId, null);
    assert.deepEqual([...(owned?.hiddenIds ?? [])], [33]);
    assert.equal(h.captures[0]?.camera.z, 13);
    assert.equal(shot.camera.p.z, 13);
    assert.equal(shot.camera.aspect, shot.width / shot.height);
    assert.equal(camera.getPosition().z, 10);
    assert.equal(shotStatus(shot), 'ready');
    const env = { sunDirection: [1, 1, 0] as [number, number, number] };
    assert.match(describeLight(shot.camera, { environment: env }), /right/);
    assert.match(describeLight({ ...shot.camera, p: { x: 0, y: 0, z: -10 } }, { environment: env }), /left/);
    assert.doesNotMatch(describeLight(shot.camera, { environment: env }, {
      ...DEFAULT_PHOTOREAL_SETTINGS, environment: 'hdri',
    }), /right|left/);
    camera.setPosition(2, 0, 10);
    assert.equal(shotStatus(shot), 'changed');
    assert.equal(shotStatus({ ...shot, guide: new Blob(['guide']) }), 'blocked');
    h.params.terrainClipYRef.current = 0;
    assert.equal(shotStatus(shot), 'blocked');
    h.params.terrainClipYRef.current = null;
    camera.setPosition(0, 0, 10);
    h.params.hiddenEntitiesRef.current = new Set([33, 34]);
    assert.equal(shotStatus(shot), 'changed');
    act(() => useViewerStore.setState({ ...fixtureModels(fixtureModel('B')), cameraCallbacks: { applyViewpoint: () => assert.fail('wrong model') } }));
    assert.equal(shotStatus(shot), 'blocked');
    assert.equal(restoreShotCamera(shot), false);
  } finally {
    restore();
    await h.dispose();
  }
});

/** Wall 10 is all of `solid`; wall 11 is sliced into a layer of `layer` and plasterboard; wall 12 is brick. */
const walls = (solid: string, layer: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('walls.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCWALL('0Wall00000000000000010',$,'Solid',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('0Wall00000000000000011',$,'Layered',$,$,$,$,$,.NOTDEFINED.);
#12=IFCWALL('0Wall00000000000000012',$,'Behind',$,$,$,$,$,.NOTDEFINED.);
#30=IFCMATERIAL('${solid}',$,$);
#31=IFCMATERIAL('${layer}',$,$);
#32=IFCMATERIAL('Plasterboard',$,$);
#33=IFCMATERIAL('Brick',$,$);
#34=IFCMATERIALLAYER(#31,0.1,$,$,$,$,$);
#35=IFCMATERIALLAYER(#32,0.1,$,$,$,$,$);
#36=IFCMATERIALLAYERSET((#34,#35),$,$);
#40=IFCRELASSOCIATESMATERIAL('0Rel000000000000000040',$,$,$,(#10),#30);
#41=IFCRELASSOCIATESMATERIAL('0Rel000000000000000041',$,$,$,(#11),#36);
#42=IFCRELASSOCIATESMATERIAL('0Rel000000000000000042',$,$,$,(#12),#33);
ENDSEC;
END-ISO-10303-21;`;
const piece = (expressId: number, materialId?: number): MeshData => ({
  expressId, materialId, ifcType: 'IfcWall', color: [0.5, 0.5, 0.5, 1],
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]),
});
/** In the ids of the file, as the stored copy has them. */
const storedWalls = () => [piece(10), piece(11, 31), piece(11, 32), piece(12)];

/** A model as a reopen leaves it: drawn, with its shapes in the stored copy only. */
async function reopened(id: string, idOffset: number, text: string, readMeshes: OpfsAnalysisBacking['readMeshes']) {
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  setOpfsAnalysisBacking(ifcDataStore, { flatEvidence: [10, 11, 12].map(expressId => ({ expressId })), readMeshes });
  const zero = { x: 0, y: 0, z: 0 }, bounds = { min: zero, max: { x: 1, y: 1, z: 0 } };
  const coordinateInfo = { originShift: zero, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  return { ...fixtureModel(id, { idOffset }), ifcDataStore, maxExpressId: 42,
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo } };
}

it('suggests the materials of a reopened model, whose shapes are in its stored copy (#14770)', async t => {
  const h = await captureLifecycle(1);
  const restore = installCopy();
  try {
    let reads = 0;
    const read = async () => { reads++; return storedWalls(); };
    // The second model's #31 is timber. Taken for an id of the first model it would be glass.
    const models = [await reopened('A', 0, walls('Concrete', 'Glass'), read), await reopened('B', 100, walls('Steel', 'Timber'), read)];
    act(() => useViewerStore.setState(fixtureModels(...models)));
    h.step();
    t.mock.method(h.renderer, 'pickRect', async () => new Set([10, 111]));
    const take = async () => {
      const pending = captureShot(new AbortController().signal, options);
      await h.flush();
      h.step();
      return pending;
    };
    const shot = await take();
    assert.deepEqual(shot.materials, ['concrete', 'timber'], 'of the visible walls only, each by its own model');
    assert.equal(shot.materialPickFailed, false);
    assert.equal(shotStatus(shot), 'ready');
    assert.equal(reads, 2, 'each copy is read once');

    // Shapes that came into memory are taken from there.
    h.renderer.getScene().getMeshDataPieceList = (id: number) => [id === 111 ? piece(111, 131) : piece(id)];
    assert.deepEqual((await take()).materials, ['concrete', 'timber']);
    assert.equal(reads, 2, 'no copy is read for them');
  } finally {
    restore();
    await h.dispose();
  }
});

it('says that materials could not be checked when a stored copy is unreadable, and keeps the other cues (#14770)', async t => {
  const h = await captureLifecycle(1);
  const restore = installCopy();
  try {
    const models = [
      await reopened('A', 0, walls('Concrete', 'Glass'), async () => { throw new Error('the copy is damaged'); }),
      await reopened('B', 100, walls('Steel', 'Timber'), async () => storedWalls()),
    ];
    act(() => useViewerStore.setState(fixtureModels(...models)));
    h.step();
    t.mock.method(h.renderer, 'pickRect', async () => new Set([10, 111]));
    const pending = captureShot(new AbortController().signal, options);
    await h.flush();
    h.step();
    const shot = await pending;
    assert.equal(shot.materialPickFailed, true);
    assert.deepEqual(shot.materials, ['timber']);
  } finally {
    restore();
    await h.dispose();
  }
});

it('stops waiting for a stored copy when the capture is cancelled (#14770)', async t => {
  const h = await captureLifecycle(1);
  const restore = installCopy();
  try {
    let reading = false;
    const model = await reopened('A', 0, walls('Concrete', 'Glass'), read => new Promise((_resolve, reject) => {
      reading = true;
      if (!read?.signal) return reject(new Error('the read cannot be cancelled'));
      read.signal.addEventListener('abort', () => reject(read.signal?.reason), { once: true });
    }));
    act(() => useViewerStore.setState(fixtureModels(model)));
    h.step();
    t.mock.method(h.renderer, 'pickRect', async () => new Set([10]));
    const cancel = new AbortController();
    const outcome = captureShot(cancel.signal, options).then(() => 'captured', (error: unknown) => error);
    await h.flush();
    h.step();
    for (let i = 0; i < 5; i++) await setImmediate();
    assert.equal(reading, true, 'the copy is being read');
    cancel.abort();
    assert.equal(await outcome, cancel.signal.reason);
  } finally {
    restore();
    await h.dispose();
  }
});
