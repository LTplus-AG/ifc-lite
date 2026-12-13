/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Display + parse helpers for the Raw STEP tab.
 *
 * The serialization layer in `@ifc-lite/export` (`serializeStepValue`)
 * is the source of truth for what gets written to disk. The helpers here
 * mirror it on the read side (display) and inverse it on the write side
 * (parse user input) so the round-trip stays predictable for anyone who
 * has seen STEP literals before.
 *
 * Conventions (mirrors the SDK / `StoreEditor` doc-comments):
 *   $ / null / empty   → JS `null`
 *   .T. / .F.          → JS `true` / `false`
 *   123  / 1.5  / 1e3  → JS `number`
 *   #42                → JS string `"#42"` (STEP exporter writes as-is)
 *   .AREA.             → JS string `".AREA."`
 *   'foo'              → JS string `'foo'` (quotes added by the serializer)
 *   (a,b,c)            → JS array, recursively
 */

import { decodeStepStringLiteral, stepStringLiteralEnd } from '@ifc-lite/encoding';
import type { IfcAttributeValue } from '@ifc-lite/mutations';
import { asSourceBytes, STEP_TRIVIA, type IfcSourceBytes } from '@ifc-lite/parser';

/**
 * `#N=TYPE(...)` record, with STEP trivia (whitespace and/or a
 * `/* ... *​/` comment, #3789) tolerated around `=` (#13370) and between the type name and `(` —
 * same adjacency fix as `entity-extractor.ts`'s `extractEntity`. Without it
 * a wrapped record's tokens are silently unreadable here, and the Raw STEP
 * properties panel loses its token list for exactly the entities #3789
 * describes.
 */
const RAW_ENTITY_RE = new RegExp(`^#\\d+${STEP_TRIVIA}=${STEP_TRIVIA}[A-Z0-9_]+${STEP_TRIVIA}\\(([\\s\\S]*)\\)\\s*;?\\s*$`, 'i');

/**
 * A typed-value token's leading `TYPE(` — used by {@link isInlineEditableToken}
 * to classify a token as display-only. Same trivia tolerance as
 * {@link RAW_ENTITY_RE}.
 */
const TYPED_VALUE_HEAD_RE = new RegExp(`^[A-Z][A-Z0-9_]*${STEP_TRIVIA}\\(`, 'i');

/**
 * Tokenize the inside of a STEP entity body (`,`-separated arguments)
 * with awareness of nested parens and quoted strings. Same semantics
 * as `splitTopLevelArgs` in `@ifc-lite/export` (kept inline here to
 * avoid leaking a private util across the package boundary).
 */
function splitTopLevelArgs(text: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'") {
      // The whole literal joins the token at once. `stepStringLiteralEnd` knows
      // `''` and a PAGE directive's apostrophe operand (`'Para \S\' 5'`, #7589);
      // a string that never closes takes the rest of the text.
      const end = stepStringLiteralEnd(text, i);
      const stop = end < 0 ? text.length : end;
      current += text.slice(i, stop);
      i = stop - 1;
    } else if (ch === '(') {
      depth++;
      current += ch;
    } else if (ch === ')') {
      depth--;
      current += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() || parts.length > 0) parts.push(current.trim());
  return parts;
}

/**
 * Read raw positional argument tokens directly from the STEP source
 * buffer for an entity. Returns `null` if the entity body can't be
 * parsed (mismatched parens, no source bytes, …).
 *
 * Each token is the verbatim on-disk literal — `#42` for refs,
 * `.AREA.` for enums, `'My Column'` for strings, `1.5` for numbers.
 * This is the most faithful representation for the "Raw STEP" view
 * and it side-steps the need to round-trip references through the
 * EntityExtractor (which strips the `#` prefix when it parses them
 * into JS numbers).
 */
export function extractRawStepTokens(
  buffer: Uint8Array | IfcSourceBytes,
  byteOffset: number,
  byteLength: number,
): string[] | null {
  if (byteLength <= 0) return null;
  // `decodeUtf8` handles SAB-backed source buffers (the parser keeps
  // `dataStore.source` SAB-backed for zero-copy worker sharing, and
  // Firefox/Chrome reject `TextDecoder.decode()` on SAB views).
  const text = asSourceBytes(buffer).decodeUtf8(byteOffset, byteOffset + byteLength);
  // Match #N=TYPE( ... ) — the trailing `;` is optional in case the
  // ref slice doesn't include it.
  const match = text.match(RAW_ENTITY_RE);
  if (!match) return null;
  return splitTopLevelArgs(match[1]);
}

/**
 * Serialize an overlay attribute value to the canonical STEP token
 * form. Mirrors `serializeStepValue` in `@ifc-lite/export` for the
 * conventions the StoreEditor / setPositionalAttribute API document.
 *
 * Used to render the displayed value when a positional override
 * exists — the override is held as a JS value (number / string /
 * null / array), but the row UI needs a STEP literal to look right
 * next to the unmodified base tokens.
 */
export function serializeStepToken(value: IfcAttributeValue): string {
  if (value === null || value === undefined) return '$';
  if (typeof value === 'boolean') return value ? '.T.' : '.F.';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '$';
    return String(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    // Strings tagged as references / enums / wildcards pass through
    // unchanged — the StoreEditor's input convention already keeps
    // them in canonical form.
    if (trimmed === '$' || trimmed === '*') return trimmed;
    if (/^#\d+$/.test(trimmed)) return trimmed;
    if (/^\.[A-Z0-9_]+\.$/i.test(trimmed)) return trimmed.toUpperCase();
    // Backslash must double before the quote does — same order as
    // `escapeStepString` in @ifc-lite/export — or a value containing both
    // (e.g. `C:\O'Brien`) mis-escapes.
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
  }
  if (Array.isArray(value)) {
    return `(${value.map(serializeStepToken).join(',')})`;
  }
  return String(value);
}

/**
 * Coarse classifier for "is this token safe to inline-edit?" Lists
 * (`(...)`) and typed values (`IFCLABEL(...)`, including one wrapped
 * across whitespace OR a `/* ... *​/` comment before its `(` — see the
 * same adjacency fix in entity-extractor.ts, #3205's Rust counterpart)
 * are display-only — the row UI hides the pen icon for them and tells
 * the user to reach for the script panel. Without that trivia tolerance
 * here, a wrapped typed value read as editable and a no-op edit wrote
 * back a quoted string literal with an embedded newline instead of
 * leaving it untouched.
 */
export function isInlineEditableToken(token: string): boolean {
  const t = token.trim();
  if (!t) return true;
  if (t.startsWith('(')) return false;
  if (TYPED_VALUE_HEAD_RE.test(t)) return false;
  return true;
}

/**
 * Parse a user-typed value from the inline editor into the shape
 * expected by `StoreEditor.setPositionalAttribute()`. Mirrors the
 * conventions documented at the top of this file.
 *
 * Returns either `{ value: ... }` on success or `{ error: '...' }` on
 * a clearly-invalid input. Most strings are accepted — this keeps the
 * editor permissive (so e.g. an arbitrary identifier still lands as a
 * quoted STEP string).
 */
export function parseRawStepInput(input: string): { value: IfcAttributeValue } | { error: string } {
  const trimmed = input.trim();

  if (trimmed === '' || trimmed === '$' || trimmed.toLowerCase() === 'null') {
    return { value: null };
  }
  if (trimmed === '.T.' || trimmed === '.t.') return { value: true };
  if (trimmed === '.F.' || trimmed === '.f.') return { value: false };

  // Reference: keep as-is, the serializer recognises the `#N` prefix.
  if (/^#\d+$/.test(trimmed)) return { value: trimmed };

  // Enum: normalise to upper-case dot-form.
  if (/^\.[A-Za-z0-9_]+\.$/.test(trimmed)) return { value: trimmed.toUpperCase() };

  // Number — accept both integer and real notation, including scientific.
  if (/^-?\d+$/.test(trimmed)) return { value: Number.parseInt(trimmed, 10) };
  if (/^-?\d*\.\d+([eE][+-]?\d+)?$/.test(trimmed) || /^-?\d+\.\d*([eE][+-]?\d+)?$/.test(trimmed) || /^-?\d+[eE][+-]?\d+$/.test(trimmed)) {
    const n = Number.parseFloat(trimmed);
    if (Number.isFinite(n)) return { value: n };
  }

  // Quoted string: strip the wrapping quotes — `serializeStepValue`
  // re-adds them on export. The inner text goes through the repo's one
  // STEP literal decoder rather than a local `''` -> `'` replace: it
  // undoes BOTH lexical doublings (`''` and `\\`) plus the backslash
  // directives, so it is the exact inverse of the `escapeStepString`
  // order `serializeStepToken` mirrors above. A hand-rolled quote-only
  // inverse silently doubled every backslash again on each save
  // (1 -> 2 -> 4 per open-and-Enter round) and read an on-disk
  // `\X2\00FC\X0\` back as literal escape text instead of `ü`.
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return { value: decodeStepStringLiteral(trimmed.slice(1, -1)) };
  }

  // Lists / typed values: refuse for now. The pen icon is hidden for
  // these anyway, but if a power user pastes a list literal we should
  // flag rather than silently corrupt.
  if (trimmed.startsWith('(') || /^[A-Z][A-Z0-9_]*\(/i.test(trimmed)) {
    return { error: 'Lists and typed values must be edited from the script panel' };
  }

  // Fallback: treat as a plain string. The serializer will quote it.
  return { value: trimmed };
}
