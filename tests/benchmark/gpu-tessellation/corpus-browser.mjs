// SPDX-License-Identifier: MPL-2.0

import init, { IfcAPI } from '../../../packages/wasm/pkg/ifc-lite.js';
import { EntityExtractor } from '../../../packages/parser/dist/entity-extractor.js';
import * as renderer from '../../../packages/renderer/src/gpu-tessellation/index.ts';
import {
  dispatchColorBucket, resolveDispatchLimits,
} from '../../../apps/viewer/src/components/viewer/gpu-parametric-dispatch.ts';
import { classByKind, decodeBatch, openModel, selectJobs } from './source.mjs';
import { compare, growBounds, measureCpu, measureGpu, readCpuMesh } from './mesh.mjs';

const JOBS_PER_BATCH = 512;
const MEASUREMENT_ROUNDS = 5;

function append(map, key, item) {
  const list = map.get(key) ?? [];
  list.push(item);
  map.set(key, list);
}

async function dispatch(tessellator, limits, buckets, visit, rejected) {
  for (const bucket of buckets) {
    const { handles, fallbackEntityIds } = dispatchColorBucket(bucket, renderer, tessellator, limits);
    for (const id of fallbackEntityIds) rejected.set(id, 'renderer-pack-or-dispatch');
    try {
      for (const handle of handles) {
        const error = await handle.ready;
        if (error) throw new Error(`WebGPU dispatch: ${error.message}`);
        const rb = await tessellator.readback(handle.result, handle.fallbackBuffer);
        const vertices = new Float32Array(rb.vertexBytes);
        const lanes = new Uint32Array(rb.vertexBytes);
        for (const [i, span] of handle.result.spans.entries()) {
          const flag = rb.fallbackFlags[i];
          if (flag) rejected.set(span.entityId, `shader-flag-${flag}`);
          visit(span.entityId, { ...span, vertices, lanes, indices: rb.indices });
        }
      }
    } finally {
      await Promise.all(handles.map(handle => handle.ready));
      for (const handle of handles) handle.result.destroy();
    }
  }
}

async function measurePairs(model, jobs, ids, runGpu, timing) {
  const groups = new Map();
  for (const [id, kinds] of ids) {
    const names = [...new Set(kinds.map(kind => classByKind[kind]))].sort();
    append(groups, names.join(' + '), id);
  }
  for (const [name, members] of groups) {
    const selected = selectJobs(jobs, new Set(members));
    const cpu = () => {
      const start = performance.now();
      model.batch(selected, false, readCpuMesh);
      return performance.now() - start;
    };
    const gpu = async () => {
      const start = performance.now();
      const { buckets, products } = decodeBatch(renderer, model.batch(selected, true, readCpuMesh));
      const rejected = new Map();
      await runGpu(buckets, () => {}, rejected);
      const elapsed = performance.now() - start;
      if (rejected.size || products.size !== members.length || members.some(id => !products.has(id))) {
        throw new Error(`GPU route changed during measurement of ${name}`);
      }
      return elapsed;
    };
    const entry = timing[name] ??= { elements: 0, cpuMs: Array(MEASUREMENT_ROUNDS).fill(0), gpuMs: Array(MEASUREMENT_ROUNDS).fill(0) };
    entry.elements += members.length;
    for (let i = 0; i < MEASUREMENT_ROUNDS; i++) {
      if ((i + 1) % 4 < 2) {
        entry.cpuMs[i] += cpu();
        entry.gpuMs[i] += await gpu();
      } else {
        entry.gpuMs[i] += await gpu();
        entry.cpuMs[i] += cpu();
      }
    }
  }
}

async function examineModel(model, runGpu, measure) {
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const appendBounds = mesh => growBounds(bounds, mesh.positions, mesh.origin);
  const products = new Map();
  const timing = {};
  for (let offset = 0; offset < model.jobs.length; offset += JOBS_PER_BATCH * 3) {
    const jobs = model.jobs.subarray(offset, offset + JOBS_PER_BATCH * 3);
    const cpuIds = new Set();
    const { buckets, products: emitted } = decodeBatch(renderer, model.batch(jobs, true, mesh => {
      appendBounds(mesh);
      cpuIds.add(mesh.expressId);
    }));
    const spans = new Map();
    const rejected = new Map();
    await runGpu(buckets, (id, span) => append(spans, id, span), rejected);

    const cpuMeshes = new Map();
    if (emitted.size) {
      const referenceJobs = selectJobs(jobs, emitted);
      model.batch(referenceJobs, false, mesh => {
        const extracted = readCpuMesh(mesh);
        growBounds(bounds, extracted.positions, extracted.origin);
        append(cpuMeshes, mesh.expressId, extracted);
      });
    }

    const accepted = new Map();
    for (const [id, kinds] of emitted) {
      if (cpuIds.has(id)) throw new Error(`Product #${id} emitted both CPU and GPU geometry`);
      const classification = model.candidates.get(id) ?? new Set();
      for (const kind of kinds) classification.add(classByKind[kind]);
      model.candidates.set(id, classification);
      const fallback = rejected.get(id);
      if (fallback) {
        products.set(id, { kinds, fallback: cpuMeshes.has(id) ? fallback : `${fallback}-no-cpu-mesh` });
        continue;
      }
      const got = spans.get(id) ?? [];
      if (got.length !== kinds.length) {
        throw new Error(`Product #${id} produced ${got.length} spans for ${kinds.length} IFGP descriptors`);
      }
      products.set(id, { kinds, gpu: measureGpu(renderer, got),
        cpu: cpuMeshes.has(id) ? measureCpu(renderer, cpuMeshes.get(id)) : null });
      accepted.set(id, kinds);
    }
    for (let i = 0; i < jobs.length; i += 3) {
      const id = jobs[i];
      if (model.candidates.has(id) && !emitted.has(id)) {
        products.set(id, { fallback: cpuIds.has(id) ? 'wasm-no-descriptor' : 'wasm-no-descriptor-no-cpu-mesh' });
      }
    }
    if (measure) await measurePairs(model, jobs, accepted, runGpu, timing);
  }

  const modelSize = Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]);
  const rows = [];
  for (const [id, row] of products) {
    const classes = row.kinds && !row.fallback
      ? [...new Set(row.kinds.map(kind => classByKind[kind]))] : [...model.candidates.get(id)];
    if (row.gpu && (!Number.isFinite(modelSize) || !(modelSize > 0))) {
      throw new Error(`Cannot derive CPU model bounds for product #${id}`);
    }
    for (const className of model.candidates.get(id)) {
      rows.push({
        expressId: id, className, descriptorKinds: row.kinds,
        fallback: row.fallback ?? (classes.includes(className) ? null : 'wasm-no-class-descriptor'),
        failures: row.gpu && classes.includes(className) ? compare(renderer, row.gpu, row.cpu, modelSize) : [],
      });
    }
  }
  return { rows, timing, jobs: model.jobs.length / 3 };
}

export async function createOracle({ software, measure }) {
  await init();
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter');
  const { vendor, architecture, description, device: adapterDevice } = adapter.info;
  const fallback = adapter.info.isFallbackAdapter ?? adapter.isFallbackAdapter;
  if ((!software || measure) && (fallback || !architecture || /swiftshader|software|llvmpipe/i.test(architecture))) {
    throw new Error(`Physical WebGPU adapter required (got ${vendor}/${architecture})`);
  }
  const device = await adapter.requestDevice();
  const tessellator = new renderer.GpuTessellator(device);
  const limits = resolveDispatchLimits(device);
  const runGpu = (buckets, visit, rejected) => dispatch(tessellator, limits, buckets, visit, rejected);
  return {
    adapter: { vendor, architecture, description, device: adapterDevice, fallback },
    async run(path) {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`IFC fixture fetch failed with HTTP ${response.status}`);
      const model = openModel(IfcAPI, new Uint8Array(await response.arrayBuffer()), EntityExtractor);
      try { return await examineModel(model, runGpu, measure); }
      finally { model.close(); }
    },
    close() { device.destroy(); },
  };
}
