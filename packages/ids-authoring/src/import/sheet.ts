/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spreadsheet (xlsx / csv) → Studio document, deterministically (ported
 * from the IDS Composer's Excel import). The host reads the file into a
 * `SheetTable` (header row plus string cells); this module never sees the
 * file format.
 *
 * One row is one requirement. Columns are recognised by header name
 * (`detectSheetColumns`). Rows group into
 * specifications by the specification column, or else by entity and
 * predefined type. Rows naming the same requirement collapse into one, and
 * their values decide its constraint (`inferValue`).
 */

import type { IFCVersion, RequirementOptionality } from '@ifc-lite/ids';
import { standardDataType } from '../bsdd/insert.js';
import type { GateContext } from '../gate/context.js';
import { NUMERIC_BASES } from '../gate/values.js';
import type { FacetDraft, ValueInput } from '../ops/types.js';
import { BOOLEAN, IFC_TYPE, XSD_BASE } from './ids-light-schema.js';
import { buildImport, eq, notXmlAt, splitPsetName, type BuildImportOptions, type ImportFacet, type ImportNote, type ImportOutcome, type ImportPlan, type ImportSpec } from './plan.js';
import { inferValue } from './value-infer.js';

/** Own-key lookup: cell text such as `constructor` must not reach `Object.prototype`. */
const lookup = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/** Text types known without schema tables. */
const TEXT_TYPES = new Set(['IFCLABEL', 'IFCTEXT', 'IFCIDENTIFIER']);

/** XSD base of each IFC type an IDS-Light word names, known without schema tables. */
const WORD_BASE = new Map(Object.entries(IFC_TYPE).map(([word, type]) => [type, lookup(XSD_BASE, word) ?? 'xs:string']));

/** The XSD base of `dataType`, from the schema tables or the IDS-Light words; undefined for any other type. */
function typeBase(dataType: string, gate: GateContext | undefined, versions: readonly IFCVersion[]): string | undefined {
  const base = (gate && versions.map((v) => gate.tables[v].dataTypes.get(dataType)?.backingType).find((b) => b !== undefined)) ?? WORD_BASE.get(dataType);
  return base ?? (TEXT_TYPES.has(dataType) ? 'xs:string' : undefined);
}

/**
 * Values under a boolean type, read as IDS-Light reads them: `TRUE` and `1` are true. One value is a
 * simple value; XSD allows no enumeration on xs:boolean, so both values only restrict a facet whose
 * data type is not kept (a prohibited property).
 */
function booleanValue(values: readonly string[], kept: boolean, ref: string, notes: ImportNote[]): ValueInput | undefined {
  const words = [...new Set(values.map((v) => BOOLEAN.get(v.trim().toLowerCase()) ?? v.trim()))];
  const odd = words.filter((v) => v !== 'true' && v !== 'false');
  if (odd.length > 0) {
    notes.push({ ref, message: `${odd.map((v) => `"${v}"`).join(', ')} ${odd.length === 1 ? 'is' : 'are'} not a boolean; no value constraint` });
    return undefined;
  }
  if (words.length === 1) return eq(words[0]);
  if (words.length === 0) return undefined;
  if (kept) {
    notes.push({ ref, message: 'a boolean allows any of its values; no value constraint' });
    return undefined;
  }
  return { kind: 'oneOf', values: words };
}

/** `Label` → `IFCLABEL`; `Length` → `IFCLENGTHMEASURE`, by the IDS-Light words or the schema tables. */
function dataTypeName(raw: string, gate: GateContext | undefined, versions: readonly IFCVersion[]): string {
  const word = lookup(IFC_TYPE, raw.toLowerCase().replace(/\s+/g, ''));
  if (word) return word;
  const upper = raw.toUpperCase().replace(/\s+/g, '');
  const name = upper.startsWith('IFC') ? upper : `IFC${upper}`;
  const known = (t: string): boolean => !!gate && versions.some((v) => gate.tables[v].dataTypes.has(t));
  return !known(name) && known(`${name}MEASURE`) ? `${name}MEASURE` : name;
}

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

/** Recognise columns by header. The first column matching a field wins. */
export function detectSheetColumns(headers: readonly string[]): SheetColumns {
  const columns: SheetColumns = {};
  headers.forEach((h, i) => {
    const n = norm(h);
    const field = (Object.keys(HEADERS) as SheetField[]).find((f) => HEADERS[f].includes(n) && columns[f] === undefined);
    if (field) columns[field] = i;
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
const markOf = (cell: string): Mark | undefined => MARK_OF.get(markKey(cell));

/** What each mark, and a blank cell, means in this sheet's cardinality column. */
type MarkReading = Record<Mark | 'blank', RequirementOptionality>;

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
};

/** A cell that says nothing (`-`, `---`, `...`, `?`, `n/a`, `tbd`): it reads as blank. */
const isPlaceholder = (cell: string): boolean => /^([\s.\-–—_/?…]+|n\.?\s*[./]?\s*a\.?|tb[dca])$/i.test(cell);

/** A cardinality word (`Required`, `must not`, `0`); marks are read by `markOf`. Hyphens go only between letters, so `-1` stays unrecognised. */
const optionalityOf = (cell: string): RequirementOptionality | undefined => lookup(CARDINALITY, cell.toLowerCase().replace(/[\s_]+/g, '').replace(/(?<=\p{L})-(?=\p{L})/gu, ''));

const ENTITY_ALIAS: Record<string, string> = { ROOM: 'IFCSPACE', STOREY: 'IFCBUILDINGSTOREY', FLOOR: 'IFCBUILDINGSTOREY', STAIRS: 'IFCSTAIR' };

const VERSIONS: Record<string, IFCVersion> = { IFC2X3: 'IFC2X3', IFC4: 'IFC4', IFC4X3: 'IFC4X3_ADD2', IFC4X3ADD2: 'IFC4X3_ADD2' };

const FACETS = ['property', 'attribute', 'classification', 'material'] as const;
type SheetFacet = (typeof FACETS)[number];

/** `Wall` → `IFCWALL`, `room` → `IFCSPACE`; an `Ifc…` name is kept. */
function entityName(raw: string): string {
  const upper = raw.trim().toUpperCase().replace(/\s+/g, '');
  return lookup(ENTITY_ALIAS, upper) ?? (upper.startsWith('IFC') ? upper : `IFC${upper}`);
}

export interface SheetImportOptions extends Omit<BuildImportOptions, 'format'> {
  format?: 'xlsx' | 'csv';
}

/** Versions for rows without an IFC version cell. */
const DEFAULT_VERSIONS: IFCVersion[] = ['IFC4'];

interface Row { n: number; cell: (f: SheetField) => string }

interface RequirementGroup { facet: SheetFacet; pset: string; name: string; system: string; rows: Row[] }

function requirementOf(g: RequirementGroup, versions: IFCVersion[], gate: GateContext | undefined, ref: string, notes: ImportNote[], marks: MarkReading): ImportFacet | undefined {
  const first = (f: SheetField, skip = (_: string): boolean => false): string => g.rows.map((r) => r.cell(f)).find((v) => v !== '' && !skip(v)) ?? '';
  const card = first('cardinality', isPlaceholder);
  const mark = markOf(card);
  const read = mark ? marks[mark] : optionalityOf(card);
  if (card && !read) notes.push({ ref, message: `cardinality "${card}" not recognised; read as required` });
  const optionality = read ?? (card ? 'required' : marks.blank);
  const raw = g.facet === 'property' ? first('dataType') : '';
  let named: string | undefined;
  // Attribute, classification and material values are names and codes: never a range.
  let numeric: boolean | undefined = false;
  let boolean = false;
  if (g.facet === 'property') {
    named = (raw && dataTypeName(raw, gate, versions)) || (gate && g.pset && g.name ? standardDataType(g.pset, g.name, gate, versions) : undefined);
    const base = named ? typeBase(named, gate, versions) : undefined;
    numeric = base === undefined ? undefined : NUMERIC_BASES.has(base);
    boolean = base === 'xs:boolean';
  }
  const prohibited = optionality === 'prohibited';
  // A cell may list several values, one per line or separated by semicolons.
  const cells = g.rows.map((r) => r.cell('value').split(/[;\n]/).filter((v) => v.trim() !== ''));
  let value: ValueInput | undefined;
  if (boolean) value = booleanValue(cells.flat(), !prohibited, ref, notes);
  else {
    const inferred = inferValue(cells.flat(), numeric, cells.some((c) => c.length > 1));
    if (inferred.value === undefined && inferred.reason !== 'no values') notes.push({ ref, message: `${inferred.reason}; no value constraint` });
    value = inferred.value;
  }
  const uri = first('uri');
  let draft: FacetDraft;
  if (g.facet === 'property') {
    if (!g.pset || !g.name) {
      notes.push({ ref, message: 'a property needs a property set and a name; left out' });
      return undefined;
    }
    // No type named: any data type passes, as for IDS-Light. A prohibited property must not exist, so IDS gives it none.
    if (prohibited && raw) notes.push({ ref, message: 'a prohibited property has no datatype; dropped' });
    draft = { type: 'property', propertySet: eq(g.pset), baseName: eq(g.name), ...(named && !prohibited ? { dataType: eq(named) } : {}), ...(value ? { value } : {}), ...(uri ? { uri } : {}) };
  } else if (g.facet === 'attribute') {
    if (!g.name) {
      notes.push({ ref, message: 'an attribute needs a name; left out' });
      return undefined;
    }
    draft = { type: 'attribute', name: eq(g.name), ...(value ? { value } : {}) };
  } else if (g.facet === 'classification') {
    draft = { type: 'classification', ...(g.system ? { system: eq(g.system) } : {}), ...(value ? { value } : {}), ...(uri ? { uri } : {}) };
  } else {
    draft = { type: 'material', ...(value ? { value } : {}), ...(uri ? { uri } : {}) };
  }
  const instructions = first('instructions');
  return { draft, ref, optionality, ...(instructions ? { instructions } : {}) };
}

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

/** Map a table to an import plan. Returns errors when the entity column cannot be found. */
function planSheet(table: SheetTable, options: SheetImportOptions = {}): ImportPlan | { errors: ImportNote[] } {
  const columns = detectSheetColumns(table.headers);
  const at = (n: number): string => (table.name ? `${table.name}!row ${n}` : `row ${n}`);
  const rowOf = (i: number): number => table.rowNumbers?.[i] ?? i + 2; // worksheet row, after the header row
  if (columns.entity === undefined) {
    return { errors: [{ ref: 'headers', message: `no column names the IFC entity (headers: ${table.headers.join(', ')})` }] };
  }
  // A cell the IDS would carry must be text XML can hold; other columns are never read.
  const mapped = Object.values(columns);
  for (const [i, cells] of table.rows.entries()) {
    for (const c of mapped) {
      const note = notXmlAt(cells[c] ?? '');
      if (note) return { errors: [{ ...note, ref: `${at(rowOf(i))}, ${table.headers[c]?.trim() || `column ${c + 1}`}` }] };
    }
  }
  const notes: ImportNote[] = [];
  const label = (entity: string, predefinedType: string): string => (predefinedType ? `${entity}.${predefinedType}` : entity);
  // Blank cardinality cells are optional in a column of check marks, and only then.
  const seen = { tick: false, unticked: false, cross: false, word: false };
  let firstCross: number | undefined;
  const specs = new Map<string, { name: string; description: string; rawVersion: string; version?: IFCVersion; entity: string; predefinedType: string; ref: string; groups: Map<string, RequirementGroup>; noted: Set<string> }>();
  table.rows.forEach((cells, i) => {
    const n = rowOf(i);
    const cell = (f: SheetField): string => {
      const c = columns[f];
      return c === undefined ? '' : (cells[c] ?? '').trim();
    };
    if (cells.every((c) => c.trim() === '')) return;
    const rawEntity = cell('entity');
    if (!rawEntity) {
      notes.push({ ref: at(n), message: 'no entity; row left out' });
      return;
    }
    const entity = entityName(rawEntity);
    const predefinedType = cell('predefinedType').toUpperCase();
    // A specification name shared by rows of different entities makes one specification per entity.
    const key = `${cell('specification')}|${entity}|${predefinedType}`;
    let spec = specs.get(key);
    if (!spec) {
      spec = { name: cell('specification') || label(entity, predefinedType), description: '', rawVersion: '', entity, predefinedType, ref: at(n), groups: new Map(), noted: new Set() };
      specs.set(key, spec);
    }
    // A blank cell takes the first value a later row gives; a differing one is noted once per field and specification.
    const s = spec;
    const differs = (what: string, value: string, first: string): void => {
      if (s.noted.has(what)) return;
      s.noted.add(what);
      notes.push({ ref: at(n), message: `${what} ${value} differs from ${first} earlier in specification "${s.name}"; the first is kept` });
    };
    const rawVersion = cell('ifcVersion');
    if (rawVersion) {
      const version = lookup(VERSIONS, rawVersion.toUpperCase().replace(/[\s_]/g, ''));
      if (!s.rawVersion) {
        s.rawVersion = rawVersion;
        s.version = version;
        if (!version) notes.push({ ref: at(n), message: `IFC version "${rawVersion}" not recognised; using ${DEFAULT_VERSIONS.join(', ')}` });
      } else if (version ? version !== s.version : rawVersion !== s.rawVersion) differs('IFC version', rawVersion, s.rawVersion);
    }
    const description = cell('description');
    if (description && !s.description) s.description = description;
    else if (description && description !== s.description) differs('description', description, s.description);
    let pset = cell('propertySet');
    let name = cell('property');
    const split = pset ? undefined : splitPsetName(name);
    if (split) [pset, name] = split;
    const rawFacet = cell('facet').toLowerCase();
    const facet: SheetFacet = (FACETS as readonly string[]).includes(rawFacet)
      ? (rawFacet as SheetFacet)
      : pset ? 'property' : cell('system') ? 'classification' : 'attribute';
    if (rawFacet && facet !== rawFacet) notes.push({ ref: at(n), message: `facet "${cell('facet')}" not recognised; read as ${facet}` });
    const system = cell('system');
    // A row naming only the entity adds the specification and no requirement.
    if (!rawFacet && !pset && !name && !system && !cell('value')) return;
    const card = cell('cardinality');
    const mark = markOf(card);
    if (mark) seen[mark] = true;
    else if (card && !isPlaceholder(card)) seen.word = true;
    if (mark === 'cross') firstCross ??= n;
    const gkey = [facet, pset, name, system].join('|').toLowerCase();
    const group = spec.groups.get(gkey) ?? { facet, pset, name, system, rows: [] };
    group.rows.push({ n, cell });
    spec.groups.set(gkey, group);
  });
  const marks: MarkReading = {
    tick: 'required',
    unticked: 'optional',
    cross: seen.tick ? 'optional' : 'required',
    blank: (seen.tick || seen.unticked || seen.cross) && !seen.word ? 'optional' : 'required',
  };
  if (seen.tick && firstCross !== undefined) notes.push({ ref: at(firstCross), message: 'crosses next to ticks read as optional' });
  const plan: ImportPlan = { info: table.name ? { title: table.name } : {}, specs: [], notes };
  for (const s of specs.values()) {
    const requirements: ImportFacet[] = [];
    const versions = s.version ? [s.version] : DEFAULT_VERSIONS;
    for (const g of s.groups.values()) {
      const r = requirementOf(g, versions, options.gate, at(g.rows[0].n), notes, marks);
      if (r) requirements.push(r);
    }
    const entityDraft: FacetDraft = { type: 'entity', name: eq(s.entity), ...(s.predefinedType ? { predefinedType: eq(s.predefinedType) } : {}) };
    const spec: ImportSpec = { ref: s.ref, name: s.name, ifcVersions: versions, applicability: [{ draft: entityDraft }], requirements };
    if (s.description) spec.description = s.description;
    plan.specs.push(spec);
  }
  if (plan.specs.length === 0) return { errors: notes.length > 0 ? notes : [{ ref: 'rows', message: 'no data rows' }] };
  return plan;
}

/** A spreadsheet table → a new Studio document, committed as one `xlsx` / `csv` import. */
export function importSheet(table: SheetTable, options: SheetImportOptions = {}): ImportOutcome {
  const plan = planSheet(table, options);
  if ('errors' in plan) return { ok: false, errors: plan.errors };
  return buildImport(plan, { ...options, format: options.format ?? 'xlsx' });
}
