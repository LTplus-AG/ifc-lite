/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Repeated STEP express-id detection and diagnostic formatting for columnar
 * loading. When a file writes the same `#id` more than once, only the last
 * record in source order is kept in the columnar tables, type buckets, and
 * relationships, matching `CompactEntityIndex.get`, `StepExporter`, and the
 * Rust core index.
 */

import type { ScannedEntityColumns } from './entity-refs-from-index.js';
import type { EntityRef } from './types.js';
import { pushUnreadRecord, type UnreadRecord } from './unread-records.js';

export type RepeatedIdInput = EntityRef[] | ScannedEntityColumns;

export interface RepeatedExpressIdScan {
  /** Row indices in `input` superseded by a later record with the same expressId. */
  replacedRows: ReadonlySet<number>;
  /** Winning row index in `input` for each repeated expressId. */
  winnerRowById: ReadonlyMap<number, number>;
  /** Distinct repeated expressIds in ascending order. */
  repeatedIds: readonly number[];
  /** Total number of earlier duplicate records dropped. */
  droppedCount: number;
}

/** Upper bound for the dense bitset fast path (~8 MiB); larger sparse ids use a Set. */
const BITSET_MAX_ID = 64_000_000;

/** Maximum number of repeated express ids named explicitly in one diagnostic line. */
const MAX_NAMED_REPEATED_IDS = 10;

/**
 * Find every row in `input` whose expressId is superseded by a later record
 * (larger `byteOffset`, breaking ties by later row index).
 *
 * Returns `undefined` with zero heap allocations on the common fast path where
 * expressIds are strictly increasing.
 */
export function findReplacedEntityRows(input: RepeatedIdInput): RepeatedExpressIdScan | undefined {
  const refs = Array.isArray(input) ? input : undefined;
  const columns = Array.isArray(input) ? undefined : input;
  const count = refs ? refs.length : columns!.expressIds.length;
  if (count <= 1) return undefined;

  const idAt = (i: number): number => (refs ? refs[i].expressId : columns!.expressIds[i]);
  const offsetAt = (i: number): number => (refs ? refs[i].byteOffset : columns!.byteOffsets[i]);

  let isSorted = true;
  let hasAdjacentDup = false;
  let prevId = idAt(0);
  let maxId = prevId;
  for (let i = 1; i < count; i++) {
    const id = idAt(i);
    if (id < prevId) {
      isSorted = false;
    } else if (id === prevId) {
      hasAdjacentDup = true;
    }
    if (id > maxId) maxId = id;
    prevId = id;
  }

  if (isSorted && !hasAdjacentDup) return undefined;

  if (isSorted) {
    const replacedRows = new Set<number>();
    const winnerRowById = new Map<number, number>();
    const repeatedIds: number[] = [];
    let runStart = 0;
    while (runStart < count) {
      const runId = idAt(runStart);
      let runEnd = runStart + 1;
      while (runEnd < count && idAt(runEnd) === runId) runEnd++;
      if (runEnd - runStart > 1) {
        let winner = runStart;
        let bestOffset = offsetAt(runStart);
        for (let k = runStart + 1; k < runEnd; k++) {
          const offset = offsetAt(k);
          if (offset >= bestOffset) {
            bestOffset = offset;
            winner = k;
          }
        }
        winnerRowById.set(runId, winner);
        for (let k = runStart; k < runEnd; k++) {
          if (k !== winner) replacedRows.add(k);
        }
        repeatedIds.push(runId);
      }
      runStart = runEnd;
    }
    return { replacedRows, winnerRowById, repeatedIds, droppedCount: replacedRows.size };
  }

  const repeatedIdSet = new Set<number>();
  if (maxId <= BITSET_MAX_ID) {
    const seen = new Uint8Array((maxId >>> 3) + 1);
    for (let i = 0; i < count; i++) {
      const id = idAt(i);
      const byteIdx = id >>> 3;
      const bit = 1 << (id & 7);
      if ((seen[byteIdx] & bit) !== 0) {
        repeatedIdSet.add(id);
      } else {
        seen[byteIdx] |= bit;
      }
    }
  } else {
    const seen = new Set<number>();
    for (let i = 0; i < count; i++) {
      const id = idAt(i);
      if (seen.has(id)) repeatedIdSet.add(id);
      else seen.add(id);
    }
  }

  if (repeatedIdSet.size === 0) return undefined;

  const winnerRow = new Map<number, number>();
  const winnerOffset = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const id = idAt(i);
    if (!repeatedIdSet.has(id)) continue;
    const offset = offsetAt(i);
    const prevOffset = winnerOffset.get(id);
    if (prevOffset === undefined || offset >= prevOffset) {
      winnerRow.set(id, i);
      winnerOffset.set(id, offset);
    }
  }

  const replacedRows = new Set<number>();
  for (let i = 0; i < count; i++) {
    const id = idAt(i);
    if (repeatedIdSet.has(id) && winnerRow.get(id) !== i) {
      replacedRows.add(i);
    }
  }

  const repeatedIds = [...repeatedIdSet].sort((a, b) => a - b);
  return { replacedRows, winnerRowById: winnerRow, repeatedIds, droppedCount: replacedRows.size };
}

/**
 * Build a row predicate that assigns every physical occurrence of a repeated
 * expressId to its winning record's partition (primary vs deferred property
 * atoms), keeping `entityIndex.byId` and `deferredEntityIndex` disjoint.
 */
export function createDeferredRowPredicate(
  input: RepeatedIdInput,
  winnerRowById: ReadonlyMap<number, number>,
  isAtomType: (type: string) => boolean,
): (row: number) => boolean {
  const refs = Array.isArray(input) ? input : undefined;
  const columns = Array.isArray(input) ? undefined : input;
  return (row: number): boolean => {
    const id = refs ? refs[row].expressId : columns!.expressIds[row];
    const target = winnerRowById.get(id) ?? row;
    const type = refs ? refs[target].type : columns!.typeStrings[columns!.typeIndices[target]];
    return isAtomType(type);
  };
}

/** Collect every row index not assigned to the deferred partition. */
export function collectPrimaryRowIndices(count: number, isDeferred: (row: number) => boolean): number[] {
  const rows: number[] = [];
  for (let i = 0; i < count; i++) {
    if (!isDeferred(i)) rows.push(i);
  }
  return rows;
}

/**
 * Format the `scan:` diagnostic message for repeated STEP express ids,
 * matching the wording used by the STEP exporter.
 */
export function formatRepeatedExpressIdDiagnostic(scan: RepeatedExpressIdScan): string {
  if (scan.repeatedIds.length === 1) {
    const id = scan.repeatedIds[0];
    return `scan: Entity #${id} appears more than once in the source; only its last record was kept, and every earlier record with that id was dropped.`;
  }
  const shown = scan.repeatedIds.slice(0, MAX_NAMED_REPEATED_IDS).map((id) => `#${id}`).join(', ');
  const more = scan.repeatedIds.length > MAX_NAMED_REPEATED_IDS
    ? ` (+${scan.repeatedIds.length - MAX_NAMED_REPEATED_IDS} more)`
    : '';
  return `scan: ${scan.repeatedIds.length} express ids appear more than once in the source (${shown}${more}); only each id's last record was kept, and ${scan.droppedCount} earlier record(s) were dropped.`;
}

/** Collect structured unread records for every earlier duplicate row dropped during loading. */
export function collectRepeatedExpressIdUnreadRecords(
  input: RepeatedIdInput,
  scan: RepeatedExpressIdScan,
): UnreadRecord[] {
  const refs = Array.isArray(input) ? input : undefined;
  const columns = Array.isArray(input) ? undefined : input;
  const idAt = (row: number): number => (refs ? refs[row].expressId : columns!.expressIds[row]);
  const typeAt = (row: number): string | null => {
    const raw = refs ? refs[row].type : columns!.typeStrings[columns!.typeIndices[row]];
    return raw ? raw.toUpperCase() : null;
  };
  const out: UnreadRecord[] = [];
  const overflowByType = new Map<string, UnreadRecord>();
  const seenPairs = new Map<string, UnreadRecord>();
  const recordDup = (id: number, entityType: string | null, reason: string) => {
    const pairKey = `${id}:${entityType ?? ''}`;
    const prev = seenPairs.get(pairKey);
    if (prev) {
      prev.count = (prev.count ?? 1) + 1;
      return;
    }
    const entry: UnreadRecord = { expressId: id, entityType, reason };
    seenPairs.set(pairKey, entry);
    pushUnreadRecord(out, overflowByType, entry);
  };
  for (const row of scan.replacedRows) {
    const id = idAt(row);
    const entityType = typeAt(row);
    const reason = `Entity #${id} appears more than once in the source; only its last record was kept, and every earlier record with that id was dropped.`;
    recordDup(id, entityType, reason);
    const winnerRow = scan.winnerRowById.get(id);
    if (winnerRow !== undefined) {
      const winnerType = typeAt(winnerRow);
      if (winnerType !== entityType) recordDup(id, winnerType, reason);
    }
  }
  return out;
}
