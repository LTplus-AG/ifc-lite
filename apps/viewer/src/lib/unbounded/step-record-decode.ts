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
import {
  findRecordEnd, isPageOperand, isStepSpaceCode, nextDeclaration, nextHeaderStatement, pageTail, pastWord,
  skipStepTriviaBytes, strayQuoteEnd,
} from './step-record-lexing.js';

export interface DecodedStepRecord {
  expressId: number;
  upperType: string;
  body: string;
  localOffset: number;
}

const UTF8_DECODER = new TextDecoder('utf-8');

function isIdentCode(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95;
}

interface StepHeader {
  schema: string | null;
  /** Past the DATA statement, or -1 when the slice ends before it. */
  dataStart: number;
}

/** Read the statements up to DATA, ignoring header literals and comments. */
function readStepHeader(head: Uint8Array): StepHeader {
  let schema: string | null = null;
  for (let pos = 0; ;) {
    const start = skipStepTriviaBytes(head, pos);
    pos = nextHeaderStatement(head, start);
    if (pos < 0) return { schema, dataStart: -1 };
    let p = start;
    while (p < pos && isIdentCode(head[p]!)) p++;
    const keyword = UTF8_DECODER.decode(head.subarray(start, p)).toUpperCase();
    p = skipStepTriviaBytes(head, p);
    if (keyword === 'DATA' && (p === pos - 1 || head[p] === 40)) return { schema, dataStart: pos };
    if (keyword === 'FILE_SCHEMA' && head[p] === 40 && schema === null) {
      const outer = splitStepArgs(UTF8_DECODER.decode(head.subarray(p, pos - 1)));
      const schemas = splitStepArgs(outer[0] ?? '');
      if (schemas[0]) schema = unescapeStepString(schemas[0]);
    }
  }
}

/** Preserve the original bytes through the first DATA statement. */
export function readStepPreamble(head: Uint8Array): Uint8Array {
  const { dataStart } = readStepHeader(head);
  if (dataStart < 0) throw new Error('No complete STEP DATA statement in the scout window');
  return head.slice(0, dataStart);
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
  /** The slice begins at a record or behind one. A quote before its first record then opens no string. */
  initialInData?: boolean;
  onRecord?: (rec: DecodedStepRecord) => boolean | void;
  /** Where a record begins and ends, its `;` included. Takes the place of `onRecord`, without decoding anything. `true` stops. */
  onSpan?: (expressId: number, start: number, end: number) => boolean;
}

export interface StepScanStateResult {
  schema: string | null;
  endedInQuote: boolean;
  endedPagePrefix?: Uint8Array;
  endedInComment: boolean;
  /** A PAGE operand cannot open a literal. The scan may have started inside one. */
  unquotedPageOperand: boolean;
  /**
   * Quotes that close no string, or that stand between records. Without damage
   * there is one only when the scan started inside a literal.
   */
  strayQuotes: number;
  /** Where a scan of the next slice has to begin, and in which state: everything before `at` is done with. */
  resume: { at: number; inData: boolean; inComment: boolean };
}

/**
 * Shared byte-aligned lexical STEP scanner: respects `'...'` strings (with `''`
 * escapes) and `/* ... *\/` comments, emits exact byte offsets and UTF-8 bodies,
 * and returns final lexical state so mid-file slices can verify quote parity.
 */
export function scanStepRecordsBytesWithState(bytes: Uint8Array, opts: StepScanOptions): StepScanStateResult {
  const len = bytes.length;
  const header = opts.captureHeaderSchema ? readStepHeader(bytes) : null;
  const schema = header?.schema ?? null;
  // Set behind the header and behind each record: no string stands there.
  let inData = opts.initialInData || (header !== null && header.dataStart >= 0);
  let i = Math.max(0, header?.dataStart ?? 0);
  let inQuote = Boolean(opts.initialInQuote);
  let unquotedPageOperand = false;
  let strayQuotes = 0;
  const prior = inQuote ? opts.initialPagePrefix : undefined;
  let inComment = Boolean(opts.initialInComment);
  let atRecordBoundary = opts.initialAtRecordBoundary ?? (!inQuote && !inComment);

  let resume = { at: i, inData: Boolean(inData), inComment };
  const result = (): StepScanStateResult => ({
    schema, resume, endedInQuote: inQuote, endedInComment: inComment, unquotedPageOperand, strayQuotes,
    endedPagePrefix: inQuote ? pageTail(bytes, prior) : undefined,
  });

  while (i < len) {
    if (atRecordBoundary && !inComment) { resume.at = i; resume.inData = inData; resume.inComment = false; }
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
        if (strayQuoteEnd(bytes, i) >= 0) strayQuotes++;
      }
      i++;
      continue;
    }
    if (ch === 47 && i + 1 < len && bytes[i + 1] === 42) { inComment = true; i += 2; continue; }
    if (ch === 39) {
      if (isPageOperand(bytes, i, opts.initialPagePrefix)) unquotedPageOperand = true;
      if (inData) strayQuotes++;
      else { inQuote = true; atRecordBoundary = false; }
      i++;
      continue;
    }
    if (ch === 59 /* ; */) { atRecordBoundary = true; i++; continue; }
    if (isStepSpaceCode(ch)) { i++; continue; }

    // The parameters of the next DATA are strings again.
    if (atRecordBoundary && pastWord(bytes, i, 'ENDSEC') >= 0) inData = false;
    if ((atRecordBoundary || inData) && ch === 35 /* # */) {
      const start = i;
      let p = i + 1;
      let idVal = 0;
      let digits = 0;
      while (p < len) {
        const d = bytes[p]! - 48;
        if (d < 0 || d > 9) break;
        // Zeros in front do not count. Past 32 bits the value is not needed.
        if (idVal <= 0xffffffff) idVal = idVal * 10 + d;
        digits++;
        p++;
      }
      p = skipStepTriviaBytes(bytes, p);
      if (digits > 0 && (bytes[p] === 61 /* = */ || bytes[p] === 39)) {
        const typeStart = bytes[p] === 61 ? skipStepTriviaBytes(bytes, p + 1) : p;
        p = typeStart;
        while (p < len && isIdentCode(bytes[p]!)) p++;
        const typeEnd = p;
        p = skipStepTriviaBytes(bytes, p);
        // No string stands before the `(`.
        const end = bytes[p] === 39 ? { kind: 'stray' as const, at: p + 1 } : findRecordEnd(bytes, p);
        if (end.kind === 'cut') {
          ({ inQuote, inComment } = end);
          return result();
        }
        inData = true;
        atRecordBoundary = true;
        if (end.kind === 'stray') {
          strayQuotes++;
          i = nextDeclaration(bytes, end.at);
          // The text of the damaged record can go on in the next slice.
          if (i === len) return result();
          continue;
        }
        i = end.at + 1;
        if (bytes[p] !== 40 /* ( */ || idVal > 0xffffffff || idVal === 0 || (opts.targetIds && !opts.targetIds.has(idVal))) continue;
        if (opts.onSpan) { if (opts.onSpan(idVal, start, i)) return result(); continue; }
        const upperType = UTF8_DECODER.decode(bytes.subarray(typeStart, typeEnd)).toUpperCase();
        if (opts.targetTypes && !opts.targetTypes.has(upperType)) continue;
        const body = UTF8_DECODER.decode(bytes.subarray(p, end.at));
        if (opts.onRecord?.({ expressId: idVal, upperType, body, localOffset: start }) === true) return result();
        continue;
      }
    }
    atRecordBoundary = false;
    i++;
  }
  // Of a comment that goes on, only a `*` at the very end can matter to the next slice.
  if (atRecordBoundary && !inQuote) resume = { at: inComment && bytes[len - 1] === 42 ? len - 1 : len, inData, inComment };
  return result();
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
