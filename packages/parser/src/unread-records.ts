/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structured metadata for STEP records skipped, dropped, or refused during
 * scanning or columnar store construction.
 */

import { MAX_EXPRESS_ID } from './express-id.js';
import { isScanCount } from './scan-report.js';
import { decodeAsciiUpper, isKeywordByte, isKeywordLeadByte, skipTrivia } from './step-lexing.js';

/** One unreadable, skipped, dropped, or refused record from a parsed model. */
export interface UnreadRecord {
  /** Express ID when readable and a safe JS integer; null when unknown or unsafe. */
  expressId: number | null;
  /** UPPERCASE STEP entity type name when readable (e.g. 'IFCDOOR'); null when unknown. */
  entityType: string | null;
  /** Human-readable explanation without the internal 'scan: ' / 'refused: ' prefix. */
  reason: string;
  /** Finite record count when this entry summarizes multiple bounded records; omitted for 1. */
  count?: number;
  /** True when the entry represents an unbounded/unknown number of missing records. */
  unbounded?: true;
}

/** Canonical report-facing `notEvaluated` entry shared across validation reports. */
export interface NotEvaluatedEntry {
  expressId: number | null;
  reason: string;
}

export interface OversizedIdRecord {
  expressId: number | null;
  entityType: string | null;
}

/** Maximum per-record entries retained before collapsing additional records by entityType. */
export const MAX_DETAILED_UNREAD_RECORDS = 256;

export function stripScanPrefix(message: string): string {
  return message.replace(/^(?:scan|refused): /, '');
}

/**
 * Peek past STEP trivia from `start` for a STEP entity keyword (`[A-Za-z][A-Za-z0-9_]*`).
 * Does not mutate any caller state; returns UPPERCASE type name or `null`.
 */
export function peekStepTypeName(buf: Uint8Array, start: number, len = buf.length): string | null {
  const skipped = skipTrivia(buf, start, len);
  if (skipped.stop) return null;
  const typeStart = skipped.next;
  if (typeStart >= len || !isKeywordLeadByte(buf[typeStart])) return null;
  let pos = typeStart + 1;
  while (pos < len && isKeywordByte(buf[pos])) pos++;
  return decodeAsciiUpper(buf, typeStart, pos);
}

/** Push a record with a per-record cap while preserving every distinct entityType and exact bounded count. */
export function pushUnreadRecord(
  out: UnreadRecord[],
  overflowByType: Map<string, UnreadRecord>,
  record: UnreadRecord,
  cap = MAX_DETAILED_UNREAD_RECORDS,
): void {
  if (out.length < cap) {
    out.push(record);
    return;
  }
  const typeKey = record.entityType ?? '';
  const existing = overflowByType.get(typeKey);
  const delta = record.unbounded ? Infinity : (record.count ?? 1);
  if (existing) {
    if (existing.unbounded || !Number.isFinite(delta)) {
      existing.unbounded = true;
      delete existing.count;
    } else {
      existing.count = (existing.count ?? 1) + delta;
    }
    return;
  }
  const summary: UnreadRecord = {
    expressId: null,
    entityType: record.entityType,
    reason: record.reason,
    ...(Number.isFinite(delta) ? { count: delta } : { unbounded: true }),
  };
  overflowByType.set(typeKey, summary);
  out.push(summary);
}

export interface ScanUnreadInput {
  oversizedIdCount: number;
  oversizedRecords?: readonly OversizedIdRecord[];
  malformedRecordCount: number;
  malformedRecords?: readonly OversizedIdRecord[];
  malformedHasUnknown?: boolean;
  preScanCountUnreported: boolean;
  scanPath: string;
  damagedHeader: boolean;
  unreportedMessage?: string;
}

/** Build structured unread records matching the diagnostics emitted by `scanEntitiesCore`. */
export function buildScanUnreadRecords(input: ScanUnreadInput): UnreadRecord[] {
  const out: UnreadRecord[] = [];
  const overflowByType = new Map<string, UnreadRecord>();
  if (isScanCount(input.oversizedIdCount) && input.oversizedIdCount > 0) {
    if (input.oversizedRecords && input.oversizedRecords.length > 0) {
      for (const rec of input.oversizedRecords) {
        const idLabel = rec.expressId !== null ? ` #${rec.expressId}` : '';
        const typeLabel = rec.entityType ? ` (${rec.entityType})` : '';
        pushUnreadRecord(out, overflowByType, {
          expressId: rec.expressId,
          entityType: rec.entityType,
          reason: `skipped record${idLabel}${typeLabel} with an express id above ${MAX_EXPRESS_ID} (#3395)`,
        });
      }
      const extraOversized = input.oversizedIdCount - input.oversizedRecords.length;
      if (extraOversized > 0) {
        out.push({
          expressId: null,
          entityType: null,
          count: extraOversized,
          reason: `skipped ${extraOversized} additional record(s) with an express id above ${MAX_EXPRESS_ID} (#3395)`,
        });
      }
    } else {
      out.push({
        expressId: null,
        entityType: null,
        count: input.oversizedIdCount,
        reason: `skipped ${input.oversizedIdCount} record(s) with an express id above ${MAX_EXPRESS_ID} (#3395)`,
      });
    }
  }
  if (isScanCount(input.malformedRecordCount) && input.malformedRecordCount > 0) {
    const recovered = input.malformedRecords ?? [];
    for (const rec of recovered) {
      const idLabel = rec.expressId !== null ? ` #${rec.expressId}` : '';
      const typeLabel = rec.entityType ? ` (${rec.entityType})` : '';
      pushUnreadRecord(out, overflowByType, {
        expressId: rec.expressId,
        entityType: rec.entityType,
        reason: `dropped malformed record${idLabel}${typeLabel} with no terminating ';' (#3695)`,
      });
    }
    if (input.malformedHasUnknown || recovered.length === 0) {
      out.push({
        expressId: null,
        entityType: null,
        unbounded: true,
        reason:
          "dropped a record with no terminating ';' (an unterminated or unescaped quoted string, " +
          'comment, or truncated file); the entities returned may be an incomplete view of this file (#3695)',
      });
    }
  }
  if (input.preScanCountUnreported && input.scanPath === 'pre-scanned') {
    out.push({
      expressId: null,
      entityType: null,
      unbounded: true,
      reason:
        'the pre-pass that produced this entity index does not report refused ' +
        `express ids (#3395), so a count of 0 is not proof that none were skipped`,
    });
  }
  if (input.damagedHeader) {
    out.push({
      expressId: null,
      entityType: null,
      unbounded: true,
      reason:
        'the file header is damaged (an apostrophe that is not doubled, or a closing quote or ' +
        'parenthesis missing); where it ends was estimated, so entities may be missing',
    });
  }
  if (input.unreportedMessage) {
    out.push({
      expressId: null,
      entityType: null,
      unbounded: true,
      reason: stripScanPrefix(input.unreportedMessage),
    });
  }
  return out;
}

/**
 * Return structured unread records for a parsed store, falling back to `scanWarnings`
 * prose with unknown class (`entityType: null`) for synthetic stores that only set `scanWarnings`.
 */
export function getUnreadRecords(
  store: { unreadRecords?: readonly UnreadRecord[]; scanWarnings?: readonly string[] } | undefined,
): readonly UnreadRecord[] {
  if (!store) return [];
  if (store.unreadRecords && store.unreadRecords.length > 0) return store.unreadRecords;
  if (!store.scanWarnings || store.scanWarnings.length === 0) return [];
  return store.scanWarnings.map((warning) => ({
    expressId: null,
    entityType: null,
    reason: stripScanPrefix(warning),
  }));
}

/** Convert a store's unread records to deduplicated report-level `notEvaluated` entries. */
export function getModelNotEvaluated(
  store: { unreadRecords?: readonly UnreadRecord[]; scanWarnings?: readonly string[] } | undefined,
): NotEvaluatedEntry[] {
  const unread = getUnreadRecords(store);
  if (unread.length === 0) return [];
  const byId = new Map<number | null, Set<string>>();
  for (const record of unread) {
    let reasons = byId.get(record.expressId);
    if (!reasons) byId.set(record.expressId, reasons = new Set());
    reasons.add(record.reason);
  }
  return Array.from(byId, ([expressId, reasons]) => ({
    expressId,
    reason: [...reasons].join(' '),
  }));
}
