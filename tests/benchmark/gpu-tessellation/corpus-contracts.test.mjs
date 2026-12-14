// SPDX-License-Identifier: MPL-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { IfcAPI, initSync } from '../../../packages/wasm/pkg/ifc-lite.js';
import { EntityExtractor } from '../../../packages/parser/dist/entity-extractor.js';
import * as renderer from '../../../packages/renderer/dist/gpu-tessellation/index.js';
import { decodeBatch, openModel, selectJobs } from './source.mjs';
import { compare, measureCpu, measureGpu, readCpuMesh } from './mesh.mjs';
import { addModel, createReport, evaluateGate } from './report.mjs';

const wasm = new URL('../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
initSync({ module: readFileSync(wasm) });

function withProduct(fixture, id, run) {
  const bytes = readFileSync(new URL(`../../fixtures/synthetic-retained/${fixture}.ifc`, import.meta.url));
  const model = openModel(IfcAPI, bytes, EntityExtractor);
  try { run(model, selectJobs(model.jobs, new Set([id]))); }
  finally { model.close(); }
}

// #13588
test('GPU corpus gate routes the rotated IFC box through IFGP and measures the CPU reference', () => {
  withProduct('f-c-extrusion', 27, (model, jobs) => {
    assert.deepEqual([...model.candidates.get(27)], ['IfcExtrudedAreaSolid']);
    const emitted = decodeBatch(renderer, model.batch(jobs, true, () => assert.fail('GPU product also meshed on CPU')));
    assert.deepEqual(emitted.products.get(27), ['parametric']);
    const packed = renderer.packParametricExtrusions(emitted.buckets[0].parametric);
    assert.equal(packed.count, 1);
    assert.deepEqual(packed.fallbackIndices, []);
    assert.equal(packed.spans[0].entityId, 27);

    const meshes = [];
    assert.equal(model.batch(jobs, false, mesh => meshes.push(readCpuMesh(mesh))).length, 0);
    const cpu = measureCpu(renderer, meshes);
    assert.ok(Math.abs(cpu.signedVolume - 6) < 1e-5);
    assert.equal(cpu.openEdges, 0);
    const good = { ...cpu, invalidEntityLanes: 0 };
    assert.deepEqual(compare(renderer, good, cpu, 4), []);
    // Touching closed spans can produce the same non-manifold edges after
    // welding the product on both routes. Extra GPU edges still fail.
    const touching = { ...cpu, nonManifoldEdges: 3 };
    assert.deepEqual(compare(renderer, { ...good, nonManifoldEdges: 3 }, touching, 4), []);
    assert.deepEqual(compare(renderer, { ...good, nonManifoldEdges: 4 }, touching, 4).map(f => f.criterion),
      ['watertightness']);
    assert.deepEqual(compare(renderer, {
      ...good, bboxMax: good.bboxMax.map(v => v + 5e-7),
      signedVolume: -cpu.signedVolume * 1.002, openEdges: 3,
    }, cpu, 0.25).map(f => f.criterion), ['bbox', 'volume', 'watertightness', 'outward-normals']);

    const words = renderer.GPU_VERTEX_WORDS;
    const { positions, normals, indices } = meshes[0];
    const vertices = new Float32Array(positions.length / 3 * words);
    const lanes = new Uint32Array(vertices.buffer);
    for (let i = 0; i < positions.length / 3; i++) {
      vertices.set(positions.subarray(i * 3, i * 3 + 3), i * words);
      vertices.set(normals.subarray(i * 3, i * 3 + 3), i * words + 3);
      lanes[i * words + 6] = 27;
    }
    const span = { entityId: 27, vertexOffset: 0, vertexCount: vertices.length / words,
      indexOffset: 0, indexCount: indices.length, vertices, lanes, indices };
    const degenerate = { ...span, indices: new Uint32Array(indices.length), shaderFlag: 2 };
    assert.deepEqual(measureGpu(renderer, [span, degenerate]).spanFailures, [
      { criterion: 'shader-flag', magnitude: { span: 1, flag: 2 } },
      { criterion: 'span-geometry', magnitude: { span: 1, triangles: 0, invalidIndices: 0, invalidVertices: 0 } },
    ]);
  });
});

test('GPU corpus gate counts the cut wall CPU route and cannot pass on fallback alone', () => {
  const className = 'IfcExtrudedAreaSolid';
  const report = createReport();
  withProduct('f-d-openings', 29, (model, jobs) => {
    assert.deepEqual([...model.candidates.get(29)], [className]);
    const meshes = [];
    const blob = model.batch(jobs, true, mesh => meshes.push(readCpuMesh(mesh)));
    assert.equal(blob.length, 0);
    assert.ok(meshes.some(mesh => mesh.indices.length > 0));
    addModel(report, 'f-d-openings', { jobs: 1, timing: {}, rows: [{
      expressId: 29, className, fallback: 'wasm-no-descriptor', failures: [],
    }] });
  });
  assert.equal(report.classes[className].cpuFallback['wasm-no-descriptor'], 1);
  assert.equal(evaluateGate(report, { [className]: { minAccepted: 1, minCoveragePercent: 1 } }, 1).length, 2);
  addModel(report, 'f-c-extrusion', { jobs: 1, timing: {}, rows: [{
    expressId: 27, className, descriptorKinds: ['parametric'], failures: [],
  }] });
  assert.equal(evaluateGate(report, { [className]: { minAccepted: 1, minCoveragePercent: 100 } }, 2).length, 1);
  assert.deepEqual(evaluateGate(report, { [className]: { minAccepted: 1, minCoveragePercent: 50 } }, 2), []);
  assert.equal(report.classes[className].coveragePercent, 50);
  assert.equal(report.classes[className].equivalencePercent, 100);
});

test('GPU corpus gate decodes and packs the bent IfcSweptDiskSolid wire record', () => {
  withProduct('f-i-presentation', 507, (model, jobs) => {
    assert.deepEqual([...model.candidates.get(507)], ['IfcSweptDiskSolid']);
    const emitted = decodeBatch(renderer, model.batch(jobs, true, () => assert.fail('GPU product also meshed on CPU')));
    assert.deepEqual(emitted.products.get(507), ['sweptDisk']);
    const [item] = emitted.buckets[0].sweptDisk;
    assert.equal(item.points.length, 9);
    assert.ok(Math.abs(item.radius - 0.05) < 1e-7);
    assert.equal(renderer.packSweptDisks([item]).count, 1);
  });
});
