/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Out-of-core ingest (`?perf.ooc=1`) across the real wasm boundary.
 *
 * Each fixture is meshed twice from one streaming pre-pass, in the same
 * batches: once the way a whole-file worker does (`setSourceBytes`,
 * `setEntityIndex`, `processGeometryBatch[Partitioned]FromSource`), the
 * reference, and once the way an out-of-core worker does: a
 * `WorkerSparseSession` (the worker's own class, from the geometry build) over
 * a sparse arena fed by range reads against the shared index. The contract:
 *
 * - without `setEmitSparseFacts` the pre-pass emits no `sparse-facts` event;
 * - every batch's meshes are byte-identical to the reference (id, type,
 *   positions, normals, indices, colour, origin), in the same order, and so is
 *   its instancing shard;
 * - that holds when the arena budget is far below the file, so the arena is
 *   dropped and refilled many times;
 * - the sparse worker reads the file by range only: it never installs the
 *   source or an entity index;
 * - a sparse batch outside a session throws instead of returning nothing;
 * - a file that reuses an entity id is named unsupported by the pre-pass.
 * - a file whose projects use different units leaves the sparse pre-pass (#14634).
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepassFixture } from './wasm-prepass-owned-columns-contract.mjs';

// The runner must start with only the wasm package built: the geometry build is imported when present.
const SESSION = fileURLToPath(new URL('../../packages/geometry/dist/geometry-worker-sparse.js', import.meta.url));
const BUILT = existsSync(SESSION);
const { WorkerSparseSession } = BUILT ? await import('../../packages/geometry/dist/geometry-worker-sparse.js') : {};
const SPARSE_PREPASS_DIST = fileURLToPath(new URL('../../packages/geometry/dist/worker-sparse-prepass.js', import.meta.url));
const SPARSE_PREPASS_BUILT = existsSync(SPARSE_PREPASS_DIST);
const { runSparsePrepass } = SPARSE_PREPASS_BUILT ? await import('../../packages/geometry/dist/worker-sparse-prepass.js') : {};
const { buildSortedSabIndex } = SPARSE_PREPASS_BUILT ? await import('../../packages/geometry/dist/shard-stitch-index.js') : {};
const { compressLz4Block, createLz4CompressScratch } = SPARSE_PREPASS_BUILT ? await import('../../packages/geometry/dist/lz4-block.js') : {};

const FIXTURES = [
  { path: 'rust/geometry/tests/fixtures/issue_1910_building_shell_geometry.ifc', committed: true },
  { path: 'tests/models/ara3d/AC20-FZK-Haus.ifc' },
  { path: 'tests/models/ara3d/duplex.ifc' },
];
const JOBS_PER_BATCH = 16;
const MIB = 1024 * 1024;

/** The streaming pre-pass events a pool forwards to its workers, by type. */
function prepass(IfcAPI, bytes, sparseFacts, disabledTypes) {
  const api = new IfcAPI();
  try {
    if (sparseFacts) api.setEmitSparseFacts(true);
    const events = { jobs: [] };
    api.buildPrePassStreaming(bytes, (event) => {
      if (event.type === 'jobs') events.jobs.push(event.jobs);
      else events[event.type] = event;
    }, 50_000, disabledTypes, false);
    return events;
  } finally {
    api.clearPrePassCache?.();
    api.free();
  }
}

/** What a worker installs from the `prepass-columns` event (worker-api-replay.ts `WorkerApiReplay.applyPrepassColumns`). */
function installColumns(api, columns) {
  if (!columns) return;
  api.setReferencedRepmaps(columns.referencedRepmaps);
  api.setInstantiatedTypeIds(columns.instantiatedTypeIds);
  if (columns.mappedInstancePlan) api.setMappedInstancePlan(columns.mappedInstancePlan);
  api.setMaterialLayerIndex(
    columns.mliElementIds, columns.mliAxis, columns.mliLayerCounts, columns.mliDirectionSense,
    columns.mliOffset, columns.mliLayerMaterialIds, columns.mliLayerThicknesses,
  );
}

/** Every mesh of a collection as comparable bytes; frees the collection. */
function drain(collection) {
  const meshes = [];
  try {
    for (let i = 0; i < collection.length; i++) {
      const mesh = collection.get(i);
      try {
        meshes.push({
          expressId: mesh.expressId, ifcType: mesh.ifcType,
          positions: mesh.positions, normals: mesh.normals, indices: mesh.indices,
          color: Array.from(mesh.color), origin: mesh.origin ? Array.from(mesh.origin) : null,
        });
      } finally {
        mesh.free();
      }
    }
  } finally {
    collection.free();
  }
  return meshes;
}

/** A partitioned batch as comparable parts; frees it. */
function drainPartitioned(partitioned) {
  try {
    const collection = partitioned.takeMeshes();
    return { meshes: collection ? drain(collection) : [], shard: partitioned.takeShard(), occurrences: partitioned.instancedOccurrences };
  } finally {
    partitioned.free();
  }
}

function sameBytes(actual, expected, what) {
  assert.equal(actual.constructor, expected.constructor, `${what}: array type`);
  assert.equal(actual.length, expected.length, `${what}: length`);
  assert.equal(Buffer.compare(Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength), Buffer.from(expected.buffer, expected.byteOffset, expected.byteLength)), 0, `${what}: bytes differ`);
}

function sameMeshes(actual, expected, where) {
  assert.equal(actual.length, expected.length, `${where}: mesh count`);
  expected.forEach((want, i) => {
    const got = actual[i];
    const what = `${where} mesh ${i} (#${want.expressId})`;
    assert.equal(got.expressId, want.expressId, `${what}: order`);
    assert.equal(got.ifcType, want.ifcType, `${what}: type`);
    assert.deepEqual(got.color, want.color, `${what}: colour`);
    assert.deepEqual(got.origin, want.origin, `${what}: origin`);
    sameBytes(got.positions, want.positions, `${what} positions`);
    sameBytes(got.normals, want.normals, `${what} normals`);
    sameBytes(got.indices, want.indices, `${what} indices`);
  });
}

function makeLz4BlockedBacking(bytes, blockSize = 4096) {
  const scratch = createLz4CompressScratch(blockSize);
  const parts = [];
  const index = [0];
  const mask = [];
  let total = 0;
  for (let pos = 0; pos < bytes.byteLength; pos += blockSize) {
    const slice = bytes.subarray(pos, Math.min(bytes.byteLength, pos + blockSize));
    const len = compressLz4Block(slice, scratch);
    if (len < slice.byteLength) {
      parts.push(scratch.out.slice(0, len));
      total += len;
      mask.push(2);
    } else {
      parts.push(slice.slice());
      total += slice.byteLength;
      mask.push(1);
    }
    index.push(total);
  }
  const blocks = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { blocks.set(p, off); off += p.byteLength; }
  return {
    kind: 'blocked', blocks, index: Uint32Array.from(index), storedMask: Uint8Array.from(mask),
    blockSize, totalLength: bytes.byteLength, contentKey: 'test-lz4',
  };
}

/** The events of the sparse pre-pass over `source`, by type; `shard` is the scan of the same bytes. */
function sparsePrepass(api, shard, source, disabledTypes) {
  const sorted = buildSortedSabIndex(shard.ids, shard.starts, shard.lengths, shard.typeIndices);
  const got = { jobs: [] };
  runSparsePrepass(api, {
    type: 'prepass-streaming-sparse', source,
    sortedIds: sorted.ids, sortedStarts: sorted.starts, sortedLengths: sorted.lengths,
    fileIds: shard.ids, fileStarts: shard.starts, fileLengths: shard.lengths,
    fileClasses: shard.classes, fileTypeIndices: shard.typeIndices, typeStrings: shard.typeStrings,
    totalRecords: shard.ids.length, chunkSize: 50_000, disabledTypes,
  }, (evt) => {
    if (evt.type === 'jobs') got.jobs.push(evt.jobs);
    else got[evt.type] = evt;
  });
  return got;
}

function sharedCopy(bytes) {
  const sab = new SharedArrayBuffer(bytes.byteLength);
  new Uint8Array(sab).set(bytes);
  return sab;
}

/** An arena does not hold the links that say which project an element belongs to. */
function checkProjectsInDifferentUnits(IfcAPI) {
  const metres = new TextDecoder().decode(prepassFixture());
  const second = (prefix) => new TextEncoder().encode(metres.replace('ENDSEC;\nEND-ISO', () =>
    `#400=IFCPROJECT('0000000000000000000400',$,'Second',$,$,$,$,(#6),#401);\n#401=IFCUNITASSIGNMENT((#402));\n`
    + `#402=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);\nENDSEC;\nEND-ISO`));
  for (const [prefix, unsupported] of [['.MILLI.', /different units/], ['$', undefined]]) {
    const bytes = second(prefix);
    const api = new IfcAPI();
    try {
      const got = sparsePrepass(api, api.scanEntityIndexShard(bytes, 0, bytes.byteLength, true), sharedCopy(bytes));
      if (unsupported) {
        assert.match(String(got['sparse-facts'].unsupported), unsupported);
        assert.equal(got.meta, undefined, 'no origin read in the wrong units leaves the sparse pre-pass');
        assert.equal(got.jobs.length, 0);
      } else {
        assert.equal(got['sparse-facts'].unsupported, undefined, 'equal units keep the sparse pre-pass');
        assert.equal(got.complete.totalJobs, 2);
      }
    } finally {
      api.free();
    }
  }
}

function checkSparsePrepassParity(IfcAPI, bytes, refEvents, disabledTypes) {
  assert.ok(SPARSE_PREPASS_BUILT, 'worker-sparse-prepass dist must exist');
  const api = new IfcAPI();
  try {
    const shard = api.scanEntityIndexShard(bytes, 0, bytes.byteLength, true);
    assert.ok(shard.typeIndices && shard.typeStrings, 'scanEntityIndexShard(..., true) must emit typeIndices and typeStrings');
    for (const [label, source] of [['SAB', sharedCopy(bytes)], ['LZ4-blocked', makeLz4BlockedBacking(bytes)]]) {
      const got = sparsePrepass(api, shard, source, disabledTypes);

      assert.equal(got.meta.unitScale, refEvents.meta.unitScale, `${label}: unitScale`);
      assert.equal(got.meta.planeAngleToRadians, refEvents.meta.planeAngleToRadians, `${label}: planeAngleToRadians`);
      // Streaming early-meta emits before late IfcSite records (e.g. duplex.ifc #38274),
      // leaving refEvents.meta.buildingRotation null; when serial saw IfcSite, require exact match.
      if (refEvents.meta.buildingRotation != null) {
        assert.equal(got.meta.buildingRotation, refEvents.meta.buildingRotation, `${label}: buildingRotation`);
      }
      if (refEvents.meta.siteOrigin != null) {
        assert.deepEqual(Array.from(got.meta.siteOrigin ?? []), Array.from(refEvents.meta.siteOrigin), `${label}: siteOrigin`);
      }
      assert.equal(got.meta.needsShift, refEvents.meta.needsShift, `${label}: needsShift`);
      assert.deepEqual(Array.from(got.meta.rtcOffset), Array.from(refEvents.meta.rtcOffset), `${label}: rtcOffset`);
      // Sparse arena installs closure records in BFS depth order rather than file order,
      // so compare preamble length and exact sorted set of lines (header + records).
      assert.equal(got['sparse-facts'].preamble.byteLength, refEvents['sparse-facts'].preamble.byteLength, `${label}: preamble length`);
      const normLines = (u8) => new TextDecoder().decode(u8).split('\n').sort();
      assert.deepEqual(normLines(got['sparse-facts'].preamble), normLines(refEvents['sparse-facts'].preamble), `${label}: preamble records`);
      sameBytes(got['sparse-facts'].inverseTargets, refEvents['sparse-facts'].inverseTargets, `${label}: inverseTargets`);
      sameBytes(got['sparse-facts'].inverseReferrers, refEvents['sparse-facts'].inverseReferrers, `${label}: inverseReferrers`);
      sameBytes(got.styles.styleIds, refEvents.styles.styleIds, `${label}: styleIds`);
      sameBytes(got.styles.styleColors, refEvents.styles.styleColors, `${label}: styleColors`);
      sameBytes(got.styles.styleFinishes, refEvents.styles.styleFinishes, `${label}: styleFinishes`);
      sameBytes(got.styles.voidKeys, refEvents.styles.voidKeys, `${label}: voidKeys`);
      sameBytes(got.styles.voidCounts, refEvents.styles.voidCounts, `${label}: voidCounts`);
      sameBytes(got.styles.voidValues, refEvents.styles.voidValues, `${label}: voidValues`);
      sameBytes(got.styles.materialElementIds, refEvents.styles.materialElementIds, `${label}: materialElementIds`);
      sameBytes(got.styles.materialColorCounts, refEvents.styles.materialColorCounts, `${label}: materialColorCounts`);
      sameBytes(got.styles.materialColors, refEvents.styles.materialColors, `${label}: materialColors`);
      sameBytes(got['prepass-columns'].referencedRepmaps, refEvents['prepass-columns'].referencedRepmaps, `${label}: referencedRepmaps`);
      sameBytes(got['prepass-columns'].instantiatedTypeIds, refEvents['prepass-columns'].instantiatedTypeIds, `${label}: instantiatedTypeIds`);
      sameBytes(got['prepass-columns'].mappedInstancePlan, refEvents['prepass-columns'].mappedInstancePlan, `${label}: mappedInstancePlan`);
      sameBytes(got['prepass-columns'].mliElementIds, refEvents['prepass-columns'].mliElementIds, `${label}: mliElementIds`);
      sameBytes(got['prepass-columns'].mliAxis, refEvents['prepass-columns'].mliAxis, `${label}: mliAxis`);
      sameBytes(got['prepass-columns'].mliLayerCounts, refEvents['prepass-columns'].mliLayerCounts, `${label}: mliLayerCounts`);
      sameBytes(got['prepass-columns'].mliDirectionSense, refEvents['prepass-columns'].mliDirectionSense, `${label}: mliDirectionSense`);
      sameBytes(got['prepass-columns'].mliOffset, refEvents['prepass-columns'].mliOffset, `${label}: mliOffset`);
      sameBytes(got['prepass-columns'].mliLayerMaterialIds, refEvents['prepass-columns'].mliLayerMaterialIds, `${label}: mliLayerMaterialIds`);
      sameBytes(got['prepass-columns'].mliLayerThicknesses, refEvents['prepass-columns'].mliLayerThicknesses, `${label}: mliLayerThicknesses`);
      assert.equal(got.complete.totalJobs, refEvents.complete.totalJobs, `${label}: complete.totalJobs`);
      const gotJobs = Uint32Array.from(got.jobs.flatMap((c) => Array.from(c)));
      const refJobs = Uint32Array.from(refEvents.jobs.flatMap((c) => Array.from(c)));
      sameBytes(gotJobs, refJobs, `${label}: emitted geometry jobs`);
    }
  } finally {
    api.free();
  }
}

function checkFixture(IfcAPI, bytes) {
  assert.equal(prepass(IfcAPI, bytes, false)['sparse-facts'], undefined, 'no sparse-facts event unless asked');
  const events = prepass(IfcAPI, bytes, true);
  checkSparsePrepassParity(IfcAPI, bytes, events);
  const { meta, styles } = events;
  const index = events['entity-index'];
  const facts = events['sparse-facts'];
  assert.ok(meta && styles && index && facts, 'the pre-pass emitted meta, styles, entity-index and sparse-facts');
  assert.equal(facts.unsupported, undefined, 'the scan names nothing an arena cannot serve in this fixture');
  const jobs = Uint32Array.from(events.jobs.flatMap((chunk) => Array.from(chunk)));
  assert.ok(jobs.length > 0, 'the fixture has geometry jobs');
  const [rx, ry, rz] = meta.rtcOffset ? Array.from(meta.rtcOffset) : [0, 0, 0];
  const argsFor = (batch) => [
    batch, meta.unitScale, rx || 0, ry || 0, rz || 0, meta.needsShift,
    styles.voidKeys, styles.voidCounts, styles.voidValues, styles.styleIds, styles.styleColors,
    meta.planeAngleToRadians, styles.materialElementIds, styles.materialColorCounts, styles.materialColors,
  ];
  const batches = [];
  for (let at = 0; at < jobs.length; at += JOBS_PER_BATCH * 3) batches.push(jobs.subarray(at, at + JOBS_PER_BATCH * 3));

  // The whole-file worker.
  const full = new IfcAPI();
  full.setEntityIndex(index.ids, index.starts, index.lengths);
  installColumns(full, events['prepass-columns']);
  full.setSourceBytes(bytes);
  const reference = batches.map((batch) => ({
    flat: drain(full.processGeometryBatchFromSource(...argsFor(batch))),
    partitioned: drainPartitioned(full.processGeometryBatchPartitionedFromSource(...argsFor(batch))),
  }));
  full.free();
  const meshCount = reference.reduce((sum, batch) => sum + batch.flat.length, 0);
  assert.ok(meshCount > 0, 'the reference meshed something');

  // A sparse batch outside a session is refused: an empty result would read as a batch that meshed nothing.
  const idle = new IfcAPI();
  assert.throws(() => idle.processGeometryBatchSparse(...argsFor(batches[0])), /no sparse session/);
  assert.throws(() => idle.processGeometryBatchPartitionedSparse(...argsFor(batches[0])), /no sparse session/);
  idle.free();

  const sharedBuffer = new SharedArrayBuffer(bytes.byteLength);
  new Uint8Array(sharedBuffer).set(bytes);
  const result = { meshes: meshCount, batches: batches.length };
  // The default budget, and one far below the file so the arena is dropped and refilled.
  for (const budgetBytes of [192 * MIB, Math.max(4096, Math.floor(bytes.byteLength / 16))]) {
    const sparse = new IfcAPI();
    const session = new WorkerSparseSession({
      type: 'set-sparse-source', sharedBuffer, preamble: facts.preamble,
      inverseTargets: facts.inverseTargets, inverseReferrers: facts.inverseReferrers,
      indexIds: index.ids, indexStarts: index.starts, indexLengths: index.lengths, budgetBytes,
    });
    session.applyTo(sparse);
    installColumns(sparse, events['prepass-columns']);
    batches.forEach((batch, b) => {
      const where = `budget ${budgetBytes} batch ${b}`;
      sameMeshes(drain(session.mesh(sparse, argsFor(batch), false)), reference[b].flat, `${where} flat`);
      const partitioned = drainPartitioned(session.mesh(sparse, argsFor(batch), true));
      sameMeshes(partitioned.meshes, reference[b].partitioned.meshes, `${where} partitioned`);
      sameBytes(partitioned.shard, reference[b].partitioned.shard, `${where} instancing shard`);
      assert.equal(partitioned.occurrences, reference[b].partitioned.occurrences, `${where}: instanced occurrences`);
    });
    sparse.sparseEnd();
    sparse.free();
    assert.ok(session.stats.bytesRead > 0, 'the sparse worker read the file by range');
    if (budgetBytes < 192 * MIB) {
      result.resets = session.stats.resets;
      result.retries = session.stats.retries;
      result.readRatio = session.stats.bytesRead / bytes.byteLength;
    } else {
      assert.equal(session.stats.resets, 0, 'a fixture this small never fills the default arena');
    }
  }
  return result;
}

export function runOutOfCoreContracts(IfcAPI, test, skip, rootDir) {
  test('out-of-core: a file that reuses an entity id is named unsupported by the pre-pass', () => {
    const step = (records) => new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${records}\nENDSEC;\nEND-ISO-10303-21;\n`);
    const unique = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));";
    assert.equal(prepass(IfcAPI, step(unique), true)['sparse-facts']?.unsupported, undefined);
    const reused = `${unique}\n#2=IFCDIRECTION((1.,0.,0.));`;
    assert.match(prepass(IfcAPI, step(reused), true)['sparse-facts'].unsupported, /reused/);
  });
  const typeFilterTest = '#13010: sparse and whole-file pre-passes honor disabled orphan wall types';
  if (SPARSE_PREPASS_BUILT) {
    test(typeFilterTest, () => {
      const bytes = prepassFixture({ typeGeometry: true });
      for (const [disabledTypes, expected] of [[undefined, [200, 100, 300]], [['IFCWALLTYPE'], [200, 100]]]) {
        const events = prepass(IfcAPI, bytes, true, disabledTypes);
        const ids = events.jobs.flatMap((chunk) => [...chunk].filter((_, index) => index % 3 === 0));
        assert.deepEqual(ids, expected);
        assert.equal(events.complete.totalJobs, expected.length);
        checkSparsePrepassParity(IfcAPI, bytes, events, disabledTypes);
      }
    });
    test('#14634: a file with projects in different units leaves the sparse pre-pass', () => checkProjectsInDifferentUnits(IfcAPI));
  } else {
    skip(typeFilterTest, 'packages/geometry is not built — run `pnpm build`');
  }
  for (const fixture of FIXTURES) {
    const path = join(rootDir, fixture.path);
    const name = `out-of-core: ${fixture.path.split('/').pop()} meshes byte-identical to the whole-file worker`;
    if (!BUILT) {
      skip(name, 'packages/geometry is not built — run `pnpm build`');
      continue;
    }
    if (!existsSync(path)) {
      assert.ok(!fixture.committed, `${fixture.path} is committed and must exist`);
      skip(name, 'fixture missing — run `pnpm fixtures`');
      continue;
    }
    test(name, () => {
      const result = checkFixture(IfcAPI, readFileSync(path));
      console.log(`     ${result.meshes} meshes in ${result.batches} batches; small arena: ${result.resets} resets, ${result.retries} retries, read ${result.readRatio.toFixed(2)}x the file`);
    });
  }
}
