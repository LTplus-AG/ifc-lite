/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A stored (OPFS) model for the real instant reopen: its files on a stand-in disk, and a stand-in scene that says whether it is drawn. */

import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { IfcParser } from '@ifc-lite/parser';
import { encodeSceneSnapshot, type Renderer } from '@ifc-lite/renderer';
import { TypeHiddenIndex } from '../components/viewer/type-hidden-index.js';
import { buildGeometryCacheKey, buildOpfsOptionsKey } from '../hooks/geometryCacheKey.js';
import { computeHeadHash, OPFS_SNAPSHOT_FORMAT_VERSION, type OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import { encodeOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import type { OpfsWorkerRequest, OpfsWorkerResponse } from '../services/opfs-cache/opfs-io.worker.js';
import { encodeOpfsMeta } from '../services/opfs-cache/opfs-meta-codec.js';
import { encodeOpfsSource } from '../services/opfs-cache/opfs-source-codec.js';
import { resolveLoadTessellationTier } from '../store/constants.js';
import { useViewerStore } from '../store/index.js';

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const policy = '6|28|f|lod500|32~all-meshes';

/** The manifest and files the fake I/O worker serves; `meta.bin` and `source.bin` wait for `metadata`. */
export const disk = {
  entries: {} as Record<string, OpfsManifestEntry>,
  files: new Map<string, ArrayBuffer>(),
  metadata: Promise.resolve(),
  purged: [] as string[],
};

export class SnapshotWorker {
  onmessage?: (event: { data: OpfsWorkerResponse }) => void;
  postMessage(request: OpfsWorkerRequest) {
    const { id } = request;
    const send = (data: OpfsWorkerResponse) => this.onmessage?.({ data });
    if (request.kind === 'readFiles') {
      const serve = (name: (typeof request.files)[number]) => send({ kind: 'fileReady', id, name, buffer: disk.files.get(name)?.slice(0) ?? null });
      for (const name of request.files) if (name === 'gpu.bin') serve(name);
      void disk.metadata.then(() => {
        for (const name of request.files) if (name !== 'gpu.bin') serve(name);
        send({ kind: 'done', id, ok: true });
      });
      return;
    }
    if (request.kind === 'reclaimGeneration') { send({ kind: 'done', id, ok: true }); return; }
    if (request.kind === 'deleteEntry') { disk.purged.push(request.key); delete disk.entries[request.key]; }
    send({ kind: 'manifest', id, ok: true, manifest: { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: disk.entries } });
  }
}

/** Puts `file` on the disk as a stored model. `worldView: false` is the writer's record that lets it draw before its metadata. */
export async function storeOnDisk(file: File, { worldView, shards = [], maxExpressId = 7 }: { worldView?: false; shards?: ArrayBuffer[]; maxExpressId?: number } = {}): Promise<string> {
  const buffer = await file.arrayBuffer();
  const dataStore = await new IfcParser().parseColumnar(buffer, { disableWorkerScan: true });
  const { geometryMode, mergeLayers } = useViewerStore.getState();
  const tessellationTier = resolveLoadTessellationTier(file.size / 1024 ** 2, geometryMode);
  const skipSmallCuts = geometryMode === 'fast';
  const { hex } = await computeSourceFingerprintFromBlob(file);
  const key = buildGeometryCacheKey(file.size, hex, mergeLayers, undefined, skipSmallCuts, tessellationTier);
  const snapshot = await encodeSceneSnapshot({
    policy: policy.split('~')[0], pieceCount: 0, paged: new Uint32Array(), nextSplitId: 0,
    sharedFrameOrigins: [], activeBuckets: [], batches: [],
    hostData: { fitBounds: bounds, sceneBounds: bounds, orbitAnchorBounds: null, typeIndex: TypeHiddenIndex.metadataOf([]) },
  }).arrayBuffer();
  const coordinateInfo = { originShift: bounds.min, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  disk.files = new Map([
    ['gpu.bin', encodeOpfsGpuSnapshot(policy, new Uint8Array(snapshot), shards)],
    ['meta.bin', encodeOpfsMeta(dataStore, { totalVertices: 0, totalTriangles: 0, meshCount: 0, maxExpressId, coordinateInfo }, { analysis: { meshes: [], instanced: {} } })],
    ['source.bin', encodeOpfsSource(dataStore.source.toTransferable())],
  ]);
  disk.purged = [];
  for (const old of Object.keys(disk.entries)) delete disk.entries[old];
  disk.entries[key] = {
    key, optionsKey: buildOpfsOptionsKey({ mergeLayers, skipSmallCuts, tessellationTier, compact: false }), dirName: `e_${key}`,
    fileName: file.name, fileSize: file.size, lastModified: file.lastModified, headHash: computeHeadHash(buffer.slice(0, 4096)),
    sampledFingerprint: hex, sceneSnapshotKey: policy, totalBytes: snapshot.byteLength, createdAt: 1, lastAccessedAt: 1,
    ...(worldView === false ? { worldView } : {}),
  };
  return key;
}

/** A renderer that takes a stored scene, for `setGlobalRendererRef`. `events` records what happens to it; `direct` says whether it is drawn. */
export function storedSceneRenderer(events: string[] = []) {
  const state = { direct: false };
  const device = {}, pipeline = {};
  const scene = {
    sceneSnapshotPolicy: () => policy.split('~')[0],
    adoptSceneSnapshot: () => ({}), abandonSceneSnapshot() {},
    addInstancedShard: () => { events.push('part'); }, removeInstancedTemplatesForModel() {}, isInstancedEntity: () => true,
    commitDirectSnapshot: () => { events.push('drawn'); return state.direct = true; },
    hasDirectSnapshot: () => state.direct, clearDirectSnapshot: () => { state.direct = false; events.push('cleared'); },
    setDirectSnapshotHidden: () => false,
    setColdGeometryProvider() {}, drainColdTier: async () => {},
  };
  const renderer = {
    isReady: () => false, isGpuTessellationEnabled: () => false,
    getGPUDevice: () => device, getPipeline: () => pipeline, getScene: () => scene, getCanvas: () => null,
    getCamera: () => new Proxy({}, { get: () => () => {} }), clearCaches() {}, requestRender() {},
    prepareDirectSnapshotPicking: async () => true,
  } as unknown as Renderer;
  return { state, scene, renderer };
}
