/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Synthesize `EntityRef[]` from a pre-built entity index (ids/starts/lengths
 * column arrays produced by the streaming geometry pre-pass) WITHOUT a
 * second WASM scan of the source.
 *
 * The pre-pass already walked the file once and emitted these three column
 * arrays; the parser worker reuses them so its own `scanEntitiesFastBytes`
 * call — which on a 986 MB / 14 M-entity file takes ~10 s under WASM
 * contention with the geometry workers — can be skipped entirely.
 *
 * Cost: ~1–2 s for 14 M entities. Almost all of it is the per-entity type
 * extraction (find `=`, find `(`, intern). Type interning hits ~99.99 % on
 * real IFC files (≈776 unique type names across 14 M entities) so we
 * allocate one JS string per unique type.
 */

import type { EntityRef } from './types.js';
import { EntityTypeByteInterner } from './entity-type-byte-interner.js';
import type { CompactEntityIndexColumns } from './compact-entity-index-transport.js';
import { asSourceBytes, type IfcSourceBytes } from './source-bytes.js';
import { opensComment, skipComment, skipGap } from './step-lexing.js';

/** Scan-time type IDs retain every spelling before compact-index narrowing. */
export type ScannedEntityColumns = Omit<CompactEntityIndexColumns, 'typeIndices'> & {
  typeIndices: Uint16Array | Uint32Array;
};


const EQ = 0x3d;
const LPAREN = 0x28;
const SPACE = 0x20;
const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
// Kept in sync with isSpaceByte in step-lexing.ts. Without these two, a form
// feed or vertical tab right after '=' stays attached to the type token this
// function extracts, so the pre-pass fast path would read a wall's type as
// e.g. "\fIFCWALL" instead of "IFCWALL" while the full scanner path reads it
// correctly -- same rule, two byte sets, one wrong answer.
const FORM_FEED = 0x0c;
const VTAB = 0x0b;
const SLASH = 0x2f;
/** First prefix a blocked source reads to find a record's type token; grown 4x while the token runs past it. */
const BLOCKED_TYPE_PREFIX_BYTES = 256;

/** The shared record walk owns validation, stable ordering and type lexing. */
function visitEntityIndex(
  source: Uint8Array | IfcSourceBytes,
  ids: Uint32Array,
  starts: Uint32Array,
  lengths: Uint32Array,
  visit: (row: number, id: number, type: string, start: number, length: number) => void,
): void {
  const bytes = asSourceBytes(source);
  const n = ids.length;
  // Fail fast on malformed input from the transport layer rather than
  // silently emitting refs with `type: ''` and truncated byte ranges.
  // The pre-pass-emitted SAB triple should always have matching
  // lengths; mismatch here means corruption upstream that the parser
  // cannot recover from. Spans that point past `source.length` are
  // also rejected — clamping them would yield a malformed index.
  if (starts.length !== n || lengths.length !== n) {
    throw new Error(
      `buildEntityRefsFromIndex: column-length mismatch (ids=${n}, starts=${starts.length}, lengths=${lengths.length}); pre-pass entity-index is corrupted`,
    );
  }
  const sourceLen = bytes.byteLength;
  const intern = new EntityTypeByteInterner();
  const contiguous = source instanceof Uint8Array ? source : undefined;

  // Current pre-pass columns are already ID-ordered (#1682). Only allocate
  // and sort a permutation for producers that send unsorted IDs or equal IDs
  // with out-of-order source offsets. Order equal IDs by ascending byteOffset
  // (breaking ties by input order) so CompactEntityIndex's last slot matches
  // the last record in source order.
  let order: Uint32Array | undefined;
  for (let i = 1; i < n; i++) {
    if (ids[i] < ids[i - 1] || (ids[i] === ids[i - 1] && starts[i] < starts[i - 1])) {
      order = Uint32Array.from({ length: n }, (_, index) => index);
      order.sort((a, b) => ids[a] - ids[b] || starts[a] - starts[b] || a - b);
      break;
    }
  }

  for (let oi = 0; oi < n; oi++) {
    const i = order ? order[oi] : oi;
    const start = starts[i];
    const len = lengths[i];
    // Reject spans that walk off the end of the source. Clamping
    // (the original behavior) would silently emit refs with
    // truncated byte ranges and empty type names — better to fail
    // loudly so the corrupted source/index is surfaced.
    if (start > sourceLen || start + len > sourceLen) {
      throw new Error(
        `buildEntityRefsFromIndex: out-of-bounds span at index ${i} (id=${ids[i]}, start=${start}, len=${len}, source=${sourceLen})`,
      );
    }
    // The parser already supplies a contiguous view. Keep offsets in that
    // view to avoid constructing one temporary subarray per record. A blocked
    // source reads only a bounded prefix (grown until the type token ends),
    // never a whole record: one record can be tens of MiB.
    let record: Uint8Array, limit: number, p: number, typeStart: number, typeHash: number;
    for (let take = Math.min(len, BLOCKED_TYPE_PREFIX_BYTES); ; take = Math.min(len, take * 4)) {
      record = contiguous ?? bytes.slice(start, start + take);
      limit = contiguous ? start + len : record.length;

      // Skip past `#<digits>=` to find the type token. A comment may sit
      // anywhere in the head and hold a `=` or `(` (#13707): the scan steps
      // over it whole, and trivia after the `=` is skipped by the shared rule.
      // A comment that runs past a blocked prefix leaves `p` at `limit`, so
      // the prefix grows.
      p = contiguous ? start : 0;
      while (p < limit && record[p] !== EQ) {
        if (record[p] === SLASH && opensComment(record, p, limit)) {
          p = skipComment(record, p, limit);
          if (p < 0) p = limit;
        } else p++;
      }
      p++;
      while (
        p < limit
        && (record[p] === SPACE || record[p] === TAB || record[p] === LF || record[p] === CR
          || record[p] === FORM_FEED || record[p] === VTAB)
      ) p++;
      if (record[p] === SLASH) {
        p = skipGap(record, p, limit);
        if (p < 0) p = limit;
      }
      typeStart = p;
      typeHash = 0x811c9dc5;
      while (
        p < limit
        && record[p] !== LPAREN
        && record[p] !== SPACE
        && record[p] !== TAB
        && record[p] !== LF
        && record[p] !== CR
        && record[p] !== FORM_FEED
        && record[p] !== VTAB
        && record[p] !== SLASH
      ) {
        const byte = record[p];
        const upper = byte >= 0x61 && byte <= 0x7a ? byte - 0x20 : byte;
        typeHash = Math.imul(typeHash ^ upper, 0x01000193);
        p++;
      }
      // A `/` on the prefix's last byte may open a comment the prefix cuts.
      if (contiguous || take === len || p < limit - 1 || (p === limit - 1 && record[p] !== SLASH)) break;
    }
    const typeEnd = p;
    const interned = intern.intern(record, typeStart, typeEnd, typeHash);

    visit(oi, ids[i], interned, start, len);
  }
}

export function buildEntityRefsFromIndex(
  source: Uint8Array | IfcSourceBytes,
  ids: Uint32Array,
  starts: Uint32Array,
  lengths: Uint32Array,
): EntityRef[] {
  const refs: EntityRef[] = new Array(ids.length);
  visitEntityIndex(source, ids, starts, lengths, (row, expressId, type, byteOffset, byteLength) => {
    refs[row] = { expressId, type, byteOffset, byteLength, lineNumber: 0 };
  });
  return refs;
}

const SAB_COLUMN_MIN_ENTITIES = 100_000;

function allocU32(length: number, useShared: boolean): Uint32Array {
  return useShared
    ? new Uint32Array(new SharedArrayBuffer(length * 4))
    : new Uint32Array(length);
}

function allocU16(length: number, useShared: boolean): Uint16Array {
  return useShared
    ? new Uint16Array(new SharedArrayBuffer(length * 2))
    : new Uint16Array(length);
}

function isWholeSabView(view: Uint32Array): boolean {
  return typeof SharedArrayBuffer !== 'undefined'
    && view.buffer instanceof SharedArrayBuffer
    && view.byteOffset === 0
    && view.byteLength === view.buffer.byteLength;
}

function isWholeSabU16View(view: Uint16Array): boolean {
  return typeof SharedArrayBuffer !== 'undefined'
    && view.buffer instanceof SharedArrayBuffer
    && view.byteOffset === 0
    && view.byteLength === view.buffer.byteLength;
}

function asciiUpper(value: string): string {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x61 && code <= 0x7a) {
      let out = value.slice(0, i);
      for (let j = i; j < value.length; j++) {
        const c = value.charCodeAt(j);
        out += String.fromCharCode(c >= 0x61 && c <= 0x7a ? c - 0x20 : c);
      }
      return out;
    }
  }
  return value;
}

export interface PreScannedTypeColumns {
  typeIndices: Uint16Array;
  typeStrings: string[];
}

/** #3985: retain columns instead of allocating a helper object for every record.
 * By default output columns are owned copies so callers may mutate/release
 * their pre-pass columns after scan. Only with `shareColumns`
 * (`ParseOptions.lazyIndexes`): when input columns are already sorted and
 * whole-buffer SharedArrayBuffer views, those backing buffers are borrowed as
 * immutable shared ownership zero-copy so the worker and main thread do not
 * duplicate 200+ MiB of entity offsets on 1 GB+ models (callers must not
 * mutate shared pre-pass buffers after handoff), and SAB-sourced columns of
 * 100k+ rows are allocated shared.
 * When `preScannedTypes` is supplied by the Rust shard scan, skip lexing type
 * keywords from `source` altogether (saving 5–10 s and avoiding inflating 95%
 * of a compressed source).
 */
export function buildEntityColumnsFromIndex(
  source: Uint8Array | IfcSourceBytes,
  ids: Uint32Array,
  starts: Uint32Array,
  lengths: Uint32Array,
  preScannedTypes?: PreScannedTypeColumns,
  shareColumns = false,
): ScannedEntityColumns {
  const n = ids.length;
  if (starts.length !== n || lengths.length !== n) {
    throw new Error(
      `buildEntityRefsFromIndex: column-length mismatch (ids=${n}, starts=${starts.length}, lengths=${lengths.length}); pre-pass entity-index is corrupted`,
    );
  }
  let alreadySorted = true;
  for (let i = 1; i < n; i++) {
    if (ids[i] < ids[i - 1] || (ids[i] === ids[i - 1] && starts[i] < starts[i - 1])) {
      alreadySorted = false;
      break;
    }
  }
  const sourceLen = source.byteLength;
  const sourceIsSab = shareColumns && typeof SharedArrayBuffer !== 'undefined'
    && ((source instanceof Uint8Array && source.buffer instanceof SharedArrayBuffer)
      || isWholeSabView(ids));
  const useShared = sourceIsSab && n >= SAB_COLUMN_MIN_ENTITIES;
  const reuseInputs = shareColumns && alreadySorted && isWholeSabView(ids) && isWholeSabView(starts) && isWholeSabView(lengths);

  if (preScannedTypes) {
    if (preScannedTypes.typeIndices.length !== n) {
      throw new Error(
        `buildEntityRefsFromIndex: type-index column-length mismatch (ids=${n}, typeIndices=${preScannedTypes.typeIndices.length}); pre-pass entity-index is corrupted`,
      );
    }
    if (n === 0) {
      return {
        expressIds: new Uint32Array(0),
        byteOffsets: new Uint32Array(0),
        byteLengths: new Uint32Array(0),
        typeIndices: new Uint16Array(0),
        typeStrings: [],
      };
    }
    const typeLen = preScannedTypes.typeStrings.length;
    if (typeLen === 0) {
      throw new Error('buildEntityRefsFromIndex: preScannedTypes.typeStrings is empty for non-empty entity index');
    }
    for (let i = 0; i < n; i++) {
      const start = starts[i];
      const len = lengths[i];
      if (start > sourceLen || start + len > sourceLen) {
        throw new Error(
          `buildEntityRefsFromIndex: out-of-bounds span at index ${i} (id=${ids[i]}, start=${start}, len=${len}, source=${sourceLen})`,
        );
      }
      if (preScannedTypes.typeIndices[i] >= typeLen) {
        throw new Error(`buildEntityRefsFromIndex: out-of-bounds type index ${preScannedTypes.typeIndices[i]} at row ${i}`);
      }
    }
    // Fold ASCII lowercase to uppercase, matching EntityTypeByteInterner.
    const canonicalTypes = new Array<string>(typeLen);
    for (let i = 0; i < typeLen; i++) {
      canonicalTypes[i] = asciiUpper(preScannedTypes.typeStrings[i]);
    }
    if (alreadySorted) {
      const reuseTypes = shareColumns && isWholeSabU16View(preScannedTypes.typeIndices);
      const expressIds = reuseInputs ? ids : allocU32(n, useShared);
      const byteOffsets = reuseInputs ? starts : allocU32(n, useShared);
      const byteLengths = reuseInputs ? lengths : allocU32(n, useShared);
      const typeIndices = reuseTypes ? preScannedTypes.typeIndices : allocU16(n, useShared);
      if (!reuseInputs) {
        expressIds.set(ids);
        byteOffsets.set(starts);
        byteLengths.set(lengths);
      }
      if (!reuseTypes) typeIndices.set(preScannedTypes.typeIndices);
      return { expressIds, byteOffsets, byteLengths, typeIndices, typeStrings: canonicalTypes };
    }
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => ids[a] - ids[b] || starts[a] - starts[b] || a - b);
    const expressIds = allocU32(n, useShared);
    const byteOffsets = allocU32(n, useShared);
    const byteLengths = allocU32(n, useShared);
    const typeIndices = allocU16(n, useShared);
    for (let oi = 0; oi < n; oi++) {
      const i = order[oi];
      expressIds[oi] = ids[i];
      byteOffsets[oi] = starts[i];
      byteLengths[oi] = lengths[i];
      typeIndices[oi] = preScannedTypes.typeIndices[i];
    }
    return { expressIds, byteOffsets, byteLengths, typeIndices, typeStrings: canonicalTypes };
  }

  const expressIds = reuseInputs ? ids : allocU32(n, useShared);
  const byteOffsets = reuseInputs ? starts : allocU32(n, useShared);
  const byteLengths = reuseInputs ? lengths : allocU32(n, useShared);
  let typeIndices: Uint16Array | Uint32Array = allocU16(n, useShared);
  const typeStrings: string[] = [];
  const types = new Map<string, number>();
  visitEntityIndex(source, ids, starts, lengths, (row, id, type, start, length) => {
    let typeIndex = types.get(type);
    if (typeIndex === undefined) {
      typeIndex = typeStrings.length;
      typeStrings.push(type);
      types.set(type, typeIndex);
      // Unrecognized type names are file-supplied too. Keep their original
      // names for categorization even beyond the final compact u16 surface.
      if (typeIndex === 0x10000) {
        const widened = allocU32(n, useShared);
        widened.set(typeIndices);
        typeIndices = widened;
      }
    }
    if (!reuseInputs) {
      expressIds[row] = id;
      byteOffsets[row] = start;
      byteLengths[row] = length;
    }
    typeIndices[row] = typeIndex;
  });
  return { expressIds, byteOffsets, byteLengths, typeIndices, typeStrings };
}
