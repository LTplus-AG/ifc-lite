/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure entity summary, property/quantity set extraction, and cache byte-budget
 * estimation helpers for `UnboundedDataStore` on-demand hydration.
 */

import {
  expandTypeNamesToDescendants, PropertyValueType, QuantityType,
  type Property, type PropertySet, type PropertyValue, type Quantity, type QuantitySet,
} from '@ifc-lite/data';
import { mergeInheritedPropertySets, mergeInheritedQuantitySets } from '@ifc-lite/parser';
import {
  parseRefList, splitStepArgs, stripStepComments, toIfcPascalType, unescapeStepString,
  type DecodedStepRecord,
} from './step-record-decode.js';
import {
  collectExplicitUnitRefs, collectNextUnitHopRefs, parseExplicitUnitRef, resolveExplicitUnit,
} from './step-unit-decode.js';

const QUANTITY_TYPE_BY_UPPER: Record<string, QuantityType> = {
  IFCQUANTITYLENGTH: QuantityType.Length,
  IFCQUANTITYAREA: QuantityType.Area,
  IFCQUANTITYVOLUME: QuantityType.Volume,
  IFCQUANTITYCOUNT: QuantityType.Count,
  IFCQUANTITYWEIGHT: QuantityType.Weight,
  IFCQUANTITYTIME: QuantityType.Time,
  IFCQUANTITYNUMBER: QuantityType.Number,
};

type SchemaKey = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const tagAtIndex7Cache = new Map<SchemaKey, Set<string>>();
const typeObjectCache = new Map<SchemaKey, Set<string>>();

function inSchemaDescendants(cache: Map<SchemaKey, Set<string>>, roots: readonly string[], upperType: string, schemaVersion?: string): boolean {
  const key: SchemaKey = schemaVersion === 'IFC2X3' ? 'IFC2X3' : (schemaVersion === 'IFC4X3' ? 'IFC4X3' : 'IFC4');
  let allowed = cache.get(key);
  if (!allowed) {
    allowed = new Set(expandTypeNamesToDescendants([...roots], key).map((t) => t.toUpperCase()));
    cache.set(key, allowed);
  }
  return allowed.has(upperType);
}

/** Lazily checks whether `upperType` declares `Tag` at STEP attribute index 7 (`IfcElement` / `IfcTypeProduct`). */
const hasTagAtIndex7 = (upperType: string, schemaVersion?: string): boolean =>
  inSchemaDescendants(tagAtIndex7Cache, ['IfcElement', 'IfcTypeProduct'], upperType, schemaVersion);

/** Extract own `HasPropertySets` (attribute index 5) directly from an `IfcTypeObject` STEP record (#13194). */
export function extractDirectTypePropertySetIds(rec: DecodedStepRecord, schemaVersion?: string): number[] {
  return inSchemaDescendants(typeObjectCache, ['IfcTypeObject'], rec.upperType, schemaVersion)
    ? parseRefList(splitStepArgs(rec.body)[5])
    : [];
}

function classifyPropertyValueType(value: PropertyValue, dataType: string | undefined): PropertyValueType {
  const dt = dataType?.toUpperCase() ?? '';
  if (dt === 'IFCLOGICAL') return PropertyValueType.Logical;
  if (dt === 'IFCBOOLEAN' || typeof value === 'boolean') return PropertyValueType.Boolean;
  if (dt === 'IFCINTEGER' || dt === 'IFCCOUNTMEASURE') return PropertyValueType.Integer;
  if (dt === 'IFCLABEL') return PropertyValueType.Label;
  if (dt === 'IFCIDENTIFIER') return PropertyValueType.Identifier;
  if (dt === 'IFCTEXT') return PropertyValueType.Text;
  if (typeof value === 'number') return Number.isInteger(value) && dt.includes('INT') ? PropertyValueType.Integer : PropertyValueType.Real;
  return PropertyValueType.String;
}

export function parseStepTypedValue(raw: string | undefined): { value: string | number | boolean | null; dataType?: string; valueType: PropertyValueType } {
  if (!raw) return { value: null, valueType: PropertyValueType.String };
  const s = stripStepComments(raw);
  if (s === '$' || s === '*') return { value: null, valueType: PropertyValueType.String };
  const typed = /^([A-Za-z0-9_]+)\s*\(([\s\S]*)\)$/.exec(s);
  const dataType = typed?.[1];
  const inner = (typed ? typed[2]! : s).trim();
  if (inner === '$' || inner === '*') return { value: null, dataType, valueType: classifyPropertyValueType(null, dataType) };
  if (inner.startsWith("'") && inner.endsWith("'")) {
    const v = unescapeStepString(inner);
    return { value: v, dataType, valueType: classifyPropertyValueType(v, dataType) };
  }
  if (inner === '.T.' || inner === '.TRUE.') return { value: true, dataType, valueType: classifyPropertyValueType(true, dataType) };
  if (inner === '.F.' || inner === '.FALSE.') return { value: false, dataType, valueType: classifyPropertyValueType(false, dataType) };
  if (inner === '.U.' || inner === '.UNKNOWN.') return { value: null, dataType, valueType: PropertyValueType.Logical };
  if (inner.startsWith('.') && inner.endsWith('.')) return { value: inner.slice(1, -1), dataType, valueType: PropertyValueType.Enum };
  const num = Number(inner);
  if (Number.isFinite(num) && inner.length > 0) return { value: num, dataType, valueType: classifyPropertyValueType(num, dataType) };
  return { value: inner, dataType, valueType: PropertyValueType.String };
}

function extractPropertyUnitFields(
  rawUnit: string | undefined,
  unitRecs: ReadonlyMap<number, DecodedStepRecord> | undefined,
): Pick<Property, 'unit' | 'unitSiScale' | 'unitSiOffset'> {
  const ref = parseExplicitUnitRef(rawUnit);
  if (!ref.hasToken) return {};
  if (ref.refId !== null) {
    const resolved = resolveExplicitUnit(ref.refId, unitRecs);
    if (resolved) {
      return {
        unit: resolved.symbol,
        ...(resolved.siScale !== undefined ? { unitSiScale: resolved.siScale } : {}),
        ...(resolved.siOffset !== undefined ? { unitSiOffset: resolved.siOffset } : {}),
      };
    }
    return { unit: `#${ref.refId}` };
  }
  const token = stripStepComments(rawUnit ?? '');
  return token ? { unit: token } : {};
}

export function decodePropertyRecord(
  rec: DecodedStepRecord,
  unitRecs?: ReadonlyMap<number, DecodedStepRecord>,
): Property | null {
  const args = splitStepArgs(rec.body);
  const name = args[0] && args[0] !== '$' ? unescapeStepString(args[0]) : '';
  if (!name) return null;
  if (rec.upperType === 'IFCPROPERTYSINGLEVALUE') {
    const parsed = parseStepTypedValue(args[2]);
    return {
      name, type: parsed.valueType, value: parsed.value,
      ...(parsed.dataType ? { dataType: parsed.dataType } : {}),
      ...extractPropertyUnitFields(args[3], unitRecs),
    };
  }
  if (rec.upperType === 'IFCPROPERTYENUMERATEDVALUE') {
    const items = splitStepArgs(args[2] ?? '').map((t) => parseStepTypedValue(t).value).filter((v): v is string | number | boolean => v !== null);
    const strValues = items.map((v) => String(v));
    return { name, type: PropertyValueType.Enum, value: items.length === 1 ? items[0]! : strValues.join(', '), values: strValues, structure: 'enumerated' };
  }
  if (rec.upperType === 'IFCPROPERTYBOUNDEDVALUE') {
    const hi = parseStepTypedValue(args[2]).value;
    const lo = parseStepTypedValue(args[3]).value;
    return { name, type: PropertyValueType.String, value: `${lo ?? ''}..${hi ?? ''}`, structure: 'bounded', ...extractPropertyUnitFields(args[4], unitRecs) };
  }
  if (rec.upperType === 'IFCPROPERTYLISTVALUE') {
    const items = splitStepArgs(args[2] ?? '').map((t) => parseStepTypedValue(t).value).filter((v): v is string | number | boolean => v !== null);
    const strValues = items.map((v) => String(v));
    return { name, type: PropertyValueType.List, value: strValues.join(', '), values: strValues, structure: 'list', ...extractPropertyUnitFields(args[3], unitRecs) };
  }
  // Unsupported property subtypes (e.g. IfcComplexProperty, IfcPropertyTableValue) are omitted rather than misreading UsageName/refs.
  return null;
}

export function decodeQuantityRecord(
  rec: DecodedStepRecord,
  unitRecs?: ReadonlyMap<number, DecodedStepRecord>,
): Quantity | null {
  const args = splitStepArgs(rec.body);
  const name = args[0] && args[0] !== '$' ? unescapeStepString(args[0]) : '';
  const rawVal = args[3]?.trim() ?? '';
  const num = rawVal.length > 0 && rawVal !== '$' && rawVal !== '*' ? Number(rawVal) : Number.NaN;
  if (!name || !Number.isFinite(num)) return null;
  const type = QUANTITY_TYPE_BY_UPPER[rec.upperType];
  if (type === undefined) return null;
  const ref = parseExplicitUnitRef(args[2]);
  if (!ref.hasToken) return { name, value: num, type };
  const resolved = ref.refId !== null ? resolveExplicitUnit(ref.refId, unitRecs) : null;
  return resolved && resolved.siScale !== undefined
    ? { name, value: num, type, unit: resolved.symbol, explicitUnit: resolved.symbol, explicitUnitSiScale: resolved.siScale }
    : { name, value: num, type, explicitUnitUnresolved: true };
}

export interface UnboundedEntitySummary {
  expressId: number;
  type: string;
  upperType: string;
  globalId: string | null;
  name: string | null;
  description: string | null;
  objectType: string | null;
  tag: string | null;
  byteOffset: number;
}

export interface HydratedEntry {
  entity: UnboundedEntitySummary;
  propertySets: PropertySet[];
  quantitySets: QuantitySet[];
  approxBytes: number;
  /** True when working-memory byte budget or definition/child caps truncated set hydration. */
  setsTruncated?: true;
  /** True when referenced predefined/unsupported set definitions (e.g. IfcDoorLiningProperties) were omitted (#13194). */
  predefinedSetsOmitted?: true;
}

export function decodeEntitySummary(
  rec: DecodedStepRecord & { byteOffset: number },
  schemaVersion?: string,
): UnboundedEntitySummary {
  const args = splitStepArgs(rec.body);
  const cleanStr = (s: string | undefined): string | null =>
    s && s.length >= 2 && s.startsWith("'") && s.endsWith("'") ? unescapeStepString(s) : null;
  return {
    expressId: rec.expressId,
    type: toIfcPascalType(rec.upperType),
    upperType: rec.upperType,
    globalId: cleanStr(args[0]),
    name: cleanStr(args[2]),
    description: cleanStr(args[3]),
    objectType: cleanStr(args[4]),
    tag: hasTagAtIndex7(rec.upperType, schemaVersion) ? cleanStr(args[7]) : null,
    byteOffset: rec.byteOffset,
  };
}

export interface DecodedChildCaches {
  props: Map<number, Property | null>;
  qtys: Map<number, Quantity | null>;
}

export function extractSetsFromRecords(
  defIds: readonly number[],
  defRecs: ReadonlyMap<number, DecodedStepRecord>,
  childRecs: ReadonlyMap<number, DecodedStepRecord>,
  unitRecs?: ReadonlyMap<number, DecodedStepRecord>,
  caches: DecodedChildCaches = { props: new Map(), qtys: new Map() },
): { propertySets: PropertySet[]; quantitySets: QuantitySet[]; omitted: boolean } {
  const propertySets: PropertySet[] = [];
  const quantitySets: QuantitySet[] = [];
  const seen = new Set<number>();
  let omitted = false;

  const getCached = <T>(cache: Map<number, T | null>, id: number, decode: (rec: DecodedStepRecord) => T | null): T | null => {
    if (cache.has(id)) return cache.get(id) ?? null;
    const rec = childRecs.get(id);
    const val = rec ? decode(rec) : null;
    cache.set(id, val);
    return val;
  };

  const visitDef = (id: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    const drec = defRecs.get(id);
    if (!drec) return;
    const dArgs = splitStepArgs(drec.body);
    if (drec.upperType === 'IFCPROPERTYSETDEFINITIONSET') { for (const subId of parseRefList(dArgs[0])) visitDef(subId); return; }
    const globalId = dArgs[0] && dArgs[0] !== '$' && dArgs[0] !== '*' ? unescapeStepString(dArgs[0]) : '';
    const setName = dArgs[2] && dArgs[2] !== '$' && dArgs[2] !== '*' ? unescapeStepString(dArgs[2]) : `#${drec.expressId}`;
    if (drec.upperType === 'IFCPROPERTYSET') {
      const props: Property[] = [];
      for (const pid of parseRefList(dArgs[4])) {
        const dp = getCached(caches.props, pid, (r) => decodePropertyRecord(r, unitRecs));
        if (dp) props.push(dp);
      }
      if (props.length > 0) propertySets.push({ name: setName, globalId, properties: props });
    } else if (drec.upperType === 'IFCELEMENTQUANTITY') {
      const qtys: Quantity[] = [];
      for (const qid of parseRefList(dArgs[5])) {
        const dq = getCached(caches.qtys, qid, (r) => decodeQuantityRecord(r, unitRecs));
        if (dq) qtys.push(dq);
      }
      if (qtys.length > 0) quantitySets.push({ name: setName, globalId: globalId || undefined, quantities: qtys });
    } else {
      // Predefined / unsupported set definitions (e.g. IfcDoorLiningProperties) are reported as omitted (#13194).
      omitted = true;
    }
  };

  for (const id of defIds) visitDef(id);
  return { propertySets, quantitySets, omitted };
}

const MAX_DEFS_PER_ENTITY = 128;
const MAX_CHILDREN_PER_ENTITY = 2048;
/** Cumulative decoded-record working-memory cap (UTF-16 bytes) across one entity's hydration. */
export const MAX_HYDRATION_BATCH_BYTES = 8 * 1024 * 1024;

export interface BudgetedRecordBatchResult {
  records: Map<number, DecodedStepRecord>;
  usedBytes: number;
  truncated: boolean;
}

/** Fetch type-inherited sets, nested definition sets, distinct children, and explicit unit records under a byte budget. */
export async function hydrateEntitySets(
  ownPsetIds: readonly number[],
  typeIds: readonly number[],
  fetchBatch: (ids: readonly number[], maxBytes: number) => Promise<BudgetedRecordBatchResult>,
  maxBatchBytes = MAX_HYDRATION_BATCH_BYTES,
): Promise<{ propertySets: PropertySet[]; quantitySets: QuantitySet[]; setsTruncated?: true; predefinedSetsOmitted?: true }> {
  let remainingBytes = maxBatchBytes;
  let truncated = false;
  const fetchBounded = async (ids: readonly number[]): Promise<Map<number, DecodedStepRecord>> => {
    if (ids.length === 0) return new Map();
    if (remainingBytes <= 0) { truncated = true; return new Map(); }
    const res = await fetchBatch(ids, remainingBytes);
    remainingBytes = Math.max(0, remainingBytes - res.usedBytes);
    if (res.truncated) truncated = true;
    return res.records;
  };

  const ownDefSet = new Set<number>();
  for (const pid of ownPsetIds) {
    if (ownDefSet.size >= MAX_DEFS_PER_ENTITY) { if (!ownDefSet.has(pid)) truncated = true; continue; }
    ownDefSet.add(pid);
  }
  const ownDefIds = Array.from(ownDefSet);
  const inheritedDefSet = new Set<number>();
  if (typeIds.length > 0) {
    if (typeIds.length > 16) truncated = true;
    const typeRecs = await fetchBounded(typeIds.slice(0, 16));
    for (const tid of typeIds.slice(0, 16)) {
      const trec = typeRecs.get(tid >>> 0);
      if (!trec) continue;
      for (const pid of parseRefList(splitStepArgs(trec.body)[5])) {
        if (inheritedDefSet.size >= MAX_DEFS_PER_ENTITY) { if (!inheritedDefSet.has(pid)) truncated = true; continue; }
        inheritedDefSet.add(pid);
      }
    }
  }
  const inheritedDefIds = Array.from(inheritedDefSet);
  const combinedDefIds = Array.from(new Set([...ownDefIds, ...inheritedDefIds]));
  if (combinedDefIds.length > MAX_DEFS_PER_ENTITY * 2) truncated = true;
  const defRecs = await fetchBounded(combinedDefIds.slice(0, MAX_DEFS_PER_ENTITY * 2));

  const extraDefIds = new Set<number>();
  for (const drec of defRecs.values()) {
    if (drec.upperType !== 'IFCPROPERTYSETDEFINITIONSET') continue;
    for (const sub of parseRefList(splitStepArgs(drec.body)[0])) {
      if (defRecs.has(sub)) continue;
      if (extraDefIds.size >= MAX_DEFS_PER_ENTITY) { if (!extraDefIds.has(sub)) truncated = true; continue; }
      extraDefIds.add(sub);
    }
  }
  if (extraDefIds.size > 0) {
    for (const [k, v] of await fetchBounded(Array.from(extraDefIds))) defRecs.set(k, v);
  }

  const childIdSet = new Set<number>();
  for (const drec of defRecs.values()) {
    const dArgs = splitStepArgs(drec.body);
    const list = drec.upperType === 'IFCPROPERTYSET'
      ? parseRefList(dArgs[4])
      : (drec.upperType === 'IFCELEMENTQUANTITY' ? parseRefList(dArgs[5]) : []);
    for (const cid of list) {
      if (childIdSet.size >= MAX_CHILDREN_PER_ENTITY) { if (!childIdSet.has(cid)) truncated = true; continue; }
      childIdSet.add(cid);
    }
  }
  const childRecs = await fetchBounded(Array.from(childIdSet));

  const initialUnitIds = collectExplicitUnitRefs(childRecs);
  const unitRecs = await fetchBounded(initialUnitIds);
  for (let hop = 0; hop < 2 && unitRecs.size > 0; hop++) {
    const nextIds = collectNextUnitHopRefs(unitRecs);
    if (nextIds.length === 0) break;
    for (const [k, v] of await fetchBounded(nextIds)) unitRecs.set(k, v);
  }

  const caches: DecodedChildCaches = { props: new Map(), qtys: new Map() };
  const own = extractSetsFromRecords(ownDefIds, defRecs, childRecs, unitRecs, caches);
  const inherited = extractSetsFromRecords(inheritedDefIds, defRecs, childRecs, unitRecs, caches);
  const predefinedSetsOmitted = own.omitted || inherited.omitted;
  return {
    propertySets: mergeInheritedPropertySets(own.propertySets, inherited.propertySets),
    quantitySets: mergeInheritedQuantitySets(own.quantitySets, inherited.quantitySets),
    ...(truncated ? { setsTruncated: true as const } : {}),
    ...(predefinedSetsOmitted ? { predefinedSetsOmitted: true as const } : {}),
  };
}

const utf16Bytes = (s: string | null | undefined): number => (s ? s.length * 2 : 0);

/** Estimate retained JS heap bytes for one hydrated entity including all string and list payloads. */
export function estimateHydratedEntryBytes(
  entity: UnboundedEntitySummary,
  propertySets: readonly PropertySet[],
  quantitySets: readonly QuantitySet[],
): number {
  let bytes = 256 + utf16Bytes(entity.type) + utf16Bytes(entity.upperType) + utf16Bytes(entity.globalId)
    + utf16Bytes(entity.name) + utf16Bytes(entity.description) + utf16Bytes(entity.objectType) + utf16Bytes(entity.tag);
  const seenProps = new Set<Property>();
  for (const ps of propertySets) {
    bytes += 128 + utf16Bytes(ps.name) + utf16Bytes(ps.globalId);
    for (const p of ps.properties) {
      if (seenProps.has(p)) { bytes += 8; continue; }
      seenProps.add(p);
      bytes += 96 + utf16Bytes(p.name) + utf16Bytes(p.dataType) + utf16Bytes(p.unit) + utf16Bytes(p.structure);
      if (typeof p.value === 'string') bytes += utf16Bytes(p.value);
      if (p.values) for (const v of p.values) bytes += 16 + utf16Bytes(v);
    }
  }
  const seenQtys = new Set<Quantity>();
  for (const qs of quantitySets) {
    bytes += 128 + utf16Bytes(qs.name) + utf16Bytes(qs.globalId);
    for (const q of qs.quantities) {
      if (seenQtys.has(q)) { bytes += 8; continue; }
      seenQtys.add(q);
      bytes += 80 + utf16Bytes(q.name) + utf16Bytes(q.unit) + utf16Bytes(q.explicitUnit) + utf16Bytes(q.formula);
    }
  }
  return bytes;
}
