/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { EntityBlockIndex } from './entity-block-index.js';
import { addPlacementElevations } from './storey-placement-elevation.js';
import { fetchStepRecords } from './step-record-fetch.js';
import { UnboundedDataStore } from './unbounded-data-store.js';
import { SPATIAL_STOREY } from './unbounded-spatial-tree.js';

const MIB = 1024 * 1024, HIGH = 1_000_000;

/** `count` blocks of `length` bytes, one behind the other. Each holds a low and a high id, as when both alternate in the file. */
function wideBlocks(count: number, length: number) {
  const index = new EntityBlockIndex(count), column = (of: (i: number) => number) => Uint32Array.from({ length: count }, (_, i) => of(i));
  index.appendBatch(column(() => 1), column(i => HIGH + i), column(i => i * length), new Uint32Array(count), column(() => length));
  return { index, blocks: index.finalize() };
}

/** A file without any record that counts what is read of it. */
function blankFile(size: number) {
  const file = { size, bytes: 0, reads: 0, slice: (start = 0, end = size) => {
    file.reads++;
    file.bytes += end - start;
    return { arrayBuffer: async () => new ArrayBuffer(end - start) };
  } };
  return file;
}

const storeys = (count: number) => ({ nodes: Array.from({ length: count }, (_, i) =>
  ({ expressId: 1000 + i, kind: SPATIAL_STOREY, elevation: Number.NaN, name: '', parentId: 0, containedCount: 0 })) });

describe('records in a file whose ids say little about their place (#14661)', () => {
  afterEach(() => mock.restoreAll());

  /** Count the candidate blocks that the index hands out, by whichever way. */
  function countCandidates() {
    const seen = { count: 0 }, { findSpansForId, blocksInFileOrder } = EntityBlockIndex.prototype;
    mock.method(EntityBlockIndex.prototype, 'findSpansForId', function (this: EntityBlockIndex, ...args: Parameters<typeof findSpansForId>) {
      const spans = findSpansForId.apply(this, args);
      seen.count += spans.length;
      return spans;
    });
    if (blocksInFileOrder) mock.method(EntityBlockIndex.prototype, 'blocksInFileOrder', function (this: EntityBlockIndex, ...args: Parameters<typeof blocksInFileOrder>) {
      const blocks = blocksInFileOrder.apply(this, args);
      seen.count += blocks?.length ?? 0;
      return blocks;
    });
    return seen;
  }

  it('looks at each block once for all storeys together', async () => {
    const seen = countCandidates(), file = blankFile(2000 * 64);
    const index = { spatialTree: storeys(1000), blocks: wideBlocks(2000, 64).blocks };
    await addPlacementElevations(file, index, new AbortController().signal);
    assert.ok(seen.count <= 2000, `${seen.count} candidates`);
    assert.equal(index.spatialTree.nodes.length, 1000);
  });

  it('gives up before the first read when there are too many places, and says for how many storeys', async () => {
    const seen = countCandidates(), file = blankFile(300_000 * 64);
    const index: Parameters<typeof addPlacementElevations>[1] = { spatialTree: storeys(3), blocks: wideBlocks(300_000, 64).blocks };
    await addPlacementElevations(file, index, new AbortController().signal);
    assert.deepEqual([seen.count, file.reads], [0, 0]);
    assert.equal(index.unreadStoreys, 3);
  });

  it('gives up at the limit too when no two blocks can hold the same id', async () => {
    const index = new EntityBlockIndex(64), ids = Uint32Array.of(1, 2);
    index.appendBatch(ids, ids, Uint32Array.of(0, 64), new Uint32Array(2), Uint32Array.of(64, 64));
    index.finalize();
    assert.equal(index.isDisjoint, true);
    assert.equal(index.blocksInFileOrder(ids, 1), undefined);
    assert.equal(index.blocksInFileOrder(ids, 2)?.length, 2);
  });

  it('counts only the storeys whose own record is behind a limit', async () => {
    const file = blankFile(6 * MIB), index = new EntityBlockIndex(64);
    // The one block is too long to read whole and can hold #1001, but not #1000 or #1002.
    index.appendBatch(Uint32Array.of(1001), Uint32Array.of(1001), Uint32Array.of(0), Uint32Array.of(0), Uint32Array.of(6 * MIB));
    const payload: Parameters<typeof addPlacementElevations>[1] = { spatialTree: storeys(3), blocks: index.finalize() };
    await addPlacementElevations(file, payload, new AbortController().signal);
    assert.equal(payload.unreadStoreys, 1);
  });

  it('takes the first of two records for one number that is written with zeros in front', async () => {
    const read = async (...lines: string[]) => {
      const bytes = new TextEncoder().encode(lines.join('')), index = new EntityBlockIndex(64);
      index.appendBatch(Uint32Array.of(42), Uint32Array.of(42), Uint32Array.of(0), Uint32Array.of(0), Uint32Array.of(bytes.length));
      index.finalize();
      const file = { size: bytes.length, slice: (from = 0, to = bytes.length) => ({ arrayBuffer: async () => bytes.slice(from, to).buffer }) };
      return (await fetchStepRecords(file, index, [42], MIB)).records.get(42)?.body;
    };
    const padded = "#00000000042=IFCLABEL('first');", plain = "#42=IFCLABEL('second');";
    assert.equal(await read(padded, plain), "('first')");
    assert.equal(await read(padded), "('first')");
    // A number that does not fit into 32 bits is not 42, however long it is.
    assert.equal(await read("#4294967338=IFCLABEL('x');", "#429496729600000000042=IFCLABEL('x');", plain), "('second')");
  });

  it('reads at most 64 MiB for a single record, and never says that the file lacks it', async () => {
    const file = blankFile(100 * MIB), { index } = wideBlocks(400, MIB / 4);
    const opfs = { lookupGuid: async () => [5000] };
    const store = new UnboundedDataStore(file, index, opfs as never, 'IFC4', 1);
    store.updateIndex(index, 1, 1);
    await assert.rejects(store.fetchStepRecord(5000), /#5000 could not be looked for/);
    assert.ok(file.bytes > 60 * MIB && file.bytes <= 64 * MIB, `${file.bytes} bytes`);
    await assert.rejects(store.findByGlobalIdAsync('0123456789abcdefghijkl'), /#5000 could not be looked for/);
    assert.equal(store.isEntityUnread(5000), false);
    await assert.rejects(store.hydrateEntityAsync(5000));
    assert.equal(store.isEntityUnread(5000), true, 'the panel can say so');
    store.updateIndex(index, 1, 1);
    assert.equal(store.isEntityUnread(5000), false);
    // An id beyond all blocks is not in the file.
    assert.equal(await store.fetchStepRecord(HIGH + 400), null);
  });

  it('fails for all records together when one could not be looked for, instead of leaving it out', async () => {
    const line = "#1=IFCPROJECT('p');\n", bytes = new TextEncoder().encode(line), size = bytes.length + 5 * MIB;
    const file = { size, slice: (from = 0, to = size) => ({ arrayBuffer: async () => {
      const part = new Uint8Array(to - from);
      if (from === 0) part.set(bytes.subarray(0, to));
      return part.buffer;
    } }) };
    // The second block is too long to be read to its end.
    const index = new EntityBlockIndex(64);
    index.appendBatch(Uint32Array.of(1, 2), Uint32Array.of(1, 1000), Uint32Array.of(0, bytes.length), new Uint32Array(2), Uint32Array.of(bytes.length, 5 * MIB));
    index.finalize();
    const store = new UnboundedDataStore(file, index, {} as never, 'IFC4', 1);
    await assert.rejects(store.fetchStepRecordsBatch([1, 5]), /#5 could not be looked for/);
    // No block can hold 2000: the file lacks it.
    assert.deepEqual([...(await store.fetchStepRecordsBatch([1, 2000])).keys()], [1]);
  });
});
