/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Strict normal-form STEP attribute-0 byte reader used by `global-id-index.ts`.
 *
 * Accepts only a simple single-line/multi-line STEP record whose header
 * matches `#<id> = <TYPE>(`, whose attribute 0 is an unescaped printable-ASCII
 * quoted string, and whose remaining tokens follow strict normal form:
 *   - a quote `'` may open only where a value is expected (directly after `(`
 *     or `,`, apart from ASCII spaces) and must be followed by `,` or `)`
 *     (apart from ASCII spaces);
 *   - no `/*` comments, no `\` escape directives, no non-ASCII/control bytes;
 *   - balanced closing `)` with fewer than 256 top-level attributes and length
 *     under 65,536 bytes.
 *
 * Anything outside this strict normal form returns `undefined` so the caller
 * falls back to the full reader (`store.getEntity` + `extractRootAttributesFromEntity`).
 */

import { getAttributeNames, type IfcDataStore } from '@ifc-lite/parser';

interface CompactColumnsProvider {
  getColumns(): { readonly expressIds: Uint32Array };
}

/**
 * True when any record id repeats in the STEP index or `byType` disagrees with
 * `byId`. In that case a known non-root bucket can hold an id whose `byId`
 * record has a rooted class, so the index builder uses a plain full scan.
 */
export function hasRepeatedRecordIds(
  byType: IfcDataStore['entityIndex']['byType'],
  byId: IfcDataStore['entityIndex']['byId'],
  deferred: IfcDataStore['deferredEntityIndex'],
): boolean {
  let totalBucketIds = 0;
  for (const [, ids] of byType) totalBucketIds += ids.length;
  const byIdSize = typeof byId?.size === 'number' ? byId.size : -1;
  const deferredSize = typeof deferred?.size === 'number' ? deferred.size : 0;
  if (byIdSize < 0 || deferredSize > 0 || totalBucketIds !== byIdSize) return true;
  if ('getColumns' in byId && typeof (byId as CompactColumnsProvider).getColumns === 'function') {
    const { expressIds } = (byId as CompactColumnsProvider).getColumns();
    if (expressIds.length !== totalBucketIds) return true;
    for (let i = 1; i < expressIds.length; i++) {
      if (expressIds[i] <= expressIds[i - 1]) return true;
    }
    return false;
  }
  for (const [type, ids] of byType) {
    for (let i = 0; i < ids.length; i++) {
      const ref = byId.get(ids[i]);
      if (!ref || ref.type.toUpperCase() !== type) return true;
    }
  }
  return false;
}

export interface GlobalIdSlot {
  readonly known: boolean;
  readonly index: number;
}

const globalIdSlotCache = new Map<string, GlobalIdSlot>();
const utf8Decoder = new TextDecoder('utf-8');

export function getGlobalIdSlot(typeUpper: string): GlobalIdSlot {
  let slot = globalIdSlotCache.get(typeUpper);
  if (!slot) {
    const names = getAttributeNames(typeUpper);
    slot = { known: names.length > 0, index: names.indexOf('GlobalId') };
    globalIdSlotCache.set(typeUpper, slot);
  }
  return slot;
}

function asciiFromBytes(buf: Uint8Array, s: number, e: number): string {
  const len = e - s;
  if (len === 0) return '';
  if (len === 22) {
    return String.fromCharCode(
      buf[s], buf[s + 1], buf[s + 2], buf[s + 3], buf[s + 4], buf[s + 5], buf[s + 6], buf[s + 7],
      buf[s + 8], buf[s + 9], buf[s + 10], buf[s + 11], buf[s + 12], buf[s + 13], buf[s + 14],
      buf[s + 15], buf[s + 16], buf[s + 17], buf[s + 18], buf[s + 19], buf[s + 20], buf[s + 21],
    );
  }
  return utf8Decoder.decode(buf.subarray(s, e));
}

const isSpace = (b: number): boolean => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;

/** Read printable-ASCII attribute 0 in strict normal form, or `undefined` to fall back. */
export function fastExtractAttr0(
  buf: Uint8Array, offset: number, length: number, expectedId: number, expectedTypeUpper: string,
): string | undefined {
  if (length === 0 || length >= 65536) return undefined;
  const end = offset + length;
  let i = offset;
  if (buf[i++] !== 0x23) return undefined;
  let id = 0, digits = 0;
  while (i < end && buf[i] >= 0x30 && buf[i] <= 0x39) { id = id * 10 + (buf[i++] - 0x30); digits++; }
  if (digits === 0 || id !== expectedId || id <= 0 || id > 0xffffffff) return undefined;
  while (i < end && isSpace(buf[i])) i++;
  if (i >= end || buf[i++] !== 0x3d) return undefined;
  while (i < end && isSpace(buf[i])) i++;
  const typeLen = expectedTypeUpper.length;
  if (i + typeLen > end) return undefined;
  for (let k = 0; k < typeLen; k++) {
    let b = buf[i + k];
    if (b >= 0x61 && b <= 0x7a) b -= 32;
    if (b !== expectedTypeUpper.charCodeAt(k)) return undefined;
  }
  i += typeLen;
  while (i < end && isSpace(buf[i])) i++;
  if (i >= end || buf[i++] !== 0x28) return undefined;
  while (i < end && isSpace(buf[i])) i++;
  if (i >= end || buf[i] !== 0x27) return undefined;
  const strStart = ++i;
  while (i < end && buf[i] !== 0x27) {
    const b = buf[i++];
    if (b === 0x5c || b < 0x20 || b > 0x7e) return undefined;
  }
  if (i >= end) return undefined;
  const strEnd = i++;
  if (i < end && buf[i] === 0x27) return undefined;
  while (i < end && isSpace(buf[i])) i++;
  if (i >= end || (buf[i] !== 0x2c && buf[i] !== 0x29)) return undefined;

  let depth = 1, topCommas = 0, expectValue = false;
  while (i < end) {
    const b = buf[i];
    if (isSpace(b)) { i++; continue; }
    if (b === 0x27) {
      if (!expectValue) return undefined;
      for (i++; i < end; i++) {
        const sb = buf[i];
        if (sb === 0x5c || sb < 0x20 || sb > 0x7e) return undefined;
        if (sb === 0x27) {
          if (i + 1 < end && buf[i + 1] === 0x27) { i++; continue; }
          break;
        }
      }
      if (i >= end) return undefined;
      i++;
      while (i < end && isSpace(buf[i])) i++;
      if (i >= end || (buf[i] !== 0x2c && buf[i] !== 0x29)) return undefined;
      expectValue = false;
      continue;
    }
    if (b === 0x2f && i + 1 < end && buf[i + 1] === 0x2a) return undefined;
    if (b === 0x28) { depth++; expectValue = true; i++; continue; }
    if (b === 0x29) {
      if (--depth === 0) return asciiFromBytes(buf, strStart, strEnd);
      expectValue = false;
      i++;
      continue;
    }
    if (b === 0x2c) {
      if (depth === 1 && ++topCommas >= 255) return undefined;
      expectValue = true;
      i++;
      continue;
    }
    if (b < 0x20 || b > 0x7e) return undefined;
    expectValue = false;
    i++;
  }
  return undefined;
}
