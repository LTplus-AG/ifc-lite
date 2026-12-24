/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { freeWasmInstanceQuietly } from '@ifc-lite/geometry';
import { UnboundedStreamScanner, type UnboundedScanChunk } from '@ifc-lite/wasm';
import { EntityBlockIndex } from './entity-block-index.js';
import { readStepPreamble } from './step-record-decode.js';
import { detectUnitsFromHeadTail } from './step-unit-decode.js';
import { LatePlacements, type ProductColumns } from './unbounded-late-placements.js';
import { MAX_BLOCKS, MAX_MAPS, MAX_TILES, type ScanCompletePayload, type ScanFrame, type ScanReply, type ScoutResult } from './unbounded-scan-protocol.js';
import { UnboundedSpatialTreeBuilder } from './unbounded-spatial-tree.js';
import { hashStripeSample, STRIPE_INTERVAL_BYTES } from './unbounded-stripe-hash.js';
import { drawnAt, GrowingBox, placementsMislead, TileGrouping } from './unbounded-tile-grouping.js';

const WINDOW = 8 * 1024 * 1024;
const SCOUT_HEAD = 2 * WINDOW;
const SCOUT_TAIL = WINDOW / 2;
const FIRST_PRODUCTS = 1024;

type FileSource = Pick<Blob, 'size' | 'slice'>;
type Batch = Extract<ScanReply, { kind: 'scanBatch' }>;

function fileReader(file: FileSource) {
  if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new RangeError('Invalid IFC file size');
  const { FileReaderSync } = globalThis as typeof globalThis & {
    FileReaderSync?: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };
  };
  const reader = FileReaderSync && new FileReaderSync();
  return async (start: number, end: number) => {
    const blob = file.slice(start, end);
    const buf = reader ? reader.readAsArrayBuffer(blob) : await blob.arrayBuffer();
    if (buf.byteLength !== end - start) throw new Error(`Short IFC read at byte ${start}`);
    return new Uint8Array(buf);
  };
}

function appendIndex(index: EntityBlockIndex, maps: Set<number>, out: UnboundedScanChunk): void {
  if (index.blockCount + out.blockMinIds.length > MAX_BLOCKS) throw new RangeError('IFC block index budget exceeded');
  index.appendBatch(out.blockMinIds, out.blockMaxIds, out.blockStartLo, out.blockStartHi, out.blockLens);
  for (const id of out.repMapIds) {
    maps.add(id);
    if (maps.size > MAX_MAPS) throw new RangeError('IFC representation map budget exceeded');
  }
}

/** A partial head is only for first paint. Never persist it as a full scan. */
export async function scoutFile(file: FileSource): Promise<ScoutResult> {
  const read = fileReader(file);
  const head = await read(0, Math.min(SCOUT_HEAD, file.size));
  const tailStart = Math.max(head.length, file.size - SCOUT_TAIL);
  // Include the three preceding bytes for a split \S\ directive without
  // treating them as part of the independently scanned tail.
  const tail = tailStart < file.size ? await read(tailStart - 3, file.size) : new Uint8Array();
  const units = detectUnitsFromHeadTail(head, tail.subarray(3), tail.subarray(0, 3));
  const preamble = readStepPreamble(head);
  const index = new EntityBlockIndex(256);
  const maps = new Set<number>();
  const ids: number[] = [];
  const voidKeys: number[] = [], voidVals: number[] = [], styleKeys: number[] = [], styleVals: number[] = [];
  const typeKeys: number[] = [], typeVals: number[] = [];
  const matKeys: number[] = [], matVals: number[] = [];
  const sum = [0, 0, 0];
  const placed = new GrowingBox(), drawn = new GrowingBox();
  let resolved = 0, far = 0;
  const scanner = new UnboundedStreamScanner(false);
  try {
    for (let offset = 0; offset < head.length; offset += WINDOW) {
      const out = scanner.pushChunk(head.subarray(offset, offset + WINDOW), offset, 0);
      appendIndex(index, maps, out);
      for (const key of out.voidKeys) voidKeys.push(key);
      for (const val of out.voidVals) voidVals.push(val);
      for (const key of out.styleKeys) styleKeys.push(key);
      for (const val of out.styleVals) styleVals.push(val);
      for (const key of out.typeKeys) typeKeys.push(key);
      for (const val of out.typeVals) typeVals.push(val);
      for (const key of out.matKeys) matKeys.push(key);
      for (const val of out.matVals) matVals.push(val);
      for (let i = 0; i < out.prodIds.length; i++) {
        ids.push(out.prodIds[i]!);
        if (out.prodUnresolvedParent[i]) continue;
        const at = [0, 1, 2].map(axis => out.prodWorldXyz[3 * i + axis]! * units.lengthScale);
        if (resolved < 256) at.forEach((coord, axis) => { sum[axis] = sum[axis]! + coord; });
        placed.add(at);
        const points = drawnAt(out, i, units.lengthScale);
        drawn.add(points?.min ?? at, points?.max ?? at);
        if (points?.far) far++;
        resolved++;
      }
    }
    appendIndex(index, maps, scanner.finish());
  } finally {
    freeWasmInstanceQuietly(scanner);
  }
  const n = Math.max(1, Math.min(resolved, 256));
  const needsShift = Math.hypot(...sum) / n > 10_000;
  const rtcZup: ScanFrame['rtcZup'] = needsShift ? [sum[0]! / n, sum[1]! / n, sum[2]! / n] : [0, 0, 0];
  const [x, y, z] = rtcZup;
  // The first view shows this box, and the tiles of the whole file follow the same rule.
  const { min, max } = placementsMislead(far, resolved) ? drawn : placed;
  const count = Math.min(ids.length, FIRST_PRODUCTS);
  const firstProductIds = new Uint32Array(count);
  for (let i = 0; i < count; i++) firstProductIds[i] = ids[Math.floor(i * ids.length / count)]!;
  return {
    ...units, preamble, rtcZup, needsShift, firstProductIds, blocks: index.finalize(),
    repMapIds: Uint32Array.from(maps),
    voidKeys: Uint32Array.from(voidKeys), voidVals: Uint32Array.from(voidVals),
    styleKeys: Uint32Array.from(styleKeys), styleVals: Uint32Array.from(styleVals),
    typeKeys: Uint32Array.from(typeKeys), typeVals: Uint32Array.from(typeVals),
    matKeys: Uint32Array.from(matKeys), matVals: Uint32Array.from(matVals),
    window0BoundsMin: resolved ? [min[0]! - x, min[2]! - z, y - max[1]!] : [-50, -50, -50],
    window0BoundsMax: resolved ? [max[0]! - x, max[2]! - z, y - min[1]!] : [50, 50, 50],
  };
}

/** Each next() permits at most one window, and the placements it refers to. The caller owns the yielded arrays. */
export async function* scanFile(
  file: FileSource,
  frame: ScanFrame,
): AsyncGenerator<Batch, ScanCompletePayload, void> {
  const read = fileReader(file);
  const index = new EntityBlockIndex();
  const maps = new Set<number>();
  const tiles = new TileGrouping(file.size, frame);
  const late = new LatePlacements(read);
  const spatial = new UnboundedSpatialTreeBuilder();
  const stripeHashes: string[] = [];
  let bytesScanned = 0, totalEntities = 0, oversizedIdCount = 0, truncatedRecordCount = 0;

  const send = (batch: Batch['batch']): Batch => ({ kind: 'scanBatch', batch, bytesScanned, totalEntities });

  /** The assignments that are final. Most are only known at the end. */
  function assign(products: ProductColumns): Batch[] {
    const batches = Array.from(tiles.add(products), send);
    if (tiles.tileCount > MAX_TILES) throw new RangeError('IFC tile metadata budget exceeded');
    return batches;
  }

  async function consume(out: UnboundedScanChunk, bytes: Uint8Array, start: number): Promise<Batch[]> {
    bytesScanned = start + bytes.length;
    totalEntities += out.entityCount;
    oversizedIdCount += out.oversizedIdCount;
    truncatedRecordCount += out.truncatedRecordCount;
    appendIndex(index, maps, out);
    spatial.addNodes(out.spatialNodeIds, out.spatialNodeKinds, out.spatialNodeElevations, out.spatialNodeNames);
    spatial.addAggregateEdges(out.aggParents, out.aggChildren);
    spatial.addStoreyCounts(out.spatialContainIds, out.spatialContainCounts);
    const assigned = assign(await late.take(out, bytes, start, index));
    const { guidHashLo, guidHashHi, guidIds, propKeys, propVals, typeKeys, typeVals,
      voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals } = out;
    return [send({ guidHashLo, guidHashHi, guidIds, propKeys, propVals, typeKeys, typeVals,
      voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals }), ...assigned];
  }

  const scanner = new UnboundedStreamScanner(false);
  try {
    for (let start = 0; start < file.size; start += WINDOW) {
      const end = Math.min(start + WINDOW, file.size);
      const bytes = await read(start, end);
      if (start % STRIPE_INTERVAL_BYTES === 0) stripeHashes.push(hashStripeSample(bytes));
      yield* await consume(scanner.pushChunk(bytes, start >>> 0, Math.floor(start / 2 ** 32)), bytes, start);
    }
    const tail = scanner.finish();
    if (tail.truncatedEof) throw new Error('Incomplete STEP file at end of scan');
    const batches = await consume(tail, new Uint8Array(), file.size);
    yield* batches.filter(({ batch }) => Object.values(batch).some(column => column.length));
  } finally {
    freeWasmInstanceQuietly(scanner);
  }
  const blocks = index.finalize();
  for await (const products of late.rest(index)) yield* assign(products);
  const { columns, ...grouped } = tiles.finish();
  for (const batch of columns) yield send(batch);
  return {
    totalEntities, oversizedIdCount, truncatedRecordCount, stripeHashes, knownRepMapIds: Uint32Array.from(maps), blocks,
    ...grouped, spatialTree: spatial.finalize(),
  };
}
