/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure-JS on-demand STEP record decoder for unbounded local IFC files.
 *
 * Operates directly on small bounded byte slices read from the OS `File` at
 * arbitrary 64-bit offsets (>4.5 GiB / >50 GiB) with byte-aligned lexical STEP
 * quote and comment tracking so `#id=` inside strings or `/* ... *\/` comments
 * never false-match, `localOffset` stays exact in bytes, and matched record
 * bodies decode as UTF-8. Reuses `@ifc-lite/encoding` (`decodeIfcString`) and
 * `@ifc-lite/data` (`IfcTypeEnumFromString` / `IfcTypeEnumToString`) for full
 * STEP escape and IFC EXPRESS PascalCase fidelity.
 */

import {
  IfcTypeEnum,
  IfcTypeEnumFromString,
  IfcTypeEnumToString,
} from '@ifc-lite/data';
import { decodeIfcString, isStepPageQuoteOperand } from '@ifc-lite/encoding';

export interface DecodedStepRecord {
  expressId: number;
  upperType: string;
  body: string;
  localOffset: number;
}

const UTF8_DECODER = new TextDecoder('utf-8');

function isStepSpaceCode(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 11 || ch === 12;
}

function isIdentCode(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95;
}

function skipStepTriviaBytes(bytes: Uint8Array, pos: number): number {
  let i = pos;
  const len = bytes.length;
  while (i < len) {
    const ch = bytes[i]!;
    if (isStepSpaceCode(ch)) { i++; continue; }
    if (ch === 47 && i + 1 < len && bytes[i + 1] === 42) {
      i += 2;
      while (i + 1 < len && !(bytes[i] === 42 && bytes[i + 1] === 47)) i++;
      i = i + 1 < len ? i + 2 : len;
      continue;
    }
    break;
  }
  return i;
}

// Copy at most three bytes so continuation state never pins a read window.
function pageTail(bytes: Uint8Array, prior?: Uint8Array): Uint8Array {
  if (!prior || bytes.length >= 3) return Uint8Array.from(bytes.subarray(-3));
  return Uint8Array.of(...prior.subarray(bytes.length - 3), ...bytes);
}

// Byte equivalent of isStepPageQuoteOperand. PAGE consumes its operand before
// doubled-quote handling, so the last apostrophe in '5\S\'' closes the string.
function isPageOperand(bytes: Uint8Array, pos: number, prior?: Uint8Array): boolean {
  if (pos < 3 && prior) {
    bytes = pageTail(bytes.subarray(0, pos), prior);
    pos = bytes.length;
  }
  return pos >= 3 && bytes[pos - 3] === 92 && bytes[pos - 2] === 83 && bytes[pos - 1] === 92;
}

function findRecordTerminatorBytes(bytes: Uint8Array, start: number): number {
  let inQuote = false;
  let inComment = false;
  const len = bytes.length;
  for (let i = start; i < len; i++) {
    const ch = bytes[i]!;
    if (inComment) {
      if (ch === 42 && i + 1 < len && bytes[i + 1] === 47) { inComment = false; i++; }
      continue;
    }
    if (inQuote) {
      if (ch === 39 && !isPageOperand(bytes, i)) {
        if (i + 1 < len && bytes[i + 1] === 39) { i++; continue; }
        inQuote = false;
      }
      continue;
    }
    if (ch === 47 && i + 1 < len && bytes[i + 1] === 42) { inComment = true; i++; continue; }
    if (ch === 39) { inQuote = true; continue; }
    if (ch === 59 /* ; */) return i;
  }
  return -1;
}

/** Preserve the original bytes through the first DATA statement, ignoring header literals and comments. */
export function readStepPreamble(head: Uint8Array): Uint8Array {
  let pos = 0;
  while (pos < head.length) {
    const start = skipStepTriviaBytes(head, pos);
    const end = findRecordTerminatorBytes(head, start);
    if (end < 0) break;
    if (UTF8_DECODER.decode(head.subarray(start, start + 4)).toUpperCase() === 'DATA') {
      const next = skipStepTriviaBytes(head, start + 4);
      if (next === end || head[next] === 40) return head.slice(0, end + 1);
    }
    pos = end + 1;
  }
  throw new Error('No complete STEP DATA statement in the scout window');
}

/** Decode a STEP string literal (`'...'`), un-doubling `''` before running `decodeIfcString`. */
export function unescapeStepString(raw: string): string {
  let s = raw.trim();
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) s = s.slice(1, -1);
  if (s.includes("''")) s = s.replace(/''/g, "'");
  return s.includes('\\') ? decodeIfcString(s) : s;
}

export interface StepScanOptions {
  targetIds?: ReadonlySet<number>;
  targetTypes?: ReadonlySet<string>;
  captureHeaderSchema?: boolean;
  initialInQuote?: boolean;
  /** Last three bytes preceding this slice when resuming a literal. */
  initialPagePrefix?: Uint8Array;
  initialInComment?: boolean;
  initialAtRecordBoundary?: boolean;
  onRecord: (rec: DecodedStepRecord) => boolean | void;
}

export interface StepScanStateResult {
  schema: string | null;
  endedInQuote: boolean;
  endedPagePrefix?: Uint8Array;
  endedInComment: boolean;
  /** A PAGE operand cannot open a literal. The scan may have started inside one. */
  unquotedPageOperand: boolean;
}

/**
 * Shared byte-aligned lexical STEP scanner: respects `'...'` strings (with `''`
 * escapes) and `/* ... *\/` comments, emits exact byte offsets and UTF-8 bodies,
 * and returns final lexical state so mid-file slices can verify quote parity.
 */
export function scanStepRecordsBytesWithState(bytes: Uint8Array, opts: StepScanOptions): StepScanStateResult {
  let schema: string | null = null;
  const len = bytes.length;
  let i = 0;
  let inQuote = Boolean(opts.initialInQuote);
  let unquotedPageOperand = false;
  const prior = inQuote ? opts.initialPagePrefix : undefined;
  let inComment = Boolean(opts.initialInComment);
  let atRecordBoundary = opts.initialAtRecordBoundary ?? (!inQuote && !inComment);

  while (i < len) {
    const ch = bytes[i]!;
    if (inComment) {
      if (ch === 42 && i + 1 < len && bytes[i + 1] === 47) { inComment = false; i += 2; }
      else i++;
      continue;
    }
    if (inQuote) {
      if (ch === 39 && !isPageOperand(bytes, i, prior)) {
        if (i + 1 < len && bytes[i + 1] === 39) { i += 2; continue; }
        inQuote = false;
      }
      i++;
      continue;
    }
    if (ch === 47 && i + 1 < len && bytes[i + 1] === 42) { inComment = true; i += 2; continue; }
    if (ch === 39) {
      if (isPageOperand(bytes, i, opts.initialPagePrefix)) unquotedPageOperand = true;
      inQuote = true;
      atRecordBoundary = false;
      i++;
      continue;
    }
    if (ch === 59 /* ; */) { atRecordBoundary = true; i++; continue; }
    if (isStepSpaceCode(ch)) { i++; continue; }

    if (atRecordBoundary && opts.captureHeaderSchema && schema === null && (ch === 70 || ch === 102)) {
      let p = i;
      while (p < len && isIdentCode(bytes[p]!)) p++;
      if (UTF8_DECODER.decode(bytes.subarray(i, p)).toUpperCase() === 'FILE_SCHEMA') {
        p = skipStepTriviaBytes(bytes, p);
        if (p < len && bytes[p] === 40) {
          const endSemi = findRecordTerminatorBytes(bytes, p);
          if (endSemi !== -1) {
            const outer = splitStepArgs(UTF8_DECODER.decode(bytes.subarray(p, endSemi)));
            const schemas = splitStepArgs(outer[0] ?? '');
            if (schemas[0]) schema = unescapeStepString(schemas[0]);
            i = endSemi + 1;
            atRecordBoundary = true;
            continue;
          }
        }
      }
    }

    if (atRecordBoundary && ch === 35 /* # */) {
      const start = i;
      let p = i + 1;
      let idVal = 0;
      let digits = 0;
      while (p < len) {
        const d = bytes[p]! - 48;
        if (d < 0 || d > 9) break;
        if (digits < 11) idVal = idVal * 10 + d;
        digits++;
        p++;
      }
      if (digits > 0 && digits <= 10 && idVal > 0 && (!opts.targetIds || opts.targetIds.has(idVal))) {
        p = skipStepTriviaBytes(bytes, p);
        if (p < len && bytes[p] === 61 /* = */) {
          p = skipStepTriviaBytes(bytes, p + 1);
          const typeStart = p;
          while (p < len && isIdentCode(bytes[p]!)) p++;
          const upperType = UTF8_DECODER.decode(bytes.subarray(typeStart, p)).toUpperCase();
          if (!opts.targetTypes || opts.targetTypes.has(upperType)) {
            p = skipStepTriviaBytes(bytes, p);
            if (p < len && bytes[p] === 40 /* ( */) {
              const endSemi = findRecordTerminatorBytes(bytes, p);
              if (endSemi !== -1) {
                const body = UTF8_DECODER.decode(bytes.subarray(p, endSemi));
                const stop = opts.onRecord({ expressId: idVal, upperType, body, localOffset: start });
                if (stop === true) return { schema, endedInQuote: inQuote, endedInComment: inComment, unquotedPageOperand };
                i = endSemi + 1;
                atRecordBoundary = true;
                continue;
              }
            }
          }
        }
      }
    }
    atRecordBoundary = false;
    i++;
  }
  return {
    schema, endedInQuote: inQuote, endedInComment: inComment, unquotedPageOperand,
    endedPagePrefix: inQuote ? pageTail(bytes, prior) : undefined,
  };
}

export function scanStepRecordsBytes(bytes: Uint8Array, opts: StepScanOptions): string | null {
  return scanStepRecordsBytesWithState(bytes, opts).schema;
}

/**
 * Find and verify one or more `#id = TYPE(...);` records inside a raw block
 * byte slice in a single byte-aligned lexical pass that respects STEP strings
 * and comments, returning exact byte offsets and UTF-8 decoded record bodies.
 */
export function findStepRecordsInBlock(
  blockBytes: Uint8Array,
  targetIds: ReadonlySet<number>,
): Map<number, DecodedStepRecord> {
  const found = new Map<number, DecodedStepRecord>();
  if (targetIds.size === 0) return found;
  scanStepRecordsBytes(blockBytes, {
    targetIds,
    onRecord: (rec) => {
      if (!found.has(rec.expressId)) {
        found.set(rec.expressId, rec);
        if (found.size === targetIds.size) return true;
      }
    },
  });
  return found;
}

export function findStepRecordInBlock(blockBytes: Uint8Array, targetId: number): DecodedStepRecord | null {
  const want = targetId >>> 0;
  return want === 0 ? null : (findStepRecordsInBlock(blockBytes, new Set([want])).get(want) ?? null);
}

export function stripStepComments(raw: string): string {
  const s = raw.trim();
  if (!s.includes('/*')) return s;
  const parts: string[] = [];
  let segStart = 0;
  let inQuote = false;
  let inComment = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (inComment) {
      if (ch === 42 && s.charCodeAt(i + 1) === 47) { inComment = false; i++; segStart = i + 1; }
      continue;
    }
    if (inQuote) {
      if (ch === 39 && !isStepPageQuoteOperand(s, i)) {
        if (s.charCodeAt(i + 1) === 39) { i++; continue; }
        inQuote = false;
      }
      continue;
    }
    if (ch === 47 && s.charCodeAt(i + 1) === 42) {
      if (i > segStart) parts.push(s.slice(segStart, i));
      inComment = true;
      i++;
      continue;
    }
    if (ch === 39) inQuote = true;
  }
  if (!inComment && segStart < s.length) parts.push(s.slice(segStart));
  return parts.join('').trim();
}

/** Split top-level STEP arguments of `(a0, a1, ...)`. */
export function splitStepArgs(body: string): string[] {
  const open = body.indexOf('(');
  if (open === -1) return [];
  const args: string[] = [];
  let depth = 0;
  let inQuote = false;
  let inComment = false;
  let segStart = open + 1;
  for (let i = open + 1; i < body.length; i++) {
    const ch = body.charCodeAt(i);
    if (inComment) {
      if (ch === 42 && body.charCodeAt(i + 1) === 47) { inComment = false; i++; }
      continue;
    }
    if (inQuote) {
      if (ch === 39 && !isStepPageQuoteOperand(body, i)) {
        if (body.charCodeAt(i + 1) === 39) { i++; continue; }
        inQuote = false;
      }
      continue;
    }
    if (ch === 47 && body.charCodeAt(i + 1) === 42) { inComment = true; i++; continue; }
    if (ch === 39) { inQuote = true; continue; }
    if (ch === 40) depth++;
    else if (ch === 41) {
      if (depth === 0) { args.push(stripStepComments(body.slice(segStart, i))); return args; }
      depth--;
    } else if (ch === 44 && depth === 0) {
      args.push(stripStepComments(body.slice(segStart, i)));
      segStart = i + 1;
    }
  }
  return args;
}

export function parseRefList(token: string | undefined): number[] {
  if (!token || token === '$' || token === '*') return [];
  const clean = stripStepComments(token);
  const out: number[] = [];
  const re = /#(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean)) !== null) {
    const v = Number(m[1]);
    if (Number.isInteger(v) && v > 0 && v <= 0xffffffff) out.push(v >>> 0);
  }
  return out;
}

/** Canonical PascalCase IFC class name via `@ifc-lite/data` schema enum (fallback for non-standard classes). */
export function toIfcPascalType(upper: string): string {
  const enumVal = IfcTypeEnumFromString(upper);
  if (enumVal !== IfcTypeEnum.Unknown) return IfcTypeEnumToString(enumVal);
  return upper.startsWith('IFC') && upper.length > 3
    ? `Ifc${upper.slice(3, 4)}${upper.slice(4).toLowerCase()}`
    : upper;
}
