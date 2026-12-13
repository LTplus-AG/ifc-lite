/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContractRunner } from './harness.mjs';
import { runScanErrorAndResetContracts } from './core-mesh-contracts.mjs';
import { runSourceBatchContracts } from './source-batch-contracts.mjs';
import { runGeometryDiffContracts } from './geometry-diff-contracts.mjs';

function makePrepass() {
  return {
    totalJobs: 1, jobs: new Uint32Array([1]), unitScale: 1, planeAngleToRadians: Math.PI / 180,
    rtcOffset: [0, 0, 0], needsShift: false,
    voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
    styleIds: new Uint32Array(), styleColors: new Float32Array(),
    materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Float32Array(),
  };
}

function makeExtendedShard(version, stride) {
  const header = 32;
  const buf = new Uint8Array(header + 2 * 48 + 2 * stride);
  const dv = new DataView(buf.buffer);
  dv.setUint32(4, version, true);
  dv.setUint32(8, 2, true);
  dv.setUint32(12, 2, true);
  dv.setUint32(28, stride, true);
  for (let i = 0; i < 2; i++) {
    const base = header + 2 * 48 + i * stride;
    dv.setUint32(base, i, true);
    dv.setUint32(base + 4, 100 + i, true);
    dv.setUint32(base + 88, 500 + i, true);
  }
  return buf;
}

describe('wasm-contract core/source/diff suites', () => {
  it('malformed-input assertion sits outside try/catch so non-empty invalid output fails', () => {
    let invalidFailed = false;
    const fakeApi = {
      scanEntitiesFast: () => [],
      buildPrePassOnce: () => makePrepass(),
      processGeometryBatch: () => ({
        length: 2,
        get: () => ({ expressId: 1, ifcType: 'IfcWall', vertexCount: 3, triangleCount: 1, free() {} }),
        free() {},
      }),
      clearPrePassCache() {},
    };
    const runner = createContractRunner({ log: () => {}, errorLog: () => {} });
    runScanErrorAndResetContracts({
      IfcAPI: class { buildPrePassOnce() { throw new Error('stop'); } clearPrePassCache() {} free() {} },
      api: fakeApi,
      columnContent: 'DATA;',
      test(name, fn) {
        const before = runner.getStats().failed;
        runner.test(name, fn);
        if (name.includes('completely invalid') && runner.getStats().failed > before) invalidFailed = true;
      },
    });
    assert.equal(invalidFailed, true, 'non-empty collection for invalid IFC must fail, not be swallowed');
  });

  it('source-batch #2985 contract accepts extended record version >= 2 and 4-byte-aligned stride >= 92', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wasm-source-batch-'));
    const fixture = join(dir, 'duplex.ifc');
    writeFileSync(fixture, 'ISO-10303-21;\n');
    try {
      const shard = makeExtendedShard(3, 96);
      const partitioned = () => ({ instancedOccurrences: 2, takeShard: () => shard, takeMeshes: () => null, free() {} });
      const fakeApi = {
        buildPrePassOnce: () => makePrepass(),
        setSourceBytes() {},
        processGeometryBatch: () => ({ length: 0, free() {} }),
        processGeometryBatchFromSource: () => ({ length: 0, free() {} }),
        processGeometryBatchPartitioned: partitioned,
        processGeometryBatchPartitionedFromSource: partitioned,
        clearPrePassCache() {},
      };
      let shardPassed = false;
      const runner = createContractRunner({ log: () => {}, errorLog: () => {} });
      runSourceBatchContracts({
        api: fakeApi, columnContent: 'DATA;', layeredAvailable: true, layeredIfc: fixture,
        fixturesHint: 'run `pnpm fixtures`',
        test(name, fn) {
          const before = runner.getStats().passed;
          runner.test(name, fn);
          if (name.includes('representation item') && runner.getStats().passed > before) shardPassed = true;
        },
        skip: runner.skip,
      });
      assert.equal(shardPassed, true, 'extended shard (version 3, stride 96) must satisfy #2985');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('geometry-diff withHashedBatch always frees collection and api in finally', () => {
    let freedApis = 0, cleared = 0, freedCols = 0;
    class FakeIfcAPI {
      setComputeGeometryHashes() {}
      buildPrePassOnce() { return makePrepass(); }
      processGeometryBatch() {
        return {
          length: 0, geometryHashCount: 0, geometryHashIds: new Uint32Array(),
          geometryAabbValues: new Float64Array(), geometryVolumeValues: new Float64Array(),
          geometryClosureFlags: new Uint8Array(), free() { freedCols++; },
        };
      }
      clearPrePassCache() { cleared++; }
      free() { freedApis++; }
    }
    const runner = createContractRunner({ log: () => {}, errorLog: () => {} });
    runGeometryDiffContracts({ IfcAPI: FakeIfcAPI, columnContent: 'DATA;', test: runner.test });
    assert.deepEqual([freedCols, cleared, freedApis], [7, 7, 7]);
  });
});
