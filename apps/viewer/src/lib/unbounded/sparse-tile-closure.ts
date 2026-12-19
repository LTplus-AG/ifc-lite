/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAPI } from '@ifc-lite/wasm';
import type { EntityBlockIndex, EntityBlockSpan } from './entity-block-index.js';
import type { OpfsStorageController } from './opfs-storage-session.js';
import { SparseBlockRanges } from './sparse-block-ranges.js';
import { packVoidArgs } from './unbounded-mesher-pack.js';

const MAX_INSTALL = 4 * 1024 * 1024;
const MAX_READ = 64 * 1024 * 1024;
const MAX_IDS = 65_536;
const MAX_ROUNDS = 64;
const U32 = 2 ** 32;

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
    return { voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals, typeKeys, typeVals };
  };
}

// sparseExpand already returns ascending IDs. Preserve that buffer on the
// normal path and sort a private copy only if a caller supplied an inversion.
function orderedIds(ids: Uint32Array): Uint32Array {
  for (let i = 1; i < ids.length; i++) {
    if (ids[i]! < ids[i - 1]!) return ids.slice().sort();
  }
  return ids;
}

interface SparseRead extends EntityBlockSpan {
  learn?: EntityBlockSpan[];
}

/** Unlike coalesceSpansForSortedIds, never split a STEP record at a byte limit. */
export function sparseReads(
  index: EntityBlockIndex, ids: Uint32Array, budget: Budget, ranges?: SparseBlockRanges,
): SparseRead[] {
  const sorted = orderedIds(ids);
  const seen = new Set<number>();
  const selected: EntityBlockSpan[] = [];
  const learn = new Set<EntityBlockSpan>();
  for (const block of index.findSpansForSortedIds(sorted, budget.probes)) {
    if (block.byteLength > MAX_INSTALL) throw new RangeError('IFC record span exceeds 4 MiB');
    if (seen.has(block.start)) continue;
    seen.add(block.start);
    if (ranges?.canLearn(block)) learn.add(block);
    for (const part of ranges?.select(block, sorted, budget.probes) ?? [block]) {
      budget.bytes -= part.byteLength;
      if (budget.bytes < 0) throw new RangeError('IFC tile read budget exceeded');
      selected.push(part);
    }
  }
  const reads: SparseRead[] = [];
  for (const block of selected.sort((a, b) => a.start - b.start)) {
    const prev = reads.at(-1);
    const gap = prev && block.start - (prev.start + prev.byteLength);
    if (prev && gap !== undefined && gap >= 0 && gap <= Math.min(65536, budget.bytes)
      && prev.byteLength + gap + block.byteLength <= MAX_INSTALL) {
      prev.byteLength += gap + block.byteLength;
      budget.bytes -= gap;
    } else {
      // Coalescing must not enlarge a cached range or a block to be learned.
      reads.push({ start: block.start, byteLength: block.byteLength });
    }
    if (learn.has(block)) (reads.at(-1)!.learn ??= []).push(block);
  }
  return reads;
}

/**
 * Walk one batch using explicit inverse roots. Each round asks OPFS for
 * inverse edges of *newly reached* items, including nested materials.
 * Fetch associations last so their other RelatedObjects never join the tile.
 */
export async function installTileClosure(
  api: Pick<IfcAPI, 'sparseExpand' | 'sparseInstallFiltered' | 'sparseMarkAbsent' | 'scanEntityIndexShard'>,
  source: TileSource, products: Uint32Array, ranges = new SparseBlockRanges(),
) {
  const budget = { bytes: MAX_READ, probes: { remaining: 262_144 } };
  const seen = new Set<number>();
  const associations = new Set<number>();
  let missingCount = 0;
  const empty = new Uint32Array();
  let voids = packVoidArgs(new Set(), empty, empty);
  let frontier = Uint32Array.from(new Set(products)).sort();
  let remainingEdges = MAX_IDS;

  async function lookup(ids: Uint32Array): Promise<SideData> {
    const sides = await source.lookup(ids);
    remainingEdges -= sides.styleKeys.length + sides.matKeys.length + sides.voidKeys.length + sides.typeKeys.length;
    if (remainingEdges < 0) throw new RangeError('IFC tile inverse edge budget exceeded');
    return sides;
  }

  async function install(ids: Uint32Array): Promise<void> {
    const wanted = api.sparseExpand(ids, 0);
    for (const { start, byteLength, learn } of sparseReads(source.index, wanted, budget, ranges)) {
      const end = start + byteLength;
      if (!Number.isSafeInteger(end) || end > source.file.size) throw new RangeError('IFC span outside source');
      const bytes = new Uint8Array(await source.file.slice(start, end).arrayBuffer());
      if (bytes.length !== byteLength) throw new Error('Short IFC tile read');
      api.sparseInstallFiltered(bytes, wanted, start >>> 0, Math.floor(start / U32));
      // Only validated, complete original blocks can refine later frontiers.
      for (const block of learn ?? []) {
        const offset = block.start - start;
        ranges.learn(api, block.start, bytes.subarray(offset, offset + block.byteLength));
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
      voids = packVoidArgs(seen, sides.voidKeys, sides.voidVals);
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
