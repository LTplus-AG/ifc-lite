// SPDX-License-Identifier: MPL-2.0
// #16102. Observe the real flat batch output, including early refusals.
// The old diagnostics name only some products. Do not infer an ID from
// a per-type tally or a product count.
import assert from 'node:assert/strict';
import { splitJobsByProjectUnits } from '../../packages/geometry/dist/project-unit-batches.js';
import { volume } from '../lib/wasm-skip-voids-contracts.mjs';
import { balance, runBalanceControls } from './part-balance.mjs';
import { plantedParts } from './planted-parts.mjs';

function collectNamedProducts(diagnostic, named) {
  for (const rows of [diagnostic.worstHosts, diagnostic.budgetRefusals]) {
    for (const row of rows ?? []) {
      if (row.productId != null) named.add(row.productId);
    }
  }
}

function readBatch(collection, observed) {
  const diagnostic = collection.diagnostics;
  if (diagnostic) {
    observed.cut += diagnostic.totalCsgFailures;
    observed.unsupported += diagnostic.totalUnsupportedItems;
    collectNamedProducts(diagnostic, observed.named);
  }
  for (let i = 0; i < collection.length; i++) {
    const mesh = collection.takeMesh(i);
    try {
      if (mesh.triangleCount > 0) {
        const previous = observed.triangles.get(mesh.expressId) ?? 0;
        observed.triangles.set(mesh.expressId, previous + mesh.triangleCount);
        // Only the planted volume checks need copies of the vertex buffers.
        if (observed.subjectMeshes && mesh.expressId === 100) {
          const { expressId, positions, indices } = mesh;
          observed.subjectMeshes.push({ expressId, positions, indices });
        }
      }
    } finally {
      mesh.free();
    }
  }
}

function observeParts(IfcAPI, bytes, { batchSize = 128, volumeM3 }) {
  assert.ok(Number.isSafeInteger(batchSize) && batchSize > 0);
  const api = new IfcAPI();
  const observed = { triangles: new Map(), named: new Set(), cut: 0, unsupported: 0, batches: 0 };
  if (volumeM3 !== undefined) observed.subjectMeshes = [];
  try {
    const pre = api.buildPrePassOnce(bytes);
    if (!pre.jobs?.length || (pre.unitRefused && !pre.projectUnits)) return observed;
    assert.equal(pre.jobs.length % 3, 0);
    for (let offset = 0; offset < pre.jobs.length; offset += 3 * batchSize) {
      const slice = pre.jobs.subarray(offset, offset + 3 * batchSize);
      for (const batch of splitJobsByProjectUnits(slice, pre.unitScale, pre.planeAngleToRadians, pre.projectUnits)) {
        const collection = api.processGeometryBatch(bytes, batch.jobs, batch.unitScale,
          ...pre.rtcOffset, pre.needsShift, pre.voidKeys, pre.voidCounts, pre.voidValues,
          pre.styleIds, pre.styleColors, batch.planeAngleToRadians,
          pre.materialElementIds, pre.materialColorCounts, pre.materialColors);
        try {
          readBatch(collection, observed);
          observed.batches++;
        } finally {
          collection.free();
        }
      }
    }
    return observed;
  } finally {
    api.clearPrePassCache();
    api.free();
  }
}

// Also used for the external corpus. Compare IDs independently for each
// model so swapping two equally sized groups cannot hide a regression.
// Without independent fault evidence this verifies visibility only.
export function checkInventory(IfcAPI, bytes, entry) {
  const { bodies, absent, faults, omitted } = entry;
  const actual = observeParts(IfcAPI, bytes, entry);
  const result = balance(bodies, actual.triangles.keys(), { named: actual.named, faults, omitted });
  assert.deepEqual(new Set(result.absent), new Set(absent), 'changed set of undrawn products');
  return { result, actual };
}

export function runMissingPartsContracts({ IfcAPI, test }) {
  runBalanceControls(test);
  test('#16102: hosts are still named without a budget refusal list', () => {
    const named = new Set();
    collectNamedProducts({ worstHosts: [{ productId: 100 }] }, named);
    assert.deepEqual([...named], [100]);
  });
  test('#16102: budget refusals are still named without a host list', () => {
    const named = new Set();
    collectNamedProducts({ budgetRefusals: [{ productId: null }, { productId: 101 }] }, named);
    assert.deepEqual([...named], [101]);
  });
  for (const entry of plantedParts()) {
    const { name, bytes, evidence, batchSize } = entry;
    test(`#16102: ${name}`, () => {
      const { result, actual } = checkInventory(IfcAPI, bytes, { bodies: [100, 200], ...entry });
      if (batchSize) assert.equal(actual.batches, 2, 'shared shape must span two batches');
      if (typeof evidence === 'number') {
        assert.equal(actual.triangles.get(100), evidence, 'surviving triangles on damaged part');
      } else if (evidence) {
        assert.ok(actual[evidence] > 0, `expected ${evidence} diagnostic`);
      }
      if (entry.volumeM3 !== undefined) {
        const measured = volume(actual.subjectMeshes, 100);
        assert.ok(Math.abs(measured - entry.volumeM3) < 1e-5,
          `#100 expected ${entry.volumeM3} m³, got ${measured} m³`);
      }
      assert.ok(result.whole.includes(200), 'healthy neighbour must survive');
      for (const id of result.whole) {
        assert.ok(!actual.named.has(id), `whole product #${id} must not be blamed`);
      }
      for (const id of entry.bodyless ?? [300]) {
        assert.ok(!actual.triangles.has(id), `unexpected mesh for #${id} without a shape`);
      }
      // This baseline describes the current gap. A newly named loss is progress.
      console.log(`#16102 ${name}: unnamed [${result.silent.join(', ')}], named [${[...actual.named].join(', ')}]`);
    });
  }
}
