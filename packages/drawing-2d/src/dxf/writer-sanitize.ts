/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DXF R12 alignment tables and layer/text/comment sanitization helpers for
 * `dxf/writer.ts`.
 */

/** Line style resolved to a DXF linetype. `dashed` maps to the `DASHED` LTYPE. */
export type DxfLinetype = 'CONTINUOUS' | 'DASHED' | 'CENTER';

/** Horizontal text justification (subset of DXF group 72). */
export type DxfTextHAlign = 'left' | 'center' | 'right';
/** Vertical text justification (subset of DXF group 73). */
export type DxfTextVAlign = 'baseline' | 'bottom' | 'middle' | 'top';

export interface DxfLayerRecord {
  /** Sanitized, DXF-safe layer name (used as the table key and entity group 8). */
  name: string;
  aci: number;
  linetype: DxfLinetype;
}

export const H_ALIGN_CODE: Record<DxfTextHAlign, number> = { left: 0, center: 1, right: 2 };
export const V_ALIGN_CODE: Record<DxfTextVAlign, number> = { baseline: 0, bottom: 1, middle: 2, top: 3 };

/** Default `999` comment prepended to the file (states units — R12 has no `$INSUNITS`). */
export const DEFAULT_HEADER_COMMENT = 'ifc-lite section export - units: metres';

/**
 * R12 symbol (table-entry) names allow only letters, digits, `$`, `-` and
 * `_` — anything else (unicode, spaces, punctuation) must be replaced.
 * Later DXF versions relax this, but this writer targets R12 (see module
 * docs), so it enforces the strict R12 set.
 */
const INVALID_LAYER_CHARS = /[^A-Za-z0-9$_-]/g;

/** R12 symbol names are limited to 31 characters (255 is an R2000+ limit). */
export const MAX_LAYER_NAME_LENGTH = 31;

/**
 * True for an ASCII control character (C0 range or DEL) — these are never
 * legal inside a DXF layer name or TEXT string. Written as a codepoint
 * comparison rather than a control-character regex literal (`\x00`-`\x1f`)
 * so the disallowed bytes never appear as raw source text.
 */
function isControlCharCode(code: number): boolean {
  return code <= 31 || code === 127;
}

function stripControlChars(text: string, replacement: string): string {
  let out = '';
  for (const ch of text) {
    out += isControlCharCode(ch.codePointAt(0) ?? 0) ? replacement : ch;
  }
  return out;
}

/**
 * Sanitize a free-text label into a valid DXF R12 LAYER name: every
 * character outside the R12 symbol-name set (`A-Z a-z 0-9 $ - _` — spaces,
 * unicode and punctuation included) becomes `_`, runs of `_` produced by
 * adjacent replacements are collapsed, the result is made non-empty, and
 * truncated to the R12 31-character symbol-name limit.
 *
 * Distinct inputs can collide after this mapping (`Wände`/`Wønde` →
 * `W_nde`); {@link DxfWriter.layer} disambiguates with a numeric suffix so
 * two source layers never silently merge.
 */
export function sanitizeDxfLayerName(name: string): string {
  const stripped = name.replace(INVALID_LAYER_CHARS, '_').replace(/_{2,}/g, '_');
  const trimmed = stripped.replace(/^_+|_+$/g, '') || stripped;
  const safe = trimmed.length > 0 ? trimmed : 'LAYER';
  return safe.slice(0, MAX_LAYER_NAME_LENGTH);
}

/** One line of DXF TEXT: no control characters, and `%%` kept literal (`%%%` is one `%`, #12704) rather than read as a code. */
export function sanitizeDxfText(text: string): string {
  return stripControlChars(text, ' ').replace(/%{2,}/g, (run) => '%%%'.repeat(run.length));
}

/** Sanitize a `999` comment line: no raw newlines/control characters. */
export function sanitizeDxfComment(text: string): string {
  return stripControlChars(text, ' ');
}
