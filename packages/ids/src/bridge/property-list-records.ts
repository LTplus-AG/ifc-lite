/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';

const QUOTE = 0x27, OPEN = 0x28, CLOSE = 0x29, STAR = 0x2a, COMMA = 0x2c, SLASH = 0x2f, BACKSLASH = 0x5c;

/**
 * Can attribute 5 of the STEP record in `bytes[start..end)` decode to a list?
 * True for a list and a typed value, and for every spelling this scan does not
 * follow (a comment, a `\S\'` in a string), so it never misses one.
 */
function mayListAtAttribute5(bytes: Uint8Array, start: number, end: number): boolean {
  let i = start;
  while (i < end && bytes[i] !== OPEN) if (bytes[i++] === SLASH) return true;
  let attribute = 0;
  let depth = 0;
  for (i++; i < end; i++) {
    const c = bytes[i];
    if (c === QUOTE) {
      // A doubled quote reads as the end of one string and the start of the next.
      do i++; while (i < end && bytes[i] !== QUOTE);
      if (bytes[i - 1] === BACKSLASH && bytes[i - 3] === BACKSLASH) return true;
    } else if (c === OPEN) depth++;
    else if (c === CLOSE) { if (depth-- === 0) return false; }
    else if (c === SLASH && bytes[i + 1] === STAR) return true;
    else if (c === COMMA && depth === 0 && ++attribute === 5) {
      do i++; while (i < end && bytes[i] <= 0x20);
      const first = bytes[i];
      return i < end && (first === OPEN || first === SLASH || first >= 0x41);
    }
  }
  return false;
}

/**
 * Add every record that may list property sets at attribute 5. The property read
 * falls back to `extractTypeEntityOwnProperties`, which reads that list on any
 * class: type objects and `IfcRelDeclares` have one by schema, a damaged or
 * vendor record may have one too. So this looks at the records, not at classes.
 */
export function addRecordsThatMayListPropertySets(store: IfcDataStore, out: Set<number>): void {
  const { source } = store;
  // Resident bytes are read in place. Compressed ones block by block, as the full scan would.
  const whole = source.isResident ? source.slice(0, source.byteLength) : undefined;
  const check = (id: number, at: number, length: number) => {
    const found = whole
      ? mayListAtAttribute5(whole, at, Math.min(at + length, whole.length))
      : mayListAtAttribute5(source.slice(at, at + length), 0, length);
    if (found) out.add(id);
  };
  // @raw-entity-enumeration-ok finds candidate records only; visibility is applied to the candidates afterwards
  const { byId, byType } = store.entityIndex;
  if ('getColumns' in byId && typeof byId.getColumns === 'function') {
    const { expressIds, byteOffsets, byteLengths } = (byId as {
      getColumns(): { expressIds: Uint32Array; byteOffsets: ArrayLike<number>; byteLengths: ArrayLike<number> };
    }).getColumns();
    for (let i = 0; i < expressIds.length; i++) check(expressIds[i], byteOffsets[i], byteLengths[i]);
    return;
  }
  for (const ids of byType.values()) {
    for (const id of ids) {
      const ref = byId.get(id);
      if (ref) check(id, ref.byteOffset, ref.byteLength);
    }
  }
}
