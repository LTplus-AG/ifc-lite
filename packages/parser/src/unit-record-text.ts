/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { asSourceBytes, type IfcSourceBytes } from './source-bytes.js';
import type { EntityRef } from './types.js';

/** Bounds for one text, as the references come from the file. Everything past them reads as `?`. */
const MAX_RECORDS = 64;
const MAX_BYTES = 16 * 1024;

/** A quoted string, a comment, a reference, or space between tokens. */
const TOKENS = /'(?:[^']|'')*'|\/\*[\s\S]*?\*\/|#(\d+)|[\s;]+/g;

/**
 * How the file writes a unit, with every reference replaced by the record it
 * names. A unit that cannot be read has no scale to compare by, but two files
 * that write it alike mean the same unit (#14926). Express ids are left out,
 * because an export numbers its records anew. A missing record is `?`.
 */
export function unitRecordText(
  source: Uint8Array | IfcSourceBytes,
  entityIndex: { byId: { get(expressId: number): EntityRef | undefined } },
  expressId: number,
): string {
  const bytes = asSourceBytes(source), path = new Set<number>();
  let records = 0, read = 0;
  const write = (id: number): string => {
    // @raw-entity-enumeration-ok the text of a unit as the parsed source writes it
    const ref = entityIndex.byId.get(id);
    if (!ref || path.has(id) || ++records > MAX_RECORDS || (read += ref.byteLength) > MAX_BYTES) return '?';
    path.add(id);
    const record = bytes.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength);
    const text = record.slice(record.indexOf('=') + 1).replace(TOKENS, (token: string, child: string | undefined) =>
      child ? write(Number(child)) : token.startsWith("'") ? token : '');
    path.delete(id);
    return text;
  };
  return write(expressId);
}
