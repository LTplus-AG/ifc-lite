/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS-Light (YAML or JSON) → Studio document. The mapping follows the
 * IDS-Light editor's converter: one rule is one specification whose
 * applicability is the rule's entity (plus partOf, classification and
 * material filters); attributes, properties and quantities become
 * requirements, `Pset.Name` split at the first dot.
 *
 * Differences from that converter, each reported as a note where it
 * applies: an author that is not an e-mail address is left out instead of
 * being turned into a made-up address, instructions and URIs on
 * applicability facets (not part of IDS 1.0) are dropped, a prohibited
 * property demands no data type, and a property name without a set is left
 * out instead of being filed under a made-up `Pset_Common`.
 */

import { isValidLexicalForXsType, isValidXsdDateTimeLiteral, type IFCVersion, type PartOfRelation } from '@ifc-lite/ids';
import { isAlias, isMap, isNode, isPair, isScalar, isSeq, LineCounter, parseDocument, visit, YAMLParseError } from 'yaml';
import { words } from '../gate/rank.js';
import { AUTHOR } from '../gate/structural.js';
import { XSD_DOUBLE } from '../gate/values.js';
import { validateJson } from '../ops/json-schema-lite.js';
import type { ConstraintDraft, FacetDraft, ValueInput, XsdBase } from '../ops/types.js';
import {
  IDS_LIGHT_DEFS,
  IDS_LIGHT_SCHEMA,
  IFC_TYPE,
  type IdsLight,
  type IdsLightClassification,
  type IdsLightDatatype,
  type IdsLightMaterial,
  type IdsLightPartOf,
  type IdsLightPresence,
  type IdsLightRequirement,
  type IdsLightRule,
} from './ids-light-schema.js';
import { buildImport, eq, exceedsEntries, exceedsUtf8Bytes, MAX_IMPORT_BYTES, MAX_IMPORT_ENTRIES, notXmlAt, TOO_LARGE, type BuildImportOptions, type ImportFacet, type ImportNote, type ImportOutcome, type ImportPlan, type ImportSpec } from './plan.js';

const XSD_BASE: Partial<Record<IdsLightDatatype, XsdBase>> = {
  boolean: 'xs:boolean',
  integer: 'xs:integer',
  number: 'xs:double',
  length: 'xs:double',
  area: 'xs:double',
  volume: 'xs:double',
  // IFCCOUNTMEASURE is an xs:integer in IDS.
  count: 'xs:integer',
  thermaltransmittance: 'xs:double',
  volumetricflowrate: 'xs:double',
  power: 'xs:double',
  electricvoltage: 'xs:double',
  date: 'xs:date',
  datetime: 'xs:dateTime',
  time: 'xs:time',
};

const RELATION: Record<NonNullable<IdsLightPartOf['relation']>, PartOfRelation> = {
  IFCRELAGGREGATES: 'IfcRelAggregates',
  IFCRELASSIGNSTOGROUP: 'IfcRelAssignsToGroup',
  IFCRELCONTAINEDINSPATIALSTRUCTURE: 'IfcRelContainedInSpatialStructure',
  IFCRELNESTS: 'IfcRelNests',
  'IFCRELVOIDSELEMENT IFCRELFILLSELEMENT': 'IfcRelVoidsElement IfcRelFillsElement',
};

/** Measured words, as the last word of a quantity name. */
const MEASURED = new Map<string, IdsLightDatatype>([
  ['area', 'area'],
  ['volume', 'volume'],
  ...['width', 'thickness', 'length', 'height', 'depth', 'perimeter', 'diameter', 'radius'].map((w): [string, IdsLightDatatype] => [w, 'length']),
  ['count', 'count'],
]);

/**
 * Quantities without a datatype: guessed from the word that ends the name (`NetFloorArea`), as base
 * quantity names are built. The IDS-Light editor matched anywhere in the name; a wrong guess fails
 * good models, so `Discount`, `VolumeFraction` and `Height_mm` demand no type, nor does a name the
 * guess does not know (a weight, a slope), where the editor said IFCREAL.
 */
function guessQuantity(base: string): IdsLightDatatype | undefined {
  return MEASURED.get(words(base).at(-1) ?? '');
}

/** xs:boolean lexical forms, read case-blind: `TRUE` under a boolean datatype means true. */
const BOOLEAN: Record<string, string> = { true: 'true', false: 'false', '1': 'true', '0': 'false' };

/**
 * `kept`: the facet keeps its data type. An attribute or a prohibited property keeps none, so its values are read
 * under the datatype but written with no xs:boolean base: both booleans still restrict it. On a boolean such facet a
 * literal the datatype rejects could still match, so it leaves the requirement out rather than being dropped.
 */
function valueOf(r: IdsLightRequirement, datatype: IdsLightDatatype | undefined, ref: string, notes: ImportNote[], kept: boolean): ValueInput | undefined {
  // No datatype: the values decide the base (`[30, 60]` is numeric), as they do for one value.
  const read = datatype ? (XSD_BASE[datatype] ?? 'xs:string') : undefined;
  const typedBoolean = read === 'xs:boolean';
  const base = typedBoolean && !kept ? undefined : read;
  const parts: ConstraintDraft[] = [];
  const trim = read !== undefined && read !== 'xs:string';
  const wordOf = (v: string | number | boolean): string | number => {
    // A YAML boolean is its XSD word; under a boolean datatype `1`, `'0'` and `'TRUE'` are booleans too.
    if (typeof v === 'boolean') return String(v);
    if (typedBoolean) return BOOLEAN[String(v).trim().toLowerCase()] ?? v;
    // Under a typed base a literal is written trimmed, as XSD reads it.
    return trim && typeof v === 'string' ? v.trim() : v;
  };
  // A literal its base cannot hold (`maybe` under a boolean, a bare `INF`) would make an IDS no value
  // passes; it is checked as the IDS audit checks it.
  // `1` and `"1"` are one literal. With no datatype the values' types give the base, so the number
  // form is kept whichever comes first.
  const byText = new Map<string, string | number>();
  for (const v of r.allowed_values?.map(wordOf) ?? []) {
    const text = String(v);
    if (!byText.has(text) || (read === undefined && typeof v === 'number')) byText.set(text, v);
  }
  const typed: (string | number)[] = [];
  const bad: (string | number)[] = [];
  for (const v of byText.values()) (read === undefined || isValidLexicalForXsType(String(v), read) ? typed : bad).push(v);
  // A facet written with no base (a boolean attribute or boolean prohibited property) could still hold the bad
  // literal, so dropping it would narrow the check; dropping one from a prohibited facet narrows what
  // it prohibits; and dropping every literal of a written datatype changes what the requirement asks.
  // The bad value is returned, so the import leaves the requirement out.
  const prohibited = r.presence === 'prohibited';
  if (bad.length > 0 && (base === undefined || prohibited || (typed.length === 0 && r.datatype !== undefined))) return { kind: 'oneOf', values: bad, base: read };
  // Otherwise each bad literal is dropped, and so is every value that missed a guessed datatype.
  const why = r.datatype === undefined ? ', the type guessed for it' : '';
  for (const v of bad) notes.push({ ref, message: `"${v}" is not a valid ${read} literal${why}; dropped` });
  // One value is a simple value; XSD allows no enumeration on xs:boolean, and both values allow anything.
  if (typed.length === 1) parts.push({ kind: 'equals', value: typed[0] });
  else if (typed.length > 1) {
    if (base === 'xs:boolean') notes.push({ ref, message: 'a boolean allows any of its values; allowed_values dropped' });
    else parts.push({ kind: 'oneOf', values: typed, base });
  }
  if (r.pattern !== undefined) {
    // Beside an allowed value the pattern would make an enumeration, which xs:boolean does not allow.
    if (base === 'xs:boolean' && parts.length > 0) notes.push({ ref, message: 'a boolean takes one allowed value or a pattern; pattern dropped' });
    else parts.push({ kind: 'pattern', pattern: r.pattern, base });
  }
  if (parts.length === 0) return undefined;
  return parts.length === 1 ? parts[0] : { kind: 'all', of: parts };
}

function requirementFacet(draft: FacetDraft, r: { presence?: IdsLightPresence; instructions?: string }, ref?: string): ImportFacet {
  return {
    draft,
    ...(ref ? { ref } : {}),
    ...(r.presence ? { optionality: r.presence } : {}),
    ...(r.instructions ? { instructions: r.instructions } : {}),
  };
}

/** A type for a property without a datatype, as the editor guesses it from the name. */
function typeByName(base: string, quantity: boolean): IdsLightDatatype | undefined {
  // As for quantities, only the name's end decides: `ThermalTransmittanceSource` is not a measure.
  if (words(base).slice(-2).join('') === 'thermaltransmittance') return 'thermaltransmittance';
  return quantity ? guessQuantity(base) : undefined;
}

/**
 * A number, or text that reads as one: an xs:double, or a bare `INF`, which the guessed type then drops
 * with a note as it drops any value that misses it.
 */
const isNumber = (v: string | number | boolean): boolean => {
  if (typeof v !== 'string') return typeof v === 'number';
  const t = v.trim();
  return XSD_DOUBLE.test(t) || t === 'INF';
};

function propertyFacet(r: IdsLightRequirement, quantity: boolean, ref: string, notes: ImportNote[]): ImportFacet | undefined {
  const dot = r.name.indexOf('.');
  if (dot <= 0 || dot === r.name.length - 1) {
    notes.push({ ref, message: `"${r.name}" is not written PropertySet.Name; left out` });
    return undefined;
  }
  const pset = r.name.slice(0, dot);
  const base = r.name.slice(dot + 1);
  const typed = r.datatype ?? typeByName(base, quantity);
  // An unguessed quantity with numbers for values still compares them as numbers.
  const numeric = quantity && !typed && !!r.allowed_values?.every(isNumber);
  // A prohibited property must not exist, so IDS gives it no data type.
  const prohibited = r.presence === 'prohibited';
  const value = valueOf(r, typed ?? (numeric ? 'number' : undefined), ref, notes, !prohibited);
  if (prohibited && r.datatype) notes.push({ ref, message: 'a prohibited property has no datatype; dropped' });
  // No datatype, no guess: any data type passes, rather than demanding a label.
  return requirementFacet({
    type: 'property',
    propertySet: eq(pset),
    baseName: eq(base),
    ...(typed && !prohibited ? { dataType: eq(IFC_TYPE[typed]) } : {}),
    ...(value ? { value } : {}),
    ...(r.uri ? { uri: r.uri } : {}),
  }, r, ref);
}

const partOfDraft = (p: IdsLightPartOf): FacetDraft => ({
  type: 'partOf',
  ...(p.relation ? { relation: RELATION[p.relation] } : {}),
  entity: { name: eq(p.entity), ...(p.predefinedType ? { predefinedType: eq(p.predefinedType) } : {}) },
});

const classificationDraft = (c: IdsLightClassification): FacetDraft => ({
  type: 'classification',
  system: eq(c.system),
  ...(c.value ? { value: eq(c.value) } : {}),
  ...(c.uri ? { uri: c.uri } : {}),
});

const materialDraft = (m: IdsLightMaterial): FacetDraft => ({
  type: 'material',
  ...(m.value ? { value: eq(m.value) } : {}),
  ...(m.uri ? { uri: m.uri } : {}),
});

function ruleSpec(rule: IdsLightRule, ref: string, versions: IFCVersion[], notes: ImportNote[]): ImportSpec {
  const applicability: ImportFacet[] = [{
    draft: { type: 'entity', name: eq(rule.entity), ...(rule.predefinedType ? { predefinedType: eq(rule.predefinedType) } : {}) },
  }];
  // What IDS 1.0 has only on requirements, dropped with a note.
  const applicable = <T extends { instructions?: string; uri?: string }>(item: T, at: string): T => {
    if (item.instructions) notes.push({ ref: at, message: 'instructions on an applicability facet are not part of IDS 1.0; dropped' });
    if (item.uri) notes.push({ ref: at, message: 'a uri on an applicability facet is not part of IDS 1.0; dropped' });
    return { ...item, uri: undefined };
  };
  (rule.partOf ?? []).forEach((p, i) => applicability.push({ draft: partOfDraft(applicable(p, `${ref}.partOf[${i}]`)) }));
  const classifications = (rule.classifications ?? []).map((c, i) => ({ c, at: `${ref}.classifications[${i}]` }));
  if (rule.classification) classifications.push({ c: rule.classification, at: `${ref}.classification` });
  for (const { c, at } of classifications) applicability.push({ draft: classificationDraft(applicable(c, at)) });
  (rule.materials ?? []).forEach((m, i) => applicability.push({ draft: materialDraft(applicable(m, `${ref}.materials[${i}]`)) }));

  const requirements: ImportFacet[] = [];
  for (const p of rule.requiredPartOf ?? []) requirements.push(requirementFacet(partOfDraft(p), p));
  for (const c of rule.requiredClassifications ?? []) requirements.push(requirementFacet(classificationDraft(c), c));
  for (const m of rule.requiredMaterials ?? []) requirements.push(requirementFacet(materialDraft(m), m));
  (rule.attributes ?? []).forEach((a, i) => {
    const at = `${ref}.attributes[${i}]`;
    if (a.uri) notes.push({ ref: at, message: 'attribute facets carry no uri; dropped' });
    const value = valueOf(a, a.datatype, at, notes, false);
    // IDS gives an attribute no data type: the datatype only reads its values, so with none it says nothing.
    if (a.datatype && !value) notes.push({ ref: at, message: 'an attribute has no data type in IDS, and no value uses it; datatype dropped' });
    requirements.push(requirementFacet({ type: 'attribute', name: eq(a.name), ...(value ? { value } : {}) }, a, at));
  });
  // Only a property or quantity can be dropped here; `asked` counts it, so an emptied rule is left out.
  let dropped = 0;
  for (const [key, quantity] of [['properties', false], ['quantities', true]] as const) {
    (rule[key] ?? []).forEach((p, i) => {
      const facet = propertyFacet(p, quantity, `${ref}.${key}[${i}]`, notes);
      if (facet) requirements.push(facet);
      else dropped++;
    });
  }
  const asked = requirements.length + dropped;
  return { ref, name: rule.name || rule.entity, ifcVersions: versions, applicability, requirements, asked };
}

const isAllowedValues = (node: unknown): boolean => isPair(node) && isScalar(node.key) && node.key.value === 'allowed_values';

/** Parse YAML or JSON text (JSON is YAML) and check it against the IDS-Light schema. */
export function parseIdsLight(text: string): { ok: true; value: IdsLight } | { ok: false; errors: ImportNote[] } {
  // The advertised limit is UTF-8 bytes; the viewer also bounds a file by its size before decoding it.
  if (exceedsUtf8Bytes(text, MAX_IMPORT_BYTES)) return { ok: false, errors: [TOO_LARGE] };
  let value: unknown;
  const lines = new LineCounter();
  let shared: ImportNote | undefined;
  try {
    const doc = parseDocument(text, { lineCounter: lines });
    if (doc.errors[0]) throw doc.errors[0];
    // Values are kept as written: YAML reads `007` as 7, `1.50` as 1.5 and `value: 21` as a number.
    // Every field but `allowed_values` is text. An allowed value stays a number only when it reads back the same,
    // and a boolean only under a boolean or missing datatype: `True` is text for any other.
    // An allowed value is read under its own rule's datatype, which an anchor would share with another field.
    visit(doc, (key, node, path) => {
      if (key === 'key' || !isNode(node) || !path.some(isAllowedValues)) return;
      const mark = isAlias(node) ? `alias *${node.source}` : node.anchor ? `anchor &${node.anchor}` : undefined;
      if (!mark) return;
      shared = { ref: `line ${lines.linePos(node.range?.[0] ?? 0).line}`, message: `${mark} in allowed_values; write the values out` };
      return visit.BREAK;
    });
    if (shared) return { ok: false, errors: [shared] };
    visit(doc, {
      Scalar(key, node, path) {
        if (key === 'key' || node.source === undefined || (typeof node.value !== 'number' && typeof node.value !== 'boolean')) return;
        const allowed = isSeq(path[path.length - 1]) && isAllowedValues(path[path.length - 2]);
        if (!allowed) {
          node.value = node.source;
          return;
        }
        if (typeof node.value === 'number') {
          if (node.source !== String(node.value)) node.value = node.source;
          return;
        }
        const rule = path[path.length - 3];
        const written = isMap(rule) ? rule.get('datatype', true) : undefined;
        const resolved = isAlias(written) ? written.resolve(doc) : written;
        if (written !== undefined && !(isScalar(resolved) && resolved.value === 'boolean')) node.value = node.source;
      },
    });
    value = doc.toJS();
  } catch (err) {
    // Not only syntax: too many aliases (an alias bomb) is a plain ReferenceError.
    const line = err instanceof YAMLParseError ? err.linePos?.[0] : undefined;
    return { ok: false, errors: [{ ref: line ? `line ${line.line}` : 'input', message: err instanceof Error ? err.message : String(err) }] };
  }
  // Aliases share a node, so a small file can stand for many rules, facets and values: bound them before any walk over them.
  if (exceedsEntries(value, MAX_IMPORT_ENTRIES)) {
    return { ok: false, errors: [{ ref: 'input', message: `more than ${MAX_IMPORT_ENTRIES} rules, facets and values once aliases are expanded; an import reads at most that` }] };
  }
  const errors = validateJson(value, IDS_LIGHT_SCHEMA, IDS_LIGHT_DEFS, 'ids-light');
  if (errors.length > 0) return { ok: false, errors: errors.map((e) => ({ ref: e.path.replace(/^ids-light\.?/, '') || 'input', message: e.message })) };
  const notXml = notXmlAt(value);
  if (notXml) return { ok: false, errors: [notXml] };
  return { ok: true, value: value as IdsLight };
}

/** Map a parsed IDS-Light document to an import plan. */
function planIdsLight(light: IdsLight): ImportPlan {
  const { ids } = light;
  const notes: ImportNote[] = [];
  const info: ImportPlan['info'] = {};
  if (ids.title) info.title = ids.title;
  if (ids.description) info.description = ids.description;
  const date = ids.date?.trim();
  if (date && isValidXsdDateTimeLiteral(date, 'xs:date')) info.date = date;
  else if (date) notes.push({ ref: 'ids.date', message: `"${ids.date}" is not an xs:date (a real day, YYYY-MM-DD), which IDS requires; left out` });
  if (ids.author && AUTHOR.test(ids.author.trim())) info.author = ids.author.trim();
  else if (ids.author) notes.push({ ref: 'ids.author', message: `"${ids.author}" is not an e-mail address, which IDS requires; left out` });
  const versions: IFCVersion[] = [ids.ifcVersion === 'IFC4X3' ? 'IFC4X3_ADD2' : ids.ifcVersion];
  const specs = ids.rules.map((rule, i) => ruleSpec(rule, `ids.rules[${i}]`, versions, notes));
  return { info, specs, notes };
}

/** IDS-Light YAML/JSON text → a new Studio document, committed as one `yaml` import. */
export function importIdsLight(text: string, options: Omit<BuildImportOptions, 'format'> = {}): ImportOutcome {
  const parsed = parseIdsLight(text);
  if (!parsed.ok) return parsed;
  return buildImport(planIdsLight(parsed.value), { ...options, format: 'yaml' });
}
