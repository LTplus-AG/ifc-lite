/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Entity extractor - parses full entity content from STEP format
 */

import { createLogger, isCompleteStepNumericLiteral } from '@ifc-lite/data';
import { decodeIfcString, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { decodedStepArray, keepIntegerDigits, markDerivedAttr, nominalTargets } from './decoded-step-kind.js';
import { isIndexableExpressId } from './express-id.js';
import { reportedRecords, reportTooWide } from './record-width.js';
import { entityParameters } from './step-entity-parameters.js';
import { StepTextScan } from './step-lexing.js';
import { completeStepRefId, TYPED_VALUE_RE, unwrapSingleTypedValue } from './step-ref-attribute.js';
import { STEP_TRIVIA } from './step-trivia.js';
import type { IfcAttributeValue, IfcEntity, EntityRef } from './types.js';
import { asSourceBytes, type IfcSourceBytes } from './source-bytes.js';

export type { IfcEntity };

const log = createLogger('EntityExtractor');

/** Maximum recursion depth for parsing nested structures (prevents DoS via deeply nested data) */
const MAX_PARSE_DEPTH = 100;

/**
 * `#ID = TYPE(attr1, attr2, ...)`, with STEP trivia (whitespace and/or a
 * `/* ... *​/` comment, #3789) tolerated around `=` and before `(`.
 * Compiled once: `extractEntity` is on the hot path for every entity in a
 * model.
 */
const ENTITY_RECORD_RE = new RegExp(`^#(\\d+)${STEP_TRIVIA}=${STEP_TRIVIA}(\\w+)${STEP_TRIVIA}\\(`);

/** The source text of one positional attribute, without the comments in it. */
function attributeToken(
  source: IfcSourceBytes, reported: Set<number>, ref: EntityRef, index: number,
): string | undefined {
  if (!Number.isInteger(index) || index < 0) return undefined;
  const text = source.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength);
  const match = text.match(ENTITY_RECORD_RE);
  if (!match || !isIndexableExpressId(Number(match[1]))) return undefined;
  if (reportTooWide(reported, ref, text, match[0].length)) return undefined;
  const params = entityParameters(text, match[0].length);
  if (params === undefined) return undefined;
  const tokens = splitTopLevelItems(params, index + 1);
  const token = tokens[index];
  return !token && index === tokens.length - 1 ? undefined : token;
}

/** Whether attribute `index` (unwrapping bounded single-argument typed wrappers) is a complete STEP numeric literal (#14664). */
export function isCompleteNumericAttribute(
  source: IfcSourceBytes, reported: Set<number>, ref: EntityRef, index: number,
): boolean {
  const token = attributeToken(source, reported, ref, index);
  const leaf = token === undefined ? undefined : unwrapSingleTypedValue(token, MAX_PARSE_DEPTH, splitTopLevelItems);
  return leaf !== undefined && isCompleteStepNumericLiteral(leaf);
}

/**
 * Is this raw source token a bare STEP enumeration token (`.USERDEFINED.`,
 * `.T.`, `.FLAT_ROOF.`)? Mirrors the Rust tokenizer's `enum_value` rule —
 * `'.' [A-Za-z0-9_]+ '.'` — so client and server classify the token KIND
 * identically (#1799). Must be called on the token as it appears in the
 * source (before quote-stripping): a quoted string `'.USERDEFINED.'` starts
 * with a quote and is never flagged. Char-code loop, no per-call allocation.
 */
function isBareEnumToken(token: string): boolean {
  const n = token.length;
  if (n < 3 || token.charCodeAt(0) !== 0x2e /* . */ || token.charCodeAt(n - 1) !== 0x2e) {
    return false;
  }
  for (let i = 1; i < n - 1; i++) {
    const c = token.charCodeAt(i);
    const alnum =
      (c >= 0x30 && c <= 0x39) || // 0-9
      (c >= 0x41 && c <= 0x5a) || // A-Z
      (c >= 0x61 && c <= 0x7a) || // a-z
      c === 0x5f; // _
    if (!alnum) return false;
  }
  return true;
}

export class EntityExtractor {
  private source: IfcSourceBytes;
  private readonly reported: Set<number>;

  /**
   * Accepts either a raw buffer or an {@link IfcSourceBytes}. Widening here
   * rather than at the call sites is deliberate: this constructor has 52 call
   * sites, and every one of them only ever wanted "decode this byte range"
   * (#2183).
   */
  constructor(buffer: Uint8Array | IfcSourceBytes) {
    this.source = asSourceBytes(buffer);
    this.reported = reportedRecords(buffer);
  }

  /**
   * Extract full entity data from a reference
   */
  extractEntity(ref: EntityRef): IfcEntity | null {
    try {
      const entityText = this.source.decodeUtf8(
        ref.byteOffset,
        ref.byteOffset + ref.byteLength,
      );

      // Parse: #ID = TYPE(attr1, attr2, ...)
      // [\s\S] (not `.`) so records whose attribute list spans multiple
      // source lines still match — `.` stops at the first newline and made
      // extractEntity return null for ANY multi-line STEP record (lost
      // storey/covering names + the on-demand attribute fallback).
      // Trivia (whitespace and/or a comment) between the type name and `(`
      // mirrors the Rust tokenizer's `ws` before its typed-value/entity
      // paren (#3205): a STEP writer's line wrap, or a `/* ... */` comment,
      // can land exactly there (e.g. `IFCSURFACESTYLERENDERING\r\n(#4,0.)`),
      // and without it this regex returned null, silently hiding the
      // entity from every downstream extractor keyed on extractEntity.
      const match = entityText.match(ENTITY_RECORD_RE);
      if (!match) return null;

      // `\d+` guarantees this is not NaN, but not that the id fits the 32-bit
      // express-id columns every store below keys on: ids above 2^32 truncate
      // mod 2^32 and collide with a real low id, and ids past 2^53 collide with
      // each other while still accumulating. Refuse the record either way; see
      // express-id.ts (#3395).
      const expressId = parseInt(match[1], 10);
      if (!isIndexableExpressId(expressId)) return null;
      // STEP entity keywords are case-insensitive. The scan ref is already
      // canonical, but this legacy eager adapter re-reads the record and must
      // not reintroduce the file's spelling into EntityIndexBuilder.byType.
      const type = match[2].toUpperCase();
      if (reportTooWide(this.reported, ref, entityText, match[0].length)) return null;
      const paramsText = entityParameters(entityText, match[0].length);
      if (paramsText === undefined) return null;

      // Parse attributes (simplified - handles basic types)
      const { attributes, enumAttrIndices } = this.parseAttributes(paramsText, type === 'IFCPROPERTYSINGLEVALUE');

      const entity: IfcEntity = {
        expressId,
        type,
        attributes,
      };
      // Token-kind side channel (#1799): only attached when at least one
      // top-level attribute was a bare enum, so the common case allocates
      // nothing extra and the object shape stays stable for most entities.
      if (enumAttrIndices) entity.enumAttrIndices = enumAttrIndices;
      return entity;
    } catch (error) {
      log.error('Failed to extract entity', error, {
        operation: 'extractEntity',
        entityId: ref.expressId,
        entityType: ref.type,
      });
      return null;
    }
  }

  /** Read one positional attribute without decoding the other values (#9928).
   * Uses the full reader's lexical and value rules, including STEP comments,
   * escaped strings, typed values and nested aggregates. */
  extractAttribute(ref: EntityRef, index: number): unknown {
    const token = attributeToken(this.source, this.reported, ref, index);
    return token === undefined ? undefined : this.parseAttributeValue(token);
  }

  /** Whether attribute `index` is a complete indexable entity reference (`#12`), also inside bounded single-argument
   * typed wrappers. The other methods of this class give a reference as its number, which cannot be told from the
   * number `12` (#14664). */
  isReference(ref: EntityRef, index: number): boolean {
    const token = attributeToken(this.source, this.reported, ref, index);
    return token !== undefined && completeStepRefId(token, true, MAX_PARSE_DEPTH, splitTopLevelItems) !== undefined;
  }

  /** The complete indexable entities that the list at attribute `index` names, in its order. Unlike the decoded list
   * it has no plain numbers or malformed `#` tokens: `(#3,4,#5abc)` gives `[3]` only. Empty when the attribute is not
   * a single list (#14664). */
  referencesInList(ref: EntityRef, index: number): number[] {
    const token = attributeToken(this.source, this.reported, ref, index);
    if (!token?.startsWith('(') || !token.endsWith(')')) return [];
    const inner = token.slice(1, -1);
    if (entityParameters(token, 1) !== inner) return [];
    return splitTopLevelItems(inner)
      .map(item => completeStepRefId(item, false, 0, splitTopLevelItems))
      .filter((id): id is number => id !== undefined);
  }

  private parseAttributes(paramsText: string, single: boolean): {
    attributes: IfcAttributeValue[];
    enumAttrIndices?: number[];
  } {
    if (!paramsText.trim()) return { attributes: [] };

    const attributes: IfcAttributeValue[] = [];
    // Indices of top-level attributes whose source token was a bare enum
    // (`.USERDEFINED.`). Lazily allocated — undefined when the entity has none.
    // Kind is decided on the RAW token, before parseAttributeValue strips
    // quotes, so `'.USERDEFINED.'` (a genuine string) is never flagged (#1799).
    let enumAttrIndices: number[] | undefined;
    const tokens = splitTopLevelItems(paramsText);
    if (single) {
      const token = tokens[2];
      const id = token?.includes('#') ? completeStepRefId(token, true, MAX_PARSE_DEPTH, splitTopLevelItems) : undefined;
      if (id !== undefined) nominalTargets.set(attributes, id);
    }
    tokens.forEach((token, index) => {
      // A trailing empty token is not an attribute; an empty slot (`,,`) is.
      if (!token && index === tokens.length - 1) return;
      if (isBareEnumToken(token)) (enumAttrIndices ??= []).push(attributes.length);
      else if (token === '*') markDerivedAttr(attributes, attributes.length);
      attributes.push(this.parseAttributeValue(token));
    });

    return { attributes, enumAttrIndices };
  }

  private parseAttributeValue(value: string, depth: number = 0): IfcAttributeValue {
    // Guard against deeply nested structures (potential DoS vector)
    if (depth > MAX_PARSE_DEPTH) {
      log.warn('Maximum parse depth exceeded - truncating nested structure', {
        operation: 'parseAttributeValue',
        data: { depth, valuePreview: value.slice(0, 50) },
      });
      return null;
    }

    value = value.trim();

    if (!value || value === '$') {
      return null;
    }

    // TypedValue: IFCTYPENAME(value) - must check before list check
    // Pattern: identifier followed by parentheses (e.g., IFCNORMALISEDRATIOMEASURE(0.5)).
    // The `s` (dotall) flag lets `.+` span line terminators so a wrapped value —
    // e.g. an IFCLABEL/IFCTEXT string an authoring tool broke across physical
    // lines — is still unwrapped. Without it the match fails and the raw
    // `IFCLABEL('...')` literal (mis-typed as a plain string) leaks to callers.
    // Trivia between the type name and `(` handles the same wrap (or an
    // embedded comment) landing there instead of inside the value (e.g.
    // `IFCPOSITIVELENGTHMEASURE\r\n(1.)`); without it this fell through to
    // the plain-string branch below, and a downstream conversion-unit reader
    // (unit-extractor.ts) then defaulted an unreadable ValueComponent to
    // conversionValue 1.0 instead of the real one.
    const typedValueMatch = value.match(TYPED_VALUE_RE);
    if (typedValueMatch) {
      const typeName = typedValueMatch[1];
      const innerValue = typedValueMatch[2].trim();
      // Like Rust, unwrap one argument and keep multiple arguments as a list.
      // Only top-level commas separate arguments (#14169).
      const args = innerValue.includes(',') ? splitTopLevelItems(innerValue) : undefined;
      const parsed = args && args.length > 1
        ? decodedStepArray(args.map((arg) => this.parseAttributeValue(arg, depth + 1)), false)
        : this.parseAttributeValue(innerValue, depth + 1);
      const typed: [string, IfcAttributeValue] = [typeName, parsed];
      keepIntegerDigits(typed, innerValue);
      return decodedStepArray(typed, true);
    }

    // List/Array: (#123) or (#123, #456) or ()
    if (value.startsWith('(') && value.endsWith(')')) {
      const listContent = value.slice(1, -1).trim();
      if (!listContent) {
        return []; // Empty list
      }

      // Parse list items (comma-separated); an empty item is skipped.
      const items = splitTopLevelItems(listContent)
        .filter((item) => item)
        .map((item) => this.parseAttributeValue(item, depth + 1));
      return decodedStepArray(items, false);
    }

    // Reference: #123
    if (value.startsWith('#')) {
      const id = parseInt(value.substring(1), 10);
      // An out-of-contract reference is a dangling reference, not a number to
      // carry: `Infinity` names no entity, two ids past 2^53 accumulate to the
      // same double and would resolve to the same wrong entity, and an id above
      // 2^32 can never be indexed at all (express-id.ts, #3395).
      return isIndexableExpressId(id) ? id : null;
    }

    // String: 'text'
    if (value.startsWith("'") && value.endsWith("'")) {
      // STEP uses doubled quotes ('') for escaping, not backslash
      const raw = value.slice(1, -1).replace(/''/g, "'");
      // Decode IFC STEP encoded characters (\X2\00FC\X0\ -> ü, etc.)
      return decodeIfcString(raw);
    }

    // Number.
    //
    // Number.isFinite, not !isNaN: a STEP real whose exponent overflows the
    // IEEE-754 double range (`1.0E400`) parses to `Infinity`, and
    // `isNaN(Infinity)` is `false`, so a guard of only `!isNaN` would admit
    // it. From the property table a non-finite number reaches every writer,
    // where `JSON.stringify(Infinity)` is `null` — the file loses the value
    // with no diagnostic anywhere along the way.
    //
    // `isCompleteStepNumericLiteral`, not just `parseFloat`: `parseFloat`
    // accepts any leading numeric prefix and silently discards the rest, so a
    // corrupted literal with a dropped comma between two reals — `1.52.3` —
    // parses as `1.52` with no error, and `1.5abc` parses as `1.5`. The
    // overflow guard above catches a token that is a complete, valid literal
    // naming an unrepresentable number; it says nothing about a token that
    // was never a complete literal to begin with. Requiring the STEP
    // REAL/INTEGER grammar match cover the *whole* token, not just yield a
    // finite prefix, closes that second hole without disturbing the first.
    //
    // Falling through preserves the literal as the raw token (the branch
    // below), which is what this function already does for every other token
    // it cannot represent as a number. That keeps the data the file actually
    // contained — a reader can still see `1.0E400` or `1.52.3`. Rejecting the
    // attribute outright would drop data the file did contain; clamping would
    // invent a value; truncating to the parseable prefix (`1.52.3` -> `1.52`)
    // would invent a DIFFERENT value indistinguishable downstream from a real
    // one — the exact failure this branch exists to avoid.
    //
    // This is NOT by itself enough to say "nothing is silently dropped".
    // Preserving the string only helps consumers whose value type admits a
    // string — the property table's `PropertyValue` union does. A consumer
    // whose field is typed `number` sees the preserved string fail its
    // `typeof x === 'number'` test and falls back to whatever default it has,
    // which is how `quantity-collect` and `georef-extractor` turned an
    // unreadable value into a plausible `0`. Absence is detectable; a zero
    // easting is a coordinate. Both now refuse and warn instead of
    // substituting — see `isOverflowingNumericLiteral` and
    // `isMalformedNumericLiteral` in `attribute-helpers.ts`, combined in
    // `isUnrepresentableNumericValue`, and its call sites. Any NEW
    // `number`-typed consumer of this function's output owes the same
    // decision, for BOTH hazards this comment now describes, not just the
    // overflow one it used to describe alone.
    if (isCompleteStepNumericLiteral(value)) {
      const num = parseFloat(value);
      if (Number.isFinite(num)) {
        return num;
      }
    }

    // Enumeration, non-finite numeric literal, malformed numeric literal, or
    // other identifier: the raw token.
    return value;
  }
}

/**
 * The trimmed top-level items of STEP parameter text, split at commas outside
 * parentheses, string literals and comments; the last item is returned even
 * when empty. A literal ends by the one shared rule, `stepStringLiteralEnd`:
 * `''` and a `\S\` PAGE operand are text, so `'Para \S\' 5'` is one value
 * (#7589). Comments use the `StepTextScan` rule source-header.ts shares, so a
 * comment's `,`, `'`, `(` or `)` is not structure: `#1=IFCWALL('a', /* b, c *\/ $)`
 * is one attribute pair (#3673's follow-up). A comment collapses to one space,
 * so tokens it sits between (`5/* c *\/6`) are not spliced into one. An
 * unterminated literal runs to the end of the text.
 */
function splitTopLevelItems(text: string, lastIndex = Infinity): string[] {
  const items: string[] = [];
  const scan = new StepTextScan(text);
  let depth = 0;
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "'") {
      const close = stepStringLiteralEnd(text, i);
      const skipped = close < 0 ? text.length : close;
      current += text.slice(i, skipped);
      i = skipped - 1;
      continue;
    }
    const comment = char === '/' ? scan.skipLexicalAt(i) : -1;
    if (comment > i) {
      current += ' ';
      i = comment - 1;
    } else if (char === ',' && depth === 0) {
      items.push(current.trim());
      if (items.length > lastIndex) return items;
      current = '';
    } else {
      if (char === '(') depth++;
      else if (char === ')') depth--;
      current += char;
    }
  }
  items.push(current.trim());
  return items;
}
