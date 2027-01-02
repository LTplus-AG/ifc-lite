/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A read-only streaming session without a browser, from `loadUnboundedIfc` to the tiles: the real scanner and mesher
 * workers on the real engine, the real storage session on files in memory, and a GPU that draws nothing.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync } from 'node:fs';
import type { Renderer } from '@ifc-lite/renderer';
import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import initWasm from '@ifc-lite/wasm';
import { dismiss, getToasts } from '../components/ui/toast-store.js';
import { loadUnboundedIfc } from '../hooks/ingest/unboundedIfcLoad.js';
import { getGlobalRenderer, markGlobalRendererConfigured, setGlobalRendererRef } from '../lib/renderer-ref.js';
import { deserializeTilesMeta, type UnboundedTileMeta } from '../lib/unbounded/tile-codec.js';
import type { UnboundedDataStore } from '../lib/unbounded/unbounded-data-store.js';
import { useViewerStore } from '../store/index.js';
import { MemoryStorageWorker, type MemoryOpfs } from './memory-opfs.js';
import { waitFor } from './render.js';

const wasmPath = new URL('../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
export const skipStreaming = !existsSync(wasmPath) && 'Run pnpm build:wasm to exercise a streaming session';

type Point = [number, number, number];
/** In the coordinates of the file: metres, Z up. */
export interface WorldBox { min: Point; max: Point }

/** Several workers in one thread: what they post goes to the page's handler of the worker that is running. */
const running = new AsyncLocalStorage<{ onmessage: ((event: MessageEvent) => void) | null }>();

async function startWorker(name: 'scanner' | 'mesher'): Promise<(event: MessageEvent) => void> {
  const scope = globalThis as unknown as { onmessage: ((event: MessageEvent) => void) | null };
  const query = `?run=${crypto.randomUUID()}`;
  if (name === 'scanner') await import(`../lib/unbounded/unbounded-scanner.worker.js${query}`);
  else await import(`../lib/unbounded/unbounded-mesher.worker.js${query}`);
  return scope.onmessage!;
}

function fakeGpu(): GPUDevice {
  const made = () => ({});
  return {
    limits: { maxBufferSize: 256 * 1024 * 1024, maxStorageBufferBindingSize: 128 * 1024 * 1024 },
    createBuffer: ({ size }: { size: number }) => ({ size, destroy() {}, getMappedRange: () => new ArrayBuffer(size), unmap() {} }),
    createTexture: () => ({ createView: made, destroy() {} }),
    createBindGroupLayout: made, createPipelineLayout: made, createShaderModule: made, createRenderPipeline: made, createBindGroup: made,
    pushErrorScope() {}, popErrorScope: async () => null,
    queue: { writeBuffer() {}, onSubmittedWorkDone: async () => {} },
    addEventListener() {}, removeEventListener() {},
  } as unknown as GPUDevice;
}

function stubRenderer(device: GPUDevice) {
  let layer: UnboundedTileLayer | null = null;
  let position = { x: 10, y: 20, z: 30 }, target = { x: 0, y: 0, z: 0 };
  const renderer = {
    getGPUDevice: () => device, getPipeline: () => ({}), requestRender: () => {}, getScene: () => null,
    getExternalTileLayer: () => layer,
    setExternalTileLayer: (next: UnboundedTileLayer | null) => {
      if (layer && layer !== next) layer.destroy();
      layer = next;
    },
    getCamera: () => ({
      getPosition: () => ({ ...position }), getTarget: () => ({ ...target }), getUp: () => ({ x: 0, y: 1, z: 0 }),
      getFOV: () => Math.PI / 4, getAspect: () => 1, getActiveLensShift: () => ({ x: 0, y: 0 }), getProjectionMode: () => 'perspective',
      fitToBounds: (min: typeof position, max: typeof position) => {
        target = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 };
        const away = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
        position = { x: target.x + away, y: target.y + away, z: target.z + away };
      },
      setPosition: (x: number, y: number, z: number) => { position = { x, y, z }; },
      setTarget: (x: number, y: number, z: number) => { target = { x, y, z }; },
    }),
  } as unknown as Renderer;
  return { renderer, layer: () => layer, eye: (): Point => [position.x, position.y, position.z] };
}

/** The renderer calls this for each frame it draws. */
const frameOf = (layer: object | null) => (layer as { onCameraFrame?: (eye: Point, fovY: number, height: number) => void } | null)?.onCameraFrame?.bind(layer);

export interface StreamedSession {
  store: UnboundedDataStore;
  /** What the scanner told the page, in this order, without the batches. */
  scannerReplies: string[];
  /** Whether the saved index served the file. */
  warm: boolean;
  messages(): string[];
  mixedUnits(): unknown;
  /** Where the 3D view draws these elements. */
  boxOf(...ids: number[]): Promise<WorldBox | null>;
  /** The tiles of the index, in the coordinates of the file. */
  tiles(): Array<WorldBox & Pick<UnboundedTileMeta, 'tileId' | 'productCount'>>;
  /** The elements of each tile that the view has loaded, and the box it was given. Every tile gets loaded. */
  drawnTiles(): Promise<Map<number, WorldBox & { productIds: number[] }>>;
  /** What the first picture shows, before the whole file is read. */
  preview: WorldBox | null;
}

/** Open `file` as a large one, call `body`, and close it. `opfs` keeps the saved index from one call to the next. */
export async function withStreamed<T>(file: File, opfs: MemoryOpfs, body: (session: StreamedSession) => Promise<T>): Promise<T> {
  await initWasm({ module_or_path: readFileSync(wasmPath) });
  const replaced: Array<[object, PropertyKey, PropertyDescriptor | undefined]> = [];
  const replace = (target: object, key: PropertyKey, value: unknown) => {
    replaced.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
  };
  const scannerReplies: string[] = [], errors: string[] = [], previousRenderer = getGlobalRenderer();
  replace(globalThis, 'GPUBufferUsage', { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 });
  replace(globalThis, 'GPUTextureUsage', { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
  replace(globalThis, 'GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  replace(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });
  replace(navigator, 'gpu', {});
  replace(navigator, 'storage', {
    getDirectory: async () => opfs.folder({}), estimate: async () => ({ quota: 10 * 1024 ** 3, usage: 0 }), persist: async () => true });
  replace(globalThis, 'onmessage', null);
  replace(globalThis, 'postMessage', (data: { kind?: string }) => {
    const worker = running.getStore();
    if (!worker) throw new Error('A worker posted outside its own run');
    if (data.kind?.startsWith('scan') && data.kind !== 'scanBatch' && data.kind !== 'scanAlive') scannerReplies.push(data.kind);
    queueMicrotask(() => worker.onmessage?.(new MessageEvent('message', { data })));
  });
  class ThreadWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    private readonly handler;
    private ended = false;
    constructor(name: 'scanner' | 'mesher') {
      // One after the other: the modules leave their handler in the same place.
      this.handler = starting = starting.then(() => startWorker(name));
    }
    postMessage(data: unknown) {
      void this.handler.then(handle => { if (!this.ended) running.run(this, () => handle(new MessageEvent('message', { data }))); });
    }
    terminate() { this.ended = true; }
  }
  let starting: Promise<(event: MessageEvent) => void> = Promise.resolve(() => {});
  replace(globalThis, 'Worker', function Worker(url: URL | string) {
    const path = String(url);
    return path.includes('opfs-storage') ? new MemoryStorageWorker(opfs) : new ThreadWorker(path.includes('scanner') ? 'scanner' : 'mesher');
  });

  const { renderer, layer, eye } = stubRenderer(fakeGpu());
  markGlobalRendererConfigured(renderer);
  setGlobalRendererRef({ current: renderer });
  const loaded = new Map<number, { productIds: number[]; min: Point; max: Point }>();
  const setLayer = renderer.setExternalTileLayer.bind(renderer);
  renderer.setExternalTileLayer = next => {
    if (next) {
      const tiles = next as UnboundedTileLayer, upload = tiles.uploadTile.bind(tiles);
      tiles.uploadTile = (payload, room) => {
        loaded.set(payload.tileId, { productIds: [...payload.productIds], min: [...payload.boundsMin], max: [...payload.boundsMax] });
        return upload(payload, room);
      };
    }
    setLayer(next);
  };
  const state = () => useViewerStore.getState(), model = () => state().models.get('streamed');
  const world = ({ min, max }: { min: readonly number[]; max: readonly number[] }): WorldBox => {
    const { x, y, z } = model()?.geometryResult?.coordinateInfo?.wasmRtcOffset ?? { x: 0, y: 0, z: 0 };
    return { min: [min[0]! + x, y - max[2]!, min[1]! + z], max: [max[0]! + x, y - min[2]!, max[1]! + z] };
  };
  const clear = () => {
    state().clearAllModels();
    for (const { id } of getToasts()) dismiss(id);
  };
  clear();
  let preview: StreamedSession['preview'] = null;
  try {
    await loadUnboundedIfc({
      file, modelId: 'streamed', signal: new AbortController().signal, isCurrent: () => true,
      begin: () => state().upsertModel({
        id: 'streamed', name: file.name, ifcDataStore: null, geometryResult: null, visible: true, collapsed: false,
        schemaVersion: 'IFC4', loadedAt: 0, fileSize: file.size, idOffset: 0, maxExpressId: 0xffffffff,
        loadState: 'streaming-geometry', isUnboundedStreaming: true,
      }),
      publish: () => {
        // The first picture goes to the layer before it is attached, so read what the layer holds.
        const box = layer()?.getTileBounds(0);
        preview = box ? world(box) : null;
      },
      settle: () => {}, onError: message => { errors.push(message); },
    });
    await waitFor(() => errors.length > 0 || model()?.geometryLoadState === 'interactive' && model()?.mixedProjectUnits !== undefined, 'the index is complete', 20_000);
    if (errors.length) throw new Error(errors.join('\n'));
    const store = model()!.ifcDataStore as unknown as UnboundedDataStore;
    const savedTiles = () => deserializeTilesMeta(opfs.files.get('tiles_meta.bin')!.slice().buffer)!;
    const tiles = () => savedTiles().map(tile => ({ tileId: tile.tileId, productCount: tile.productCount, ...world(tile) }));
    return await body({
      store, scannerReplies, warm: !scannerReplies.length, preview, tiles,
      messages: () => getToasts().map(({ message }) => message), mixedUnits: () => model()?.mixedProjectUnits,
      async boxOf(...ids) {
        const { box, unread } = await store.productBounds!(ids, new AbortController().signal);
        if (unread) throw new Error(`${unread} of ${ids.join()} could not be measured`);
        return box && world(box);
      },
      async drawnTiles() {
        const meta = savedTiles(), all = meta.map(({ tileId }) => tileId), xyz = ([x, y, z]: readonly number[]) => ({ x: x!, y: y!, z: z! });
        // One after the other, from close by: that is when the view asks for a tile.
        for (const { tileId, min, max } of meta) {
          renderer.getCamera().fitToBounds(xyz(min), xyz(max));
          await waitFor(() => {
            frameOf(layer())?.(eye(), Math.PI / 4, 800);
            return loaded.has(tileId);
          }, `tile ${tileId} of ${all.length} is loaded`, 8_000);
        }
        return new Map(all.map(id => [id, { productIds: loaded.get(id)!.productIds, ...world(loaded.get(id)!) }]));
      },
    });
  } finally {
    clear();
    setGlobalRendererRef({ current: previousRenderer });
    for (const [target, key, descriptor] of replaced.reverse()) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
  }
}
