/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lossless STEP provenance carrier for IFC5 (IFCX) export.
 *
 * When `Ifc5Exporter.export({ preserveStep: true })` runs on a STEP-backed
 * store, the native IFC5 tree (`bsi::ifc::class`, `bsi::ifc::prop::*`,
 * `bsi::ifc::material`, children, meshes) is emitted unchanged so standard
 * IFCX readers see a normal IFC5 model, while exact STEP provenance rides in
 * inline-schema-declared `ifclite::step::*` attributes (following the same
 * extension pattern as `IFCX_APPEARANCE_SCHEMAS` and buildingSMART's
 * `Hello_Wall` `originalStepInstance` convention).
 */

import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import { decodeIfcString, stepStringLiteralEnd } from '@ifc-lite/encoding';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcxNode, IfcxSchema } from '@ifc-lite/ifcx';
import { readStepSlots } from './step-argument-parser.js';
import { withoutComments } from './step-comment-skip.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import { StepExporter } from './step-exporter.js';
import type { IfcSchemaVersion } from './schema-converter.js';

export const IFCX_STEP_HEADER = 'ifclite::step::header';
export const IFCX_STEP_INSTANCE = 'ifclite::step::instance';
export const IFCX_STEP_RECORDS = 'ifclite::step::records';

const STEP_CHUNK_SIZE = 4096;

export interface IfcxStepHeader {
  schemaVersion: string;
  encoding?: 'utf8' | 'latin1';
  statements: string[];
}

export interface IfcxStepInstance {
  id: number;
  record: string;
  baselineName?: string;
  baselineDescription?: string;
}

/** Inline IFCX schemas so strict validators accept every `ifclite::step::*` key. */
const IFCX_STEP_SCHEMAS: Record<string, IfcxSchema> = {
  [IFCX_STEP_HEADER]: {
    value: {
      dataType: 'Object',
      objectRestrictions: {
        values: {
          schemaVersion: { dataType: 'String' },
          encoding: { optional: true, dataType: 'Enum', enumRestrictions: { options: ['utf8', 'latin1'] } },
          statements: { dataType: 'Array', arrayRestrictions: { value: { dataType: 'String' } } },
        },
      },
    },
  },
  [IFCX_STEP_INSTANCE]: {
    value: {
      dataType: 'Object',
      objectRestrictions: {
        values: {
          id: { dataType: 'Integer' },
          record: { dataType: 'String' },
          baselineName: { optional: true, dataType: 'String' },
          baselineDescription: { optional: true, dataType: 'String' },
        },
      },
    },
  },
  [IFCX_STEP_RECORDS]: {
    value: {
      dataType: 'Array',
      arrayRestrictions: { value: { dataType: 'String' } },
    },
  },
};

interface ScannedStepSource {
  headerStatements: string[];
  records: Array<{ id: number; body: string }>;
  duplicateIds: Set<number>;
}

/** Decode STEP bytes without losing non-UTF-8 Latin-1 octets (SAB-safe). */
function decodeStepBytes(bytes: Uint8Array): { text: string; encoding: 'utf8' | 'latin1' } {
  const view = typeof SharedArrayBuffer !== 'undefined' && bytes.buffer instanceof SharedArrayBuffer
    ? new Uint8Array(bytes)
    : bytes;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(view), encoding: 'utf8' };
  } catch {
    // swallow-ok: STEP files may contain raw ISO-8859-1 bytes; preserve byte-for-byte via Latin-1
    const parts: string[] = [];
    for (let i = 0; i < view.length; i += 32_768) {
      parts.push(String.fromCharCode(...view.subarray(i, i + 32_768)));
    }
    return { text: parts.join(''), encoding: 'latin1' };
  }
}

/** Compute UTF-8 byte length without allocating a full encoded Uint8Array. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** Scan until the matching top-level `;` terminating a STEP statement, or -1. */
function scanStatementEnd(text: string, from: number): number {
  const n = text.length;
  let depth = 0;
  for (let i = from; i < n; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x2f && text.charCodeAt(i + 1) === 0x2a) { // /*
      const close = text.indexOf('*/', i + 2);
      if (close < 0) return -1;
      i = close + 1;
    } else if (code === 0x27) { // '
      const end = stepStringLiteralEnd(text, i);
      if (end < 0) return -1;
      i = end - 1;
    } else if (code === 0x22) { // "
      const close = text.indexOf('"', i + 1);
      if (close < 0) return -1;
      i = close;
    } else if (code === 0x28) { // (
      depth++;
    } else if (code === 0x29) { // )
      if (depth === 0) return -1;
      depth--;
    } else if (code === 0x3b && depth === 0) { // ;
      return i;
    }
  }
  return -1;
}

/** Extract STEP HEADER statements and DATA `#id=body;` records (simple and complex). */
function scanStepForIfcx(rawText: string): ScannedStepSource {
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const n = text.length;

  let cursor = skipStepTrivia(text, 0);
  if (cursor < 0) throw new Error('Malformed STEP source: unclosed comment before ISO-10303-21.');
  const magicEnd = scanStatementEnd(text, cursor);
  if (magicEnd < 0 || withoutComments(text.slice(cursor, magicEnd + 1)).toUpperCase() !== 'ISO-10303-21;') {
    throw new Error('Malformed STEP source: missing ISO-10303-21; header.');
  }
  cursor = skipStepTrivia(text, magicEnd + 1);
  if (cursor < 0) throw new Error('Malformed STEP source: unclosed comment before HEADER.');
  const headerStartEnd = scanStatementEnd(text, cursor);
  if (headerStartEnd < 0 || withoutComments(text.slice(cursor, headerStartEnd + 1)).toUpperCase() !== 'HEADER;') {
    throw new Error('Malformed STEP source: missing HEADER; section.');
  }
  cursor = headerStartEnd + 1;

  const headerStatements: string[] = [];
  let headerClosed = false;
  while (cursor < n) {
    cursor = skipStepTrivia(text, cursor);
    if (cursor < 0 || cursor >= n) break;
    const end = scanStatementEnd(text, cursor);
    if (end < 0) throw new Error('Malformed STEP source: unterminated HEADER statement.');
    const stmt = text.slice(cursor, end + 1);
    cursor = end + 1;
    if (withoutComments(stmt).toUpperCase() === 'ENDSEC;') {
      headerClosed = true;
      break;
    }
    headerStatements.push(stmt);
  }
  if (!headerClosed) throw new Error('Malformed STEP source: HEADER section missing ENDSEC;.');

  const records: Array<{ id: number; body: string }> = [];
  const seenIds = new Set<number>();
  const duplicateIds = new Set<number>();
  let foundData = false;
  let foundEndIso = false;

  while (cursor < n) {
    cursor = skipStepTrivia(text, cursor);
    if (cursor < 0) throw new Error('Malformed STEP source: unclosed comment between sections.');
    if (cursor >= n) break;
    const secEnd = scanStatementEnd(text, cursor);
    if (secEnd < 0) throw new Error('Malformed STEP source: unterminated section header.');
    const secHeader = withoutComments(text.slice(cursor, secEnd + 1)).toUpperCase();
    cursor = secEnd + 1;
    if (secHeader === 'END-ISO-10303-21;') {
      foundEndIso = true;
      break;
    }
    if (!secHeader.startsWith('DATA') || (secHeader !== 'DATA;' && !/^DATA\s*\(/.test(secHeader))) {
      // Skip non-DATA sections (e.g. ANCHOR/REFERENCE/SIGNATURE) until their ENDSEC;
      while (cursor < n) {
        cursor = skipStepTrivia(text, cursor);
        if (cursor < 0 || cursor >= n) break;
        const skipEnd = scanStatementEnd(text, cursor);
        if (skipEnd < 0) throw new Error('Malformed STEP source: unterminated section statement.');
        const token = withoutComments(text.slice(cursor, skipEnd + 1)).toUpperCase();
        cursor = skipEnd + 1;
        if (token === 'ENDSEC;') break;
      }
      continue;
    }
    foundData = true;
    let dataClosed = false;
    while (cursor < n) {
      cursor = skipStepTrivia(text, cursor);
      if (cursor < 0) throw new Error('Malformed STEP source: unclosed comment in DATA section.');
      if (cursor >= n) break;
      if (text.charCodeAt(cursor) !== 0x23) { // '#'
        const end = scanStatementEnd(text, cursor);
        if (end < 0) throw new Error('Malformed STEP source: unexpected token in DATA section.');
        const token = withoutComments(text.slice(cursor, end + 1)).toUpperCase();
        cursor = end + 1;
        if (token === 'ENDSEC;') {
          dataClosed = true;
          break;
        }
        throw new Error(`Malformed STEP source: unexpected DATA statement "${token.slice(0, 40)}".`);
      }
      let idEnd = cursor + 1;
      while (idEnd < n) {
        const d = text.charCodeAt(idEnd);
        if (d < 0x30 || d > 0x39) break;
        idEnd++;
      }
      if (idEnd === cursor + 1) throw new Error('Malformed STEP source: missing entity id after #.');
      const id = Number(text.slice(cursor + 1, idEnd));
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Malformed STEP source: invalid entity id #${text.slice(cursor + 1, idEnd)}.`);
      const eq = skipStepTrivia(text, idEnd);
      if (eq < 0 || text.charCodeAt(eq) !== 0x3d) throw new Error(`Malformed STEP source: expected '=' after #${id}.`);
      const bodyStart = skipStepTrivia(text, eq + 1);
      if (bodyStart < 0 || bodyStart >= n) throw new Error(`Malformed STEP source: missing body for #${id}.`);
      const semi = scanStatementEnd(text, bodyStart);
      if (semi < 0) throw new Error(`Malformed STEP source: unterminated record #${id}.`);
      const body = text.slice(bodyStart, semi + 1);
      if (seenIds.has(id)) duplicateIds.add(id);
      else seenIds.add(id);
      records.push({ id, body });
      cursor = semi + 1;
    }
    if (!dataClosed) throw new Error('Malformed STEP source: DATA section missing ENDSEC;.');
  }

  if (!foundData || !foundEndIso) {
    throw new Error('Malformed STEP source: missing DATA section or END-ISO-10303-21; terminator.');
  }
  return { headerStatements, records, duplicateIds };
}

function decodeStepStringSlot(slot: string | undefined): string | undefined {
  if (slot === undefined) return undefined;
  const trimmed = withoutComments(slot);
  if (!trimmed.startsWith("'") || stepStringLiteralEnd(trimmed, 0) !== trimmed.length) return undefined;
  return decodeIfcString(trimmed.slice(1, -1).replace(/''/g, "'"));
}

function uniquePath(occupied: Set<string>, proposed: string): string {
  let path = proposed;
  for (let suffix = 1; occupied.has(path); suffix++) path = `${proposed}-${suffix}`;
  occupied.add(path);
  return path;
}

/**
 * Attach lossless STEP provenance to an IFCX node list and return the inline
 * schemas required for strict schema validation.
 */
export function attachStepRoundtrip(
  dataStore: IfcDataStore,
  mutationView: MutablePropertyView | null,
  sourceSchema: IfcSchemaVersion,
  applyMutations: boolean,
  visibleOnly: boolean | undefined,
  nodes: IfcxNode[],
  emittedNodeByExpressId: ReadonlyMap<number, IfcxNode>,
): Record<string, IfcxSchema> {
  if (visibleOnly) {
    throw new Error('preserveStep cannot be combined with visibleOnly filtering.');
  }
  const source = asSourceBytes(dataStore.source);
  if (source.byteLength === 0) return {};

  const hasPendingEdits = applyMutations && mutationView !== null && mutationView.hasPendingChanges?.() !== false;
  const stepBytes = hasPendingEdits
    ? new StepExporter(dataStore, mutationView).export({ schema: sourceSchema, preserveSource: true }).content
    : source.slice(0, source.byteLength);

  const { text, encoding } = decodeStepBytes(stepBytes);
  const scanned = scanStepForIfcx(text);

  // Track occupied and duplicate paths so we never collide or overwrite a shared path.
  const pathCounts = new Map<string, number>();
  const occupied = new Set<string>();
  for (const node of nodes) {
    pathCounts.set(node.path, (pathCounts.get(node.path) ?? 0) + 1);
    occupied.add(node.path);
  }

  const remaining: string[] = [];
  for (const { id, body } of scanned.records) {
    const targetNode = !scanned.duplicateIds.has(id) ? emittedNodeByExpressId.get(id) : undefined;
    if (targetNode && pathCounts.get(targetNode.path) === 1) {
      const attrs = (targetNode.attributes ??= {});
      const instance: IfcxStepInstance = { id, record: body };
      // Capture exported Name/Description only when they differ from the STEP
      // literal (e.g. spatial-tree fallback display names), so unedited
      // round-trips never invent phantom edits on reverse conversion.
      const parsed = readStepSlots(`#${id}=${body}`);
      if (parsed && parsed.slots.length >= 4) {
        const exportedName = attrs['bsi::ifc::prop::Name'];
        const stepName = decodeStepStringSlot(parsed.slots[2]);
        if (typeof exportedName === 'string' && exportedName !== stepName) {
          instance.baselineName = exportedName;
        }
        const exportedDesc = attrs['bsi::ifc::prop::Description'];
        const stepDesc = decodeStepStringSlot(parsed.slots[3]);
        if (typeof exportedDesc === 'string' && exportedDesc !== stepDesc) {
          instance.baselineDescription = exportedDesc;
        }
      }
      attrs[IFCX_STEP_INSTANCE] = instance;
    } else {
      remaining.push(`#${id}=${body}`);
    }
  }

  const headerValue: IfcxStepHeader = {
    schemaVersion: sourceSchema,
    ...(encoding === 'latin1' ? { encoding } : {}),
    statements: scanned.headerStatements,
  };
  nodes.push({
    path: uniquePath(occupied, 'ifclite-step-header'),
    attributes: { [IFCX_STEP_HEADER]: headerValue },
  });

  for (let i = 0, chunkIdx = 0; i < remaining.length; i += STEP_CHUNK_SIZE, chunkIdx++) {
    nodes.push({
      path: uniquePath(occupied, `ifclite-step-records-${chunkIdx}`),
      attributes: { [IFCX_STEP_RECORDS]: remaining.slice(i, i + STEP_CHUNK_SIZE) },
    });
  }

  return IFCX_STEP_SCHEMAS;
}
