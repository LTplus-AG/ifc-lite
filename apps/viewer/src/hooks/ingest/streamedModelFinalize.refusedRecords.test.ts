/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A load that refused a record as too wide to build is not cached (#14546): a
 * cached copy has no row for it, and reopening it would not say so. Both caches
 * are asked, with the store and the diagnostics of the real parser. The same holds
 * for a load the geometry stream left incomplete (#4884, #8341).
 */

import '@/test/setup-dom.js';
import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import type { MeshData } from '@ifc-lite/geometry';
import { finalizeStreamedModel, type StreamedFinalizeContext } from './streamedModelFinalize.js';
import type { GeometryStreamOutcome } from './geometryStreamLoop.js';
import type { StreamFacts } from './geometryStreamState.js';
import { createStepScanOutcome } from './stepScanOutcome.js';

const step = (extra: number) => `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
#10=IFCWALL('0aBcDeFgHiJkLmNoPqRsT1',$,'W',$,$,$,$,$,$${',$'.repeat(extra)});
ENDSEC;\nEND-ISO-10303-21;\n`;

/** A coordinate operation, which nothing reads before the parse has ended (#14738). */
const georeferenced = (extra: number) => step(0).replace('ENDSEC;\nEND-', `#3=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);
#4=IFCRIGIDOPERATION($,#3,IFCLENGTHMEASURE(1.),IFCLENGTHMEASURE(2.),$${',$'.repeat(extra)});\nENDSEC;\nEND-`);

/** A model carrying an embedded IfcBlobTexture record whose pixels were omitted (e.g. offline extras fallback). */
const withBlobTexture = () => step(0).replace('ENDSEC;\nEND-', `#20=IFCBLOBTEXTURE(.T.,.F.,$,$,$,'PNG',"089504E47");\nENDSEC;\nEND-`);

const CACHES = {
  'the browser database': { opfs: false, kind: 'primary' },
  'the file cache': { opfs: true, kind: 'primary' },
  'the browser database, as a federated model': { opfs: false, kind: 'federated' },
} as const;

/** Finalize a load of `text` with every other condition for a cache write met, and return the caches written. */
async function cachesWritten(text: string, { opfs, kind }: (typeof CACHES)[keyof typeof CACHES], facts: Partial<StreamFacts> = {}): Promise<string[]> {
  const scanOutcome = createStepScanOutcome('m.ifc');
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer,
    { disableWorkerScan: true, onDiagnostic: scanOutcome.onDiagnostic });
  const written: string[] = [];
  let compacted = () => {};
  const done = new Promise<void>((resolve) => { compacted = resolve; });
  const mesh: MeshData = { expressId: 10, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3), color: [1, 1, 1, 1] };
  const point = { x: 0, y: 0, z: 0 }, box = { min: point, max: point };
  const ctx = {
    file: new File([text], 'm.ifc'), modelId: 'm', target: { kind, modelId: 'm' },
    trace: { span: (_name: string, run: () => unknown) => run(), setAttrs() {} },
    isStale: () => false, isCurrent: () => true, describeSession: () => '', session: () => 1,
    dataStorePromise: Promise.resolve(dataStore), scanOutcome, facts, live: { shardGeneration: 0 },
    cachePlan: { tier: 'idb', shouldCache: true }, copyHeld: Promise.resolve(true), cacheKeyFor: () => 'key',
    saveToCache: async () => { written.push('database'); return null; },
    sourceBuffer: () => new ArrayBuffer(0), placementIdentity: async () => undefined, sampledFingerprint: '', headBuf: new ArrayBuffer(0),
    mergeLayers: false, skipSmallCuts: false, opfsWriteEligible: opfs, opfsCapturedScene: () => ({}),
    coldCaptureMod: { writeOpfsCapturedScene: async () => { written.push('files'); return 'written'; } }, coldSceneCapture: null,
    noteCacheTier() {}, finalize: async () => {}, compactSourceAfterLoad: () => compacted(), updateModel() {},
    showLoadError: (message: string) => { throw new Error(message); }, activity: {}, modelCompletion: undefined, appearanceLoad: undefined,
  } as unknown as StreamedFinalizeContext;
  const outcome = { state: {
    allMeshes: [mesh], allInstancedShards: [], allGpuParametricBlobs: [], allInstancedGeometryHashes: new Map(), allInstancedGeometryAabbs: new Map(),
    allInstancedGeometryVolumes: new Map(), cumulativeColorUpdates: new Map(), compactRecords: { produced: () => false }, hasTexturedMeshes: false,
    totalInstancedShardCount: 0, finalCoordinateInfo: { originShift: point, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false },
  } } as unknown as GeometryStreamOutcome;
  await finalizeStreamedModel(ctx, outcome);
  await done;
  return written;
}

describe('the cache after a load that refused a record (#14546)', () => {
  // The refusal itself is logged by the parser, which its own tests check.
  before(() => { mock.method(console, 'error', () => {}); });
  after(() => mock.restoreAll());

  for (const [name, cache] of Object.entries(CACHES)) {
    it(`is not written to ${name}, while an ordinary load is`, async () => {
      assert.deepEqual(await cachesWritten(step(0), cache), [cache.opfs ? 'files' : 'database']);
      assert.deepEqual(await cachesWritten(step(260), cache), []);
    });

    it(`is not written to ${name} if only its georeference was refused (#14738)`, async () => {
      assert.deepEqual(await cachesWritten(georeferenced(0), cache), [cache.opfs ? 'files' : 'database']);
      assert.deepEqual(await cachesWritten(georeferenced(260), cache), []);
    });
  }
});

describe('the cache after a load the geometry stream left incomplete', () => {
  const incomplete: Record<string, Partial<StreamFacts>> = {
    'a refused project alongside surviving geometry (#16104)': { unitRefused: true },
    'skipped hung elements (#4884)': { skippedHungElements: { expressIds: [812], byType: [{ ifcType: 'IFCBEAM', count: 1 }] } },
    'omitted type records, whose notice a hit would drop (#8341)': { omittedTypeRecords: 1 },
  };
  for (const [name, cache] of Object.entries(CACHES)) {
    for (const [what, facts] of Object.entries(incomplete)) {
      it(`is not written to ${name} after ${what}`, async () => {
        assert.deepEqual(await cachesWritten(step(0), cache, { omittedTypeRecords: 0 }), [cache.opfs ? 'files' : 'database']);
        assert.deepEqual(await cachesWritten(step(0), cache, facts), []);
      });
    }
  }
});

describe('the cache after a load carrying IfcBlobTexture records', () => {
  for (const [name, cache] of Object.entries(CACHES)) {
    it(`is not written to ${name} even when hasTexturedMeshes is false`, async () => {
      assert.deepEqual(await cachesWritten(withBlobTexture(), cache), []);
    });
  }
});
