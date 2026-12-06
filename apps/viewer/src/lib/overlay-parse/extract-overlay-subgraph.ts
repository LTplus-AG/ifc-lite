/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sparse STEP subgraph extraction for overlay parses (`symbolic`, `grid-lines`,
 * `alignment-lines`).
 *
 * `overlay-parse.worker.ts` decodes the bytes it receives to a UTF-8 JS string
 * and copies that string into WASM linear memory. On a 1 GB+ model that spikes
 * ~2.5 GB across JS backing + WASM just to parse a few dozen `IfcGrid` /
 * `IfcAnnotation` / `IfcAlignment` records. When the caller already supplies an
 * explicit RTC `frame` (so Rust does not scan building elements for
 * `MeshFrame::for_overlay`), extracting the STEP header plus the reference
 * closure of `IFCPROJECT` and the requested overlay root classes produces the
 * same overlay primitives in a few dozen kilobytes instead of gigabytes.
 */

import type { IfcDataStore, IfcSourceBytes, IfcSourceTransfer } from '@ifc-lite/parser';
import { getWholeSourceForWorker } from './source-handoff.js';

/** Below this source size, whole-source overlay parsing is already cheap. */
export const OVERLAY_SUBGRAPH_MIN_BYTES = 4 * 1024 * 1024;

/** Maximum bytes scanned from the start of the source to locate `DATA;`. */
const HEADER_SCAN_LIMIT = 256 * 1024;
/** Hard cap on extracted subgraph size; larger closures fall back to whole source. */
const MAX_SUBGRAPH_BYTES = 64 * 1024 * 1024;

const NEWLINE = new Uint8Array([0x0a]);
const TRAILER = new TextEncoder().encode('\nENDSEC;\nEND-ISO-10303-21;\n');

export interface OverlaySubgraphOptions {
  /** Uppercase STEP class names whose forward closures drive this overlay parse. */
  rootTypes: readonly string[];
  /**
   * Include `IFCRELDEFINESBYTYPE` and `IFCSTYLEDITEM` records that attach to
   * extracted `IFCANNOTATION` records (required for `symbolic` overlay parity).
   */
  includeAnnotationRelations?: boolean;
  /** Minimum source byteLength to trigger subgraph extraction (0 forces it in tests). */
  minBytes?: number;
}

/** ISO 10303-21 `\S\'` PAGE escape (#7540): test before doubled `''` so `'` inside `\S\'` never closes a string. */
function isPageQuoteOperand(buf: Uint8Array, pos: number): boolean {
  return pos >= 3 && buf[pos - 1] === 0x5c && buf[pos - 2] === 0x53 && buf[pos - 3] === 0x5c;
}

/** Advance past a `/* ... *\/` comment starting at `i` (caller checked `buf[i]=='/' && buf[i+1]=='*'`). */
function skipBlockComment(buf: Uint8Array, i: number, len: number): number {
  i += 2;
  while (i + 1 < len && !(buf[i] === 0x2a && buf[i + 1] === 0x2f)) i++;
  return i + 2;
}

/** Advance past a STEP string literal starting at `i` (caller checked `buf[i]==="'"`), honouring `\S\'` (#7540) and `''`. */
function skipStringLiteral(buf: Uint8Array, i: number, len: number): number {
  i++;
  while (i < len) {
    if (buf[i] === 0x27) {
      if (isPageQuoteOperand(buf, i)) { i++; continue; }
      if (i + 1 < len && buf[i + 1] === 0x27) { i += 2; continue; }
      return i + 1;
    }
    i++;
  }
  return len;
}

/** Find the byte offset immediately after the STEP `DATA;` section token in `head`. */
function findDataSectionEnd(head: Uint8Array): number {
  const len = head.byteLength;
  let i = 0;
  while (i < len) {
    const b = head[i];
    if (b === 0x27) { i = skipStringLiteral(head, i, len); continue; }
    if (b === 0x2f && i + 1 < len && head[i + 1] === 0x2a) { i = skipBlockComment(head, i, len); continue; }
    // Match `DATA` (ASCII case-insensitive) followed by optional whitespace and `;`.
    if (
      (b === 0x44 || b === 0x64)
      && i + 4 < len
      && (head[i + 1] === 0x41 || head[i + 1] === 0x61)
      && (head[i + 2] === 0x54 || head[i + 2] === 0x74)
      && (head[i + 3] === 0x41 || head[i + 3] === 0x61)
    ) {
      const prev = i > 0 ? head[i - 1] : 0x0a;
      const prevIsIdent = (prev >= 0x41 && prev <= 0x5a) || (prev >= 0x61 && prev <= 0x7a)
        || (prev >= 0x30 && prev <= 0x39) || prev === 0x5f;
      if (!prevIsIdent) {
        let j = i + 4;
        while (j < len && (head[j] === 0x20 || head[j] === 0x09 || head[j] === 0x0a || head[j] === 0x0d)) j++;
        if (j < len && head[j] === 0x3b) return j + 1;
      }
    }
    i++;
  }
  return -1;
}

/** Find the index immediately after `targetByte` outside `/* ... *\/` comments (used to reach `=` or `(`). */
function skipToDelimiter(bytes: Uint8Array, targetByte: number): number {
  const len = bytes.byteLength;
  let i = 0;
  while (i < len) {
    const b = bytes[i];
    if (b === 0x2f && i + 1 < len && bytes[i + 1] === 0x2a) { i = skipBlockComment(bytes, i, len); continue; }
    if (b === targetByte) return i + 1;
    i++;
  }
  return -1;
}

/** Collect every `#<digits>` reference after `=` outside strings and block comments. */
function collectEntityRefs(bytes: Uint8Array, out: number[]): void {
  const len = bytes.byteLength;
  let i = skipToDelimiter(bytes, 0x3d); // '='
  if (i < 0) return;
  while (i < len) {
    const b = bytes[i];
    if (b === 0x27) { i = skipStringLiteral(bytes, i, len); continue; }
    if (b === 0x2f && i + 1 < len && bytes[i + 1] === 0x2a) { i = skipBlockComment(bytes, i, len); continue; }
    if (b === 0x23) {
      i++;
      let id = 0;
      let digits = 0;
      while (i < len) {
        const d = bytes[i] - 0x30;
        if (d < 0 || d > 9) break;
        id = id * 10 + d;
        digits++;
        i++;
      }
      if (digits > 0 && id <= 0xffff_ffff) out.push(id);
      continue;
    }
    i++;
  }
}

/** Read the first `#<digits>` reference inside a record's argument list (e.g. IfcStyledItem.Item). */
function firstEntityRef(bytes: Uint8Array): number {
  const len = bytes.byteLength;
  let i = skipToDelimiter(bytes, 0x28); // '('
  if (i < 0) return -1;
  while (i < len) {
    const b = bytes[i];
    if (b === 0x27) { i = skipStringLiteral(bytes, i, len); continue; }
    if (b === 0x2f && i + 1 < len && bytes[i + 1] === 0x2a) { i = skipBlockComment(bytes, i, len); continue; }
    if (b === 0x2c || b === 0x29) return -1; // first attribute ended without a ref (e.g. `$`)
    if (b === 0x23) {
      i++;
      let id = 0;
      let digits = 0;
      while (i < len) {
        const d = bytes[i] - 0x30;
        if (d < 0 || d > 9) break;
        id = id * 10 + d;
        digits++;
        i++;
      }
      return digits > 0 && id <= 0xffff_ffff ? id : -1;
    }
    i++;
  }
  return -1;
}

/** True when a record's STEP keyword is one that Rust `symbolic` looks up in `styled_items`. */
function isSymbolicStylableKeyword(bytes: Uint8Array): boolean {
  const len = bytes.byteLength;
  let i = skipToDelimiter(bytes, 0x3d); // '='
  if (i < 0) return false;
  while (i < len) {
    const b = bytes[i];
    if (b === 0x2f && i + 1 < len && bytes[i + 1] === 0x2a) { i = skipBlockComment(bytes, i, len); continue; }
    if (b <= 0x20) { i++; continue; }
    break;
  }
  const start = i;
  while (i < len) {
    const b = bytes[i];
    if ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || (b >= 0x30 && b <= 0x39) || b === 0x5f) i++;
    else break;
  }
  const kwLen = i - start;
  if (kwLen !== 14 && kwLen !== 21 && kwLen !== 24) return false;
  let kw = '';
  for (let k = start; k < i; k++) kw += String.fromCharCode(bytes[k] >= 0x61 && bytes[k] <= 0x7a ? bytes[k] - 32 : bytes[k]);
  return kw === 'IFCTEXTLITERAL' || kw === 'IFCANNOTATIONFILLAREA' || kw === 'IFCTEXTLITERALWITHEXTENT';
}

interface ByteRangeIndexLike {
  getByteRange(id: number): { byteOffset: number; byteLength: number } | undefined;
}
interface LazyByTypeLike {
  forEachId(type: string, fn: (id: number) => void): void;
}

function hasGetByteRange(byId: unknown): byId is ByteRangeIndexLike {
  return typeof byId === 'object' && byId !== null && typeof (byId as Partial<ByteRangeIndexLike>).getByteRange === 'function';
}
function hasForEachId(byType: unknown): byType is LazyByTypeLike {
  return typeof byType === 'object' && byType !== null && typeof (byType as Partial<LazyByTypeLike>).forEachId === 'function';
}

function lookupByteRange(
  byId: IfcDataStore['entityIndex']['byId'],
  id: number,
): { byteOffset: number; byteLength: number } | undefined {
  if (hasGetByteRange(byId)) return byId.getByteRange(id);
  const ref = byId.get(id);
  return ref ? { byteOffset: ref.byteOffset, byteLength: ref.byteLength } : undefined;
}

function isValidSpan(span: { byteOffset: number; byteLength: number }, sourceLength: number): boolean {
  return span.byteOffset >= 0 && span.byteLength > 0 && span.byteOffset + span.byteLength <= sourceLength;
}

/**
 * Extract a self-contained STEP subgraph for an overlay parse, or return `null`
 * when the store cannot safely supply one (caller falls back to the full source).
 */
export function extractOverlaySubgraph(
  store: IfcDataStore,
  source: IfcSourceBytes,
  options: OverlaySubgraphOptions,
): Uint8Array | null {
  const minBytes = options.minBytes ?? OVERLAY_SUBGRAPH_MIN_BYTES;
  if (source.byteLength === 0 || source.byteLength < minBytes) return null;
  // Subgraph offsets come from `store.entityIndex`, which describes `store.source`.
  if (store.source !== source) return null;
  // @raw-entity-enumeration-ok extracts raw source STEP byte ranges for overlay WASM parse; live edits are applied on top separately.
  const byId = store.entityIndex?.byId;
  // @raw-entity-enumeration-ok extracts raw source STEP overlay root classes before overlay worker parsing.
  const byType = store.entityIndex?.byType;
  const deferredById = store.deferredEntityIndex;
  if (!byId || !byType || byId.size === 0 || byType.size === 0) return null;

  const lazyByType = hasForEachId(byType) ? byType : null;
  let upperKeysMap: Map<string, string[]> | null = null;
  const resolveSpan = (id: number) =>
    lookupByteRange(byId, id) ?? (deferredById ? lookupByteRange(deferredById, id) : undefined);
  const forEachOfType = (upperType: string, fn: (id: number) => void): void => {
    if (lazyByType) { lazyByType.forEachId(upperType, fn); return; }
    const direct = byType.get(upperType);
    if (direct) { for (let i = 0; i < direct.length; i++) fn(direct[i]); return; }
    if (!upperKeysMap) {
      upperKeysMap = new Map<string, string[]>();
      for (const key of byType.keys()) {
        const up = key.toUpperCase();
        let bucket = upperKeysMap.get(up);
        if (!bucket) { bucket = []; upperKeysMap.set(up, bucket); }
        bucket.push(key);
      }
    }
    const matchingKeys = upperKeysMap.get(upperType);
    if (!matchingKeys) return;
    for (let m = 0; m < matchingKeys.length; m++) {
      const ids = byType.get(matchingKeys[m]);
      if (ids) for (let i = 0; i < ids.length; i++) fn(ids[i]);
    }
  };

  const head = source.slice(0, Math.min(source.byteLength, HEADER_SCAN_LIMIT));
  const dataEnd = findDataSectionEnd(head);
  if (dataEnd < 0) return null;
  const headerBytes = head.subarray(0, dataEnd);

  const maxBytes = Math.min(MAX_SUBGRAPH_BYTES, Math.max(1024 * 1024, Math.floor(source.byteLength * 0.25)));
  const visited = new Set<number>();
  const queue: number[] = [];
  const records: Uint8Array[] = [];
  let totalBytes = headerBytes.byteLength + 1 + TRAILER.byteLength;
  let hasStylableAnnotationItem = false;

  const enqueue = (id: number) => {
    if (!visited.has(id)) { visited.add(id); queue.push(id); }
  };

  // `IFCPROJECT` carries the unit assignment `GeometryRouter::with_units` needs.
  forEachOfType('IFCPROJECT', enqueue);
  let rootIdsQueued = 0;
  for (const rootType of options.rootTypes) {
    forEachOfType(rootType.toUpperCase(), (id) => {
      rootIdsQueued++;
      enqueue(id);
    });
  }
  if (rootIdsQueued === 0) return null;

  const refsScratch: number[] = [];
  const drainQueue = (): boolean => {
    let headIdx = 0;
    while (headIdx < queue.length) {
      const id = queue[headIdx++];
      const span = resolveSpan(id);
      if (!span) continue;
      if (!isValidSpan(span, source.byteLength)) return false;
      if (totalBytes + span.byteLength + 1 > maxBytes) return false;
      const slice = source.slice(span.byteOffset, span.byteOffset + span.byteLength);
      totalBytes += slice.byteLength + 1;
      records.push(slice);
      if (options.includeAnnotationRelations && !hasStylableAnnotationItem && isSymbolicStylableKeyword(slice)) {
        hasStylableAnnotationItem = true;
      }

      refsScratch.length = 0;
      collectEntityRefs(slice, refsScratch);
      for (let i = 0; i < refsScratch.length; i++) enqueue(refsScratch[i]);
    }
    queue.length = 0;
    return true;
  };

  if (!drainQueue()) return null;

  if (options.includeAnnotationRelations) {
    const annotationSet = new Set<number>();
    forEachOfType('IFCANNOTATION', (id) => annotationSet.add(id));
    if (annotationSet.size > 0) {
      let invalidSpan = false;
      let foundTypeRel = false;
      forEachOfType('IFCRELDEFINESBYTYPE', (relId) => {
        if (invalidSpan || visited.has(relId)) return;
        const span = resolveSpan(relId);
        if (!span) return;
        if (!isValidSpan(span, source.byteLength)) { invalidSpan = true; return; }
        const slice = source.slice(span.byteOffset, span.byteOffset + span.byteLength);
        refsScratch.length = 0;
        collectEntityRefs(slice, refsScratch);
        for (let k = 0; k < refsScratch.length; k++) {
          if (annotationSet.has(refsScratch[k])) { enqueue(relId); foundTypeRel = true; break; }
        }
      });
      if (invalidSpan || (foundTypeRel && !drainQueue())) return null;

      // Only scan `IfcStyledItem` when a stylable symbolic primitive (text/fill) entered the closure.
      if (hasStylableAnnotationItem) {
        let foundStyled = false;
        forEachOfType('IFCSTYLEDITEM', (styledId) => {
          if (invalidSpan || visited.has(styledId)) return;
          const span = resolveSpan(styledId);
          if (!span) return;
          if (!isValidSpan(span, source.byteLength)) { invalidSpan = true; return; }
          const slice = source.slice(span.byteOffset, span.byteOffset + span.byteLength);
          const target = firstEntityRef(slice);
          if (target >= 0 && visited.has(target)) { enqueue(styledId); foundStyled = true; }
        });
        if (invalidSpan || (foundStyled && !drainQueue())) return null;
      }
    }
  }

  const out = new Uint8Array(totalBytes);
  let at = 0;
  out.set(headerBytes, at); at += headerBytes.byteLength;
  out.set(NEWLINE, at); at += 1;
  for (let i = 0; i < records.length; i++) {
    out.set(records[i], at); at += records[i].byteLength;
    out.set(NEWLINE, at); at += 1;
  }
  out.set(TRAILER, at);
  return out;
}

/**
 * Hand a worker either a tiny sparse STEP subgraph (when an explicit RTC `frame`
 * is present and the source is large) or the full source envelope.
 */
export function getOverlaySourceForWorker(
  store: IfcDataStore,
  source: IfcSourceBytes,
  hasExplicitFrame: boolean,
  options: OverlaySubgraphOptions,
): IfcSourceTransfer {
  if (hasExplicitFrame) {
    const subgraph = extractOverlaySubgraph(store, source, options);
    if (subgraph) return { kind: 'contiguous', bytes: subgraph, contentKey: null };
  }
  return getWholeSourceForWorker({ source });
}
