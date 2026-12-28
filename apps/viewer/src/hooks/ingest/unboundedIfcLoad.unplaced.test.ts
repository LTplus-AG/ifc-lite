/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { getGlobalRenderer, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { useViewerStore } from '@/store/index.js';
import { cleanup, waitFor } from '@/test/render.js';
import { EntityBlockIndex } from '../../lib/unbounded/entity-block-index.js';
import { decodeTilePayload, encodeTilePayload } from '../../lib/unbounded/tile-codec.js';
import type { ScanCompletePayload, ScoutResult } from '../../lib/unbounded/unbounded-scan-protocol.js';
import type { TileFrame, TileTask } from '../../lib/unbounded/unbounded-sparse-tile.js';
import { loadUnboundedIfc } from './unboundedIfcLoad.js';

const wasmPath = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const skip = !existsSync(wasmPath) && 'Run pnpm build:wasm to exercise the streaming 8 km placement path';

const previousRenderer = getGlobalRenderer();
const gpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

afterEach(() => {
  cleanup();
  useViewerStore.getState().clearAllModels();
  setGlobalRendererRef({ current: previousRenderer });
  for (const [key, descriptor] of [['gpu', gpu], ['storage', storage]] as const) {
    if (descriptor) Object.defineProperty(navigator, key, descriptor);
    else Reflect.deleteProperty(navigator, key);
  }
  if (worker) Object.defineProperty(globalThis, 'Worker', worker);
  else Reflect.deleteProperty(globalThis, 'Worker');
});

function buildIfc(opts: { placement: '$' | '#5'; geomX: number; mapped?: boolean }): File {
  const x = Number.isInteger(opts.geomX) ? opts.geomX + '.' : String(opts.geomX);
  const step = [
    'ISO-10303-21;',
    "HEADER;FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('far.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));ENDSEC;DATA;",
    "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#7),#2);",
    '#2=IFCUNITASSIGNMENT((#3));',
    '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#4=IFCCARTESIANPOINT((0.,0.,0.));',
    '#6=IFCAXIS2PLACEMENT3D(#4,$,$);',
    '#5=IFCLOCALPLACEMENT($,#6);',
    "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);",
    `#10=IFCCARTESIANPOINT((${x},0.,0.));`,
    '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
    '#12=IFCDIRECTION((0.,0.,1.));',
    '#13=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,1.);',
    `#14=IFCEXTRUDEDAREASOLID(#13,${opts.mapped ? '#6' : '#11'},#12,3.);`,
    "#15=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#14));",
    ...(opts.mapped ? [
      '#21=IFCREPRESENTATIONMAP(#6,#15);',
      '#22=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#10,1.,$);',
      '#23=IFCMAPPEDITEM(#21,#22);',
      "#24=IFCSHAPEREPRESENTATION(#7,'Body','MappedRepresentation',(#23));",
    ] : []),
    `#16=IFCPRODUCTDEFINITIONSHAPE($,$,(${opts.mapped ? '#24' : '#15'}));`,
    `#20=IFCWALL('0123456789abcdefghijkl',$,'Wall',$,$,${opts.placement},#16,$);`,
    'ENDSEC;END-ISO-10303-21;\n',
  ].join('\n');
  return new File([step], 'streamed.ifc');
}

function withFakeGpuGlobals<T>(fn: (fakeDevice: GPUDevice, draws: number[]) => Promise<T>): Promise<T> {
  const keys = ['GPUBufferUsage', 'GPUTextureUsage', 'GPUShaderStage', 'GPUMapMode'] as const;
  const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  Object.defineProperties(globalThis, {
    GPUBufferUsage: { configurable: true, value: { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 } },
    GPUTextureUsage: { configurable: true, value: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 } },
    GPUShaderStage: { configurable: true, value: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } },
    GPUMapMode: { configurable: true, value: { READ: 1, WRITE: 2 } },
  });
  const draws: number[] = [];
  const fakeDevice = {
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createCommandEncoder: () => ({
      copyTextureToBuffer() {},
      beginRenderPass: () => ({
        setPipeline() {}, setBindGroup() {}, setIndexBuffer() {}, setVertexBuffer() {}, setScissorRect() {},
        drawIndexed(count: number) { draws.push(count); }, end() {},
      }),
    }),
    label: 'unplaced-test-device',
    limits: { maxBufferSize: 256 * 1024 * 1024, maxStorageBufferBindingSize: 128 * 1024 * 1024 },
    createBuffer: ({ size }: { size: number }) => ({ size, destroy() {}, getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}),
    createRenderPipeline: () => ({}), createBindGroup: () => ({}),
    pushErrorScope() {}, popErrorScope: async () => null,
    queue: { writeBuffer() {}, onSubmittedWorkDone: async () => {} },
    addEventListener() {}, removeEventListener() {},
  } as unknown as GPUDevice;
  return fn(fakeDevice, draws).finally(() => {
    for (const [k, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else Reflect.deleteProperty(globalThis, k);
    }
  });
}

function makeStubRenderer(device: GPUDevice) {
  type StubLayer = Pick<UnboundedTileLayer, 'encode' | 'preparePickRectPass'> & {
    hasTile?: (id: number) => boolean;
    destroy?: () => void;
    onCameraFrame?: ((eye: readonly [number, number, number], fovY: number, vpH: number) => void) | null;
  };
  let layer: StubLayer | null = null;
  let position = { x: 10, y: 20, z: 30 };
  let target = { x: 0, y: 0, z: 0 };
  const renderer = {
    getGPUDevice: () => device,
    getPipeline: () => ({}),
    getExternalTileLayer: () => layer,
    setExternalTileLayer: (next: StubLayer | null) => {
      if (layer && layer !== next) layer.destroy?.();
      layer = next;
    },
    getCamera: () => ({
      getPosition: () => ({ ...position }),
      getTarget: () => ({ ...target }),
      getUp: () => ({ x: 0, y: 1, z: 0 }),
      getFOV: () => Math.PI / 4,
      getAspect: () => 1,
      getActiveLensShift: () => ({ x: 0, y: 0 }),
      getProjectionMode: () => 'perspective' as const,
      fitToBounds: (min: { x: number; y: number; z: number }, max: { x: number; y: number; z: number }) => {
        target = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 };
        position = { x: max.x + 7, y: max.y + 5, z: max.z + 7 };
      },
      setPosition: (x: number, y: number, z: number) => { position = { x, y, z }; },
      setTarget: (x: number, y: number, z: number) => { target = { x, y, z }; },
    }),
    requestRender: () => {},
    getScene: () => null,
  } as unknown as Renderer;
  return {
    renderer,
    layer: () => layer,
    cameraPose: () => ({ position: { ...position }, target: { ...target } }),
  };
}

describe('streamed IFC files with absent placement (#14994)', { skip }, () => {
  async function loadRuntime() {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(wasmPath) });
    const fileScan = await import('../../lib/unbounded/unbounded-file-scan.js');
    const sparse = await import('../../lib/unbounded/unbounded-sparse-tile.js');
    return { ...fileScan, ...sparse };
  }

  async function openStreamed(opts: { file: File; suppressPreview?: boolean; cache?: Map<number, ArrayBuffer> }) {
    const { scoutFile, scanFile, meshSparseTile } = await loadRuntime();
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 * 1024 * 1024, usage: 0 }), persist: async () => true },
    });

    const cachedTiles = opts.cache ?? new Map<number, ArrayBuffer>();
    const meshed: number[] = [];
    const tileProducts = new Map<number, number[]>();
    let scanResult: ScanCompletePayload | undefined;
    let lastScout: ScoutResult | undefined;
    let activeFrame: TileFrame | undefined;
    let activeBlocks: EntityBlockIndex | undefined;

    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      value: class {
        onmessage?: (event: MessageEvent) => void;
        private scanGen?: AsyncGenerator<
          Extract<import('../../lib/unbounded/unbounded-scan-protocol.js').ScanReply, { kind: 'scanBatch' }>,
          ScanCompletePayload,
          void
        >;
        postMessage(msg: Record<string, unknown>) {
          void (async () => {
            const kind = msg.kind as string | undefined;
            const id = msg.id as number | undefined;
            if (kind === 'probeSyncAccessHandle') {
              this.onmessage?.(new MessageEvent('message', { data: { id, ok: true, supported: true } }));
            } else if (kind === 'checkWarm') {
              this.onmessage?.(new MessageEvent('message', { data: { id, ok: true, hit: false } }));
            } else if (kind === 'scout') {
              lastScout = await scoutFile(msg.file as File);
              const scout = opts.suppressPreview
                ? { ...lastScout, firstProductIds: new Uint32Array() }
                : lastScout;
              this.onmessage?.(new MessageEvent('message', { data: { kind: 'scoutDone', scout } }));
            } else if (kind === 'mesh') {
              const source = msg.source as { frame: TileFrame; blocks: import('../../lib/unbounded/entity-block-index.js').SerializedEntityBlocks } | undefined;
              if (source) {
                activeFrame = source.frame;
                activeBlocks = EntityBlockIndex.fromSerialized(source.blocks);
              }
              const task = msg.task as TileTask;
              meshed.push(task.tileId);
              const empty = new Uint32Array();
              const res = await meshSparseTile(
                {
                  file: opts.file,
                  index: activeBlocks!,
                  lookup: async () => ({
                    voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty,
                    matKeys: empty, matVals: empty, typeKeys: empty, typeVals: empty,
                  }),
                },
                activeFrame!,
                task,
              );
              this.onmessage?.(new MessageEvent('message', {
                data: {
                  kind: 'tile',
                  heapBytes: 1024,
                  result: {
                    buffer: encodeTilePayload(res.tile),
                    missingDependencies: res.missingDependencies,
                    missingProducts: res.missingProducts,
                    failedProducts: res.failedProducts,
                  },
                },
              }));
            } else if (kind === 'scanFull') {
              this.scanGen = scanFile(msg.file as File, msg.frame as import('../../lib/unbounded/unbounded-scan-protocol.js').ScanFrame);
              let step = await this.scanGen.next();
              while (!step.done) {
                const { tileKeys, tileProductIds } = step.value.batch;
                if (tileKeys && tileProductIds) {
                  for (let i = 0; i < tileKeys.length; i++) {
                    const list = tileProducts.get(tileKeys[i]!) ?? [];
                    list.push(tileProductIds[i]!);
                    tileProducts.set(tileKeys[i]!, list);
                  }
                }
                this.onmessage?.(new MessageEvent('message', { data: step.value }));
                step = await this.scanGen.next();
              }
              scanResult = step.value;
              this.onmessage?.(new MessageEvent('message', { data: { kind: 'scanComplete', result: step.value } }));
            } else if (kind === 'writeCachedTile') {
              cachedTiles.set(msg.tileId as number, (msg.buffer as ArrayBuffer).slice(0));
              this.onmessage?.(new MessageEvent('message', { data: { id, ok: true } }));
            } else if (kind === 'readCachedTile') {
              const buf = cachedTiles.get(msg.tileId as number);
              this.onmessage?.(new MessageEvent('message', { data: { id, ok: true, buffer: buf ? buf.slice(0) : null } }));
            } else if (kind === 'readTileProducts') {
              const list = tileProducts.get(msg.tileId as number) ?? [];
              this.onmessage?.(new MessageEvent('message', { data: { id, ok: true, productIds: Uint32Array.from(list) } }));
            } else if (id !== undefined) {
              this.onmessage?.(new MessageEvent('message', { data: { id, ok: true } }));
            }
          })();
        }
        terminate() {}
      },
    });

    return withFakeGpuGlobals(async (device, draws) => {
      const stub = makeStubRenderer(device);
      setGlobalRendererRef({ current: stub.renderer });
      const errors: string[] = [];
      const controller = new AbortController();
      await loadUnboundedIfc({
        file: opts.file,
        modelId: 'm1',
        signal: controller.signal,
        isCurrent: () => !controller.signal.aborted,
        begin: () => {
          useViewerStore.getState().upsertModel({
            id: 'm1', name: opts.file.name, ifcDataStore: null, geometryResult: null,
            visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: opts.file.size,
            idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
          });
        },
        publish: () => {},
        settle: () => {},
        onError: (msg) => { errors.push(msg); },
      });
      await waitFor(() => useViewerStore.getState().models.get('m1')?.geometryLoadState === 'interactive', 'index completes');
      const triggerFrame = () => {
        const { position } = stub.cameraPose();
        stub.layer()?.onCameraFrame?.([position.x, position.y, position.z], Math.PI / 4, 800);
      };
      await waitFor(() => {
        triggerFrame();
        return stub.layer()?.hasTile?.(1) === true;
      }, 'tile 1 uploads');
      const poseFinal = stub.cameraPose();
      const hasTile1 = stub.layer()?.hasTile?.(1) === true;
      if (opts.cache) {
        // Use the renderer's real colour and pick encoders. A resident tile can still be skipped by both.
        const layer = stub.layer()!, camera = new Camera();
        const { position, target } = poseFinal;
        camera.setPosition(position.x, position.y, position.z);
        camera.setTarget(target.x, target.y, target.z);
        const frame = camera.getRelativeToEyeFrame(), encoder = device.createCommandEncoder();
        const view = device.createTexture({ size: [64, 64], format: 'bgra8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT }).createView();
        assert.ok(layer.encode({
          device, encoder, colorView: view, depthView: view, colorFormat: 'bgra8unorm', depthFormat: 'depth32float',
          sampleCount: 1, width: 64, height: 64, frame, fovYRadians: 1, ortho: false, orthoHalfHeight: 1, selectedExpressId: null,
        }).triangles > 0, 'colour pass draws the wall at its fitted camera');
        assert.ok(draws.some(count => count > 0));
        draws.length = 0;
        const pass = await layer.preparePickRectPass({ device, snapshot: frame.snapshot() });
        assert.ok(pass);
        try {
          const result = pass.encode(encoder, view, 64, 64, { x: 0, y: 0, width: 64, height: 64 });
          assert.ok(result && pass.wroteDepth && draws.some(count => count > 0), 'wall reaches the pick pass');
        } finally { pass.cleanup(); }
      }
      useViewerStore.getState().clearAllModels();
      return { errors, meshed, scanResult: scanResult!, lastScout: lastScout!, poseFinal, hasTile1 };
    });
  }

  it('opens a streamed file whose only object has placement $ and geometry 8 km away with the object in view', async () => {
    for (const suppressPreview of [false, true]) {
      const res = await openStreamed({ file: buildIfc({ placement: '$', geomX: 8000 }), suppressPreview });
      assert.deepEqual(res.errors, []);
      assert.equal(res.scanResult.tiles.length, 1);
      assert.equal(res.scanResult.tiles[0]!.unplaced, true);
      assert.ok(res.poseFinal.target.x >= 7998 && res.poseFinal.target.x <= 8002,
        `camera must frame 8 km object (suppressPreview=${suppressPreview}), got target.x=${res.poseFinal.target.x}`);
      assert.equal(res.hasTile1, true, 'tile 1 must upload and display the 8 km object');
    }
  });

  // A mapped translation retains a 0.1 mm residual until packing. The second
  // wall is beyond the eye envelope of the placeholder at the origin.
  for (const [x, mapped] of [[8000.0001, true], [2_000_000, false]] as const) {
    it(`packs and submits the unplaced wall at ${x} m for draw and pick cold and from cached bytes (#14994)`, async () => {
      const file = buildIfc({ placement: '$', geomX: x, mapped }), cache = new Map<number, ArrayBuffer>();
      for (const warm of [false, true]) {
        const res = await openStreamed({ file, suppressPreview: true, cache });
        assert.deepEqual(res.errors, []);
        assert.deepEqual(res.meshed, warm ? [] : [1]);
        assert.ok(Math.abs(res.poseFinal.target.x - x) < 1e-6);
        const saved = cache.get(1);
        assert.ok(saved, 'the complete leaf was saved');
        const tile = decodeTilePayload(saved);
        assert.ok(tile);
        if (mapped) {
          assert.equal(tile.instanceCount, 1);
          assert.equal(tile.instancedGroups.length, 1);
          const bytes = tile.instancedGroups[0]!.instances;
          const row = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          assert.equal(row.getUint32(52, true), 20);
          assert.ok(Math.abs(tile.originYup[0] + row.getFloat32(12, true) - x) < 1e-6);
          continue;
        }
        const xs: number[] = [];
        for (const page of [...tile.opaquePages, ...tile.transparentPages]) {
          const data = new DataView(page.vertices.buffer, page.vertices.byteOffset, page.vertices.byteLength);
          for (const i of page.indices) {
            assert.equal(tile.productIds[data.getUint32(i * 20 + 16, true)], 20);
            const local = data.getFloat32(i * 20, true);
            assert.ok(Math.abs(local) <= 2.000001);
            xs.push(tile.originYup[0] + local);
          }
        }
        assert.ok(Math.abs(Math.min(...xs) - (x - 2)) < 1e-6);
        assert.ok(Math.abs(Math.max(...xs) - (x + 2)) < 1e-6);
      }
    });
  }

  it('frames and uploads the same wall with placement $ near the origin (#14994)', async () => {
    // Only the solid moves. Its 4 m width keeps the default target at zero outside the wall.
    for (const suppressPreview of [false, true]) {
      const res = await openStreamed({ file: buildIfc({ placement: '$', geomX: 4 }), suppressPreview });
      assert.deepEqual(res.errors, []);
      assert.equal(res.scanResult.tiles.length, 1);
      assert.equal(res.scanResult.tiles[0]!.unplaced, true);
      assert.ok(res.poseFinal.target.x >= 2 && res.poseFinal.target.x <= 6,
        `camera must frame the nearby wall (suppressPreview=${suppressPreview}), got target.x=${res.poseFinal.target.x}`);
      assert.equal(res.hasTile1, true, 'the nearby wall must be resident in tile 1');
    }
  });

  it('keeps an object with a real placement at the origin placed at the origin', async () => {
    const res = await openStreamed({ file: buildIfc({ placement: '#5', geomX: 0 }) });
    assert.deepEqual(res.errors, []);
    assert.equal(res.scanResult.tiles.length, 1);
    assert.equal(res.scanResult.tiles[0]!.unplaced, undefined, 'real origin placement must stay placed');
    assert.ok(Math.abs(res.poseFinal.target.x) < 3, `origin object must frame near 0, got target.x=${res.poseFinal.target.x}`);
    assert.equal(res.hasTile1, true);
  });
});
