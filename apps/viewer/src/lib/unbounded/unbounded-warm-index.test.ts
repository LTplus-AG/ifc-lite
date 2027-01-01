/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { GEOMETRY_OUTPUT_REVISION } from '../../hooks/geometryCacheKey.js';
import { EntityBlockIndex, serializeBlocksToBuffer } from './entity-block-index.js';
import { isValidUnboundedManifest, UNBOUNDED_MANIFEST_VERSION, type UnboundedManifest } from './opfs-storage-host.js';
import { serializeTilesMeta } from './tile-codec.js';
import { UnboundedDataStore } from './unbounded-data-store.js';
import { serializeSpatialTree } from './unbounded-spatial-tree.js';
import { hashStripeSample, STRIPE_INTERVAL_BYTES, STRIPE_SAMPLE_BYTES } from './unbounded-stripe-hash.js';
import { decodeWarmIndex, revalidateWarmIndex, streamingFileKey } from './unbounded-warm-index.js';

function warmRecord() {
  const index = new EntityBlockIndex(64);
  const one = Uint32Array.of(1);
  index.appendBatch(one, one, Uint32Array.of(55), Uint32Array.of(0), Uint32Array.of(20));
  const empty = { count: 0, fences: [] };
  const manifest: UnboundedManifest = {
    version: UNBOUNDED_MANIFEST_VERSION, geometryRevision: GEOMETRY_OUTPUT_REVISION,
    fingerprint: 'key', fileName: 'wall.ifc', fileSize: 104, lastModified: 0,
    schema: 'IFC4', stripeHashes: ['0123456789abcdef'], lengthScale: 0.001, planeAngleToRadians: Math.PI / 180,
    knownRepMapIds: [0xffffffff], rtcZup: [0, 0, 0], needsShift: false,
    boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1], tileCount: 1,
    totalEntities: 1, totalProducts: 1, oversizedIdCount: 0, truncatedRecordCount: 0,
    preambleBase64: btoa("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;"),
    tableFences: { props: empty, types: empty, voids: empty, styles: empty, materials: empty, tileProducts: empty,
      guid: { count: 0, fenceHi: [], fenceLo: [] } },
    tileRing: { activeSeg: 0, segSizes: [0, 0, 0], entries: [] },
  };
  return {
    hit: true, manifest, blocksBuf: serializeBlocksToBuffer(index.finalize()),
    tilesMetaBuf: serializeTilesMeta([{ tileId: 1, min: [0, 0, 0], max: [1, 1, 1],
      sampleProductId: 1, productCount: 1, rgba8: 0 }]),
    spatialTreeBuf: serializeSpatialTree({ nodes: [] }),
  };
}

describe('streaming cache boundary (#13165)', () => {
  it('matches unchanged files and distinguishes same-size, same-mtime tail changes with bounded reads', async () => {
    class MeteredFile extends File {
      bytesRead = 0;
      override slice(start?: number, end?: number, type?: string) {
        const result = super.slice(start, end, type);
        this.bytesRead += result.size;
        return result;
      }
    }
    const file = (tail: string) => new MeteredFile([new Uint8Array(200_000), tail], 'model.ifc', { lastModified: 1 });
    const a = file('A');
    const key = await streamingFileKey(a);
    assert.equal(a.bytesRead, STRIPE_SAMPLE_BYTES * 2);
    assert.equal(key, await streamingFileKey(file('A')));
    assert.notEqual(key, await streamingFileKey(file('B')));
  });

  for (const date of [0, undefined]) {
    it(`#15259 gives each file with an unknown date (${date}) its own key`, async () => {
      const file = () => Object.defineProperty(new File(['same bytes'], 'model.ifc'), 'lastModified', { value: date });
      const a = file();
      assert.equal(await streamingFileKey(a), await streamingFileKey(a));
      assert.notEqual(await streamingFileKey(a), await streamingFileKey(file()));
    });
  }

  it('rejects cached indexes that predate placement lookup or drawn bounds (#14545)', () => {
    const { manifest } = warmRecord();
    assert.equal(isValidUnboundedManifest(manifest, manifest.fileSize, manifest.lastModified), true);
    // Version 3, in viewer 18.0.0, has a tile at the origin for each product whose placement the scanner could not follow.
    // Version 10 fixed length-unit lookup but still lacks drawn bounds for displaced face sets.
    for (const version of [3, 5, 6, 7, 8, 9, 10]) {
      assert.equal(isValidUnboundedManifest({ ...manifest, version }, manifest.fileSize, manifest.lastModified), false, `version ${version}`);
    }
  });

  it('refuses an index with one unit for all projects, and one whose units are damaged (#14634)', () => {
    const warm = warmRecord(), { manifest } = warm;
    assert.equal(isValidUnboundedManifest({ ...manifest, version: 12 }, manifest.fileSize, manifest.lastModified), false);
    const { lengthScale, planeAngleToRadians } = manifest;
    const projectUnits = { scales: [{ lengthScale, planeAngleToRadians }, { lengthScale: 1, planeAngleToRadians: 1 }], starts: [20], classes: [1] };
    const open = (units: unknown) => decodeWarmIndex({ ...warm, manifest: { ...manifest, projectUnits: units } as UnboundedManifest }, 'key');
    assert.deepEqual(open(projectUnits)?.frame, { ...decodeWarmIndex(warm, 'key')!.frame,
      projectUnits: { ...projectUnits, starts: Uint32Array.of(20), classes: Uint16Array.of(1) } });
    for (const damaged of [null, 7, { ...projectUnits, classes: [2] }]) assert.equal(open(damaged), null);
    const projects = (projectIds: unknown) => decodeWarmIndex({ ...warm, manifest: { ...manifest, projectIds } as UnboundedManifest }, 'key');
    assert.deepEqual(projects([5, 7])?.result.projectIds, [5, 7]);
    for (const damaged of [7, ['5'], [-1]]) assert.equal(projects(damaged), null);
  });

  it('repeats what the scan reported about the units, which a saved index does not read again (#14664)', () => {
    const warm = warmRecord();
    const warn = mock.method(console, 'warn', () => undefined);
    const open = (unitReports?: string[]) => {
      warn.mock.resetCalls();
      const hit = decodeWarmIndex({ ...warm, manifest: { ...warm.manifest, unitReports } }, 'key');
      return [hit !== null, ...warn.mock.calls.map(call => (call.arguments as unknown[])[0])];
    };
    const reports = ['units: Unrecognized SI prefix "BANANA"', 'units: Unrecognized SI prefix "CHERRY"'];
    assert.deepEqual([open(reports), open([]), open()], [[true, ...reports], [true], [true]]);
    for (const damaged of [[7], 7, {}, null]) assert.deepEqual(open(damaged as unknown as string[]), [false]);
    warn.mock.restore();
  });

  it('checks the coordinate frame, STEP preamble, index offsets and tile counts before hydration', () => {
    const warm = warmRecord();
    const hit = decodeWarmIndex(warm, 'key');
    assert.ok(hit);
    assert.equal(hit.frame.repMapIds[0], 0xffffffff);
    assert.equal(hit.frame.lengthScale, 0.001);
    assert.equal(hit.result.tiles[0]?.sampleProductId, 1);
    assert.equal(decodeWarmIndex(warm, 'other'), null);
    for (const patch of [{ lengthScale: Infinity }, { tileCount: 0 }, { totalProducts: 7 },
      { knownRepMapIds: [-1] }, { fileSize: 60 }, { stripeHashes: [] }, { preambleBase64: btoa('HEADER;') }]) {
      assert.equal(decodeWarmIndex({ ...warm, manifest: { ...warm.manifest, ...patch } }, 'key'), null);
    }
    assert.equal(decodeWarmIndex({ ...warm, spatialTreeBuf: new ArrayBuffer(0) }, 'key'), null);
  });

  it('takes an index whose blocks were joined back from the disk (#14661)', () => {
    const warm = warmRecord(), index = new EntityBlockIndex(64, 4);
    // Ids that go down, and far lower ones behind them.
    const ids = Uint32Array.of(9005, 9004, 9003, 3, 2, 1);
    index.appendBatch(ids, ids, ids.map((_, i) => 10 * i), new Uint32Array(6), new Uint32Array(6).fill(10));
    const blocks = decodeWarmIndex({ ...warm, blocksBuf: serializeBlocksToBuffer(index.finalize()) }, 'key')?.result.blocks;
    assert.ok(blocks);
    // Four blocks were full. The last two came after that.
    assert.deepEqual([...blocks.minIds], [1, 2, 3, 9003]);
    assert.deepEqual(EntityBlockIndex.fromSerialized(blocks).findSpansForId(9004), [{ start: 0, byteLength: 30 }]);
  });

  it('requests a rebuild for a changed stripe exactly once, while cancellation leaves the cache alone', async () => {
    const controller = new AbortController();
    let invalidations = 0;
    const invalidate = async () => { invalidations++; };
    const file = new File(['IFC'], 'model.ifc');
    const sample = new TextEncoder().encode('IFC');
    const changed = hashStripeSample(new TextEncoder().encode('ifc'));
    // Sparse stand-in for a two-stripe file, without allocating 64 MiB.
    class TwoStripes extends File {
      override get size() { return STRIPE_INTERVAL_BYTES + 3; }
      override slice(start = 0) {
        return new Blob([start === 0 ? new Uint8Array(STRIPE_SAMPLE_BYTES) : sample]);
      }
    }
    const two = new TwoStripes([file], file.name);
    const original = [hashStripeSample(new Uint8Array(STRIPE_SAMPLE_BYTES)), changed];
    // A successful rebuild must never validate the discarded preview (#13884).
    let verified = 0;
    const confirm = () => { verified++; };
    const matching = [original[0]!, hashStripeSample(sample)];
    await revalidateWarmIndex(two, matching, controller.signal, invalidate, confirm);
    assert.equal(verified, 1);
    assert.equal(invalidations, 0);
    await revalidateWarmIndex(two, original, controller.signal, invalidate, confirm);
    assert.equal(verified, 1);
    assert.equal(invalidations, 1);
    controller.abort();
    await revalidateWarmIndex(two, matching, controller.signal, invalidate, confirm);
    await revalidateWarmIndex(two, original, controller.signal, invalidate, confirm);
    assert.equal(verified, 1);
    assert.equal(invalidations, 1);
  });

  it('releases an outstanding GUID request on teardown without querying an uncommitted index', async () => {
    const store = new UnboundedDataStore(new File([], 'aborted.ifc'), new EntityBlockIndex(64), {
      async lookupGuid() { throw new Error('queried after cancellation'); },
      async lookupEntityRels() { throw new Error('queried after cancellation'); },
    });
    const pending = store.findByGlobalIdAsync('0123456789abcdefghijkl');
    store.endSession();
    assert.equal(await pending, null);
    assert.equal(store.isIndexReady(), false);
  });
});
