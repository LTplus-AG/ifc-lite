/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Adapters letting columnar parser byte readers operate directly over either a
 * resident `Uint8Array` or a block-compressed {@link IfcSourceBytes} without
 * materialising a 1+ GB source buffer in the parser worker.
 */

import { decodeIfcString } from '@ifc-lite/encoding';
import type { EntityRef } from './types.js';
import type { IfcSourceBytes } from './source-bytes.js';
import type { IfcDataStore } from './columnar-parser.js';
import { EntityExtractor } from './entity-extractor.js';
import { getRootAttrIndices } from './columnar-parser-root-attributes.js';
import {
  batchExtractGlobalIdAndName,
  findQuotedAttrRange,
  hasAttrValueAt,
} from './columnar-parser-attributes.js';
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

/**
 * Batch-extract GlobalId + Name over either a contiguous buffer or a blocked
 * {@link IfcSourceBytes}. For blocked sources, slices each relevant entity
 * record once and decodes in chunks so peak scratch stays small.
 */
export async function batchExtractGlobalIdAndNameFromSource(
  source: Uint8Array | IfcSourceBytes,
  refs: EntityRef[],
  yieldIfNeeded?: () => Promise<void>,
): Promise<Map<number, { globalId: string; name: string | undefined }>> {
  if (source instanceof Uint8Array) {
    return batchExtractGlobalIdAndName(source, refs, yieldIfNeeded);
  }
  const result = new Map<number, { globalId: string; name: string | undefined }>();
  if (refs.length === 0) return result;

  const decoder = new TextDecoder();
  let fallback: EntityExtractor | undefined;
  const CHUNK_SIZE = 2048;

  for (let i = 0; i < refs.length; i++) {
    if (yieldIfNeeded && (i & (CHUNK_SIZE - 1)) === 0) {
      await yieldIfNeeded();
    }
    const ref = refs[i];
    const rec = source.slice(ref.byteOffset, ref.byteOffset + ref.byteLength);
    const schema = getRootAttrIndices(ref.type);
    const gidIndex = schema.known ? schema.globalId : 0;
    const nameIndex = schema.known ? schema.name : 2;
    const gidRange = gidIndex < 0 ? null : findQuotedAttrRange(rec, 0, rec.byteLength, gidIndex);
    const nameRange = nameIndex < 0 ? null : findQuotedAttrRange(rec, 0, rec.byteLength, nameIndex);

    if (((gidIndex >= 0 && gidRange === null) || (nameIndex >= 0 && nameRange === null)) && recordHasComment(rec)) {
      const attrs = (fallback ??= new EntityExtractor(source)).extractEntity(ref)?.attributes ?? [];
      const globalId = attrs[gidIndex];
      const name = attrs[nameIndex];
      result.set(ref.expressId, {
        globalId: typeof globalId === 'string' ? globalId : '',
        name: typeof name === 'string' ? name : undefined,
      });
      continue;
    }

    const globalId = gidRange && gidRange[1] > gidRange[0]
      ? decoder.decode(rec.subarray(gidRange[0], gidRange[1]))
      : '';
    let name: string | undefined;
    if (nameRange !== null) {
      const rawName = nameRange[1] > nameRange[0]
        ? decoder.decode(rec.subarray(nameRange[0], nameRange[1]))
        : '';
      name = rawName ? decodeIfcString(rawName.replace(/''/g, "'")) : '';
    }
    result.set(ref.expressId, { globalId, name });
  }

  return result;
}
