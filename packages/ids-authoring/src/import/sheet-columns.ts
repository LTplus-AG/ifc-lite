/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How a requirement sheet's cells are read before any row becomes a requirement: columns by header,
 * the header row below a title or legend, check marks and cardinality words, and cells that say nothing.
 */

import type { RequirementOptionality } from '@ifc-lite/ids';

/** Own-key lookup: cell text such as `constructor` must not reach `Object.prototype`. */
export const lookup = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

export interface SheetTable {
  headers: string[];
  rows: string[][];
  /** Worksheet row number of each row, for notes; default: the position after a header on row 1. */
  rowNumbers?: number[];
  /** Sheet name, used in notes. */
  name?: string;
}

export type SheetField =
  | 'specification' | 'description' | 'entity' | 'predefinedType' | 'facet' | 'propertySet' | 'property'
  | 'dataType' | 'value' | 'cardinality' | 'system' | 'uri' | 'instructions' | 'ifcVersion';

/** Column index per field. */
export type SheetColumns = Partial<Record<SheetField, number>>;

/** Header spellings per field, compared lower-case with spaces, `_`, `-` and `.` removed. */
const HEADERS: Record<SheetField, readonly string[]> = {
  specification: ['specification', 'specificationname', 'spec', 'requirement', 'requirementname', 'rule', 'rulename'],
  description: ['description', 'desc'],
  entity: ['entity', 'ifcentity', 'ifcclass', 'ifcelement', 'ifctype', 'element', 'elementtype', 'component', 'ifc'],
  predefinedType: ['predefinedtype', 'subtype'],
  facet: ['facet', 'facettype', 'requirementtype', 'kind'],
  propertySet: ['propertyset', 'propertysetname', 'pset', 'psetname', 'set'],
  property: ['property', 'propertyname', 'basename', 'attribute', 'attributename', 'parameter', 'field'],
  dataType: ['datatype', 'ifcdatatype', 'valuetype'],
  value: ['value', 'values', 'requiredvalue', 'allowedvalues', 'expectedvalue', 'constraint'],
  cardinality: ['cardinality', 'optionality', 'presence', 'required', 'requiredoptional', 'mandatory', 'obligation'],
  system: ['system', 'classificationsystem'],
  uri: ['uri', 'url', 'bsdd', 'bsdduri'],
  instructions: ['instructions', 'instruction', 'note', 'notes', 'comment', 'comments'],
  ifcVersion: ['ifcversion', 'ifcschema', 'schema'],
};

const norm = (h: string): string => h.toLowerCase().replace(/[\s_.\-/]+/g, '');

/** Each header spelling's field; a spelling names one field. */
const FIELD_OF = new Map((Object.entries(HEADERS) as [SheetField, string[]][]).flatMap(([field, spellings]) => spellings.map((s) => [s, field] as const)));

/** Recognise columns by header. The first column matching a field wins. */
export function detectSheetColumns(headers: readonly string[]): SheetColumns {
  const columns: SheetColumns = {};
  headers.forEach((h, i) => {
    const field = FIELD_OF.get(norm(h));
    if (field && columns[field] === undefined) columns[field] = i;
  });
  return columns;
}

/**
 * Check marks. A column holding only marks (and blanks) leaves its blank rows optional.
 * A tick reads as required, an unticked box as optional. A cross is the contrast
 * to a tick (optional) in a column with ticks, and the tick itself (required) in one without.
 */
type Mark = 'tick' | 'unticked' | 'cross';
// `○` is a tick as Japanese and Korean sheets use it, so `×` next to it reads as no.
const MARKS: Record<Mark, string[]> = {
  tick: ['x', 'y', 'yes', 'j', 'ja', 'oui', '✓', '✔', '√', '🗸', '☑', '☒', '✅', '○', '◯'],
  unticked: ['☐'],
  cross: ['✗', '✘', '✖', '✕', '×', '☓', '❌'],
};

/** Lower case, without the variation selectors Excel or macOS may add (`✔️`, `✔︎`). */
const markKey = (cell: string): string => cell.trim().toLowerCase().replace(/[\uFE0E\uFE0F]/g, '');
const MARK_OF = new Map((Object.entries(MARKS) as [Mark, string[]][]).flatMap(([mark, cells]) => cells.map((c) => [c, mark] as const)));
export const markOf = (cell: string): Mark | undefined => MARK_OF.get(markKey(cell));

/** What each mark, and a blank cell, means in this sheet's cardinality column. */
export type MarkReading = Record<Mark | 'blank', RequirementOptionality>;

/**
 * Cell text → optionality. "No" in a Required column means optional, not
 * prohibited (the Composer read it as prohibited); only an explicit word
 * prohibits.
 */
const CARDINALITY: Record<string, RequirementOptionality> = {
  required: 'required', mandatory: 'required', must: 'required', true: 'required', m: 'required',
  optional: 'optional', may: 'optional', can: 'optional', o: 'optional', no: 'optional', n: 'optional', false: 'optional',
  prohibited: 'prohibited', forbidden: 'prohibited', notallowed: 'prohibited', mustnot: 'prohibited',
  1: 'required', 0: 'optional', nein: 'optional', non: 'optional',
  // UML and IDS multiplicities.
  '0..1': 'optional', '0..*': 'optional', '0..n': 'optional', '0..unbounded': 'optional',
  '1..1': 'required', '1..*': 'required', '1..n': 'required', '1..unbounded': 'required', '0..0': 'prohibited',
};

/**
 * A value cell that marks no value (dash, dot or underscore runs, `n/a`, `n.a.`, `tbd`, `tbc`, `tba`). Narrower than a
 * placeholder: `NA`, `?` or `/` may be a code.
 */
export const isNoValue = (cell: string): boolean => /^([-–—]+|[.…]+|_+|n\s*\/\s*a|n\.\s*a\.?|tb[dca])$/i.test(cell);

/** Bare punctuation (`?`, `-/-`, `...`): no name or code. */
const isPunctuation = (cell: string): boolean => /^[\s.\-–—_/?…]+$/.test(cell);

/** A name cell that names nothing, or a value on a row naming only its entity: a no-value mark or bare punctuation. `NA` may be a name. */
export const isNoName = (cell: string): boolean => isNoValue(cell) || isPunctuation(cell);

/** A cell that says nothing (`-`, `---`, `...`, `?`, `n/a`, `tbd`): it reads as blank. */
export const isPlaceholder = (cell: string): boolean => isPunctuation(cell) || /^(n\.?\s*[./]?\s*a\.?|tb[dca])$/i.test(cell);

/** A cardinality word (`Required`, `must not`, `0`); marks are read by `markOf`. Hyphens go only between letters, so `-1` stays unrecognised. */
export const optionalityOf = (cell: string): RequirementOptionality | undefined => lookup(CARDINALITY, cell.toLowerCase().replace(/[\s_]+/g, '').replace(/(?<=\p{L})-(?=\p{L})/gu, ''));

/** How far down a title or legend may push the header row. */
const HEADER_SEARCH = 10;

/** The index of the header row: the first of the top rows that names an entity column; -1 when none does. */
export function findHeaderRow(grid: readonly string[][]): number {
  return grid.slice(0, HEADER_SEARCH).findIndex((r) => detectSheetColumns(r).entity !== undefined);
}

/**
 * A grid of cells (first row at worksheet row `rowNumbers[0]`, default 1) as a table.
 * The header row is the first of the top rows that names an entity column, so a
 * title or legend above it is skipped; row 1 when none does.
 */
export function sheetTableFromGrid(grid: string[][], name?: string, rowNumbers?: number[]): SheetTable {
  const h = Math.max(findHeaderRow(grid), 0);
  const numbers = rowNumbers ?? (h > 0 ? grid.map((_, i) => i + 1) : undefined); // else planSheet's default
  return { headers: grid[h] ?? [], rows: grid.slice(h + 1), ...(numbers ? { rowNumbers: numbers.slice(h + 1) } : {}), ...(name !== undefined ? { name } : {}) };
}
