/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The schema family a STEP file declares: the one rule for reading a
 * `FILE_SCHEMA` identifier, and the detector that applies it to a parsed
 * header (`source-header.ts`) with a last-resort raw scan.
 */

import type { IfcSourceHeader, IfcStoreBase } from '@ifc-lite/data';

import { asSourceBytes, type IfcSourceBytes } from './source-bytes.js';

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

/** What a load says about such a draft. */
export function draftSchemaMessage(draft: string): string {
  return `schema: FILE_SCHEMA '${draft}' is an IFC 4.4 draft, read with the IFC4X3 schema; IFC 4.4-only entities and attributes are not modelled`;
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
 * Free on the hot path: `parseSourceHeader` (`source-header.ts`) already runs on every parse,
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
  // ASCII-only, as the header reader's keyword match (`matchesKeywordAt` in
  // `step-lexing.ts`) is. `toUpperCase()` maps `ı` (dotless i) to `I`, so a
  // FILE_DESCRIPTION mentioning `ıFC5` chose IFC5 for a file that never said
  // so. This scan is a loose last resort -- it only runs when no FILE_SCHEMA
  // identifier resolved -- but loose is not a reason to accept a fold 10303-21
  // does not use. No offsets are taken from this text, so folding a copy is
  // fine.
  const headerText = asciiUpper(src.decodeUtf8(0, headerEnd));

  return SCHEMA_PREFIXES.find(([prefix]) => headerText.includes(prefix))?.[1] ?? 'IFC4';
}
