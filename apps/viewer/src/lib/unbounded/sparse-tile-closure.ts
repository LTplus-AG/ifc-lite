/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAPI } from '@ifc-lite/wasm';
import type { EntityBlockIndex, EntityBlockSpan } from './entity-block-index.js';
import type { OpfsStorageController } from './opfs-storage-session.js';
import { packVoidArgs } from './unbounded-mesher-pack.js';

const MAX_INSTALL = 4 * 1024 * 1024;
const MAX_READ = 64 * 1024 * 1024;
const MAX_IDS = 262_144;
const MAX_ROUNDS = 64;
const U32 = 2 ** 32;
export const DEFAULT_TILE_BLOCK_CACHE_BYTES = 24 * 1024 * 1024;

/** Bounded LRU cache of raw 256 KiB EntityBlockIndex blocks for one tile mesh. */
export class TileBlockCache {
  private readonly entries = new Map<number, Uint8Array>();
  private totalBytes = 0;

  constructor(private readonly maxBytes = DEFAULT_TILE_BLOCK_CACHE_BYTES) {}

  get(start: number, byteLength: number): Uint8Array | undefined {
    const hit = this.entries.get(start);
    if (!hit || hit.byteLength !== byteLength) return undefined;
    this.entries.delete(start);
    this.entries.set(start, hit);
    return hit;
  }

  set(start: number, bytes: Uint8Array): void {
    if (bytes.byteLength > this.maxBytes) return;
    const prev = this.entries.get(start);
    if (prev) {
      this.totalBytes -= prev.byteLength;
      this.entries.delete(start);
    }
    while (this.totalBytes + bytes.byteLength > this.maxBytes && this.entries.size > 0) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      const evicted = this.entries.get(oldest)!;
      this.entries.delete(oldest);
      this.totalBytes -= evicted.byteLength;
    }
    this.entries.set(start, bytes);
    this.totalBytes += bytes.byteLength;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

type SyncBlobReader = { readAsArrayBuffer(blob: Blob): ArrayBuffer };
function makeSyncBlobReader(): SyncBlobReader | null {
  const Ctor = (globalThis as { FileReaderSync?: new () => SyncBlobReader }).FileReaderSync;
  return typeof Ctor === 'function' ? new Ctor() : null;
}

export type SideData = ReturnType<OpfsStorageController['lookupTileSideData']>;
export type LookupSides = (sortedIds: Uint32Array) => Promise<SideData>;
export type TileSource = {
  file: Blob;
  index: EntityBlockIndex;
  lookup: LookupSides;
};

type Budget = { bytes: number; probes: { remaining: number } };

/** Scout lookups run on the mesher until OPFS has a committed full index. */
export function scoutLookup(columns: SideData): LookupSides {
  return async ids => {
    const targets = new Set(ids);
    function select(keys: Uint32Array, values: Uint32Array) {
      const k: number[] = [], v: number[] = [];
      for (let i = 0; i < keys.length; i++) {
        if (!targets.has(keys[i]!)) continue;
        if (k.length >= MAX_IDS) throw new RangeError('IFC scout side-data budget exceeded');
        k.push(keys[i]!);
        v.push(values[i]!);
      }
      return [Uint32Array.from(k), Uint32Array.from(v)] as const;
    }
    const [voidKeys, voidVals] = select(columns.voidKeys, columns.voidVals);
    const [styleKeys, styleVals] = select(columns.styleKeys, columns.styleVals);
    const [matKeys, matVals] = select(columns.matKeys, columns.matVals);
    const [typeKeys, typeVals] = select(columns.typeKeys, columns.typeVals);
    const [wholeKeys, wholeVals] = select(columns.wholeKeys, columns.wholeVals);
    return {
      voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals, typeKeys, typeVals, wholeKeys, wholeVals,
    };
  };
}

function addPairs(to: Map<number, number[]>, keys: Uint32Array, values: Uint32Array): void {
  for (let i = 0; i < keys.length; i++) {
    const list = to.get(keys[i]!);
    if (list) list.push(values[i]!); else to.set(keys[i]!, [values[i]!]);
  }
}

/**
 * The openings that cut each product: its own and those of every whole above
 * it (#845), each once and ascending, as the full prepass orders them. A whole
 * only lends its openings and never joins the tile. Beyond a limit this throws,
 * so the batch is split and a lone product is reported as failed.
 */
async function collectVoids(products: ReadonlySet<number>, own: SideData, lookup: LookupSides) {
  const openingsOf = new Map<number, number[]>(), wholesOf = new Map<number, number[]>();
  const known = new Set(products);
  let sides = own;
  for (let level = 0; ; level++) {
    addPairs(openingsOf, sides.voidKeys, sides.voidVals);
    addPairs(wholesOf, sides.wholeKeys, sides.wholeVals);
    const above = new Set(sides.wholeVals);
    for (const whole of above) if (known.has(whole)) above.delete(whole);
    if (above.size === 0) break;
    for (const whole of above) known.add(whole);
    if (level >= MAX_ROUNDS || known.size > MAX_IDS) throw new RangeError('IFC tile dependency budget exceeded');
    sides = await lookup(Uint32Array.from(above).sort());
  }
  const hosts: number[] = [], openings: number[] = [];
  let remaining = MAX_IDS;
  for (const product of products) {
    const cuts = new Set<number>();
    // Iterating a Set also visits what the loop adds, and a cycle adds nothing new.
    const chain = new Set([product]);
    for (const host of chain) {
      const wholes = wholesOf.get(host) ?? [], lent = openingsOf.get(host) ?? [];
      remaining -= wholes.length + lent.length;
      if (remaining < 0) throw new RangeError('IFC tile dependency budget exceeded');
      for (const whole of wholes) chain.add(whole);
      for (const opening of lent) cuts.add(opening);
    }
    for (const opening of [...cuts].sort((a, b) => a - b)) {
      hosts.push(product);
      openings.push(opening);
    }
  }
  return packVoidArgs(products, Uint32Array.from(hosts), Uint32Array.from(openings));
}

// sparseExpand already returns ascending IDs. Preserve that buffer on the
// normal path and sort a private copy only if a caller supplied an inversion.
function orderedIds(ids: Uint32Array): Uint32Array {
  for (let i = 1; i < ids.length; i++) {
    if (ids[i]! < ids[i - 1]!) return ids.slice().sort();
  }
  return ids;
}

type CoalescedRead = { start: number; byteLength: number; blocks: EntityBlockSpan[] };
type PlannedSparseReads = {
  cached: Array<{ block: EntityBlockSpan; bytes: Uint8Array }>;
  reads: CoalescedRead[];
};

/**
 * Shared cached/coalesced block planner used by both `sparseReads` and
 * `installTileClosure`. Never splits a STEP record at a byte limit; cache hits
 * skip file I/O and do not burn `budget.bytes`.
 */
function planSparseReads(
  index: EntityBlockIndex,
  ids: Uint32Array,
  budget: Budget,
  blockCache?: TileBlockCache,
): PlannedSparseReads {
  const cached: Array<{ block: EntityBlockSpan; bytes: Uint8Array }> = [];
  const uniqueMisses = new Map<number, EntityBlockSpan>();
  const seenBlocks = new Set<number>();
  for (const block of index.findSpansForSortedIds(orderedIds(ids), budget.probes)) {
    if (seenBlocks.has(block.start)) continue;
    seenBlocks.add(block.start);
    if (block.byteLength > MAX_INSTALL) throw new RangeError('IFC record span exceeds 4 MiB');
    const hit = blockCache?.get(block.start, block.byteLength);
    if (hit) {
      cached.push({ block, bytes: hit });
      continue;
    }
    budget.bytes -= block.byteLength;
    if (budget.bytes < 0) throw new RangeError('IFC tile read budget exceeded');
    uniqueMisses.set(block.start, block);
  }
  const reads: CoalescedRead[] = [];
  for (const block of [...uniqueMisses.values()].sort((a, b) => a.start - b.start)) {
    const prev = reads.at(-1);
    const gap = prev && block.start - (prev.start + prev.byteLength);
    if (prev && gap !== undefined && gap >= 0 && gap <= Math.min(65536, budget.bytes)
      && prev.byteLength + gap + block.byteLength <= MAX_INSTALL) {
      prev.byteLength += gap + block.byteLength;
      prev.blocks.push(block);
      budget.bytes -= gap;
    } else {
      reads.push({ start: block.start, byteLength: block.byteLength, blocks: [block] });
    }
  }
  return { cached, reads };
}

const CLOSURE_LIMIT_PATTERN = /^(?:IFC (?:tile (?:read|dependency|inverse edge|side-data)|block lookup|scout side-data) budget exceeded|IFC record span exceeds )/;

/** Shared classifier for recoverable per-batch closure or record-size limit messages. */
export function isRecoverableClosureLimitMessage(message: string): boolean {
  return CLOSURE_LIMIT_PATTERN.test(message);
}

/** True when a batch failure hit a per-batch closure/record limit (safe to split and isolate). */
export function isRecoverableClosureLimitError(error: unknown): boolean {
  return error instanceof RangeError && isRecoverableClosureLimitMessage(error.message);
}

/** Unlike coalesceSpansForSortedIds, never split a STEP record at a byte limit. */
export function sparseReads(index: EntityBlockIndex, ids: Uint32Array, budget: Budget): EntityBlockSpan[] {
  return planSparseReads(index, ids, budget).reads.map(({ start, byteLength }) => ({ start, byteLength }));
}

/**
 * Walk one batch using explicit inverse roots. Each round asks OPFS for
 * inverse edges of *newly reached* items, including nested materials.
 * Fetch associations last so their other RelatedObjects never join the tile.
 */
export async function installTileClosure(
  api: IfcAPI,
  source: TileSource,
  products: Uint32Array,
  blockCache: TileBlockCache = new TileBlockCache(),
) {
  const budget = { bytes: MAX_READ, probes: { remaining: 262_144 } };
  const syncReader = makeSyncBlobReader();
  const seen = new Set<number>();
  const associations = new Set<number>();
  let missingCount = 0;
  const empty = new Uint32Array();
  let voids = packVoidArgs(new Set(), empty, empty);
  let frontier = Uint32Array.from(new Set(products)).sort();
  let remainingEdges = MAX_IDS;

  async function lookup(ids: Uint32Array): Promise<SideData> {
    const sides = await source.lookup(ids);
    remainingEdges -= sides.styleKeys.length + sides.matKeys.length + sides.voidKeys.length + sides.typeKeys.length
      + sides.wholeKeys.length;
    if (remainingEdges < 0) throw new RangeError('IFC tile inverse edge budget exceeded');
    return sides;
  }

  async function readSlice(start: number, end: number): Promise<Uint8Array> {
    if (!Number.isSafeInteger(end) || end > source.file.size) throw new RangeError('IFC span outside source');
    const blob = source.file.slice(start, end);
    const buf = syncReader ? syncReader.readAsArrayBuffer(blob) : await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.length !== end - start) throw new Error('Short IFC tile read');
    return bytes;
  }

  async function install(ids: Uint32Array): Promise<void> {
    const wanted = api.sparseExpand(ids, 0);
    if (wanted.length === 0) return;
    const { cached, reads } = planSparseReads(source.index, wanted, budget, blockCache);
    for (const { block, bytes } of cached) {
      api.sparseInstallFiltered(bytes, wanted, block.start >>> 0, Math.floor(block.start / U32));
    }
    for (const span of reads) {
      const bytes = await readSlice(span.start, span.start + span.byteLength);
      api.sparseInstallFiltered(bytes, wanted, span.start >>> 0, Math.floor(span.start / U32));
      if (span.blocks.length === 1 && span.blocks[0]!.byteLength === bytes.byteLength) {
        blockCache.set(span.start, bytes);
      } else {
        for (const b of span.blocks) {
          const rel = b.start - span.start;
          blockCache.set(b.start, bytes.slice(rel, rel + b.byteLength));
        }
      }
    }
    const dangling = api.sparseExpand(wanted, 0);
    if (dangling.length) {
      missingCount += dangling.length;
      api.sparseMarkAbsent(dangling);
    }
  }

  for (let round = 0; frontier.length; round++) {
    if (round >= MAX_ROUNDS || seen.size + frontier.length > MAX_IDS) {
      throw new RangeError('IFC tile dependency budget exceeded');
    }
    for (const id of frontier) seen.add(id);
    const sides = await lookup(frontier);
    const next = new Set<number>();
    const enqueue = (id: number) => {
      if (!seen.has(id)) next.add(id);
      if (seen.size + next.size > MAX_IDS) throw new RangeError('IFC tile dependency budget exceeded');
    };
    if (round === 0) {
      voids = await collectVoids(seen, sides, lookup);
      for (const opening of voids.openingIds) enqueue(opening);
    }
    // The prepass reads RelatingType by ID. Query its material without
    // walking type geometry or other occurrences of a shared type.
    if (sides.typeVals.length) {
      const types = await lookup(Uint32Array.from(new Set(sides.typeVals)).sort());
      for (const select of types.matVals) enqueue(select);
      for (const relation of types.styleVals) associations.add(relation);
    }
    const owners = new Set(sides.matKeys);
    for (const occurrence of sides.typeKeys) owners.add(occurrence);
    for (const select of sides.matVals) enqueue(select);
    for (let i = 0; i < sides.styleKeys.length; i++) {
      const referrer = sides.styleVals[i]!;
      if (owners.has(sides.styleKeys[i]!)) associations.add(referrer);
      else enqueue(referrer);
    }
    await install(frontier);
    for (const id of api.sparseExpand(frontier, 0xffffffff)) enqueue(id);
    frontier = Uint32Array.from(next).sort();
  }
  if (associations.size) await install(Uint32Array.from(associations).sort());
  return { voids, missingCount };
}
