/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure entity summary and property/quantity set extraction helpers for
 * `UnboundedDataStore` on-demand hydration.
 */

import {
  PropertyValueType,
  QuantityType,
  type Property,
  type PropertySet,
  type PropertyValue,
  type Quantity,
  type QuantitySet,
} from '@ifc-lite/data';
import {
  parseRefList,
  splitStepArgs,
  stripStepComments,
  toIfcPascalType,
  unescapeStepString,
  type DecodedStepRecord,
} from './step-record-decode.js';

const QUANTITY_TYPE_BY_UPPER: Record<string, QuantityType> = {
  IFCQUANTITYLENGTH: QuantityType.Length,
  IFCQUANTITYAREA: QuantityType.Area,
  IFCQUANTITYVOLUME: QuantityType.Volume,
  IFCQUANTITYCOUNT: QuantityType.Count,
  IFCQUANTITYWEIGHT: QuantityType.Weight,
  IFCQUANTITYTIME: QuantityType.Time,
  IFCQUANTITYNUMBER: QuantityType.Number,
};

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

export function decodePropertyRecord(rec: DecodedStepRecord): Property | null {
  const args = splitStepArgs(rec.body);
  const name = args[0] && args[0] !== '$' ? unescapeStepString(args[0]) : '';
  if (!name) return null;
  if (rec.upperType === 'IFCPROPERTYSINGLEVALUE') {
    const parsed = parseStepTypedValue(args[2]);
    return { name, type: parsed.valueType, value: parsed.value, ...(parsed.dataType ? { dataType: parsed.dataType } : {}) };
  }
  if (rec.upperType === 'IFCPROPERTYENUMERATEDVALUE') {
    const items = splitStepArgs(args[2] ?? '').map((t) => parseStepTypedValue(t).value).filter((v): v is string | number | boolean => v !== null);
    const strValues = items.map((v) => String(v));
    return {
      name,
      type: PropertyValueType.Enum,
      value: items.length === 1 ? items[0]! : strValues.join(', '),
      values: strValues,
      structure: 'enumerated',
    };
  }
  if (rec.upperType === 'IFCPROPERTYBOUNDEDVALUE') {
    const hi = parseStepTypedValue(args[2]).value;
    const lo = parseStepTypedValue(args[3]).value;
    return { name, type: PropertyValueType.String, value: `${lo ?? ''}..${hi ?? ''}`, structure: 'bounded' };
  }
  if (rec.upperType === 'IFCPROPERTYLISTVALUE') {
    const items = splitStepArgs(args[2] ?? '').map((t) => parseStepTypedValue(t).value).filter((v): v is string | number | boolean => v !== null);
    const strValues = items.map((v) => String(v));
    return { name, type: PropertyValueType.List, value: strValues.join(', '), values: strValues, structure: 'list' };
  }
  const parsed = parseStepTypedValue(args[2]);
  return { name, type: parsed.valueType, value: parsed.value, ...(parsed.dataType ? { dataType: parsed.dataType } : {}) };
}

export function decodeQuantityRecord(rec: DecodedStepRecord): Quantity | null {
  const args = splitStepArgs(rec.body);
  const name = args[0] && args[0] !== '$' ? unescapeStepString(args[0]) : '';
  const rawVal = args[3]?.trim() ?? '';
  const num = rawVal.length > 0 && rawVal !== '$' && rawVal !== '*' ? Number(rawVal) : Number.NaN;
  if (!name || !Number.isFinite(num)) return null;
  return { name, value: num, type: QUANTITY_TYPE_BY_UPPER[rec.upperType] ?? QuantityType.Length };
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
}

export function decodeEntitySummary(rec: DecodedStepRecord & { byteOffset: number }): UnboundedEntitySummary {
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
    tag: cleanStr(args[7]),
    byteOffset: rec.byteOffset,
  };
}

export function extractSetsFromRecords(
  defIds: readonly number[],
  defRecs: ReadonlyMap<number, DecodedStepRecord>,
  childRecs: ReadonlyMap<number, DecodedStepRecord>,
): { propertySets: PropertySet[]; quantitySets: QuantitySet[] } {
  const propertySets: PropertySet[] = [];
  const quantitySets: QuantitySet[] = [];
  const seen = new Set<number>();

  const visitDef = (id: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    const drec = defRecs.get(id);
    if (!drec) return;
    const dArgs = splitStepArgs(drec.body);
    if (drec.upperType === 'IFCPROPERTYSETDEFINITIONSET') {
      for (const subId of parseRefList(dArgs[0])) visitDef(subId);
      return;
    }
    const globalId = dArgs[0] && dArgs[0] !== '$' && dArgs[0] !== '*' ? unescapeStepString(dArgs[0]) : '';
    const setName = dArgs[2] && dArgs[2] !== '$' && dArgs[2] !== '*' ? unescapeStepString(dArgs[2]) : `#${drec.expressId}`;
    if (drec.upperType === 'IFCPROPERTYSET') {
      const props: Property[] = [];
      for (const pid of parseRefList(dArgs[4])) {
        const pr = childRecs.get(pid);
        if (pr) { const dp = decodePropertyRecord(pr); if (dp) props.push(dp); }
      }
      if (props.length > 0) propertySets.push({ name: setName, globalId, properties: props });
    } else if (drec.upperType === 'IFCELEMENTQUANTITY') {
      const qtys: Quantity[] = [];
      for (const qid of parseRefList(dArgs[5])) {
        const qr = childRecs.get(qid);
        if (qr) { const dq = decodeQuantityRecord(qr); if (dq) qtys.push(dq); }
      }
      if (qtys.length > 0) quantitySets.push({ name: setName, globalId: globalId || undefined, quantities: qtys });
    }
  };

  for (const id of defIds) visitDef(id);
  return { propertySets, quantitySets };
}
