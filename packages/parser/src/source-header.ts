/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parse the ISO 10303-21 HEADER section of a STEP/IFC file into the structured
 * {@link IfcSourceHeader} the exporter uses to round-trip header fidelity.
 *
 * This is deliberately a small, self-contained, quote-aware reader rather than
 * a reuse of the generic STEP value parser: `FILE_DESCRIPTION` items and
 * `FILE_NAME` fields routinely contain commas and parentheses inside quoted
 * strings (e.g. `'CoordinateReference [..., ProjectSite: Origin]'`), which a
 * splitter that ignores quote state would mis-split.
 */

import type { IfcSourceHeader, IfcStoreBase } from '@ifc-lite/data';
import { decodeStepStringLiteral } from '@ifc-lite/encoding';

import { asSourceBytes, type IfcSourceBytes } from './source-bytes.js';

import { matchesKeywordAt, StepTextScan } from './step-lexing.js';
/**
 * Headers are tiny; cap the decode so a huge file's body is never scanned.
 * One window with the Rust header reader and its scanner's `DATA;` search
 * (`MAX_HEADER_BYTES` in `rust/core/src/parser/header.rs`, F4-2).
 */
const MAX_HEADER_BYTES = 256 * 1024;

/** Where a literal or comment starting at `i` ends; `stop` when a comment never closes. */
function skipLexical(
  scan: StepTextScan,
  text: string,
  i: number,
): { next: number; stop: boolean } | undefined {
  const next = scan.skipLexicalAt(i);
  if (next >= 0) return { next, stop: false };
  // `skipLexicalAt` answers -1 for an unclosed `/*` as for "no comment here".
  // Part 21 comments cannot be left open: everything after the opener is inside
  // it, and nothing there can be found (rust `skip_step_comment`, F4-2).
  if (text[i] === '/' && text[i + 1] === '*') return { next: text.length, stop: true };
  return undefined;
}

/**
 * Split STEP record arguments at top-level commas, respecting parenthesis
 * nesting, single-quoted strings (with `''` escapes) and comments. Returns the
 * raw, still-escaped argument substrings (trimmed).
 *
 * A comment is dropped rather than copied through: it is not part of the
 * argument's value, and its commas are not separators. Square brackets are
 * ordinary text: Part 21 has none outside a literal, and the Rust twin
 * (`split_top_level_args`) does not nest on them. A comment that never closes
 * ends the scan.
 */
function splitTopLevel(inner: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = '';
  const scan = new StepTextScan(inner);
  for (let i = 0; i < inner.length; i++) {
    const skip = skipLexical(scan, inner, i);
    if (skip !== undefined) {
      // A literal is part of the argument's text; a comment is not.
      if (inner[i] === "'") current += inner.slice(i, skip.next);
      if (skip.stop) break;
      i = skip.next - 1;
      continue;
    }
    const ch = inner[i];
    if (ch === '(') {
      depth++;
      current += ch;
    } else if (ch === ')') {
      depth--;
      current += ch;
    } else if (ch === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0 || args.length > 0) {
    args.push(current.trim());
  }
  return args;
}

/**
 * Decode a STEP header string argument's inner text (outer quotes already
 * stripped) to its Unicode value.
 *
 * Both escape layers, in one scan, from the shared
 * {@link decodeStepStringLiteral}: the `''` / `\\` doublings and the
 * ISO-10303-21 backslash directives (`\X2\HHHH\X0\`, `\X\HH`, `\S\` and
 * `\Px\`) the non-ASCII header fields (author, description, ...) arrive in.
 *
 * The regex this replaced in #2486 left those directives untouched on read
 * while the writer's `\`->`\\` escaper doubled every backslash on write, so a
 * round trip turned `Tr\X2\00FC\X0\mpler` into the literal
 * `Tr\\X2\\00FC\\X0\\mpler`. Decoding to real Unicode here means the writer
 * re-emits plain UTF-8 (no backslashes to double), so the value round-trips
 * intact.
 *
 * The implementation moved into `@ifc-lite/encoding` for #2490, where
 * `@ifc-lite/data`'s `parseStepValue` had grown the SAME directive-blind regex
 * independently. Two copies of a decoder this subtle is how the second one got
 * written; see that module for why the two layers cannot be resolved by two
 * independent passes.
 */
function unescapeStepString(str: string): string {
  return decodeStepStringLiteral(str);
}

/**
 * Decode a single STEP argument to a string, or `undefined` for `$`
 * (unset) / `*` (derived) / empty.
 */
function decodeOptString(arg: string): string | undefined {
  const t = arg.trim();
  if (t === '' || t === '$' || t === '*') return undefined;
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) {
    return unescapeStepString(t.slice(1, -1));
  }
  return t;
}

/**
 * Decode a STEP list argument (`('a','b',...)`) into a string array. `$` /
 * empty yield `[]`. List entries that are unset are dropped.
 */
function decodeStringList(arg: string): string[] {
  return decodeOptStringList(arg) ?? [];
}

/**
 * {@link decodeStringList}, but an unset (`$`, `*`) or missing argument is
 * `undefined` rather than `[]`, so a writer can tell "never stated" from a
 * literal `()` (#5470).
 */
function decodeOptStringList(arg: string): string[] | undefined {
  const t = arg.trim();
  if (t === '' || t === '$' || t === '*') return undefined;
  if (!t.startsWith('(') || !t.endsWith(')')) {
    // Tolerate a bare single value where a list was expected.
    const single = decodeOptString(t);
    return single === undefined ? [] : [single];
  }
  const entries = splitTopLevel(t.slice(1, -1));
  const values = entries.map(decodeOptString).filter((v): v is string => v !== undefined);
  // A list whose every entry is unset (`($)`) states nothing either; only a
  // literal `()` is an empty list.
  return entries.length > 0 && values.length === 0 ? undefined : values;
}


function isIdent(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_]/.test(c);
}

/**
 * Offsets of `keyword` as a whole identifier outside any string or comment,
 * followed (after trivia) by `(` or, for `then === ';'`, by `;`. `keyword` at
 * the first element, the `(` / `;` at the second; `undefined` when absent.
 *
 * A plain `indexOf` is not enough here and the reason is the same one #3278 is
 * about, one level down: header FREE TEXT is not a declaration. STEP strings
 * are single-quoted with `''` as the escape, and a `FILE_DESCRIPTION` item is
 * free to contain the literal text `FILE_SCHEMA(('IFC2X3'))` -- an exporter
 * stamping its own header into a description, a file round-tripped through a
 * tool that quotes what it read. `indexOf` would take that quoted copy as the
 * declaration and answer IFC2X3 for an IFC4X3 file. The same applies to
 * `ENDSEC`: a quoted one would truncate the header before the real
 * `FILE_SCHEMA` record, losing the declaration entirely. A keyword that is
 * only part of a longer identifier, or that is not followed by what a record
 * or section marker needs, is not the declaration either.
 *
 * The twin of `find_keyword_then` in `rust/core/src/parser/header_scan.rs`,
 * pinned by `rust/core/tests/fixtures/step_header_read_vectors.json`.
 */
function findKeywordThen(
  text: string,
  keyword: string,
  then: '(' | ';',
): { start: number; delimiterIndex: number } | undefined {
  const scan = new StepTextScan(text);
  for (let i = 0; i + keyword.length <= text.length; i++) {
    const skip = skipLexical(scan, text, i);
    if (skip !== undefined) {
      if (skip.stop) return undefined;
      i = skip.next - 1;
      continue;
    }
    const end = i + keyword.length;
    if (
      matchesKeywordAt(text, i, keyword) &&
      !isIdent(text[i - 1]) &&
      !isIdent(text[end])
    ) {
      // Trivia between the keyword and what follows it.
      let at = end;
      for (;;) {
        while (at < text.length && /[ \t\n\r\f\v]/.test(text[at])) at++;
        if (text[at] !== '/' || text[at + 1] !== '*') break;
        const comment = skipLexical(scan, text, at);
        if (comment === undefined || comment.stop) return undefined;
        at = comment.next;
      }
      if (text[at] === then) return { start: i, delimiterIndex: at };
    }
  }
  return undefined;
}

/**
 * Extract the argument substring inside the parentheses of `KEYWORD( ... )`.
 * Quote-, comment- and nesting-aware so a quoted
 * `)` never closes the record early, and so a quoted KEYWORD is never mistaken
 * for the record itself. Returns `null` if not found.
 */
function extractRecordArgs(text: string, keyword: string): string | null {
  const hit = findKeywordThen(text, keyword, '(');
  if (hit === undefined) return null;
  const scan = new StepTextScan(text);
  const start = hit.delimiterIndex;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const skip = skipLexical(scan, text, i);
    if (skip !== undefined) {
      if (skip.stop) return null;
      i = skip.next - 1;
      continue;
    }
    const ch = text[i];
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return text.slice(start + 1, i);
    }
  }
  return null;
}

/**
 * Parse the HEADER section of a STEP/IFC buffer into {@link IfcSourceHeader}.
 * Returns `undefined` when no recognisable header records are present (e.g.
 * non-STEP input). Cheap: only the first {@link MAX_HEADER_BYTES} are decoded,
 * truncated at the first `ENDSEC` so the DATA section is never scanned.
 */
export function parseSourceHeader(
  buffer: Uint8Array | IfcSourceBytes,
): IfcSourceHeader | undefined {
  const src = asSourceBytes(buffer);
  const cap = Math.min(src.byteLength, MAX_HEADER_BYTES);
  let text = src.decodeUtf8(0, cap);
  const endSec = findKeywordThen(text, 'ENDSEC', ';');
  if (endSec !== undefined) text = text.slice(0, endSec.start);

  const descRecord = extractRecordArgs(text, 'FILE_DESCRIPTION');
  const nameRecord = extractRecordArgs(text, 'FILE_NAME');
  const schemaRecord = extractRecordArgs(text, 'FILE_SCHEMA');

  if (descRecord === null && nameRecord === null && schemaRecord === null) {
    return undefined;
  }

  // FILE_DESCRIPTION( (<items>), <implementation_level> )
  let description: string[] = [];
  let implementationLevel = '2;1';
  if (descRecord !== null) {
    const parts = splitTopLevel(descRecord);
    if (parts.length >= 1) description = decodeStringList(parts[0]);
    if (parts.length >= 2) implementationLevel = decodeOptString(parts[1]) ?? '2;1';
  }

  // FILE_NAME( name, time_stamp, (author), (organization),
  //            preprocessor_version, originating_system, authorization )
  let name: string | undefined;
  let timeStamp: string | undefined;
  let author: string[] | undefined;
  let organization: string[] | undefined;
  let preprocessorVersion: string | undefined;
  let originatingSystem: string | undefined;
  let authorization: string | undefined;
  if (nameRecord !== null) {
    const parts = splitTopLevel(nameRecord);
    name = decodeOptString(parts[0] ?? '');
    timeStamp = decodeOptString(parts[1] ?? '');
    author = decodeOptStringList(parts[2] ?? '');
    organization = decodeOptStringList(parts[3] ?? '');
    preprocessorVersion = decodeOptString(parts[4] ?? '');
    originatingSystem = decodeOptString(parts[5] ?? '');
    authorization = decodeOptString(parts[6] ?? '');
  }

  // FILE_SCHEMA( (<identifier>, ...) )
  const schemaIdentifiers = schemaRecord !== null ? decodeStringList(schemaRecord) : [];

  return {
    description,
    implementationLevel,
    name,
    timeStamp,
    author,
    organization,
    preprocessorVersion,
    originatingSystem,
    authorization,
    schemaIdentifiers,
  };
}

/** The IFC 4.4 draft prefix (`IFC4X4_DEV_20250101`, `IFC4X4_PREVIEW_...`). */
const IFC4X4_DRAFT = 'IFC4X4';

/**
 * Identifier prefixes and their family, longest first (`IFC4X3` begins with
 * `IFC4`). IFC 4.4 extends IFC4X3 additively, so its drafts read as IFC4X3.
 * The Rust twin is `SchemaFamily::PREFIXES`; the shared vectors pin the two.
 */
const SCHEMA_PREFIXES: ReadonlyArray<readonly [string, IfcStoreBase['schemaVersion']]> = [
  ['IFC5', 'IFC5'],
  [IFC4X4_DRAFT, 'IFC4X3'],
  ['IFC4X3', 'IFC4X3'],
  ['IFC4', 'IFC4'],
  ['IFC2X3', 'IFC2X3'],
];

/**
 * The schema family a FILE_SCHEMA identifier names: `IFC4X3_ADD2` -> `IFC4X3`,
 * `IFC2X3_TC1` -> `IFC2X3`, `IFC4X4_DEV_20250101` -> `IFC4X3`. Undefined when
 * no family matches, so the caller can keep looking. The one rule for reading
 * an identifier, shared with the per-schema attribute lookups in
 * `ifc-schema.ts`.
 */
export function schemaFromIdentifier(identifier: string): IfcStoreBase['schemaVersion'] | undefined {
  // ASCII fold, as Rust's `to_ascii_uppercase`: `toUpperCase()` maps the
  // dotless `ı` to `I`, so `('ıfc2x3')` resolved here and nowhere else (#7740).
  const token = asciiUpper(identifier.trim());
  return SCHEMA_PREFIXES.find(([prefix]) => token.startsWith(prefix))?.[1];
}

/**
 * The declared identifier that chose the family when it is an IFC 4.4 draft
 * read as IFC4X3, else undefined. Lets the parser say so on its diagnostic
 * channel; the identifier itself is kept verbatim for re-export.
 */
export function ifc4x4DraftIdentifier(header: IfcSourceHeader | undefined): string | undefined {
  const chosen = header?.schemaIdentifiers.find(id => schemaFromIdentifier(id) !== undefined);
  return chosen !== undefined && asciiUpper(chosen.trim()).startsWith(IFC4X4_DRAFT) ? chosen : undefined;
}

/** Upper-case the ASCII letters and nothing else. See `detectSchemaVersion`. */
function asciiUpper(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out += c >= 97 && c <= 122 ? String.fromCharCode(c - 32) : text[i];
  }
  return out;
}

/**
 * Determine which IFC schema a STEP buffer declares (issue #3278).
 *
 * The `FILE_SCHEMA` declaration is authoritative and is read from the
 * already-parsed {@link IfcSourceHeader}; free text elsewhere in the header is
 * not. That distinction is the whole point. `FILE_DESCRIPTION` and `FILE_NAME`
 * carry author, organisation, preprocessor and originating-system strings, and
 * exporters routinely stamp a schema token into their product name ("SomeApp
 * IFC4 Exporter") — which a raw substring scan of the header bytes cannot tell
 * apart from a declaration. Reading the record also reaches declarations that
 * sit past the first 2 KB: ISO 10303-21 puts `FILE_SCHEMA` *after* `FILE_NAME`,
 * and a long author or organisation list pushes it out of a small fixed window.
 *
 * Free on the hot path: {@link parseSourceHeader} already runs on every parse,
 * so nothing extra is scanned. The raw decode below now happens only for a file
 * that declares no schema at all.
 *
 * When no `FILE_SCHEMA` identifier resolves, fall back to the historical raw
 * scan of the first 2000 bytes rather than refusing, so every file that
 * resolves today keeps resolving the same way. Being loose, that scan can match
 * `ifc4` inside a GUID when there is no declaration at all; the Rust detector
 * does the same, and a shared vector pins it (#7740).
 */
export function detectSchemaVersion(
  buffer: Uint8Array | IfcSourceBytes,
  header: IfcSourceHeader | undefined,
): IfcStoreBase['schemaVersion'] {
  for (const identifier of header?.schemaIdentifiers ?? []) {
    const version = schemaFromIdentifier(identifier);
    if (version !== undefined) return version;
  }

  const src = asSourceBytes(buffer);
  const headerEnd = Math.min(src.byteLength, 2000);
  // ASCII-only, for the same reason `matchesKeywordAt` is. `toUpperCase()`
  // maps `ı` (dotless i) to `I`, so a FILE_DESCRIPTION mentioning `ıFC5` chose
  // IFC5 for a file that never said so. This scan is already a loose
  // last-resort substring match -- it only runs when no FILE_SCHEMA identifier
  // resolved at all -- but loose is not a reason to accept a fold 10303-21
  // does not use. Offsets are not taken from this copy, so a copy is fine here
  // where it was not in the record scan.
  const headerText = asciiUpper(src.decodeUtf8(0, headerEnd));

  return SCHEMA_PREFIXES.find(([prefix]) => headerText.includes(prefix))?.[1] ?? 'IFC4';
}
