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

import { LazyByTypeMap, type IfcDataStore, type IfcSourceBytes, type IfcSourceTransfer } from '@ifc-lite/parser';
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

/** Find the byte offset immediately after the STEP `DATA;` section token in `head`. */
function findDataSectionEnd(head: Uint8Array): number {
  const len = head.byteLength;
  let inString = false;
  for (let i = 0; i < len; i++) {
    const b = head[i];
    if (inString) {
      if (b === 0x27) {
        if (i + 1 < len && head[i + 1] === 0x27) i++;
        else inString = false;
      }
      continue;
    }
    if (b === 0x27) {
      inString = true;
      continue;
    }
    if (b === 0x2f && i + 1 < len && head[i + 1] === 0x2a) {
      i += 2;
      while (i + 1 < len && !(head[i] === 0x2a && head[i + 1] === 0x2f)) i++;
      i++;
      continue;
    }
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
      if (prevIsIdent) continue;
      let j = i + 4;
      while (j < len && (head[j] === 0x20 || head[j] === 0x09 || head[j] === 0x0a || head[j] === 0x0d)) j++;
      if (j < len && head[j] === 0x3b) return j + 1;
    }
  }
  return -1;
}

/** Collect every `#<digits>` reference after `=` outside strings and block comments. */
function collectEntityRefs(bytes: Uint8Array, out: number[]): void {
  const len = bytes.byteLength;
  let i = 0;
  // Skip leading `#<id>=` so the record does not self-reference.
  while (i < len && bytes[i] !== 0x3d) i++;
  if (i >= len) return;
  i++;

  let inString = false;
  while (i < len) {
    const b = bytes[i];
    if (inString) {
      if (b === 0x27) {
        if (i + 1 < len && bytes[i + 1] === 0x27) i += 2;
        else { inString = false; i++; }
      } else {
        i++;
      }
      continue;
    }
    if (b === 0x27) {
      inString = true;
      i++;
      continue;
    }
    if (b === 0x2f && i + 1 < len && bytes[i + 1] === 0x2a) {
      i += 2;
      while (i + 1 < len && !(bytes[i] === 0x2a && bytes[i + 1] === 0x2f)) i++;
      i += 2;
      continue;
    }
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
  let i = 0;
  while (i < len && bytes[i] !== 0x28) i++;
  if (i >= len) return -1;
  i++;
  let inString = false;
  while (i < len) {
    const b = bytes[i];
    if (inString) {
      if (b === 0x27) {
        if (i + 1 < len && bytes[i + 1] === 0x27) i += 2;
        else { inString = false; i++; }
      } else i++;
      continue;
    }
    if (b === 0x27) { inString = true; i++; continue; }
    if (b === 0x2f && i + 1 < len && bytes[i + 1] === 0x2a) {
      i += 2;
      while (i + 1 < len && !(bytes[i] === 0x2a && bytes[i + 1] === 0x2f)) i++;
      i += 2;
      continue;
    }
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

function lookupByteRange(
  byId: IfcDataStore['entityIndex']['byId'],
  id: number,
): { byteOffset: number; byteLength: number } | undefined {
  if ('getByteRange' in byId && typeof byId.getByteRange === 'function') {
    return byId.getByteRange(id);
  }
  const ref = byId.get(id);
  return ref ? { byteOffset: ref.byteOffset, byteLength: ref.byteLength } : undefined;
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
  if (!byId || !byType) return null;
  const lazyByType = byType instanceof LazyByTypeMap ? byType : null;
  const resolveSpan = (id: number) =>
    lookupByteRange(byId, id) ?? (deferredById ? lookupByteRange(deferredById, id) : undefined);
  const forEachOfType = (upperType: string, fn: (id: number) => void) => {
    if (lazyByType) {
      lazyByType.forEachId(upperType, fn);
      return;
    }
    const ids = byType.get(upperType);
    if (ids) for (let i = 0; i < ids.length; i++) fn(ids[i]);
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

  const enqueue = (id: number) => {
    if (!visited.has(id)) {
      visited.add(id);
      queue.push(id);
    }
  };
  const enqueueType = (upperType: string): void => {
    forEachOfType(upperType, enqueue);
  };

  // `IFCPROJECT` carries the unit assignment `GeometryRouter::with_units` needs.
  enqueueType('IFCPROJECT');
  for (const rootType of options.rootTypes) enqueueType(rootType.toUpperCase());

  const refsScratch: number[] = [];
  const drainQueue = (): boolean => {
    let headIdx = 0;
    while (headIdx < queue.length) {
      const id = queue[headIdx++];
      const span = resolveSpan(id);
      if (!span || span.byteOffset < 0 || span.byteLength <= 0 || span.byteOffset + span.byteLength > source.byteLength) continue;
      const slice = source.slice(span.byteOffset, span.byteOffset + span.byteLength);
      // Copy off any shared/pooled slice so the assembled buffer stays self-contained.
      const record = new Uint8Array(slice.byteLength);
      record.set(slice);
      totalBytes += record.byteLength + 1;
      if (totalBytes > maxBytes) return false;
      records.push(record);

      refsScratch.length = 0;
      collectEntityRefs(record, refsScratch);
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
      // Include `IfcRelDefinesByType` referencing any IfcAnnotation (type-level symbols #8233).
      let foundTypeRel = false;
      forEachOfType('IFCRELDEFINESBYTYPE', (relId) => {
        if (visited.has(relId)) return;
        const span = resolveSpan(relId);
        if (!span || span.byteOffset < 0 || span.byteLength <= 0 || span.byteOffset + span.byteLength > source.byteLength) return;
        const slice = source.slice(span.byteOffset, span.byteOffset + span.byteLength);
        refsScratch.length = 0;
        collectEntityRefs(slice, refsScratch);
        for (let k = 0; k < refsScratch.length; k++) {
          if (annotationSet.has(refsScratch[k])) {
            enqueue(relId);
            foundTypeRel = true;
            break;
          }
        }
      });
      if (foundTypeRel && !drainQueue()) return null;

      // Include `IfcStyledItem` styling any representation item inside the annotation closure.
      let foundStyled = false;
      forEachOfType('IFCSTYLEDITEM', (styledId) => {
        if (visited.has(styledId)) return;
        const span = resolveSpan(styledId);
        if (!span || span.byteOffset < 0 || span.byteLength <= 0 || span.byteOffset + span.byteLength > source.byteLength) return;
        const slice = source.slice(span.byteOffset, span.byteOffset + span.byteLength);
        const target = firstEntityRef(slice);
        if (target >= 0 && visited.has(target)) {
          enqueue(styledId);
          foundStyled = true;
        }
      });
      if (foundStyled && !drainQueue()) return null;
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
