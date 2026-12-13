/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createContractRunner } from './harness.mjs';
import { runPrepassAndRtcContracts } from './prepass-rtc-contracts.mjs';
import { runMetadataAndSourceContracts } from './metadata-source-contracts.mjs';

const SYNTHETIC_COLUMN = [
  'ISO-10303-21;',
  'DATA;',
  "#1= IFCPROJECT('g',$,'p',$,$,$,$,$,#2);",
  '#2= IFCUNITASSIGNMENT((#3));',
  '#68= IFCCARTESIANPOINT((0.,0.,0.));',
  "#100= IFCCOLUMN('c',$,'col',$,$,$,$,$);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

function makePrepassStub(unitScale = 0.0254) {
  return {
    totalJobs: 1, jobs: new Uint32Array([1]), unitScale, planeAngleToRadians: Math.PI / 180,
    rtcOffset: [0, 0, 0], needsShift: false, buildingRotation: 0,
    voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
    styleIds: new Uint32Array(), styleColors: new Float32Array(),
  };
}

function makeCollection(ifcType, onMeshFree = () => {}, onColFree = () => {}) {
  return {
    length: 1,
    hasRtcOffset: () => false,
    rtcOffsetX: 0, rtcOffsetY: 0, rtcOffsetZ: 0,
    get: () => ({
      expressId: 100, ifcType,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      color: new Float32Array([1, 1, 1, 1]),
      origin: new Float64Array([0, 0, 0]),
      free: onMeshFree,
    }),
    free: onColFree,
  };
}

describe('wasm-contract prepass/rtc & metadata/source suites', () => {
  it('clears prepass cache in finally when streaming throws and skips absent georef fixture', () => {
    let clears = 0;
    const fakeApi = {
      buildPrePassOnce: () => makePrepassStub(0.0254),
      buildPrePassStreaming() { throw new Error('simulated streaming failure'); },
      processGeometryBatch: () => makeCollection('IfcColumn'),
      clearPrePassCache() { clears++; },
    };

    const skipped = [];
    let streamingClears = 0;
    const runner = createContractRunner({ log: () => {}, errorLog: () => {} });
    runPrepassAndRtcContracts({
      api: fakeApi,
      columnContent: SYNTHETIC_COLUMN,
      georefAvailable: false,
      georefIfc: 'missing.ifc',
      fixturesHint: 'run `pnpm fixtures`',
      test(name, fn) {
        const before = clears;
        const res = runner.test(name, fn);
        if (name.includes('streaming meta')) streamingClears = clears - before;
        return res;
      },
      skip(name, reason) {
        skipped.push({ name, reason });
        runner.skip(name, reason);
      },
    });

    assert.equal(skipped.length, 1);
    assert.match(skipped[0].name, /georef/);
    assert.equal(streamingClears, 1, 'streaming meta must clear prepass cache in finally when streaming throws');
  });

  it('validates schema-local keyword labelling and skips layered tests when fixture is absent', () => {
    let freedMeshes = 0;
    let freedCols = 0;
    const fakeApi = {
      buildPrePassOnce: () => makePrepassStub(1),
      processGeometryBatch(bytes) {
        const text = new TextDecoder().decode(bytes);
        const type = text.includes('IFCBEAMSTANDARDCASE(') ? 'IfcBeamStandardCase' : 'IfcColumn';
        return makeCollection(type, () => { freedMeshes++; }, () => { freedCols++; });
      },
      clearPrePassCache() {},
    };

    const runner = createContractRunner({ log: () => {}, errorLog: () => {} });
    runMetadataAndSourceContracts({
      api: fakeApi,
      columnContent: SYNTHETIC_COLUMN,
      layeredAvailable: false,
      layeredIfc: 'duplex.ifc',
      fixturesHint: 'run `pnpm fixtures`',
      test: runner.test,
      skip: runner.skip,
    });

    const stats = runner.getStats();
    assert.equal(stats.passed, 1);
    assert.equal(stats.failed, 0);
    assert.equal(stats.skipped, 2);
    assert.equal(freedMeshes, 2);
    assert.equal(freedCols, 2);
  });
});
