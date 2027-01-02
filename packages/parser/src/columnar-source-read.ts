/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Adapters letting columnar parser byte readers operate directly over either a
 * resident `Uint8Array` or a block-compressed {@link IfcSourceBytes} without
 * materialising a 1+ GB source buffer in the parser worker.
 */

import { safeUtf8Decode } from '@ifc-lite/data';
import { decodeIfcString } from '@ifc-lite/encoding';
import type { RootTextReader } from './columnar-description.js';
import type { EntityRef } from './types.js';
import type { IfcSourceBytes } from './source-bytes.js';
import type { IfcDataStore } from './columnar-parser.js';
import { isDerivedAttr } from './decoded-step-kind.js';
import { EntityExtractor } from './entity-extractor.js';
import { getRootAttrIndices } from './root-attribute-indices.js';
import {
  findQuotedAttrRangeAfterOpen,
  hasAttrValueAfterOpen,
  hasAttrValueAt,
  skipCommas,
} from './columnar-parser-attributes.js';
import { extractPropertyRelFast, extractRelFast } from './columnar-parser-relationships.js';
import { reportedRecords, reportTooWide } from './record-width.js';
import { findArgumentListOpen } from './step-record-boundary.js';

function recordHasComment(record: Uint8Array): boolean {
  const end = record.byteLength - 1;
  for (let p = 0; p < end; p++) {
    if (record[p] === 0x2f && record[p + 1] === 0x2a) return true;
  }
  return false;
}

export function hasAttrValueAtFromSource(
  source: Uint8Array | IfcSourceBytes,
  byteOffset: number,
  byteLength: number,
  attrIndex: number,
): boolean {
  if (source instanceof Uint8Array) {
    return hasAttrValueAt(source, byteOffset, byteLength, attrIndex);
  }
  const rec = source.slice(byteOffset, byteOffset + byteLength);
  return hasAttrValueAt(rec, 0, rec.byteLength, attrIndex);
}

export function extractRelFastFromSource(
  source: Uint8Array | IfcSourceBytes,
  byteOffset: number,
  byteLength: number,
  typeUpper: string,
  schemaVersion?: IfcDataStore['schemaVersion'],
): { relatingObject: number; relatedObjects: number[] } | null {
  if (source instanceof Uint8Array) {
    return extractRelFast(source, byteOffset, byteLength, typeUpper, schemaVersion);
  }
  const rec = source.slice(byteOffset, byteOffset + byteLength);
  return extractRelFast(rec, 0, rec.byteLength, typeUpper, schemaVersion);
}

export function extractPropertyRelFastFromSource(
  source: Uint8Array | IfcSourceBytes,
  byteOffset: number,
  byteLength: number,
  singleRelating = false,
): { relatedObjects: number[]; relatingDefs: number[] } | null {
  if (source instanceof Uint8Array) {
    return extractPropertyRelFast(source, byteOffset, byteLength, singleRelating);
  }
  const rec = source.slice(byteOffset, byteOffset + byteLength);
  return extractPropertyRelFast(rec, 0, rec.byteLength, singleRelating);
}

/** Separators in the widest record allowed. A record needs one more byte than
 * this to be too wide, which most records in a file do not have. */
export const MAX_SEPARATORS = 255;
/** Bytes a record needs to hold more than 2^24 values. */
const MAX_VALUES = 2 ** 24;

/**
 * {@link reportTooWide} for the load, which reads most records from their bytes
 * and never decodes them (#14546). Only a record that passes a bound on its
 * bytes is decoded, so a file without one pays a length test per record and one
 * walk over the few long ones.
 */
export function refuseTooWideAtLoad(source: Uint8Array | IfcSourceBytes, ref: EntityRef, reported = reportedRecords(source)): boolean {
  if (ref.byteLength <= MAX_SEPARATORS) return false;
  const { byteOffset, byteLength } = ref;
  const record = source instanceof Uint8Array
    ? source.subarray(byteOffset, byteOffset + byteLength)
    : source.slice(byteOffset, byteOffset + byteLength);
  const open = findArgumentListOpen(record, 0, byteLength);
  if (open < 0) return false;
  if (byteLength <= MAX_VALUES
    && skipCommas(record, open + 1, byteLength, MAX_SEPARATORS + 1) >= byteLength) return false;
  // Decoded from the list on, so the byte index needs no translation.
  return reportTooWide(reported, ref, safeUtf8Decode(record, open + 1), 0);
}

export interface BlockedRootMetadataResult {
  metadata: Map<number, { globalId: string; name: string | undefined; description: string; objectType: string }>;
  geomHasRep: Uint8Array;
  otherHasRep: Uint8Array;
}

/**
 * Extract GlobalId, Name, Description, and per-row `hasRepresentation` flags across all
 * three buckets in ONE file-offset-sorted sweep over a non-resident
 * {@link IfcSourceBytes} so the block cache inflates each compressed block
 * once instead of 5x.
 *
 * Preserves exact contiguous bucket precedence (`geometryRefs` ->
 * `typeObjectRefs` -> `otherRelevantRefs`, last row wins per expressId) and
 * per-row `hasRepresentation` even when duplicate expressIds appear.
 */
export async function batchExtractRootMetadataFromBlockedSource(
  source: IfcSourceBytes,
  geometryRefs: EntityRef[],
  typeObjectRefs: EntityRef[],
  otherRelevantRefs: EntityRef[],
  hasOwnRepSlot: (typeUpper: string) => boolean,
  getTypeUpper: (type: string) => string,
  readRootText: RootTextReader,
  yieldIfNeeded?: () => Promise<void>,
): Promise<BlockedRootMetadataResult> {
  const metadata = new Map<number, { globalId: string; name: string | undefined; description: string; objectType: string }>();
  const geomLen = geometryRefs.length;
  const typeLen = typeObjectRefs.length;
  const otherLen = otherRelevantRefs.length;
  const geomHasRep = new Uint8Array(geomLen);
  const otherHasRep = new Uint8Array(otherLen);
  const total = geomLen + typeLen + otherLen;
  if (total === 0) return { metadata, geomHasRep, otherHasRep };

  const otherStart = geomLen + typeLen;
  const allRefs: EntityRef[] = new Array(total);
  let k = 0;
  for (let i = 0; i < geomLen; i++) allRefs[k++] = geometryRefs[i];
  for (let i = 0; i < typeLen; i++) allRefs[k++] = typeObjectRefs[i];
  for (let i = 0; i < otherLen; i++) allRefs[k++] = otherRelevantRefs[i];

  // Order by file byte offset so BlockStore's LRU sweeps strictly forward once.
  const order = new Uint32Array(total);
  for (let i = 0; i < total; i++) order[i] = i;
  order.sort((a, b) => allRefs[a].byteOffset - allRefs[b].byteOffset);

  const winnerIndex = new Map<number, number>();
  let fallback: EntityExtractor | undefined;
  const CHUNK_SIZE = 2048;

  for (let i = 0; i < total; i++) {
    if (yieldIfNeeded && (i & (CHUNK_SIZE - 1)) === 0) {
      await yieldIfNeeded();
    }
    const idx = order[i];
    const ref = allRefs[idx];
    const rec = source.slice(ref.byteOffset, ref.byteOffset + ref.byteLength);
    const recLen = rec.byteLength;
    const open = findArgumentListOpen(rec, 0, recLen);
    if (idx < geomLen) {
      if (hasOwnRepSlot(getTypeUpper(ref.type)) && hasAttrValueAfterOpen(rec, open, recLen, 6)) {
        geomHasRep[idx] = 1;
      }
    } else if (idx >= otherStart) {
      if (hasOwnRepSlot(getTypeUpper(ref.type)) && hasAttrValueAfterOpen(rec, open, recLen, 6)) {
        otherHasRep[idx - otherStart] = 1;
      }
    }

    const schema = getRootAttrIndices(ref.type);
    const gidIndex = schema.known ? schema.globalId : 0;
    const nameIndex = schema.known ? schema.name : 2;
    const gidRange = gidIndex < 0 ? null : findQuotedAttrRangeAfterOpen(rec, open, recLen, gidIndex);
    const nameRange = nameIndex < 0 ? null : findQuotedAttrRangeAfterOpen(rec, open, recLen, nameIndex);
    const commentSuspect = ((gidIndex >= 0 && gidRange === null) || (nameIndex >= 0 && nameRange === null)) && recordHasComment(rec);

    // Duplicate ids: the contiguous path extracts the geometry, type and other buckets in turn, each overwriting the
    // last; within a bucket its comment fallback runs after the batch pass, so a comment-suspect row beats a plain
    // one, and within each kind the later row wins (columnar-parser-attributes.ts phases 4-5).
    const bucket = idx < geomLen ? 0 : idx < otherStart ? 1 : 2;
    const rank = (bucket * 2 + (commentSuspect ? 1 : 0)) * total + idx;
    const prevRank = winnerIndex.get(ref.expressId);
    if (prevRank !== undefined && prevRank > rank) continue;
    winnerIndex.set(ref.expressId, rank);

    let resumePos = -1;
    let resumeSlot = -1;
    if (!commentSuspect) {
      if (nameRange !== null && nameRange[1] < recLen && rec[nameRange[1]] === 0x27) {
        resumePos = nameRange[1] + 1;
        resumeSlot = nameIndex;
      } else if (gidRange !== null && gidRange[1] < recLen && rec[gidRange[1]] === 0x27) {
        resumePos = gidRange[1] + 1;
        resumeSlot = gidIndex;
      }
    }
    readRootText.read(ref.type, rec, 0, recLen, open, resumePos, resumeSlot);
    const description = readRootText.description;
    const objectType = readRootText.objectType;
    if (commentSuspect) {
      const attrs = (fallback ??= new EntityExtractor(source)).extractEntity(ref)?.attributes ?? [];
      const globalId = gidIndex >= 0 ? attrs[gidIndex] : undefined;
      const name = nameIndex >= 0 ? attrs[nameIndex] : undefined;
      metadata.set(ref.expressId, {
        description,
        objectType,
        globalId: typeof globalId === 'string' && !isDerivedAttr(attrs, gidIndex) ? globalId : '',
        name: typeof name === 'string' && !isDerivedAttr(attrs, nameIndex) ? name : undefined,
      });
      continue;
    }

    const globalId = gidRange && gidRange[1] > gidRange[0]
      ? safeUtf8Decode(rec, gidRange[0], gidRange[1])
      : '';
    let name: string | undefined;
    if (nameRange !== null) {
      const rawName = nameRange[1] > nameRange[0]
        ? safeUtf8Decode(rec, nameRange[0], nameRange[1])
        : '';
      name = rawName ? decodeIfcString(rawName.replace(/''/g, "'")) : '';
    }
    metadata.set(ref.expressId, { globalId, name, description, objectType });
  }

  return { metadata, geomHasRep, otherHasRep };
}
