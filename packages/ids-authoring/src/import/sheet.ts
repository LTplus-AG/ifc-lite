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

import { ifcMeasureToXsdTypes, type IFCVersion, type RequirementOptionality } from '@ifc-lite/ids';
import { standardDataType } from '../bsdd/insert.js';
import type { GateContext } from '../gate/context.js';
import type { FacetDraft } from '../ops/types.js';
import { IFC_TYPE, XSD_BASE } from './ids-light-schema.js';
import { buildImport, eq, notXmlAt, splitPsetName, type BuildImportOptions, type ImportFacet, type ImportNote, type ImportOutcome, type ImportPlan, type ImportSpec } from './plan.js';
import { booleanValues, inferValue } from './value-infer.js';
import { detectSheetColumns, isNoName, isNoValue, isPlaceholder, lookup, markOf, optionalityOf, type MarkReading, type SheetField, type SheetTable } from './sheet-columns.js';

export { detectSheetColumns, findHeaderRow, sheetTableFromGrid, type SheetTable } from './sheet-columns.js';

/** XSD base of each IFC type an IDS-Light word names, known without schema tables. */
const WORD_BASE = new Map(Object.entries(IFC_TYPE).map(([word, type]) => [type, lookup(XSD_BASE, word) ?? 'xs:string']));

/** The XSD base of `dataType`: the schema tables, else the IDS-Light words, else the IDS measure map; undefined when none says. */
function typeBase(dataType: string, gate: GateContext | undefined, versions: readonly IFCVersion[]): string | undefined {
  const tabled = gate && versions.map((v) => gate.tables[v].dataTypes.get(dataType)?.backingType).find((b) => b !== undefined);
  if (tabled) return tabled;
  const word = WORD_BASE.get(dataType);
  if (word) return word;
  const mapped = ifcMeasureToXsdTypes(dataType, versions[0]);
  return mapped.length === 1 ? mapped[0] : undefined;
}

/** An IFC type name as IDS writes it: letters only after `IFC`. */
const IFC_TYPE_NAME = /^IFC[A-Z]+$/;

/**
 * `Label` → `IFCLABEL`; `Length` → `IFCLENGTHMEASURE`, by the IDS-Light words or the schema tables: `{ name }`,
 * or no name for one neither knows (`elsewhere` when another schema has it). With the tables, an IDS-Light word
 * must also name a type of the given versions: `Time` under IFC2X3 is `{ elsewhere }`. `MEASURE` is added only where the tables know the result and the name is no type of its
 * own in any schema: `IfcLength` is `IFCLENGTHMEASURE`, but `IfcTime` (an IFC4 type) is never `IFCTIMEMEASURE`.
 * Without the tables the IDS measure map decides, approximately: `Label` is `IFCLABEL` and `free text` no type,
 * but any `Ifc…Measure` passes and types the map lacks do not.
 */
function dataTypeName(raw: string, gate: GateContext | undefined, versions: readonly IFCVersion[]): { name?: string; elsewhere?: true } {
  const known = (t: string): boolean => (gate ? versions.some((v) => gate.tables[v].dataTypes.has(t)) : IFC_TYPE_NAME.test(t) && ifcMeasureToXsdTypes(t, versions[0]).length > 0);
  // A type some other schema has (`IfcTime`, or the word `Time`, under IFC2X3) is not rewritten: it is noted and ignored.
  const inAny = (t: string): boolean => !!gate && Object.values(gate.tables).some((x) => x.dataTypes.has(t));
  const miss = (t: string): { elsewhere?: true } => (inAny(t) ? { elsewhere: true } : {});
  const word = lookup(IFC_TYPE, raw.toLowerCase().replace(/\s+/g, ''));
  if (word) return !gate || known(word) ? { name: word } : miss(word);
  const upper = raw.toUpperCase().replace(/\s+/g, '');
  const t = upper.startsWith('IFC') ? upper : `IFC${upper}`;
  if (known(t)) return { name: t };
  // `MEASURE` is added only where the tables know the result: the measure map takes any name ending in it.
  return gate && !inAny(t) && known(`${t}MEASURE`) ? { name: `${t}MEASURE` } : miss(t);
}

const ENTITY_ALIAS: Record<string, string> = { ROOM: 'IFCSPACE', STOREY: 'IFCBUILDINGSTOREY', FLOOR: 'IFCBUILDINGSTOREY', STAIRS: 'IFCSTAIR' };

const VERSIONS: Record<string, IFCVersion> = { IFC2X3: 'IFC2X3', IFC4: 'IFC4', IFC4X3: 'IFC4X3_ADD2', IFC4X3ADD2: 'IFC4X3_ADD2' };

const FACETS = ['property', 'attribute', 'classification', 'material'] as const;
type SheetFacet = (typeof FACETS)[number];

/** A facet cell's word, plurals included (`Properties`, `Materials`); undefined for any other word. */
function facetWord(cell: string): SheetFacet | undefined {
  const singular = cell === 'properties' ? 'property' : cell.replace(/s$/, '');
  return (FACETS as readonly string[]).includes(singular) ? (singular as SheetFacet) : undefined;
}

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

/** Keyword cells blank any placeholder (`-`, `?`, `n/a`, `TBD`): no IFC entity, predefined type or set is named so. */
const KEYWORD_FIELDS = new Set<SheetField>(['entity', 'predefinedType', 'propertySet', 'facet', 'system', 'cardinality', 'dataType', 'uri', 'ifcVersion']);
/** Name and text cells blank only what `isNoName` reads. Value cells are read in `requirementOf`, and for an entity-only row in `planSheet`. */
const NAME_FIELDS = new Set<SheetField>(['property', 'specification', 'description', 'instructions']);

/** The values a cell lists, one per line or separated by semicolons. */
const valuesOf = (cell: Row['cell']): string[] => cell('value').split(/[;\n]/).map((v) => v.trim()).filter((v) => v !== '');

/** What a specification name gives every specification under it (one per entity). */
interface SpecHead { name: string; description: string; rawVersion: string; version?: IFCVersion; specs: number; noted: Set<string>; unread?: ImportNote }

interface RequirementGroup { facet: SheetFacet; pset: string; name: string; system: string; rows: Row[] }

/** Schemes a URI may use: none runs code or reads a local file. */
const URI_SCHEMES = new Set(['http:', 'https:', 'ftp:', 'urn:']);

/**
 * Whether `text` is an absolute URI a sheet may give: it parses, uses a safe scheme, and holds no whitespace or
 * control character, stray `%`, second `#` or bracket outside an IPv6 host (xs:anyURI refuses the last three), and a
 * `urn:` names something. Stricter than the gate, for imports.
 */
function isUri(text: string): boolean {
  if (/[\s\p{Cc}]/u.test(text) || /%(?![0-9A-Fa-f]{2})/.test(text) || text.indexOf('#') !== text.lastIndexOf('#')) return false;
  try {
    const u = new URL(text);
    return URI_SCHEMES.has(u.protocol) && !/[[\]]/.test(text.replace(/^[a-z][\w+.-]*:\/\/(?:[^/?#@[\]]*@)?\[[^\]/?#@]*\](?::\d*)?(?=[/?#]|$)/i, '')) && !(u.protocol === 'urn:' && !u.pathname);
  } catch {
    return false;
  }
}

/** A row's stated cardinality, by word or mark; undefined for a blank or placeholder cell. */
function statedOptionality(r: Row, marks: MarkReading, ref: string, notes: ImportNote[]): RequirementOptionality | undefined {
  const card = r.cell('cardinality');
  if (!card) return undefined;
  const mark = markOf(card);
  const read = mark ? marks[mark] : optionalityOf(card);
  if (!read) notes.push({ ref, message: `cardinality "${card}" not recognised; read as required` });
  return read ?? 'required';
}

/** Whether a requirement can be written at all, noted once whatever cardinalities its rows split into. */
function groupWritable(g: RequirementGroup, ref: string, notes: ImportNote[]): boolean {
  const missing = g.facet === 'property' && (!g.pset || !g.name) ? 'a property needs a property set and a name'
    : g.facet === 'attribute' && !g.name ? 'an attribute needs a name'
    // IDS requires a classification's system.
    : g.facet === 'classification' && !g.system ? 'a classification needs a system' : undefined;
  if (missing) {
    notes.push({ ref, message: `${missing}; left out` });
    return false;
  }
  if ((g.facet === 'material' || g.facet === 'classification') && (g.pset || g.name)) {
    notes.push({ ref, message: `a ${g.facet} names no property; the property columns are ignored` });
  }
  if ((g.facet === 'property' || g.facet === 'attribute') && g.rows.some((r) => r.cell('system'))) {
    notes.push({ ref, message: `a ${g.facet} has no system; the system column is ignored` });
  }
  return true;
}

/** One requirement from rows of one cardinality; undefined, with a note, when its values cannot be written. */
function requirementOf(g: RequirementGroup, optionality: RequirementOptionality, versions: IFCVersion[], gate: GateContext | undefined, notes: ImportNote[], lead: Row[], cite: (r: Row) => string): ImportFacet | undefined {
  // `lead`: the rows in the order their data type, URI and instructions count (required rows first). A note
  // about one of those cells cites its row; a note about the values cites the part's first row.
  const ref = cite(g.rows[0]);
  const firstRow = (f: SheetField): Row | undefined => lead.find((r) => r.cell(f) !== '');
  // The row of the data type kept, when one is written.
  let typeRow: Row | undefined;
  let named: string | undefined;
  let base: string | undefined;
  if (g.facet === 'property') {
    // Spellings of one type (`Label`, `IfcLabel`) are one type; a cell naming no IFC type is noted and passed over.
    const types = new Map<string, { cell: string; row: Row }>();
    const seenCells = new Set<string>();
    for (const row of lead) {
      const cell = row.cell('dataType');
      if (cell === '' || seenCells.has(cell)) continue;
      seenCells.add(cell);
      const { name, elsewhere } = dataTypeName(cell, gate, versions);
      if (!name) notes.push({ ref: cite(row), message: `data type "${cell}" ${elsewhere ? `is not in ${versions.join(', ')}` : 'is not a known IFC data type'}; ignored` });
      else if (!types.has(name)) types.set(name, { cell, row });
    }
    const [firstType, ...others] = [...types];
    // A prohibited property writes no data type (noted below), but the first still reads its values.
    for (const [, t] of others) {
      const kept = optionality === 'prohibited' ? `values are read as "${firstType[1].cell}"` : 'the first is kept';
      notes.push({ ref: cite(t.row), message: `data type "${t.cell}" differs from "${firstType[1].cell}"; ${kept}` });
    }
    typeRow = firstType?.[1].row;
    named = firstType?.[0];
    named ??= gate ? standardDataType(g.pset, g.name, gate, versions) : undefined;
    base = named ? typeBase(named, gate, versions) : undefined;
  }
  const uriRow = firstRow('uri');
  const writtenUri = uriRow?.cell('uri') ?? '';
  const uri = writtenUri && isUri(writtenUri) ? writtenUri : '';
  if (uriRow && !uri) notes.push({ ref: cite(uriRow), message: `"${writtenUri}" is not an http, https, ftp or urn URI; dropped` });
  const instructions = firstRow('instructions')?.cell('instructions') ?? '';
  const prohibited = optionality === 'prohibited';
  // A mark `isNoValue` reads is no value.
  const listed = g.rows.map((r) => valuesOf(r.cell));
  // One mention per mark, in its first spelling.
  const seen = new Set<string>();
  const key = (v: string): string => v.toLowerCase().replace(/[\s./]+/g, '');
  const blanks = listed.flat().filter((v) => isNoValue(v) && !seen.has(key(v)) && !!seen.add(key(v)));
  if (blanks.length > 0) notes.push({ ref, message: `${blanks.map((v) => `"${v}"`).join(', ')} read as no value` });
  const cells = listed.map((c) => c.filter((v) => !isNoValue(v)));
  // Attribute, classification and material values are names and codes: never a range.
  const read = g.facet === 'property' ? base : 'xs:string';
  // A row listing several values names them; with no row giving a single example, no other value is meant.
  const someList = cells.some((c) => c.length > 1);
  const exact = prohibited || cells.every((c) => c.length !== 1);
  const inferred = read === 'xs:boolean' ? booleanValues(cells.flat(), !prohibited) : inferValue(cells.flat(), read, someList, exact);
  if (inferred.value === undefined && inferred.reason !== 'no values') {
    // As for IDS-Light: dropping the value of a prohibited facet, or a value a written type rejects,
    // changes what the requirement asks, so it is left out.
    if (prohibited || (inferred.bad && typeRow)) {
      notes.push({ ref, message: `left out: ${inferred.reason}` });
      return undefined;
    }
    notes.push({ ref, message: `${inferred.reason}; no value constraint` });
  }
  const { value } = inferred;
  let draft: FacetDraft;
  if (g.facet === 'property') {
    // No type named: any data type passes, as for IDS-Light. A prohibited property must not exist, so IDS gives it none.
    if (prohibited && typeRow) notes.push({ ref: cite(typeRow), message: 'a prohibited property has no datatype; dropped' });
    draft = { type: 'property', propertySet: eq(g.pset), baseName: eq(g.name), ...(named && !prohibited ? { dataType: eq(named) } : {}), ...(value ? { value } : {}), ...(uri ? { uri } : {}) };
  } else if (g.facet === 'attribute') {
    draft = { type: 'attribute', name: eq(g.name), ...(value ? { value } : {}) };
  } else if (g.facet === 'classification') {
    draft = { type: 'classification', system: eq(g.system), ...(value ? { value } : {}), ...(uri ? { uri } : {}) };
  } else {
    draft = { type: 'material', ...(value ? { value } : {}), ...(uri ? { uri } : {}) };
  }
  return { draft, ref, optionality, ...(instructions ? { instructions } : {}) };
}

/** Map a table to an import plan. Returns errors when the entity column cannot be found. */
function planSheet(table: SheetTable, options: SheetImportOptions = {}): ImportPlan | { errors: ImportNote[] } {
  const columns = detectSheetColumns(table.headers);
  // A sheet name XML cannot carry is neither the title nor part of a note's ref.
  const rawName = table.name?.trim();
  const sheetName = rawName && !notXmlAt(rawName) ? rawName : undefined;
  const at = (n: number): string => (sheetName ? `${sheetName}!row ${n}` : `row ${n}`);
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
  const heads = new Map<string, SpecHead>();
  const specs = new Map<string, { head: SpecHead; entity: string; predefinedType: string; ref: string; groups: Map<string, RequirementGroup> }>();
  table.rows.forEach((cells, i) => {
    const n = rowOf(i);
    const cell = (f: SheetField): string => {
      const c = columns[f];
      const text = c === undefined ? '' : (cells[c] ?? '').trim();
      return (KEYWORD_FIELDS.has(f) && isPlaceholder(text)) || (NAME_FIELDS.has(f) && isNoName(text)) ? '' : text;
    };
    if (cells.every((c) => c.trim() === '')) return;
    const rawEntity = cell('entity');
    if (!rawEntity) {
      notes.push({ ref: at(n), message: 'no entity; row left out' });
      return;
    }
    const entity = entityName(rawEntity);
    const predefinedType = cell('predefinedType').toUpperCase();
    const specName = cell('specification');
    const headKey = JSON.stringify(specName ? [specName] : [entity, predefinedType]);
    let head = heads.get(headKey);
    if (!head) {
      head = { name: specName || label(entity, predefinedType), description: '', rawVersion: '', specs: 0, noted: new Set() };
      heads.set(headKey, head);
    }
    const h = head;
    const note = (what: string, message: string): void => {
      if (h.noted.has(what)) return;
      h.noted.add(what);
      notes.push({ ref: at(n), message });
    };
    const differs = (what: string, value: string, first: string): void =>
      note(what, `${what} ${value} differs from ${first} earlier in specification "${h.name}"; the first is kept`);
    // A specification name shared by rows of different entities makes one specification per entity.
    const key = JSON.stringify([specName, entity, predefinedType]);
    let spec = specs.get(key);
    if (!spec) {
      if (h.specs++ > 0) note('entity', `specification "${h.name}" covers more than one entity or predefined type; one specification each`);
      spec = { head: h, entity, predefinedType, ref: at(n), groups: new Map() };
      specs.set(key, spec);
    }
    // A blank or unread cell takes the first value a later row gives; a differing one is noted once per field.
    const rawVersion = cell('ifcVersion');
    if (rawVersion) {
      const read = rawVersion.toUpperCase().replace(/[\s_]/g, '');
      const version = lookup(VERSIONS, read);
      if (!version) {
        note(`version:${read}`, `IFC version "${rawVersion}" not recognised; ignored`);
        h.unread ??= { ref: at(n), message: `no IFC version read for specification "${h.name}"; using ${DEFAULT_VERSIONS.join(', ')}` };
      }
      else if (!h.version) {
        h.version = version;
        h.rawVersion = rawVersion;
      } else if (version !== h.version) differs('IFC version', rawVersion, h.rawVersion);
    }
    const description = cell('description');
    if (description && !h.description) h.description = description;
    else if (description && description !== h.description) differs('description', description, h.description);
    const system = cell('system');
    const rawFacet = cell('facet').toLowerCase();
    const word = facetWord(rawFacet);
    let pset = cell('propertySet');
    let name = cell('property');
    // Only a property row names its set as `Set.Name`: the property facet, or no facet word. Beside a system both
    // parts must start with a letter, as a set and property name do: `C02.01` or `21.11` there is a classification
    // code. `Concrete.C30` on a material row stays one name.
    const parts = !pset && (word === 'property' || !rawFacet) ? splitPsetName(name) : undefined;
    const split = parts && (word === 'property' || !system || parts.every((p) => /^\s*\p{L}/u.test(p))) ? parts : undefined;
    if (split) [pset, name] = [split[0].trim(), split[1].trim()];
    const facet: SheetFacet = word ?? (pset ? 'property' : system ? 'classification' : 'attribute');
    // Once per word and reading in each specification, as the other notes about its rows.
    if (rawFacet && !word) note(`facet:${rawFacet}:${facet}`, `facet "${cell('facet')}" not recognised; read as ${facet}`);
    // A row naming only the entity adds the specification and no requirement, and its mark does not decide blanks.
    if (!rawFacet && !pset && !name && !system && valuesOf(cell).every(isNoName)) return;
    const card = cell('cardinality');
    const mark = markOf(card);
    if (mark) seen[mark] = true;
    else if (card) seen.word = true;
    if (mark === 'cross') firstCross ??= n;
    // IDS names match case-sensitively, so `Code` and `code` are two requirements.
    // A property or attribute has no system, so the column does not split it.
    const keySystem = facet === 'property' || facet === 'attribute' ? '' : system;
    const gkey = JSON.stringify([facet, pset, name, keySystem]);
    const group = spec.groups.get(gkey) ?? { facet, pset, name, system: keySystem, rows: [] };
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
  if (rawName && !sheetName) notes.push({ ref: 'sheet name', message: 'holds a character XML cannot carry; not used as the title' });
  const plan: ImportPlan = { info: sheetName ? { title: sheetName } : {}, specs: [], notes };
  for (const s of specs.values()) {
    const requirements: ImportFacet[] = [];
    const versions = s.head.version ? [s.head.version] : DEFAULT_VERSIONS;
    // The default is decided once every row is read: say so where it applies, once per name.
    if (!s.head.version && s.head.unread && !s.head.noted.has('default')) {
      s.head.noted.add('default');
      notes.push(s.head.unread);
    }
    let asked = 0;
    for (const g of s.groups.values()) {
      // A blank cell takes the cardinality another row of the requirement states, else what blanks mean here.
      const stated = g.rows.map((r) => statedOptionality(r, marks, at(r.n), notes));
      // Never `prohibited`: a blank row beside a prohibited one would silently ban its own value.
      const fallback = stated.find((o) => o !== undefined && o !== 'prohibited') ?? marks.blank;
      const read = stated.map((o) => o ?? fallback);
      // Prohibited rows stay apart: merged, their values would be allowed. Required and optional rows merge
      // as required: apart, an optional facet with other values would fail every element the required one passes.
      // Values keep sheet order; the required rows lead, so their data type, URI and instructions are kept.
      const banned = g.rows.filter((_, i) => read[i] === 'prohibited');
      const allowed = g.rows.filter((_, i) => read[i] !== 'prohibited');
      const lead = [...g.rows.filter((_, i) => read[i] === 'required'), ...g.rows.filter((_, i) => read[i] === 'optional')];
      const allowedAs: RequirementOptionality = read.includes('required') ? 'required' : 'optional';
      const ref = at(g.rows[0].n);
      if (allowedAs === 'required' && read.includes('optional')) notes.push({ ref, message: 'rows of one requirement say required and optional; read as required, allowing the optional rows\' values too' });
      if (banned.length > 0 && allowed.length > 0) notes.push({ ref, message: 'rows of one requirement are prohibited and allowed; the prohibited rows are a requirement of their own' });
      const writable = groupWritable(g, ref, notes);
      const parts: [RequirementOptionality, Row[], Row[]][] = [[allowedAs, allowed, lead], ['prohibited', banned, banned]];
      for (const [optionality, rows, leading] of parts.filter(([, rows]) => rows.length > 0)) {
        asked++;
        const r = writable && requirementOf({ ...g, rows }, optionality, versions, options.gate, notes, leading, (row) => at(row.n));
        if (r) requirements.push(r);
      }
    }
    const entityDraft: FacetDraft = { type: 'entity', name: eq(s.entity), ...(s.predefinedType ? { predefinedType: eq(s.predefinedType) } : {}) };
    // `asked`: a specification whose requirements were all left out is left out too; one with none asked stays.
    const spec: ImportSpec = { ref: s.ref, name: s.head.name, ifcVersions: versions, applicability: [{ draft: entityDraft }], requirements, asked };
    if (s.head.description) spec.description = s.head.description;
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
