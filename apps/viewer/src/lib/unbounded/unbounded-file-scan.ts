/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { freeWasmInstanceQuietly } from '@ifc-lite/geometry';
import { UnboundedStreamScanner, type UnboundedScanChunk } from '@ifc-lite/wasm';
import { shadowedRecords, type RecordRange } from './duplicate-records.js';
import { EntityBlockIndex, type SerializedEntityBlocks } from './entity-block-index.js';
import { FirstProducts } from './first-products.js';
import { UnusableLengthUnitError } from './length-unit-refusal.js';
import { type ProductUnits, type UnitScales } from './project-unit-classes.js';
import { planScoutedUnits } from './project-unit-plan.js';
import { MAX_REPLAY_UNIT_IDS, resolveReplayUnits } from './replay-unit-decode.js';
import { maskScoutHead, type ShadowedRecordMask } from './shadowed-record-file.js';
import { readStepPreamble } from './step-record-decode.js';
import { collectUnitRecords, unitsOfRecords } from './step-unit-decode.js';
import { LatePlacements, pick, type ProductColumns } from './unbounded-late-placements.js';
import { MAX_BLOCKS, MAX_MAPS, MAX_TILES, type ScanCompletePayload, type ScanFrame, type ScanReply, type ScoutResult } from './unbounded-scan-protocol.js';
import { UnboundedSpatialTreeBuilder } from './unbounded-spatial-tree.js';
import { hashStripeSample, STRIPE_INTERVAL_BYTES } from './unbounded-stripe-hash.js';
import { DrawnBoundsTracker, drawnAt, GrowingBox, placementsMislead } from './unbounded-drawn-bounds.js';
import { MAX_ASIDE, MisplacedProducts } from './unbounded-misplaced-products.js';
import { SpatialTileBinner } from './unbounded-tile-binning.js';

const WINDOW = 8 * 1024 * 1024;
const SCOUT_HEAD = 2 * WINDOW;
const SCOUT_TAIL = WINDOW / 2;
const FIRST_PRODUCTS = 1024;

type FileSource = Pick<Blob, 'size' | 'slice'>;
type Batch = Extract<ScanReply, { kind: 'scanBatch' }>;

export function fileReader(file: FileSource, onRead?: () => void) {
  if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new RangeError('Invalid IFC file size');
  const { FileReaderSync } = globalThis as typeof globalThis & {
    FileReaderSync?: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };
  };
  const reader = FileReaderSync && new FileReaderSync();
  return async (start: number, end: number) => {
    const blob = file.slice(start, end);
    const buf = reader ? reader.readAsArrayBuffer(blob) : await blob.arrayBuffer();
    if (buf.byteLength !== end - start) throw new Error(`Short IFC read at byte ${start}`);
    onRead?.();
    return new Uint8Array(buf);
  };
}

function appendIndex(index: EntityBlockIndex, maps: Set<number>, out: UnboundedScanChunk): void {
  index.appendBatch(out.blockMinIds, out.blockMaxIds, out.blockStartLo, out.blockStartHi, out.blockLens);
  for (const id of out.repMapIds) {
    maps.add(id);
    if (maps.size > MAX_MAPS) throw new RangeError('IFC representation map budget exceeded');
  }
}

async function scoutWindows(file: FileSource) {
  const read = fileReader(file);
  const head = await read(0, Math.min(SCOUT_HEAD, file.size));
  const tailStart = Math.max(head.length, file.size - SCOUT_TAIL);
  // Include the three preceding bytes for a split \S\ directive without
  // treating them as part of the independently scanned tail.
  const tail = tailStart < file.size ? await read(tailStart - 3, file.size) : new Uint8Array();
  return { head, tail };
}

/** A partial head is only for first paint. Never persist it as a full scan. */
export async function scoutFile(file: FileSource): Promise<ScoutResult> {
  const { head, tail } = await scoutWindows(file);
  const first = await scanScoutHead(head, tail), { scout, joinedBlocks } = first;
  if (scout.blocks.disjoint && !joinedBlocks) {
    if (scout.lengthUnitRefused && head.length === file.size) throw new UnusableLengthUnitError();
    return scoutProjects(head, tail, first);
  }
  const seen = new Set<number>();
  const ranges: RecordRange[] = [];
  for await (const range of shadowedRecords(scout.blocks, async (lo, hi) => head.subarray(lo, hi), id => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }, 'first', joinedBlocks)) ranges.push(range);
  if (!ranges.length) return scoutProjects(head, tail, first);
  const mask = maskScoutHead(head, ranges);
  return { ...await scoutProjects(head, tail, await scanScoutHead(head, tail)), shadowedRecords: mask };
}

type ScoutScan = Awaited<ReturnType<typeof scanScoutHead>>;

/**
 * With projects in different units (#14634), only products that the start and the end of the file place in one of them are
 * measured and shown: of any other, nobody knows yet how large it is. A file with one project costs one comparison.
 */
async function scoutProjects(head: Uint8Array, tail: Uint8Array, { scout, projectIds, found }: ScoutScan): Promise<ScoutResult> {
  if (projectIds.size < 2 || projectIds.size > MAX_REPLAY_UNIT_IDS || scout.lengthUnitRefused || scout.lengthUnitPending) return scout;
  const nothing: ScoutResult = { ...scout, firstProductIds: new Uint32Array(), window0BoundsMin: [-50, -50, -50], window0BoundsMax: [50, 50, 50] };
  let units: ProductUnits | null | undefined;
  try {
    units = await planScoutedUnits({
      head, tail: tail.subarray(3), preceding: tail.subarray(0, 3), blocks: scout.blocks, unitRecords: found.unitRecs,
    }, [...projectIds], scout);
  } catch (error) {
    console.warn('[unbounded-scan] could not tell the projects of the preview apart; the full scan tries again:', error);
    return nothing;
  }
  if (!units) return scout;
  const { schema, lengthScale, planeAngleToRadians, unitReports = [] } = scout;
  const own = await scanScoutHead(head, tail, {
    products: units, whole: !tail.length, units: { schema, lengthScale, planeAngleToRadians, unitReports, lengthUnitRefused: false },
  });
  return own.resolved ? { ...own.scout, projectUnits: units.table() } : nothing;
}

/** The origin for a scan with these units: the one of the scout is the mean of places that were read in the unit of one project. */
export async function originForUnits(file: FileSource, mask: ShadowedRecordMask | undefined, products: ProductUnits | undefined, scales: UnitScales) {
  const head = await fileReader(file)(0, Math.min(SCOUT_HEAD, file.size));
  if (mask) await mask.apply(head, 0);
  const { scout: { rtcZup, needsShift } } = await scanScoutHead(head, new Uint8Array(), {
    products, whole: true, units: { ...scales, schema: '', unitReports: [], lengthUnitRefused: false },
  });
  return { rtcZup, needsShift };
}

async function* scoutUnitSeeds(file: FileSource): AsyncGenerator<number> {
  const { head, tail } = await scoutWindows(file);
  const { unitRecs } = collectUnitRecords(head, tail.subarray(3), tail.subarray(0, 3));
  for (const [id, { upperType }] of unitRecs) {
    if (upperType !== 'IFCPROJECT' && upperType !== 'IFCMEASUREWITHUNIT') yield id;
  }
}

export async function replayUnits(
  file: FileSource, mask: ShadowedRecordMask | undefined, blocks: SerializedEntityBlocks, projectIds: ReadonlySet<number>,
  onRead?: () => void,
) {
  const read = fileReader(file, onRead);
  return resolveReplayUnits(projectIds, () => scoutUnitSeeds(file), blocks,
    mask ? async (start, end) => mask.apply(await read(start, end), start) : read);
}

/** `own` has the unit of each product, and with `whole` also for those that no relation names. */
async function scanScoutHead(
  head: Uint8Array, tail: Uint8Array, own?: { products?: ProductUnits; whole: boolean; units: ReturnType<typeof unitsOfRecords> },
) {
  const found = own ? { unitRecs: new Map(), schema: '' } : collectUnitRecords(head, tail.subarray(3), tail.subarray(0, 3));
  const { lengthUnitRefused, ...units } = own?.units ?? unitsOfRecords(found, tail.length <= 3);
  const known = (id: number) => !own?.products || own.whole || own.products.isOwned(id);
  const preamble = readStepPreamble(head);
  const index = new EntityBlockIndex(256, MAX_BLOCKS);
  const maps = new Set<number>();
  const ids: number[] = [];
  // Those at the end of the file count too.
  const projectIds = new Set<number>([...found.unitRecs.values()].flatMap(({ upperType, expressId }) => upperType === 'IFCPROJECT' ? expressId : []));
  const voidKeys: number[] = [], voidVals: number[] = [], styleKeys: number[] = [], styleVals: number[] = [];
  const typeKeys: number[] = [], typeVals: number[] = [];
  const matKeys: number[] = [], matVals: number[] = [];
  const sum = [0, 0, 0];
  const placed = new GrowingBox(), drawn = new GrowingBox();
  let resolved = 0, far = 0;
  const late = new LatePlacements(async (lo, hi) => head.subarray(lo, hi));
  function observe(products: ProductColumns) {
    const out = own?.products?.inFrameUnits(products) ?? products;
    for (let i = 0; i < out.prodIds.length; i++) {
      if (out.prodUnresolvedParent[i] || !known(out.prodIds[i]!)) continue;
      const at = [
        out.prodWorldXyz[3 * i]! * units.lengthScale,
        out.prodWorldXyz[3 * i + 1]! * units.lengthScale,
        out.prodWorldXyz[3 * i + 2]! * units.lengthScale,
      ];
      if (resolved < 256) {
        sum[0] = sum[0]! + at[0]!;
        sum[1] = sum[1]! + at[1]!;
        sum[2] = sum[2]! + at[2]!;
      }
      placed.add(at);
      const points = drawnAt(out, i, units.lengthScale);
      drawn.add(points?.min ?? at, points?.max ?? at);
      if (points?.far) far++;
      resolved++;
    }
  }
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
      for (const id of out.prodIds) if (known(id)) ids.push(id);
      for (const id of out.projectIds) if (projectIds.size <= MAX_REPLAY_UNIT_IDS) projectIds.add(id);
      observe(out);
      late.deferPoints(out);
    }
    const last = scanner.finish();
    appendIndex(index, maps, last);
    for (const id of last.projectIds) if (projectIds.size <= MAX_REPLAY_UNIT_IDS) projectIds.add(id);
  } finally {
    freeWasmInstanceQuietly(scanner);
  }
  const blocks = index.finalize();
  for await (const products of late.rest(index)) observe(products);
  const n = Math.max(1, Math.min(resolved, 256));
  const needsShift = Math.hypot(...sum) / n > 10_000;
  const rtcZup: ScanFrame['rtcZup'] = needsShift ? [sum[0]! / n, sum[1]! / n, sum[2]! / n] : [0, 0, 0];
  const [x, y, z] = rtcZup;
  // The first view frames drawn points when placements do not reflect where objects sit (#14545).
  const { min, max } = placementsMislead(far, resolved) ? drawn : placed;
  const count = Math.min(ids.length, FIRST_PRODUCTS);
  const firstProductIds = new Uint32Array(count);
  for (let i = 0; i < count; i++) firstProductIds[i] = ids[Math.floor(i * ids.length / count)]!;
  const scout: ScoutResult = {
    ...units, ...(lengthUnitRefused && { lengthUnitRefused: true as const }),
    preamble, rtcZup, needsShift, firstProductIds, blocks,
    repMapIds: Uint32Array.from(maps),
    voidKeys: Uint32Array.from(voidKeys), voidVals: Uint32Array.from(voidVals),
    styleKeys: Uint32Array.from(styleKeys), styleVals: Uint32Array.from(styleVals),
    typeKeys: Uint32Array.from(typeKeys), typeVals: Uint32Array.from(typeVals),
    matKeys: Uint32Array.from(matKeys), matVals: Uint32Array.from(matVals),
    window0BoundsMin: resolved ? [min[0]! - x, min[2]! - z, y - max[1]!] : [-50, -50, -50],
    window0BoundsMax: resolved ? [max[0]! - x, max[2]! - z, y - min[1]!] : [50, 50, 50],
  };
  return { scout, joinedBlocks: index.mergeCount > 0, projectIds, found, resolved };
}

/** Each next() permits at most one window, and the placements it refers to. The caller owns the yielded arrays. */
export async function* scanFile(
  file: FileSource,
  frame: ScanFrame,
  maxBlocks = MAX_BLOCKS,
  mask?: ShadowedRecordMask,
  projectIds?: Set<number>,
  maxAside = MAX_ASIDE,
  /** With projects in different units: each product in its own. `frame` has the units of the first one. */
  units?: ProductUnits,
): AsyncGenerator<Batch, ScanCompletePayload, void> {
  const readRaw = fileReader(file);
  const read = mask
    ? async (start: number, end: number) => mask.apply(await readRaw(start, end), start)
    : readRaw;
  const index = new EntityBlockIndex(4096, maxBlocks);
  const maps = new Set<number>();
  const binner = new SpatialTileBinner(file.size);
  const drawn = new DrawnBoundsTracker(frame), misplaced = new MisplacedProducts(frame, maxAside);
  const firsts = mask ? undefined : new FirstProducts();
  const late = new LatePlacements(read);
  const spatial = new UnboundedSpatialTreeBuilder();
  const [effRtcX, effRtcY, effRtcZ] = frame.needsShift ? frame.rtcZup : [0, 0, 0];
  const stripeHashes: string[] = [];
  let totalEntities = 0, bytesScanned = 0, oversizedIdCount = 0, truncatedRecordCount = 0;

  function withinBudget<T>(tile: T): T {
    if (binner.tileCount > MAX_TILES) throw new RangeError('IFC tile metadata budget exceeded');
    return tile;
  }

  function byPlacement({ prodIds, prodRgba8, prodWorldXyz, prodUnresolvedParent }: ProductColumns) {
    return withinBudget(binner.assignBatch({
      prodIds, prodRgba8, prodWorldXyz, prodUnresolvedParent, lengthScale: frame.lengthScale, effRtcX, effRtcY, effRtcZ,
    }));
  }

  function assign(found: ProductColumns) {
    // Here once, before anything measures them: products set aside come back in the units of the frame.
    const products = units?.inFrameUnits(found) ?? found;
    const far = drawn.observe(products);
    return drawn.misled ? byPlacement(misplaced.take(products, far)) : displacedByPlacement(products, far);
  }

  function displacedByPlacement(products: ProductColumns, far: Iterable<number>) {
    const tile = byPlacement(products);
    for (const row of far) drawn.displace(tile.tileKeys[row]!);
    return tile;
  }

  /** The products set aside so far, or at the end of the scan all that are left. */
  function* assignAside(rest: boolean): Generator<Batch, void, void> {
    if (!rest && !misplaced.full) return;
    // Only a few after all: they go where they would have gone without waiting.
    const tiles = drawn.misled ? [withinBudget(misplaced.group(binner))] : misplaced.release().map(products => displacedByPlacement(products, products.prodIds.keys()));
    for (const batch of tiles) if (batch.tileKeys.length) yield { kind: 'scanBatch', batch, bytesScanned, totalEntities };
  }

  async function consume(out: UnboundedScanChunk, bytes: Uint8Array, start: number) {
    totalEntities += out.entityCount;
    oversizedIdCount += out.oversizedIdCount;
    truncatedRecordCount += out.truncatedRecordCount;
    appendIndex(index, maps, out);
    if (projectIds) for (const id of out.projectIds) {
      // Keep one excess root so replay can report a budget failure if it needs it.
      if (projectIds.size > MAX_REPLAY_UNIT_IDS) break;
      projectIds.add(id);
    }
    // A storey that no relation names is in the units of the first project, like a product.
    if (units) for (const id of out.spatialNodeIds) units.classOf(id);
    spatial.addNodes(out.spatialNodeIds, out.spatialNodeKinds, out.spatialNodeElevations, out.spatialNodeNames);
    spatial.addAggregateEdges(out.aggParents, out.aggChildren);
    spatial.addStoreyCounts(out.spatialContainIds, out.spatialContainCounts);
    // In the order of the file, so before some products have to wait for their placement.
    if (firsts) {
      const rows = firsts.rows(out.prodIds);
      if (rows.length < out.prodIds.length) Object.assign(out, pick(out, rows));
    }
    const tile = assign(await late.take(out, bytes, start, index));
    const { guidHashLo, guidHashHi, guidIds, propKeys, propVals, typeKeys, typeVals,
      voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals } = out;
    return { guidHashLo, guidHashHi, guidIds, propKeys, propVals, typeKeys, typeVals,
      voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals, ...tile };
  }

  const scanner = new UnboundedStreamScanner(false);
  try {
    for (let start = 0; start < file.size; start += WINDOW) {
      const end = Math.min(start + WINDOW, file.size);
      const bytes = await readRaw(start, end);
      if (start % STRIPE_INTERVAL_BYTES === 0) stripeHashes.push(hashStripeSample(bytes));
      if (mask) await mask.apply(bytes, start);
      const batch = await consume(scanner.pushChunk(bytes, start >>> 0, Math.floor(start / 2 ** 32)), bytes, start);
      bytesScanned = end;
      yield { kind: 'scanBatch', batch, bytesScanned, totalEntities };
      yield* assignAside(false);
    }
    const tail = scanner.finish();
    if (tail.truncatedEof) throw new Error('Incomplete STEP file at end of scan');
    const batch = await consume(tail, new Uint8Array(), file.size);
    if (Object.values(batch).some(column => column.length)) {
      yield { kind: 'scanBatch', batch, bytesScanned, totalEntities };
    }
  } finally {
    freeWasmInstanceQuietly(scanner);
  }
  const blocks = index.finalize();
  for await (const products of late.rest(index)) {
    yield { kind: 'scanBatch', batch: assign(products), bytesScanned, totalEntities };
    yield* assignAside(false);
  }
  yield* assignAside(true);
  const { tiles, boundsMinYup, boundsMaxYup } = drawn.resolve(binner);
  return {
    totalEntities, oversizedIdCount, truncatedRecordCount, totalProducts: binner.totalProducts,
    stripeHashes, knownRepMapIds: Uint32Array.from(maps), blocks, tiles, joinedBlocks: index.mergeCount > 0,
    boundsMinYup, boundsMaxYup,
    spatialTree: spatial.finalize(),
  };
}
