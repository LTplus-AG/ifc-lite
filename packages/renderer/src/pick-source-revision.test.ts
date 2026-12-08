/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `Renderer.getPickGeometryRevision()` also counts the pick sources outside
 * the Scene that the magnetic pick snaps to: point clouds (#9029) and the
 * source snap curves a selection installs (#9030). The viewer's Measure
 * Point "Live" reading compares that one revision (#8998).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Renderer } from './index.js';
import { capturePointRteSnapshot, isPointRteSnapshotCurrent } from './pick-rte-snapshot.js';
import { PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';
import type { SourceSnapCurve } from './source-curve-snap.js';

(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2 };
(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
};

function pointDevice(): GPUDevice {
  return { limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28, maxComputeWorkgroupsPerDimension: 65535 }, createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}), createShaderModule: () => ({}), createRenderPipeline: () => ({}), createBindGroup: () => ({}),
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }), queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
}

const chunk = (x: number) => ({ pointCount: 1, positions: new Float32Array([x, 0, 0]), classifications: new Uint8Array([2]),
  bbox: { min: [x, 0, 0] as [number, number, number], max: [x, 0, 0] as [number, number, number] } });

/** A renderer holding a real point renderer with one streamed scan (one COPC node) and one embedded cloud. */
function setup() {
  const renderer = new Renderer({ width: 256, height: 256,
    getBoundingClientRect: () => ({ width: 256, height: 256 }) } as unknown as HTMLCanvasElement);
  const device = pointDevice();
  const points = new PointCloudRenderer(device, 'rgba8unorm', 'depth32float', 1);
  (renderer as unknown as { pointCloudRenderer: PointCloudRenderer }).pointCloudRenderer = points;
  renderer.addPointClouds([{ expressId: 1, modelIndex: 0, chunk: chunk(1) }]);
  const scan = renderer.beginPointCloudStream({ expressId: 2, modelIndex: 1 });
  renderer.appendPointCloudChunk(scan, chunk(2), 'node-0');
  /** Run `change`, and say whether the revision moved. */
  const bumps = (change: () => unknown): boolean => {
    const before = renderer.getPickGeometryRevision();
    change();
    return renderer.getPickGeometryRevision() !== before;
  };
  return { renderer, points, scan, bumps, device };
}

const ALL_CLASSES = new Uint32Array(8).fill(0xffffffff);

describe('point clouds in the pick-geometry revision (#9029)', () => {
  it('keeps the supplied class mask and deviation range through lazy cloud creation (#12962)', () => {
    const renderer = new Renderer({ width: 256, height: 256 } as HTMLCanvasElement);
    Object.assign(renderer['device'], { device: pointDevice(), context: {} });
    renderer['pointCloudInit'] = { format: 'rgba8unorm', sampleCount: 1 };
    const classMask = ALL_CLASSES.slice();
    classMask[0] &= ~(1 << 2);
    const deviationRange = { centerOffset: 0.01, halfRange: 0.1 };
    renderer.setPointCloudOptions({ classMask, deviationRange });
    classMask.fill(0);
    deviationRange.halfRange = 1;
    renderer.setPointCloudOptions({ colorMode: 'deviation', classMask: undefined });

    renderer.beginPointCloudStream({ expressId: 1 });
    const options = renderer['pointCloudRenderer']?.getOptions();
    assert.ok(options);
    assert.deepEqual([...options.classMask], [0xfffffffb, ...ALL_CLASSES.subarray(1)]);
    assert.deepEqual(options.deviationRange, { centerOffset: 0.01, halfRange: 0.1 });
    assert.equal(options.colorMode, 'deviation');
  });

  it('changes on every change to the points a snap can hit', () => {
    const changes: Array<[string, (s: ReturnType<typeof setup>) => unknown]> = [
      ['a COPC node lands after the camera stops', ({ renderer, scan }) => renderer.appendPointCloudChunk(scan, chunk(3), 'node-1')],
      ['a COPC node is evicted', ({ renderer, scan }) => renderer.removePointCloudChunk(scan, 'node-0')],
      ['a scan is unloaded', ({ renderer, scan }) => renderer.removePointCloudAsset(scan)],
      ['an embedded cloud is added', ({ renderer }) => renderer.addPointClouds([{ expressId: 3, chunk: chunk(4) }])],
      ['the embedded clouds are replaced', ({ renderer }) => renderer.setPointClouds([{ expressId: 3, chunk: chunk(4) }])],
      ['every cloud is cleared', ({ renderer }) => renderer.clearPointClouds()],
      ['a class is filtered out', ({ renderer }) => renderer.setPointCloudOptions({ classMask: [~(1 << 2) >>> 0, -1, -1, -1, -1, -1, -1, -1] })],
      ['a scan is hidden', ({ renderer, scan }) => renderer.setPointCloudVisibility(scan, false)],
      ['a scan is moved', ({ renderer, scan }) => renderer.setPointCloudTranslation(scan, [5, 0, 0])],
      ['a scan is aligned', ({ renderer, scan }) => renderer.setPointCloudTransform(scan, new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 9, 0, 0, 1]))],
      ['a scan is relabelled', ({ renderer, scan }) => renderer.relabelPointCloudAsset(scan, 77, 2)],
    ];
    for (const [name, change] of changes) {
      const s = setup();
      assert.equal(s.bumps(() => change(s)), true, `the revision missed: ${name}`);
    }
  });

  it('a re-pushed embedded list counts only when it differs from what setPointClouds installed', () => {
    const { renderer, bumps } = setup();
    const list = [{ expressId: 3, modelIndex: 2, chunk: chunk(4) }];
    renderer.setPointClouds(list);
    assert.equal(bumps(() => renderer.setPointClouds(list.map((asset) => ({ ...asset })))), false,
      'the same assets, re-stamped into fresh objects by the merge');
    assert.equal(bumps(() => renderer.setPointClouds([{ ...list[0], modelIndex: 5 }])), true, 'a different model index');
    renderer.setPointClouds(list);
    renderer.addPointClouds([{ expressId: 9, chunk: chunk(9) }]);
    assert.equal(bumps(() => renderer.setPointClouds(list)), true, 'the same list dropping a cloud addPointClouds added');
    renderer.clearPointClouds();
    assert.equal(bumps(() => renderer.setPointClouds([])), false, 'no embedded clouds, before or after');
    assert.equal(bumps(() => renderer.setPointClouds(list)), true, 'the list back after a clear');
  });

  it('#9093 a new chunk with the same embedded pick identity counts', () => {
    const { renderer, bumps } = setup();
    const list = [{ expressId: 3, modelIndex: 2, chunk: chunk(3) }];
    renderer.setPointClouds(list);
    assert.equal(bumps(() => renderer.setPointClouds([{ ...list[0], chunk: chunk(4) }])), true,
      'reloading points with the same expressId and modelIndex');
  });

  it('#10029 the same chunk at a new origin counts (an RTC rebase moves the origin only)', () => {
    const { renderer, bumps } = setup();
    const list = [{ expressId: 3, modelIndex: 2, origin: [1, 0, 0] as [number, number, number], chunk: chunk(3) }];
    renderer.setPointClouds(list);
    assert.equal(bumps(() => renderer.setPointClouds([{ ...list[0] }])), false, 'same origin array, re-stamped');
    assert.equal(bumps(() => renderer.setPointClouds([{ ...list[0], origin: [2, 0, 0] }])), true, 'a moved origin');
  });

  it('#10094 3a excludes skipped origins from the embedded pick key', () => {
    const { renderer, points, bumps } = setup();
    const cloud = { expressId: 3, chunk: chunk(4) };
    renderer.setPointClouds([cloud]);
    for (const bad of [NaN, Infinity, 1e39]) {
      assert.equal(bumps(() => renderer.setPointClouds([cloud, { expressId: 9, chunk: chunk(9), origin: [bad, 0, 0] }])), false);
      assert.equal(points.getNodeCount(), 2, 'only the good inline cloud and streamed scan remain');
    }
    assert.equal(bumps(() => renderer.setPointClouds([cloud])), false);
    renderer.destroy();
  });

  it('#10094 3c compares all origin values and snapshots in-place edits', () => {
    const { renderer, bumps } = setup();
    const origin: [number, number, number] = [1, 2, 3];
    const asset = { expressId: 3, chunk: chunk(4), origin };
    renderer.setPointClouds([asset]);
    assert.equal(bumps(() => renderer.setPointClouds([{ ...asset, origin: [1, 2, 3] }])), false);
    for (const axis of [0, 1, 2]) {
      origin[axis]++;
      assert.equal(bumps(() => renderer.setPointClouds([asset])), true);
      assert.equal(bumps(() => renderer.setPointClouds([{ ...asset, origin: [...origin] }])), false);
    }
    renderer.destroy();
  });

  it('#9093 re-installing the same embedded list after teardown counts', () => {
    const { renderer, bumps } = setup();
    const list = [{ expressId: 3, modelIndex: 2, chunk: chunk(3) }];
    renderer.setPointClouds(list);
    renderer.destroy();
    // Read AFTER teardown: its own bump must not mask a missed re-install.
    renderer.getPickGeometryRevision();
    const points = new PointCloudRenderer(pointDevice(), 'rgba8unorm', 'depth32float', 1);
    (renderer as unknown as { pointCloudRenderer: PointCloudRenderer }).pointCloudRenderer = points;
    try {
      assert.equal(bumps(() => renderer.setPointClouds(list)), true, 'the list back on the replacement point renderer');
      assert.equal(bumps(() => renderer.setPointClouds(list)), false, 'the installed list re-pushed again');
    } finally {
      renderer.destroy();
    }
  });

  it('a replacement that fails partway counts, and so does the retry of the same list', () => {
    const { renderer, device, bumps } = setup();
    const list = [{ expressId: 3, chunk: chunk(4) }];
    renderer.setPointClouds(list);
    const upload = device.createBindGroup;
    device.createBindGroup = () => { throw new Error('out of memory'); };
    assert.equal(bumps(() => assert.throws(() => renderer.setPointClouds(list))), true, 'the old clouds were dropped');
    device.createBindGroup = upload;
    assert.equal(bumps(() => renderer.setPointClouds(list)), true, 'the retry rebuilt them');
  });

  it('an add or a COPC node that fails partway still counts', () => {
    const { renderer, points, scan, bumps, device } = setup();
    const upload = device.createBindGroup.bind(device);
    let uploads = 0;
    device.createBindGroup = (descriptor) => { if (++uploads > 1) throw new Error('out of memory'); return upload(descriptor); };
    assert.equal(bumps(() => assert.throws(() => renderer.addPointClouds([{ expressId: 5, chunk: chunk(5) }, { expressId: 6, chunk: chunk(6) }]))), true,
      'the first cloud became pickable before the second threw');
    points.appendChunk = () => { throw new Error('out of memory'); };
    assert.equal(bumps(() => assert.throws(() => renderer.appendPointCloudChunk(scan, chunk(7), 'node-2'))), true);
  });

  it('zero-point descriptors in the list are not embedded clouds', () => {
    const { renderer, bumps } = setup();
    const cloud = { expressId: 3, chunk: chunk(4) };
    const descriptor = { expressId: 2, modelIndex: 1, chunk: { pointCount: 0, positions: new Float32Array(0),
      bbox: { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] } } };
    renderer.setPointClouds([cloud, descriptor]);
    assert.equal(bumps(() => renderer.setPointClouds([cloud, { ...descriptor, modelIndex: 4 }])), false, 'a re-stamped descriptor');
    assert.equal(bumps(() => renderer.setPointClouds([cloud])), false, 'a descriptor dropping out');
  });

  it('a list changed in place after setPointClouds still counts', () => {
    const { renderer, bumps } = setup();
    const list = [{ expressId: 3, chunk: chunk(4) }];
    renderer.setPointClouds(list);
    list[0].expressId = 1_000_003; // a federation offset applied to the same object
    assert.equal(bumps(() => renderer.setPointClouds(list)), true);
  });

  it('a hidden scan shown again counts too', () => {
    const { renderer, scan, bumps } = setup();
    renderer.setPointCloudVisibility(scan, false);
    assert.equal(bumps(() => renderer.setPointCloudVisibility(scan, true)), true);
  });

  it('keeps still for work that leaves the snappable points alone', () => {
    const { renderer, scan, bumps } = setup();
    renderer.setPointCloudOptions({ classMask: ALL_CLASSES });
    renderer.setPointCloudTranslation(scan, [1, 0, 0]); // the placement sync's first push
    renderer.setPointCloudTransform(scan, null);
    const still: Array<[string, () => unknown]> = [
      ['a colour, size or stride change', () => renderer.setPointCloudOptions({ colorMode: 'height', pointSize: 9, previewStride: 4, classMask: ALL_CLASSES })],
      ['the class mask it already has, as a fresh array', () => renderer.setPointCloudOptions({ classMask: [-1, -1, -1, -1, -1, -1, -1, -1] })],
      ['the visibility it already has', () => renderer.setPointCloudVisibility(scan, true)],
      ['a stream that opens empty', () => renderer.beginPointCloudStream({ expressId: 4 })],
      ['an eviction of a node it never loaded', () => renderer.removePointCloudChunk(scan, 'never-loaded')],
      ['a stream ending', () => renderer.endPointCloudStream(scan)],
      ['the translation it already has', () => renderer.setPointCloudTranslation(scan, [1, 0, 0])],
      ['the alignment it already has', () => renderer.setPointCloudTransform(scan, null)],
      ['a pick', () => renderer.raycastScene(128, 128)],
    ];
    for (const [name, change] of still) assert.equal(bumps(change), false, `the revision churned on: ${name}`);
  });

  it('unchanged setPointClouds, setPointCloudTranslation, and setPointCloudTransform preserve an in-flight RTE pick snapshot (#12878)', () => {
    const { renderer, scan } = setup();
    const camera = renderer.getCamera();
    camera.setAspect(4 / 3);
    camera.setPosition(10, 12, 15);
    camera.setTarget(0, 0, 0);
    renderer.setPointClouds([]);
    renderer.setPointCloudTranslation(scan, [1, 0, 0]);
    renderer.setPointCloudTransform(scan, null);
    const snapshot = capturePointRteSnapshot(camera)!;

    renderer.setPointClouds([]);
    assert.equal(isPointRteSnapshotCurrent(camera, snapshot), true,
      're-pushing empty embedded point clouds must not invalidate an in-flight pick snapshot');
    renderer.setPointCloudTranslation(scan, [1, 0, 0]);
    assert.equal(isPointRteSnapshotCurrent(camera, snapshot), true,
      're-pushing unchanged point-cloud translation must not invalidate an in-flight pick snapshot');
    renderer.setPointCloudTransform(scan, null);
    assert.equal(isPointRteSnapshotCurrent(camera, snapshot), true,
      're-pushing unchanged point-cloud transform must not invalidate an in-flight pick snapshot');

    renderer.setPointClouds([{ expressId: 3, chunk: chunk(4) }]);
    assert.equal(isPointRteSnapshotCurrent(camera, snapshot), false,
      'installing new embedded point clouds still refreshes bounds and invalidates the pick snapshot');
  });

  it('in-place chunk positions or bbox replacement on the same chunk object still bumps revision and refreshes bounds (#12878)', () => {
    const { renderer, bumps } = setup();
    const camera = renderer.getCamera();
    camera.setAspect(4 / 3);
    camera.setPosition(10, 12, 15);
    camera.setTarget(0, 0, 0);
    const mutableChunk = chunk(4);
    const asset = { expressId: 3, chunk: mutableChunk };
    renderer.setPointClouds([asset]);

    // Replacing positions on the same chunk object must count as a change and refresh bounds.
    const snap1 = capturePointRteSnapshot(camera)!;
    mutableChunk.positions = new Float32Array([10, 0, 0]);
    assert.equal(bumps(() => renderer.setPointClouds([asset])), true,
      'replacing chunk.positions in place must bump pick geometry revision');
    assert.equal(isPointRteSnapshotCurrent(camera, snap1), false,
      'replacing chunk.positions in place must refresh placement bounds');

    // Mutating chunk.bbox values in place on the same chunk object must also count and update camera bounds.
    const snap2 = capturePointRteSnapshot(camera)!;
    mutableChunk.bbox.max[0] = 50;
    assert.equal(bumps(() => renderer.setPointClouds([asset])), true,
      'mutating chunk.bbox in place must bump pick geometry revision');
    assert.equal(isPointRteSnapshotCurrent(camera, snap2), false,
      'mutating chunk.bbox in place must refresh placement bounds');
    assert.equal(camera.getSceneBounds()?.max.x, 50);

    // Re-sending the exact same chunk with unchanged positions and bbox stays quiet.
    const snap3 = capturePointRteSnapshot(camera)!;
    assert.equal(bumps(() => renderer.setPointClouds([asset])), false);
    assert.equal(isPointRteSnapshotCurrent(camera, snap3), true);
  });
});

const curve = (expressId: number, x = 0): SourceSnapCurve => ({
  identity: { modelId: 'm', expressId, solidId: 50, directrixId: 51, mappingPath: [], occurrenceIndex: 0, segmentIndex: 0 },
  globalId: expressId, kind: 'line', length: 1,
  bounds: { center: { x: x + 0.5, y: 0, z: 0 }, radius: 0.5 },
  pointAt: (t) => ({ x: x + t, y: 0, z: 0 }),
});

describe('source snap curves in the pick-geometry revision (#9030)', () => {
  it('changes when a different curve set is installed, or the set is removed', () => {
    const { renderer, bumps } = setup();
    assert.equal(bumps(() => renderer.setSourceSnapCurves([curve(7)])), true, 'installing a set');
    assert.equal(bumps(() => renderer.setSourceSnapCurves([curve(7), curve(8)])), true, 'adding a curve');
    assert.equal(bumps(() => renderer.setSourceSnapCurves([curve(8)])), true, 'swapping to another element');
    assert.equal(bumps(() => renderer.setSourceSnapCurves([curve(8, 3)])), true, 'the same curve evaluating elsewhere');
    assert.equal(bumps(() => renderer.setSourceSnapCurves([])), true, 'removing the set');
  });

  it('keeps still when the same set is re-installed, as new objects or after a clear no read saw', () => {
    const { renderer, bumps } = setup();
    renderer.setSourceSnapCurves([curve(7)]);
    renderer.getPickGeometryRevision();
    assert.equal(bumps(() => renderer.setSourceSnapCurves([curve(7)])), false, 'the same set as fresh objects');
    // The overlay clears the channel before paint on every selection change, then re-installs.
    assert.equal(bumps(() => { renderer.setSourceSnapCurves([]); renderer.setSourceSnapCurves([curve(7)]); }), false,
      'a clear and re-install of the same set between reads');
    assert.equal(bumps(() => renderer.setSourceSnapCurves([curve(7)])), false, 'the very same set again');
  });

  it('keeps still for a selection that installs no curves', () => {
    const { renderer, bumps } = setup();
    assert.equal(bumps(() => renderer.setSourceSnapCurves([])), false);
  });
});
