/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14132: a WASM call that traps keeps its borrow, so the `free()` in the
 * caller's `finally` throws too. The caller must still report the first error.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { before, describe, it, type TestContext } from 'node:test';
import * as wasm from '@ifc-lite/wasm';
import {
  parseLandXmlSourceBlobWithApi, streamLandXmlSourceBlobWithApi, type LandXmlCursorApi,
} from '../../hooks/ingest/landXmlBlobCursor.js';
import { parseLandXmlSourceInCurrentRealm, parseLandXmlTinInCurrentRealm } from '../../hooks/ingest/landXmlWasm.js';
import { withLandXmlWasmApi } from '../../hooks/ingest/landXmlWasmInit.js';
import { runAppearanceCatalog } from '../../workers/appearance.worker.js';
import { calibrateAppearancePlane } from '../appearance/plane-calibration.js';
import { runScanDetectJob } from '../scan-to-bim/detect-job.js';
import { EntityBlockIndex } from '../unbounded/entity-block-index.js';
import { scanFile } from '../unbounded/unbounded-file-scan.js';
import { meshSparseTile } from '../unbounded/unbounded-sparse-tile.js';

const trap = new WebAssembly.RuntimeError('unreachable');
const throwTrap = (): never => { throw trap; };
const throwBorrowed = (): never => {
  throw new Error('attempted to take ownership of Rust value while it was borrowed');
};
const isTrap = (error: unknown): boolean => error === trap;

describe('LandXML cursor session released after a trap (#14132)', () => {
  const api: LandXmlCursorApi = {
    createLandXmlTinStreamSession: () => ({
      advanceChunk: throwTrap,
      drain: () => [],
      finishCursor: () => undefined,
      outputPending: () => false,
      abort: () => { throw new Error('recursive use of an object detected which would lead to unsafe aliasing in rust'); },
      free: throwBorrowed,
    }),
  };
  const blob = new Blob(['<LandXML/>']);

  it('parse reports the trap', () => assert.rejects(parseLandXmlSourceBlobWithApi(api, blob), isTrap));
  it('stream reports the trap', () => assert.rejects(streamLandXmlSourceBlobWithApi(api, blob), isTrap));
});

const wasmPath = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const skip = !existsSync(wasmPath) && 'Run pnpm build:wasm to construct real engine handles';

describe('engine handle released after a trap (#14132)', { skip }, () => {
  before(() => { wasm.initSync({ module: readFileSync(wasmPath) }); });

  /** Real handles; only the operation and the `free()` that follows it fail. */
  function failing(
    t: TestContext,
    operation: 'sparseBegin' | 'catalogAppearance' | 'calibrateAppearancePlane' | 'segmentScanPoints' | 'parseLandXmlSourceBytes',
  ): void {
    t.mock.method(wasm.IfcAPI.prototype, operation, throwTrap);
    t.mock.method(wasm.IfcAPI.prototype, 'free', throwBorrowed);
  }

  it('unbounded tile mesher', async (t) => {
    failing(t, 'sparseBegin');
    await assert.rejects(meshSparseTile(
      { file: new Blob([]), index: new EntityBlockIndex(), lookup: () => { throw new Error('not reached'); } },
      { preamble: new Uint8Array(), planeAngleToRadians: 1, repMapIds: new Uint32Array(),
        rtcZup: [0, 0, 0], needsShift: false, lengthScale: 1 },
      { tileId: 1, productIds: Uint32Array.of(1), originYup: [0, 0, 0] },
    ), isTrap);
  });

  it('unbounded file scanner', async (t) => {
    t.mock.method(wasm.UnboundedStreamScanner.prototype, 'pushChunk', throwTrap);
    t.mock.method(wasm.UnboundedStreamScanner.prototype, 'free', throwBorrowed);
    const scan = scanFile(new Blob(['ISO-10303-21;']), { rtcZup: [0, 0, 0], needsShift: false, lengthScale: 1 });
    await assert.rejects(scan.next(), isTrap);
  });

  it('appearance worker job', async (t) => {
    failing(t, 'catalogAppearance');
    await assert.rejects(
      runAppearanceCatalog(new Uint8Array(), {} as Parameters<typeof runAppearanceCatalog>[1]), isTrap);
  });

  it('plane calibration', async (t) => {
    failing(t, 'calibrateAppearancePlane');
    await assert.rejects(calibrateAppearancePlane({
      rasterToSource: [1, 0, 0, 1, 0, 0], rasterSize: [1, 1], sourcePoints: [[0, 0], [1, 0]],
      distanceMetres: 1, worldAnchor: [0, 0, 0], worldDirection: [1, 0, 0], planeNormal: [0, 0, 1],
    }), isTrap);
  });

  it('scan-to-BIM detection', (t) => {
    failing(t, 'segmentScanPoints');
    assert.throws(() => runScanDetectJob({
      positions: new Float32Array(9), count: 3, region: null,
      scanToModel: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], schema: 'IFC4',
    }), isTrap);
  });

  it('LandXML in the current realm', async (t) => {
    failing(t, 'parseLandXmlSourceBytes');
    t.mock.method(wasm.IfcAPI.prototype, 'parseLandXmlTinBytes', throwTrap);
    await assert.rejects(parseLandXmlSourceInCurrentRealm(new ArrayBuffer(1)), isTrap);
    await assert.rejects(parseLandXmlTinInCurrentRealm(new ArrayBuffer(1)), isTrap);
    await assert.rejects(withLandXmlWasmApi(throwTrap), isTrap);
  });
});
