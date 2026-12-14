/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Upstream C# marker lookup, section boundary checking, lexical tokenising,
 * and schema row interfaces for `generate-ifc-schema`. Zero internal imports.
 */

export type IfcVersion = 'Ifc2x3' | 'Ifc4' | 'Ifc4x3';

export interface Section {
  version: IfcVersion;
  marker: string;
  /** IFC2X3 has no GetRelationTypesIFC2x3 upstream; that absence is legitimate. */
  optional?: true;
}

export interface ClassInfo {
  name: string;
  parent: string;
  abstract: boolean;
  predefinedTypes: string[];
  source: string;
  attributes: string[];
}

export interface PropertyInfo {
  name: string;
  /** "single" (typed via IfcXxx), "enumeration" (named enum values), "complex", etc. */
  kind: 'single' | 'enumeration' | 'list' | 'bounded' | 'reference' | 'unknown';
  /** Datatype token for single-value properties (e.g. "IfcLabel"). */
  dataType?: string;
  /** Allowed values for enumeration properties. */
  enumeration?: string[];
}

export interface PsetInfo {
  name: string;
  properties: PropertyInfo[];
  applicableEntities: string[];
}

export interface PartOfRelation {
  /** Relationship name, e.g. "IFCRELAGGREGATES". */
  relation: string;
  /** Owner entity (the "container"). */
  owner: string;
  /** Member entity (the "part"). */
  member: string;
}

export interface DataTypeRow {
  /** Uppercase IFC dataType name, e.g. `IFCLABEL`. */
  name: string;
  /** Versions in which this data type exists. */
  versions: IfcVersion[];
  /** Backing XSD type token, e.g. `xs:string`, `xs:double`, `xs:boolean`. */
  backingType: string;
}

export interface AttrRow {
  name: string;
  /**
   * Entities the attribute is defined on (uppercase names). Used by the
   * audit to scope the `<value>` check to the applicability entity.
   */
  entities: string[];
  /** Whether the attribute can carry a simple value (4th arg present). */
  hasSimpleValue: boolean;
  /**
   * XSD types the attribute slot accepts on those entities (4th arg).
   * Empty when the call has no type information (complex-only refs).
   */
  xsdTypes: string[];
}

/**
 * Token from a C# argument list: either a quoted string scalar or a
 * string-array (collected from `new[] { ... }` / `new IPropertyTypeInfo[]
 * { ... }` / `Enumerable.Empty<string>()`).
 */
export type CsToken =
  | { kind: 'string'; value: string }
  | { kind: 'array'; items: string[] };

const NEW_ARRAY_RX = /new\s*(?:[A-Za-z<>]+)?\s*\[\s*\]\s*\{/y;

/**
 * Find `marker` in `src` as a whole identifier token, starting at `from`.
 *
 * A bare `indexOf` prefix-aliases across the per-version markers in the
 * upstream sources: `GetPropertiesIFC4` is a prefix of
 * `GetPropertiesIFC4x3`, `IfcSchemaVersions.Ifc4` of
 * `IfcSchemaVersions.Ifc4x3`, `GetRelationTypesIFC4` of
 * `GetRelationTypesIFC4x3`. A renamed or removed IFC4 marker therefore
 * resolved onto the IFC4X3 one instead of returning -1, so the
 * missing-marker throws below never fired: the generator misfiled whole
 * blocks (the IFC4 table becoming a copy of IFC4X3) and still exited 0.
 * Requiring the next character not to continue an identifier makes a
 * missing marker actually read as missing.
 */
export function indexOfMarker(src: string, marker: string, from = 0): number {
  const rx = new RegExp(
    marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9_])',
    'g'
  );
  rx.lastIndex = from;
  const m = rx.exec(src);
  return m ? m.index : -1;
}

/** Every whole-token occurrence of `marker` in `src`. */
export function indicesOfMarker(src: string, marker: string): number[] {
  const out: number[] = [];
  for (
    let i = indexOfMarker(src, marker);
    i !== -1;
    i = indexOfMarker(src, marker, i + 1)
  ) {
    out.push(i);
  }
  return out;
}

/**
 * Resolve the byte range each per-version block occupies in one upstream file.
 *
 * Making a missing marker read as missing was only half the hazard. The
 * slicing also assumes each marker occurs EXACTLY ONCE and that the markers
 * appear in the order the sections are listed, and neither held by
 * construction — so `start !== -1` could still name the wrong occurrence and
 * the generator would write a corrupted table and exit 0. Both were
 * reproduced against the real vendored data:
 *
 *   - a second `GetPropertiesIFC4` ahead of the definitions (the dispatcher
 *     shape) resolved IFC4's start onto it, and psets-ifc4.ts was emitted with
 *     725 psets against a 408 baseline — the whole IFC2X3 block absorbed —
 *     printing "Done." and exiting 0;
 *   - moving the IFC4X3 method above the IFC4 one made every end lookup, which
 *     searches forward from the section's own start, miss it: IFC2X3 ran to
 *     the IFC4X3 marker (1077 psets) and IFC4X3 ran to end of file (1168),
 *     again exit 0.
 *
 * So both invariants are checked here rather than assumed, once, for every
 * parser: duplicates throw naming the count, out-of-order markers throw naming
 * the pair, and each block ends where the next present one begins.
 */
export function sectionBounds(
  src: string,
  file: string,
  sections: Section[]
): { version: IfcVersion; from: number; to: number }[] {
  const resolved: { version: IfcVersion; marker: string; from: number }[] = [];
  for (const section of sections) {
    const hits = indicesOfMarker(src, section.marker);
    if (hits.length === 0) {
      if (section.optional) continue;
      throw new Error(`Could not find ${section.marker} in ${file}`);
    }
    if (hits.length > 1) {
      throw new Error(
        `${section.marker} occurs ${hits.length} times in ${file}; the ` +
          'per-version block boundaries assume exactly one occurrence, so ' +
          'the first is not necessarily the definition'
      );
    }
    resolved.push({
      version: section.version,
      marker: section.marker,
      from: hits[0],
    });
  }
  for (let i = 1; i < resolved.length; i++) {
    if (resolved[i].from <= resolved[i - 1].from) {
      throw new Error(
        `${resolved[i].marker} appears before ${resolved[i - 1].marker} in ` +
          `${file}; the per-version block boundaries assume the upstream ` +
          'order, so a reordered source would misfile whole blocks'
      );
    }
  }
  return resolved.map((section, i) => ({
    version: section.version,
    from: section.from,
    to: i + 1 < resolved.length ? resolved[i + 1].from : src.length,
  }));
}

/**
 * Tokenise a C# argument list. We only track the two token kinds we
 * actually care about (scalar strings and string arrays) — `ClassType.X`,
 * `Definition = "..."` initialisers and the like are skipped over without
 * being modelled. String literals inside `Definition = "..."` are
 * intentionally skipped because the brace-tracking we use to find the
 * end of an enclosing array would otherwise consume them.
 */
export function tokenise(src: string): CsToken[] {
  const out: CsToken[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src.charAt(i);
    if (ch === '"') {
      // Top-level scalar string.
      const value = readString(src, i);
      if (value === null) break;
      out.push({ kind: 'string', value: value.value });
      i = value.end;
      continue;
    }
    if (src.startsWith('Enumerable.Empty<string>()', i)) {
      out.push({ kind: 'array', items: [] });
      i += 'Enumerable.Empty<string>()'.length;
      continue;
    }
    NEW_ARRAY_RX.lastIndex = i;
    const arrayHead = NEW_ARRAY_RX.exec(src);
    if (arrayHead && arrayHead.index === i) {
      const openBrace = i + arrayHead[0].length - 1; // position of `{`
      const close = findMatchingBrace(src, openBrace);
      if (close === -1) break;
      const items = collectStringsFlat(src.slice(openBrace + 1, close));
      out.push({ kind: 'array', items });
      i = close + 1;
      continue;
    }
    // `Definition = "..."` initialisers and similar — skip over the next
    // matching brace block if we're at one, otherwise consume one char.
    if (ch === '{') {
      const close = findMatchingBrace(src, i);
      i = close === -1 ? src.length : close + 1;
      continue;
    }
    i++;
  }
  return out;
}

/** Read one C# string literal starting at the opening quote index. */
export function readString(
  src: string,
  start: number
): { value: string; end: number } | null {
  if (src.charAt(start) !== '"') return null;
  let i = start + 1;
  let value = '';
  while (i < src.length) {
    const ch = src.charAt(i);
    if (ch === '\\' && i + 1 < src.length) {
      const next = src.charAt(i + 1);
      if (next === '"') value += '"';
      else if (next === '\\') value += '\\';
      else if (next === 'n') value += '\n';
      else if (next === 't') value += '\t';
      else if (next === 'r') value += '\r';
      else value += next;
      i += 2;
      continue;
    }
    if (ch === '"') return { value, end: i + 1 };
    value += ch;
    i++;
  }
  return null;
}

/**
 * Collect every top-level string literal from `slice`, ignoring strings
 * that appear inside nested `{ ... }` initialisers (so per-property
 * `Definition = "..."` text doesn't leak into the entity list).
 */
export function collectStringsFlat(slice: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < slice.length) {
    const ch = slice.charAt(i);
    if (ch === '"') {
      const v = readString(slice, i);
      if (!v) break;
      out.push(v.value);
      i = v.end;
      continue;
    }
    if (ch === '{') {
      const close = findMatchingBrace(slice, i);
      i = close === -1 ? slice.length : close + 1;
      continue;
    }
    if (ch === '(') {
      // Nested call (e.g. `new SingleValuePropertyType("X", "Y") { ... }`)
      // — skip its arguments wholesale.
      const close = findMatchingParen(slice, i);
      i = close === -1 ? slice.length : close + 1;
      continue;
    }
    i++;
  }
  return out;
}

/** Find the index of the matching `)` for the `(` at `openIdx`, or -1. */
export function findMatchingParen(src: string, openIdx: number): number {
  if (src.charAt(openIdx) !== '(') return -1;
  let depth = 1;
  let i = openIdx + 1;
  while (i < src.length && depth > 0) {
    const ch = src.charAt(i);
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === '"') {
      const v = readString(src, i);
      i = v ? v.end : i + 1;
      continue;
    }
    i++;
  }
  return depth === 0 ? i - 1 : -1;
}

/** Find the index of the matching `}` for the `{` at `openIdx`, or -1. */
export function findMatchingBrace(src: string, openIdx: number): number {
  if (openIdx === -1 || src.charAt(openIdx) !== '{') return -1;
  let depth = 1;
  let i = openIdx + 1;
  while (i < src.length && depth > 0) {
    const ch = src.charAt(i);
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    else if (ch === '"') {
      i++;
      while (i < src.length && src.charAt(i) !== '"') {
        if (src.charAt(i) === '\\') i++;
        i++;
      }
    }
    i++;
  }
  return depth === 0 ? i - 1 : -1;
}

/** Pull the next `string` token starting from index `start` (empty if absent). */
export function nextString(
  tokens: CsToken[],
  start: number
): { value: string; next: number } {
  for (let j = start; j < tokens.length; j++) {
    if (tokens[j].kind === 'string') {
      return { value: (tokens[j] as { value: string }).value, next: j + 1 };
    }
  }
  return { value: '', next: tokens.length };
}

/** Pull the next `array` token starting from index `start` (empty if absent). */
export function nextArray(
  tokens: CsToken[],
  start: number
): { value: string[]; next: number } {
  for (let j = start; j < tokens.length; j++) {
    if (tokens[j].kind === 'array') {
      return {
        value: (tokens[j] as { items: string[] }).items,
        next: j + 1,
      };
    }
  }
  return { value: [], next: tokens.length };
}
