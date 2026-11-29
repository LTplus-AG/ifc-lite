/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `loadFromServer` keeps the server's shared shapes instanced: it asks the client for `sharedShapes`, queues the
 * shapes as ONE IFNS shard for the model, states the model's shard supply complete with that count, and publishes
 * only the rows the instancing did not take as flat meshes.
 */
import '@/test/setup-dom.js';
(globalThis as unknown as { __VITE_ENV__?: Record<string, unknown> }).__VITE_ENV__ = { MODE: 'test', DEV: false, PROD: false, VITE_IFC_SERVER_URL: 'http://localhost:9999', VITE_USE_SERVER: 'true' };
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { decodeInstancedShard } from '@ifc-lite/geometry';
import { IfcServerClient, type HealthResponse, type ParquetParseResponse, type SharedShape } from '@ifc-lite/server-client';
import { useViewerStore } from '@/store';
import { discardInstancedShards, subscribeInstancedShards, subscribeInstancedShardSupply, type InstancedShardQueueEvent, type InstancedShardSupply } from '@/store/instancedShardQueue';
import { fixtureModel } from '@/test/store-fixture.js';
const { useIfcServer } = await import('./useIfcServer.js');

let api: ReturnType<typeof useIfcServer>;
let root: Root, container: HTMLDivElement;
const events: InstancedShardQueueEvent[] = [];
const supplies: InstancedShardSupply[] = [];
const stops: (() => void)[] = [];
let parseOptions: unknown;
function Probe() { api = useIfcServer(); return null; }

const OCCURRENCES = 9;
const shape: SharedShape = {
  vertex_start: 0, index_start: 0, stream_wide: true,
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  occurrences: Array.from({ length: OCCURRENCES }, (_, i) => ({ express_id: 100 + i, ifc_type: 'IfcColumn', color: [0.5, 0.5, 0.5, 1] as [number, number, number, number], origin: [i * 2, 0, 0] as [number, number, number] })),
};
const flat = { express_id: 7, ifc_type: 'IfcSlab', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] as [number, number, number, number] };

beforeEach(async () => {
  events.length = 0; supplies.length = 0; parseOptions = undefined;
  mock.method(IfcServerClient.prototype, 'health', async () => ({ status: 'ok' }) as HealthResponse);
  mock.method(IfcServerClient.prototype, 'isParquetSupported', async () => true);
  mock.method(IfcServerClient.prototype, 'fetchDataModel', async () => null);
  mock.method(IfcServerClient.prototype, 'parseParquet', async (_file: unknown, options?: unknown): Promise<ParquetParseResponse> => {
    parseOptions = options;
    return {
      cache_key: 'instancing', meshes: [flat], shared_shapes: [shape],
      metadata: { schema_version: 'IFC4', entity_count: 10, geometry_entity_count: 10, coordinate_info: { origin_shift: [0, 0, 0], is_geo_referenced: false } },
      stats: { total_meshes: 1 + OCCURRENCES, total_vertices: 3 * (1 + OCCURRENCES), total_triangles: 1 + OCCURRENCES, parse_time_ms: 1, geometry_time_ms: 1, total_time_ms: 2, from_cache: true },
    } as unknown as ParquetParseResponse;
  });
  useViewerStore.getState().clearAllModels();
  useViewerStore.getState().addModel({ ...fixtureModel('served'), ifcDataStore: null, loadState: 'pending' as const });
  stops.push(subscribeInstancedShards((event) => { if (event.modelIds.has('served')) events.push(event); }));
  stops.push(subscribeInstancedShardSupply((supply) => { if (supply.modelId === 'served') supplies.push(supply); }));
  container = document.createElement('div'); document.body.append(container);
  root = createRoot(container); await act(async () => { root.render(<Probe />); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); }); container.remove(); mock.restoreAll();
  for (const stop of stops.splice(0)) stop();
  discardInstancedShards();
  useViewerStore.getState().clearAllModels();
});

it('asks for shared shapes, queues them as one shard and states the supply complete', async () => {
  let ok = false;
  await act(async () => { ok = await api.loadFromServer(new File(['IFC'], 'served.ifc'), new ArrayBuffer(3), () => false, undefined, 'served'); });
  assert.equal(ok, true);
  assert.equal((parseOptions as { sharedShapes?: boolean } | undefined)?.sharedShapes, true, 'the client must be asked for sharedShapes');

  const enqueued = events.filter((event) => event.kind === 'enqueued');
  assert.equal(enqueued.length, 1, 'one enqueue for the model');
  assert.equal(enqueued[0].shards?.length, 1);
  const shard = decodeInstancedShard(enqueued[0].shards![0].bytes);
  assert.deepEqual(shard.instances.map((instance) => instance.entityId), shape.occurrences.map((occ) => occ.express_id));

  assert.equal(supplies.length, 1, 'the supply is stated once');
  assert.equal(supplies[0].count, 1, 'and counts the one shard');

  const geometry = useViewerStore.getState().geometryResult;
  assert.deepEqual(geometry?.meshes.map((mesh) => mesh.expressId), [7], 'only the unshared row is a flat mesh');
  assert.equal(geometry?.totalTriangles, 1, 'totals count flat meshes, as a local parse does');
  assert.equal(geometry?.instancedGeometryAabbs?.size, OCCURRENCES);
});
