/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure-JS on-demand STEP record decoder for unbounded local IFC files.
 *
 * Operates directly on small bounded byte slices read from the OS `File` at
 * arbitrary 64-bit offsets (>4.5 GiB / >50 GiB) with lexical STEP quote and
 * comment tracking so `#id=` inside strings or `/* ... *\/` comments never
 * false-match. Reuses `@ifc-lite/encoding` (`decodeIfcString`) and
 * `@ifc-lite/data` (`IfcTypeEnumFromString` / `IfcTypeEnumToString`) for full
 * STEP escape and IFC EXPRESS PascalCase fidelity.
 */

import {
  IfcTypeEnum,
  IfcTypeEnumFromString,
  IfcTypeEnumToString,
} from '@ifc-lite/data';
import { decodeIfcString } from '@ifc-lite/encoding';

export interface DecodedStepRecord {
  expressId: number;
  upperType: string;
  body: string;
  localOffset: number;
}

const DECODER = new TextDecoder('latin1');

function isStepSpaceCode(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 11 || ch === 12;
}

function isIdentCode(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95;
}

function skipStepTrivia(text: string, pos: number): number {
  let i = pos;
  const len = text.length;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (isStepSpaceCode(ch)) {
      i++;
      continue;
    }
    if (ch === 47 && i + 1 < len && text.charCodeAt(i + 1) === 42) {
      i += 2;
      while (i + 1 < len && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) i++;
      i = i + 1 < len ? i + 2 : len;
      continue;
    }
    break;
  }
  return i;
}

/** Decode a STEP string literal (`'...'`), un-doubling `''` before running `decodeIfcString`. */
export function unescapeStepString(raw: string): string {
  let s = raw.trim();
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) s = s.slice(1, -1);
  if (s.includes("''")) s = s.replace(/''/g, "'");
  return s.includes('\\') ? decodeIfcString(s) : s;
}

/**
 * Find and verify one or more `#id = TYPE(...);` records inside a raw block
 * byte slice in a single lexical pass that respects STEP strings and comments.
 */
export function findStepRecordsInBlock(
  blockBytes: Uint8Array,
  targetIds: ReadonlySet<number>,
): Map<number, DecodedStepRecord> {
  const found = new Map<number, DecodedStepRecord>();
  if (targetIds.size === 0) return found;
  const text = DECODER.decode(blockBytes);
  const len = text.length;
  let i = 0;
  let inQuote = false;
  let inComment = false;
  let atRecordBoundary = true;

  while (i < len) {
    const ch = text.charCodeAt(i);
    if (inComment) {
      if (ch === 42 && i + 1 < len && text.charCodeAt(i + 1) === 47) { inComment = false; i += 2; }
      else i++;
      continue;
    }
    if (inQuote) {
      if (ch === 39) {
        if (i + 1 < len && text.charCodeAt(i + 1) === 39) { i += 2; continue; }
        inQuote = false;
      }
      i++;
      continue;
    }
    if (ch === 47 && i + 1 < len && text.charCodeAt(i + 1) === 42) { inComment = true; i += 2; continue; }
    if (ch === 39) { inQuote = true; atRecordBoundary = false; i++; continue; }
    if (ch === 59 /* ; */) { atRecordBoundary = true; i++; continue; }
    if (isStepSpaceCode(ch)) { i++; continue; }

    if (atRecordBoundary && ch === 35 /* # */) {
      const start = i;
      let p = i + 1;
      let idVal = 0;
      let digits = 0;
      while (p < len) {
        const d = text.charCodeAt(p) - 48;
        if (d < 0 || d > 9) break;
        if (digits < 11) idVal = idVal * 10 + d;
        digits++;
        p++;
      }
      if (digits > 0 && digits <= 10 && idVal > 0 && targetIds.has(idVal) && !found.has(idVal)) {
        p = skipStepTrivia(text, p);
        if (p < len && text.charCodeAt(p) === 61 /* = */) {
          p = skipStepTrivia(text, p + 1);
          const typeStart = p;
          while (p < len && isIdentCode(text.charCodeAt(p))) p++;
          const upperType = text.slice(typeStart, p).toUpperCase();
          p = skipStepTrivia(text, p);
          if (p < len && text.charCodeAt(p) === 40 /* ( */) {
            const endSemi = findRecordTerminator(text, p);
            if (endSemi !== -1) {
              found.set(idVal, { expressId: idVal, upperType, body: text.slice(p, endSemi), localOffset: start });
              if (found.size === targetIds.size) return found;
              i = endSemi + 1;
              atRecordBoundary = true;
              continue;
            }
          }
        }
      }
    }
    atRecordBoundary = false;
    i++;
  }
  return found;
}

export function findStepRecordInBlock(blockBytes: Uint8Array, targetId: number): DecodedStepRecord | null {
  const want = targetId >>> 0;
  return want === 0 ? null : (findStepRecordsInBlock(blockBytes, new Set([want])).get(want) ?? null);
}

function findRecordTerminator(text: string, start: number): number {
  let inQuote = false;
  let inComment = false;
  for (let i = start; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (inComment) {
      if (ch === 42 && text.charCodeAt(i + 1) === 47) { inComment = false; i++; }
      continue;
    }
    if (inQuote) {
      if (ch === 39) {
        if (text.charCodeAt(i + 1) === 39) { i++; continue; }
        inQuote = false;
      }
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) { inComment = true; i++; continue; }
    if (ch === 39) { inQuote = true; continue; }
    if (ch === 59 /* ; */) return i;
  }
  return -1;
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
      if (ch === 39) {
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
      if (ch === 39) { if (body.charCodeAt(i + 1) === 39) { i++; continue; } inQuote = false; }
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

/** Fast unit-scale detection from head+tail STEP slices (handles Revit head & IfcOpenShell tail). */
export function detectUnitsFromHeadTail(headBytes: Uint8Array, tailBytes: Uint8Array): {
  lengthScale: number;
  planeAngleToRadians: number;
  schema: string;
} {
  const headText = stripStepComments(DECODER.decode(headBytes));
  const tailText = tailBytes.byteLength > 0 ? stripStepComments(DECODER.decode(tailBytes)) : '';
  const schemaMatch = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(headText);
  const schema = schemaMatch?.[1] ?? 'IFC4';

  const assignedIds = new Set<number>();
  for (const text of [headText, tailText]) {
    if (!text) continue;
    const assignMatch = /IFCUNITASSIGNMENT\s*\(\s*\(([^)]+)\)\s*\)/i.exec(text);
    if (assignMatch?.[1]) {
      for (const id of parseRefList(`(${assignMatch[1]})`)) assignedIds.add(id);
    }
  }
  const isAssigned = (id: number) => assignedIds.size === 0 || assignedIds.has(id);

  let lengthScale: number | null = null;
  let angleScale: number | null = null;
  const siPrefixMap: Record<string, number> = { '': 1, MILLI: 0.001, CENTI: 0.01, DECI: 0.1, MICRO: 1e-6, KILO: 1000 };

  for (const text of [headText, tailText]) {
    if (!text || (lengthScale !== null && angleScale !== null)) continue;
    const siRe = /#(\d+)\s*=\s*IFCSIUNIT\s*\(\s*\*\s*,\s*\.([A-Z]+)\.\s*,\s*(?:\.([A-Z]+)\.|\$)\s*,\s*\.([A-Z]+)\.\s*\)/gi;
    let m: RegExpExecArray | null;
    while ((m = siRe.exec(text)) !== null) {
      if (!isAssigned(Number.parseInt(m[1]!, 10))) continue;
      const kind = m[2]!.toUpperCase();
      const prefix = m[3]?.toUpperCase() ?? '';
      const unit = m[4]!.toUpperCase();
      if (kind === 'LENGTHUNIT' && unit === 'METRE' && lengthScale === null && prefix in siPrefixMap) {
        lengthScale = siPrefixMap[prefix]!;
      } else if (kind === 'PLANEANGLEUNIT' && unit === 'RADIAN' && angleScale === null) {
        angleScale = 1.0;
      }
    }
    const convRe = /#(\d+)\s*=\s*IFCCONVERSIONBASEDUNIT\s*\([^;]*'(FOOT|US SURVEY FOOT|INCH|YARD|DEGREE)'/gi;
    while ((m = convRe.exec(text)) !== null) {
      if (!isAssigned(Number.parseInt(m[1]!, 10))) continue;
      const name = m[2]!.toUpperCase();
      if (name === 'FOOT') lengthScale = 0.3048;
      else if (name === 'US SURVEY FOOT') lengthScale = 1200 / 3937;
      else if (name === 'INCH') lengthScale = 0.0254;
      else if (name === 'YARD') lengthScale = 0.9144;
      else if (name === 'DEGREE') angleScale = Math.PI / 180;
    }
  }

  return {
    lengthScale: lengthScale ?? 1.0,
    planeAngleToRadians: angleScale ?? (Math.PI / 180),
    schema,
  };
}
