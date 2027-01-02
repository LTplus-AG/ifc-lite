/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Source referencers of a few ids, read from the bytes instead of from a full
 * inverse graph (#15459). A block-compressed source with a reference filter
 * inflates only the blocks that may name the id. Uncompressed (resident)
 * sources build and reuse the full reverse index straight away.
 */

import { sourceBlockStats, sourceCandidateRefBlocks, type IfcSourceBytes } from '@ifc-lite/parser';
import type { CompleteEntityIndex } from './entity-iteration.js';
import { collectRefsInByteRange } from './reference-byte-scan.js';
import {
  compareRecords,
  findEnclosingRecord,
  idMatchesScope,
  isAsciiSpace,
  prepareParts,
  recordKey,
  type NormalizedClassScope,
  type ResolvedSourceRecord,
} from './edit-ownership-index.js';

/** Stop at the first holder in `scope` other than `knownHolderId`: enough to answer "is it shared?". */
export interface EarlyStopSpec {
  readonly knownHolderId: number;
  readonly scope?: NormalizedClassScope;
}

export interface TargetedLookupResult {
  /** Every source referencer of each id read to the end, of any class, in `CompleteEntityIndex` order. */
  readonly complete: ReadonlyMap<number, readonly ResolvedSourceRecord[]>;
  /** The holder that stopped each other id. */
  readonly earlyWitnesses: ReadonlyMap<number, number>;
  /** What the read cost, as a share of the cost after which one full inverse is the cheaper answer. */
  readonly spent: number;
}

/** Passes over bytes at hand that cost about as much as one full inverse. Inflating the file once costs as much too. */
const FREE_PASSES = 4;
const HASH = 0x23, ZERO = 0x30, NINE = 0x39, EQ = 0x3d;

/** Whether `source` can be read by id: it is block-compressed with a reference filter.
 * Uncompressed (resident) sources build and reuse the full reverse index straight away (#15459). */
export function canReadById(source: IfcSourceBytes): boolean {
  // A partial test store may have no source at all.
  return Boolean(source && !source.isResident && sourceCandidateRefBlocks(source, 1) !== null);
}

/** Look up `targets` on a block-compressed source with a reference filter. Null on resident or unfiltered sources. */
export function lookupSourceRefs(
  source: IfcSourceBytes,
  index: CompleteEntityIndex,
  targets: ReadonlyMap<number, EarlyStopSpec | undefined>,
): TargetedLookupResult | null {
  if (!source || source.isResident || targets.size !== 1) return null;
  const [firstTarget] = targets.keys();
  const filtered = sourceCandidateRefBlocks(source, firstTarget);
  if (filtered === null) return null;
  const { blockSize, blocks } = filtered;

  const inflated = (): number => sourceBlockStats(source)?.counters.bytesInflated ?? 0;
  const inflatedBefore = inflated();
  const prepared = prepareParts(index);
  const active = new Map(targets);
  const found = new Map<number, Map<number, ResolvedSourceRecord>>();
  const earlyWitnesses = new Map<number, number>();
  let record: ResolvedSourceRecord | null = null, refs: ReadonlySet<number> | null = null;
  let block = 0, i = 0;
  for (; block < blocks.length && active.size > 0; block++) {
    let start = blocks[block] * blockSize;
    let buf = source.slice(start, start + blockSize);
    i = 0;
    while (i < buf.length && active.size > 0) {
      if (buf[i] !== HASH) { i++; continue; }
      const at = i++;
      let id = 0;
      while (i < buf.length && buf[i] >= ZERO && buf[i] <= NINE) id = id * 10 + (buf[i++] - ZERO);
      if (i === buf.length && blocks[block + 1] === blocks[block] + 1) {
        // The token may go on in the next block. Read on from its `#`; a block the filter rules out cannot continue it.
        start += at;
        buf = source.slice(start, (blocks[++block] + 1) * blockSize);
        i = 0;
        continue;
      }
      if (i === at + 1 || !active.has(id)) continue;
      let next = i;
      while (next < buf.length && isAsciiSpace(buf[next])) next++;
      if (buf[next] === EQ) continue;

      const hit = start + at;
      if (!record || hit < record.byteOffset || hit >= record.byteOffset + record.byteLength) {
        record = findEnclosingRecord(source, prepared, hit, buf, start);
        refs = null;
      }
      if (!record || record.id === id) continue;
      // The exact STEP reader decides: a string or a comment can hold `#id` too.
      refs ??= new Set(collectRefsInByteRange(source, record.byteOffset, record.byteLength));
      if (!refs.has(id)) continue;
      let holders = found.get(id);
      if (!holders) found.set(id, holders = new Map());
      holders.set(recordKey(record), record);
      const stop = active.get(id);
      if (stop && record.id !== stop.knownHolderId && idMatchesScope(index, record.id, stop.scope)) {
        earlyWitnesses.set(id, record.id);
        active.delete(id);
      }
    }
  }

  const complete = new Map<number, readonly ResolvedSourceRecord[]>();
  for (const id of active.keys()) complete.set(id, [...(found.get(id)?.values() ?? [])].sort(compareRecords));
  const scanned = block * blockSize;
  return { complete, earlyWitnesses, spent: (inflated() - inflatedBefore + scanned / FREE_PASSES) / source.byteLength };
}
