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
import type { EntityRef } from './types.js';
import type { IfcSourceBytes } from './source-bytes.js';
import type { IfcDataStore } from './columnar-parser.js';
import { EntityExtractor } from './entity-extractor.js';
import { getRootAttrIndices } from './columnar-parser-root-attributes.js';
import { findQuotedRootRanges, type BatchRootMetadata, type ByteRange } from './batch-root-attributes.js';
import { hasAttrValueAt } from './columnar-parser-attributes.js';
import { extractPropertyRelFast, extractRelFast } from './columnar-parser-relationships.js';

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

export interface BlockedRootMetadataResult {
  metadata: Map<number, BatchRootMetadata>;
  geomHasRep: Uint8Array;
  otherHasRep: Uint8Array;
}

function decodeRange(rec: Uint8Array, range: ByteRange): string {
  if (!range || range[1] <= range[0]) return '';
  const raw = safeUtf8Decode(rec, range[0], range[1]);
  return raw.includes("'") || raw.includes('\\')
    ? decodeIfcString(raw.replace(/''/g, "'"))
    : raw;
}

/**
 * Extract GlobalId, Name, Description, ObjectType, and per-row `hasRepresentation` flags across all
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
  yieldIfNeeded?: () => Promise<void>,
  schemaVersion?: string,
): Promise<BlockedRootMetadataResult> {
  const metadata = new Map<number, BatchRootMetadata>();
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
    if (idx < geomLen) {
      if (hasOwnRepSlot(getTypeUpper(ref.type)) && hasAttrValueAt(rec, 0, rec.byteLength, 6)) {
        geomHasRep[idx] = 1;
      }
    } else if (idx >= otherStart) {
      if (hasOwnRepSlot(getTypeUpper(ref.type)) && hasAttrValueAt(rec, 0, rec.byteLength, 6)) {
        otherHasRep[idx - otherStart] = 1;
      }
    }

    const schema = getRootAttrIndices(ref.type, schemaVersion);
    const gidIndex = schema.known ? schema.globalId : 0;
    const nameIndex = schema.known ? schema.name : 2;
    const descIndex = schema.known ? schema.description : 3;
    const objIndex = schema.known ? schema.objectType : 4;
    const found = findQuotedRootRanges(rec, 0, rec.byteLength, gidIndex, nameIndex, descIndex, objIndex);
    const missed = (gidIndex >= 0 && found.globalId === null)
      || (nameIndex >= 0 && found.name === null)
      || (descIndex >= 0 && found.description === null)
      || (objIndex >= 0 && found.objectType === null);
    const commentSuspect = missed && recordHasComment(rec);

    // Duplicate ids: the contiguous path extracts the geometry, type and other buckets in turn, each overwriting the
    // last; within a bucket its comment fallback runs after the batch pass, so a comment-suspect row beats a plain
    // one, and within each kind the later row wins (columnar-parser-attributes.ts phases 4-5).
    const bucket = idx < geomLen ? 0 : idx < otherStart ? 1 : 2;
    const rank = (bucket * 2 + (commentSuspect ? 1 : 0)) * total + idx;
    const prevRank = winnerIndex.get(ref.expressId);
    if (prevRank !== undefined && prevRank > rank) continue;
    winnerIndex.set(ref.expressId, rank);

    if (commentSuspect) {
      const entity = (fallback ??= new EntityExtractor(source)).extractEntity(ref);
      const attrs = entity?.attributes ?? [];
      const enumIdx = entity?.enumAttrIndices;
      const readStr = (slot: number): string | undefined => {
        if (slot < 0) return undefined;
        const raw = attrs[slot];
        if (typeof raw !== 'string') return undefined;
        if (!schema.known && enumIdx !== undefined && enumIdx.includes(slot)) return undefined;
        return raw;
      };
      metadata.set(ref.expressId, {
        globalId: readStr(gidIndex) ?? '',
        name: readStr(nameIndex),
        description: readStr(descIndex) ?? '',
        objectType: readStr(objIndex) ?? '',
      });
      continue;
    }

    metadata.set(ref.expressId, {
      globalId: decodeRange(rec, found.globalId),
      name: found.name !== null ? decodeRange(rec, found.name) : undefined,
      description: decodeRange(rec, found.description),
      objectType: decodeRange(rec, found.objectType),
    });
  }

  return { metadata, geomHasRep, otherHasRep };
}
