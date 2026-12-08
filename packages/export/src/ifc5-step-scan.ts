/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared STEP (ISO 10303-21) framing, validation, and reference-pruning
 * helpers for lossless IFC4 <-> IFCX round-trips.
 */

import { decodeIfcString, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { BARE_REF_RE, filterHiddenRefsFromRelationshipLine } from './reference-collector.js';
import { readStepSlots, replaceStepArgument, splitStepListBody, unwrapStepListSlot } from './step-argument-parser.js';
import { withoutComments } from './step-comment-skip.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import { refsOutsideStrings } from './step-subset-relations.js';
import type { StepTargetSchema } from './ifcx-to-step.js';
import type { IfcSchemaVersion } from './schema-converter.js';

export interface ScannedStepSource {
  headerStatements: string[];
  records: Array<{ id: number; body: string }>;
}

/** Decode a single STEP string literal slot, or return undefined for non-strings / `$`. */
export function decodeStepStringSlot(slot: string | undefined): string | undefined {
  if (slot === undefined) return undefined;
  const trimmed = withoutComments(slot);
  if (!trimmed.startsWith("'") || stepStringLiteralEnd(trimmed, 0) !== trimmed.length) return undefined;
  return decodeIfcString(trimmed.slice(1, -1).replace(/''/g, "'"));
}

/** Scan until the matching top-level `;` terminating a STEP statement, or -1. */
export function scanStatementEnd(text: string, from: number): number {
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

/** Normalize a `;`-terminated section keyword, stripping comments and spaces before `;`. */
function sectionKeyword(stmt: string): string {
  return withoutComments(stmt.slice(0, -1)).toUpperCase();
}

function isIdentChar(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
    || (code >= 0x30 && code <= 0x39) || code === 0x5f;
}

/** Return the index of the `)` closing the `(` at `openPos`, or -1. */
function matchingCloseParen(text: string, openPos: number, limit: number): number {
  let depth = 0;
  for (let i = openPos; i < limit; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x2f && text.charCodeAt(i + 1) === 0x2a) {
      const close = text.indexOf('*/', i + 2);
      if (close < 0 || close >= limit) return -1;
      i = close + 1;
    } else if (code === 0x27) {
      const end = stepStringLiteralEnd(text, i);
      if (end < 0 || end > limit) return -1;
      i = end - 1;
    } else if (code === 0x22) {
      const close = text.indexOf('"', i + 1);
      if (close < 0 || close >= limit) return -1;
      i = close;
    } else if (code === 0x28) {
      depth++;
    } else if (code === 0x29) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Validate a single STEP HEADER statement (e.g. FILE_NAME(...);) with no trailing statements. */
export function validateStepHeaderStatement(stmt: string): void {
  const start = skipStepTrivia(stmt, 0);
  if (start < 0 || start >= stmt.length) throw new Error('Invalid preserved STEP header statement: empty.');
  const semi = scanStatementEnd(stmt, start);
  if (semi < 0 || skipStepTrivia(stmt, semi + 1) !== stmt.length) {
    throw new Error(`Invalid preserved STEP header statement: "${stmt.slice(0, 40)}".`);
  }
  let nameEnd = start;
  while (nameEnd < semi && isIdentChar(stmt.charCodeAt(nameEnd))) nameEnd++;
  const name = stmt.slice(start, nameEnd).toUpperCase();
  const open = skipStepTrivia(stmt, nameEnd);
  if (!name || open < 0 || stmt.charCodeAt(open) !== 0x28) {
    throw new Error(`Invalid preserved STEP header statement: "${stmt.slice(0, 40)}".`);
  }
  if (name === 'ENDSEC' || name === 'DATA' || name === 'HEADER') {
    throw new Error(`Disallowed section keyword in STEP header statement: "${name}".`);
  }
  const close = matchingCloseParen(stmt, open, semi);
  if (close < 0 || skipStepTrivia(stmt, close + 1) !== semi) {
    throw new Error(`Invalid preserved STEP header statement: "${stmt.slice(0, 40)}".`);
  }
}

/** Validate a single STEP entity body (`TYPE(...);` or complex `(...);`) with no `#id=` prefix or trailing tokens. */
export function validateStepEntityBody(body: string): void {
  const start = skipStepTrivia(body, 0);
  if (start < 0 || start >= body.length) throw new Error('Invalid preserved STEP entity body: empty.');
  if (body.charCodeAt(start) === 0x23) {
    throw new Error(`Invalid preserved STEP entity body: unexpected #id prefix in "${body.slice(0, 40)}".`);
  }
  const semi = scanStatementEnd(body, start);
  if (semi < 0 || skipStepTrivia(body, semi + 1) !== body.length) {
    throw new Error(`Invalid preserved STEP entity body: "${body.slice(0, 40)}".`);
  }
  const first = body.charCodeAt(start);
  let open: number;
  if (first === 0x28) {
    open = start;
  } else {
    let nameEnd = start;
    while (nameEnd < semi && isIdentChar(body.charCodeAt(nameEnd))) nameEnd++;
    open = skipStepTrivia(body, nameEnd);
    if (nameEnd === start || open < 0 || body.charCodeAt(open) !== 0x28) {
      throw new Error(`Invalid preserved STEP entity body: "${body.slice(0, 40)}".`);
    }
  }
  const close = matchingCloseParen(body, open, semi);
  if (close < 0 || skipStepTrivia(body, close + 1) !== semi) {
    throw new Error(`Invalid preserved STEP entity body: trailing tokens before ';' in "${body.slice(0, 40)}".`);
  }
}

/** Parse and strictly validate one `#id=BODY;` line from an `ifclite::step::records` chunk. */
export function parseStepChunkLine(line: string): { id: number; line: string } {
  const start = skipStepTrivia(line, 0);
  if (start < 0 || line.charCodeAt(start) !== 0x23) {
    throw new Error(`Invalid preserved STEP record: missing #id prefix in "${line.slice(0, 40)}".`);
  }
  let end = start + 1;
  while (end < line.length) {
    const d = line.charCodeAt(end);
    if (d < 0x30 || d > 0x39) break;
    end++;
  }
  const id = Number(line.slice(start + 1, end));
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`Invalid preserved STEP record id in "${line.slice(0, 40)}".`);
  }
  const eq = skipStepTrivia(line, end);
  if (eq < 0 || line.charCodeAt(eq) !== 0x3d) {
    throw new Error(`Invalid preserved STEP record: expected '=' after #${id}.`);
  }
  validateStepEntityBody(line.slice(eq + 1));
  return { id, line };
}

/** Extract STEP HEADER statements and DATA `#id=body;` records (strict single-DATA Part 21 framing). */
export function scanStepForIfcx(rawText: string): ScannedStepSource {
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const n = text.length;

  let cursor = skipStepTrivia(text, 0);
  if (cursor < 0) throw new Error('Malformed STEP source: unclosed comment before ISO-10303-21.');
  const magicEnd = scanStatementEnd(text, cursor);
  if (magicEnd < 0 || sectionKeyword(text.slice(cursor, magicEnd + 1)) !== 'ISO-10303-21') {
    throw new Error('Malformed STEP source: missing ISO-10303-21; header.');
  }
  cursor = skipStepTrivia(text, magicEnd + 1);
  if (cursor < 0) throw new Error('Malformed STEP source: unclosed comment before HEADER.');
  const headerStartEnd = scanStatementEnd(text, cursor);
  if (headerStartEnd < 0 || sectionKeyword(text.slice(cursor, headerStartEnd + 1)) !== 'HEADER') {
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
    if (sectionKeyword(stmt) === 'ENDSEC') {
      headerClosed = true;
      break;
    }
    headerStatements.push(stmt);
  }
  if (!headerClosed) throw new Error('Malformed STEP source: HEADER section missing ENDSEC;.');

  const records: Array<{ id: number; body: string }> = [];
  const seenIds = new Set<number>();
  let foundData = false;
  let foundEndIso = false;

  while (cursor < n) {
    cursor = skipStepTrivia(text, cursor);
    if (cursor < 0) throw new Error('Malformed STEP source: unclosed comment between sections.');
    if (cursor >= n) break;
    const secEnd = scanStatementEnd(text, cursor);
    if (secEnd < 0) throw new Error('Malformed STEP source: unterminated section header.');
    const secKeyword = sectionKeyword(text.slice(cursor, secEnd + 1));
    cursor = secEnd + 1;
    if (secKeyword === 'END-ISO-10303-21') {
      foundEndIso = true;
      break;
    }
    if (secKeyword !== 'DATA') {
      throw new Error(`Unsupported STEP section "${secKeyword.slice(0, 40)}" for lossless IFCX round-trip.`);
    }
    if (foundData) {
      throw new Error('Multiple DATA sections are not supported for lossless IFCX round-trip.');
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
        const stmt = text.slice(cursor, end + 1);
        cursor = end + 1;
        if (sectionKeyword(stmt) === 'ENDSEC') {
          dataClosed = true;
          break;
        }
        throw new Error(`Malformed STEP source: unexpected DATA statement "${stmt.slice(0, 40)}".`);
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
      if (seenIds.has(id)) throw new Error(`Duplicate STEP entity id #${id} in source.`);
      seenIds.add(id);
      records.push({ id, body });
      cursor = semi + 1;
    }
    if (!dataClosed) throw new Error('Malformed STEP source: DATA section missing ENDSEC;.');
  }

  if (!foundData || !foundEndIso) {
    throw new Error('Malformed STEP source: missing DATA section or END-ISO-10303-21; terminator.');
  }
  const trailing = skipStepTrivia(text, cursor);
  if (trailing !== n) {
    throw new Error('Malformed STEP source: unexpected content after END-ISO-10303-21;.');
  }
  return { headerStatements, records };
}

function normalizeStepSchema(schema: string): StepTargetSchema {
  const upper = schema.trim().toUpperCase();
  if (upper === 'IFC2X3' || upper.startsWith('IFC2X3_')) return 'IFC2X3';
  if (upper === 'IFC4X3' || upper.startsWith('IFC4X3_') || upper === 'IFC4.3' || upper.startsWith('IFC4.3_')) return 'IFC4X3';
  if (upper === 'IFC4' || upper.startsWith('IFC4_')) return 'IFC4';
  throw new Error(`Unsupported preserved STEP schema version "${schema}".`);
}

export function readPreservedStepSchema(schema: string, statements: string[]): StepTargetSchema {
  const expected = normalizeStepSchema(schema);
  const required = new Map([['FILE_DESCRIPTION', 2], ['FILE_NAME', 7], ['FILE_SCHEMA', 1]]);
  for (const statement of statements) {
    const parsed = readStepSlots(`#1=${statement}`);
    if (!parsed) throw new Error('Invalid preserved STEP header statement.');
    const count = required.get(parsed.type);
    if (count === undefined) {
      if (['FILE_DESCRIPTION', 'FILE_NAME', 'FILE_SCHEMA'].includes(parsed.type)) {
        throw new Error(`Duplicate STEP header statement ${parsed.type}.`);
      }
      continue;
    }
    if (parsed.slots.length !== count) throw new Error(`Invalid STEP header statement ${parsed.type}.`);
    required.delete(parsed.type);
    if (parsed.type !== 'FILE_SCHEMA') continue;
    const list = unwrapStepListSlot(parsed.slots[0]);
    const identifiers = list ? splitStepListBody(list.body) : [];
    if (identifiers.length === 0 || identifiers.some((slot) => {
      const identifier = decodeStepStringSlot(slot);
      return !identifier || normalizeStepSchema(identifier) !== expected;
    })) throw new Error(`STEP FILE_SCHEMA does not match ${schema} provenance.`);
  }
  if (required.size) throw new Error(`Missing STEP header: ${[...required.keys()].join(', ')}.`);
  return expected;
}

function stepBodySlice(line: string): string {
  let i = skipStepTrivia(line, 0);
  if (i < 0 || line.charCodeAt(i) !== 0x23) return line;
  i++;
  while (i < line.length && line.charCodeAt(i) >= 0x30 && line.charCodeAt(i) <= 0x39) i++;
  const eq = skipStepTrivia(line, i);
  return eq >= 0 && line.charCodeAt(eq) === 0x3d ? line.slice(eq + 1) : line;
}

/** Prune references to deleted IFCX entities from IFCREL* lines and warn on non-relationship dangling refs. */
export function pruneDeletedStepRecords<T extends { id: number; line: string }>(
  records: T[],
  deletedIds: Set<number>,
  schema: IfcSchemaVersion,
  warnings: string[],
): T[] {
  if (deletedIds.size === 0) return records;
  const excluded = new Set(deletedIds);
  const isDeleted = (id: number): boolean => excluded.has(id);
  const dependents = new Map<number, Set<T>>();
  const relationships = new Map<T, string>();
  for (const rec of records) {
    if (!readStepSlots(rec.line)?.type.startsWith('IFCREL')) continue;
    relationships.set(rec, rec.line);
    for (const ref of refsOutsideStrings(stepBodySlice(rec.line))) {
      let group = dependents.get(ref);
      if (!group) dependents.set(ref, group = new Set());
      group.add(rec);
    }
  }

  // Resolve withheld relationships before emitting records, including forward references and cycles.
  let removed = [...excluded];
  while (removed.length > 0) {
    const affected = new Set<T>();
    for (const id of removed) {
      for (const rec of dependents.get(id) ?? []) affected.add(rec);
      dependents.delete(id);
    }
    removed = [];
    for (const rec of affected) {
      if (isDeleted(rec.id)) continue;
      const parsed = readStepSlots(rec.line);
      let line = rec.line;
      const parent = parsed?.type === 'IFCRELSPACEBOUNDARY1STLEVEL' || parsed?.type === 'IFCRELSPACEBOUNDARY2NDLEVEL'
        ? parsed.slots[9]?.match(BARE_REF_RE)
        : null;
      if (parent && schema !== 'IFC2X3' && isDeleted(Number(parent[1]))) {
        line = replaceStepArgument(line, 9, '$') ?? line;
      }
      const pruned = filterHiddenRefsFromRelationshipLine(line, isDeleted, schema);
      if (pruned === null) {
        excluded.add(rec.id);
        removed.push(rec.id);
      } else {
        relationships.set(rec, pruned);
      }
    }
  }

  const kept: T[] = [];
  for (const rec of records) {
    if (isDeleted(rec.id)) continue;
    const line = relationships.get(rec) ?? rec.line;
    for (const ref of refsOutsideStrings(stepBodySlice(line))) {
      if (isDeleted(ref)) {
        warnings.push(`STEP record #${rec.id} still references deleted entity #${ref}.`);
        break;
      }
    }
    kept.push(line === rec.line ? rec : { ...rec, line });
  }
  return kept;
}
