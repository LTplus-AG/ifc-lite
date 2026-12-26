/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-shaped value guard for declared `text` and `reference` STEP slots
 * (#15350). Enforces leaf kind and exact aggregate depth, refusing the whole
 * slot on any mismatch or unsupported object so edits retain their old token
 * and created records omit the slot with a warning.
 */

import type { IfcAttributeValue, SchemaRegistry } from '@ifc-lite/parser';
import type { StepSlotShape } from './attribute-slot-types.js';
import { escapeStepString, resolveExpressBase, serializeSlotValue, serializeTypedMarker, TextEditValue, UNSUPPORTED_STEP_VALUE_REASON, type SlotForm } from './step-serialization.js';

/** Refusal reason for a value whose kind or aggregate depth disagrees with `shape` (#15350). */
export function slotShapeMismatchReason(shape: StepSlotShape): string {
  const container = shape.depth === 0 ? 'value' : shape.depth === 1 ? 'list' : 'nested list';
  return `expected a STEP ${shape.kind} ${container}`;
}

function isSupportedNonTextMarker(value: object): boolean {
  const real = 'real' in value, typed = 'typed' in value, literal = 'literal' in value;
  if (Number(real) + Number(typed) + Number(literal) !== 1) return false;
  if (real) return typeof (value as { real: unknown }).real === 'number';
  if (literal) return typeof (value as { literal: unknown }).literal === 'string';
  const t = (value as { typed: unknown }).typed;
  if (!t || typeof t !== 'object') return false;
  const { type, value: inner } = t as { type?: unknown; value?: unknown };
  if (typeof type !== 'string') return false;
  if (Array.isArray(inner)) return inner.every((n) => Number.isSafeInteger(n) && n > 0);
  return typeof inner === 'string' || typeof inner === 'number' || typeof inner === 'boolean';
}

/**
 * Serialize a positional/creation value into a declared `text` or `reference`
 * slot, enforcing exact leaf kind and aggregate depth (#15350).
 * Refuses the entire slot on any mismatch or unsupported object.
 */
export function serializeShapedSlotValue(
  value: IfcAttributeValue,
  shape: StepSlotShape,
  form: SlotForm,
): string {
  if (value === null || value === undefined) return '$';
  if (typeof value === 'string') {
    if (shape.kind === 'text' && shape.depth === 0) {
      if (value === '$') return '$';
      return `'${escapeStepString(value)}'`;
    }
    const trimmed = value.trim();
    if (trimmed === '$' || trimmed === '*') return trimmed;
  }
  const reject = (bad: unknown, reason: string): '$' => {
    if (!form.reject) throw new Error(reason === UNSUPPORTED_STEP_VALUE_REASON ? 'Unsupported STEP attribute value' : reason);
    form.reject(bad, reason);
    return '$';
  };
  const mismatch = slotShapeMismatchReason(shape);
  const walk = (v: unknown, depth: number): string | null => {
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
      if (v instanceof TextEditValue) {
        return depth === 0 && shape.kind === 'text' ? `'${escapeStepString(v.toString())}'` : (reject(v, mismatch), null);
      }
      if (!isSupportedNonTextMarker(v)) { reject(v, UNSUPPORTED_STEP_VALUE_REASON); return null; }
      if ('literal' in v && depth === 0 && shape.kind === 'text') return `'${escapeStepString((v as { literal: string }).literal)}'`;
      reject(v, mismatch);
      return null;
    }
    if (depth > 0) {
      if (!Array.isArray(v)) { reject(v, mismatch); return null; }
      const parts: string[] = [];
      for (const item of v) {
        const part = walk(item, depth - 1);
        if (part === null) return null;
        parts.push(part);
      }
      return `(${parts.join(',')})`;
    }
    if (Array.isArray(v) || typeof v !== 'string') { reject(v, mismatch); return null; }
    if (shape.kind === 'text') return `'${escapeStepString(v)}'`;
    const trimmed = v.trim();
    if (/^#\d+$/.test(trimmed)) return trimmed.replace(/^#0+(?=\d)/, '#');
    reject(v, mismatch);
    return null;
  };
  return walk(value, shape.depth) ?? '$';
}

/**
 * Serialize a parser/room 2-tuple `['IFCTYPE', value]` (e.g. `['IFCPARAMETERVALUE', 1.5]`,
 * `['IFCMONETARYMEASURE', 5]`, `['IFCLINEINDEX', [1, 2]]`, `['IFCCOMPLEXNUMBER', [1.5, 2.5]]`,
 * `['IFCPROPERTYSETDEFINITIONSET', ['#12', '#22']]`) when `type` names a declared defined-type
 * member of `selectName` (#15350). Refuses invalid tuple shape, non-member types, invalid
 * aggregate payloads, or unsupported objects via `form.reject`; well-formed scalar typed
 * payloads keep `serializeTypedMarker`'s existing scalar serialization and error rules.
 */
export function serializeSelectTuple(
  selectName: string,
  value: unknown[],
  members: readonly string[],
  registry: SchemaRegistry,
  invalidReason: string,
  form?: SlotForm,
): string {
  const refuse = (reason: string): '$' => {
    if (!form?.reject) throw new Error(reason);
    form.reject(value, reason);
    return '$';
  };
  // Bare ref list for a scalar SELECT whose defined aggregate member is an entity set
  // (e.g. IfcRelDefinesByProperties.RelatingPropertyDefinition = ['#20', '#21'], #14583/#14588).
  if (
    value.length > 0
    && value.every((item) => typeof item === 'string' && /^#\d+$/.test(item.trim()))
    && members.some((m) => {
      const def = registry.types[m] ?? '';
      const a = /^(?:LIST|ARRAY|SET|BAG)\s*\[[^\]]*\]\s*OF\s+(?:UNIQUE\s+)?(\w+)/i.exec(def);
      return a !== null && Object.prototype.hasOwnProperty.call(registry.entities, a[1]);
    })
  ) {
    return `(${value.map((item) => (item as string).trim().replace(/^#0+(?=\d)/, '#')).join(',')})`;
  }
  if (value.length !== 2 || typeof value[0] !== 'string') return refuse(invalidReason);
  let upper = value[0].trim().toUpperCase();
  if (!upper.startsWith('IFC')) upper = `IFC${upper}`;
  const member = members.find(
    (m) => m.toUpperCase() === upper && Object.prototype.hasOwnProperty.call(registry.types, m),
  );
  if (!member) return refuse(invalidReason);
  const payload = value[1];
  const token = member.toUpperCase();
  const underlying = registry.types[member] ?? '';
  if (/^ENUMERATION\b/i.test(underlying)) {
    if (typeof payload !== 'string') return refuse(invalidReason);
    const trimmed = payload.trim();
    if (!/^\.[A-Z][A-Z0-9_]*\.$/i.test(trimmed)) return refuse(invalidReason);
    return `${token}(${trimmed.toUpperCase()})`;
  }
  const agg = /^(?:LIST|ARRAY|SET|BAG)\s*\[(\d+):(\d+|\?)\]\s*OF\s+(?:UNIQUE\s+)?(\w+)/i.exec(underlying);
  const isSegmentIndex = token === 'IFCLINEINDEX' || token === 'IFCARCINDEX';
  if (agg || isSegmentIndex) {
    if (!Array.isArray(payload)) return refuse(invalidReason);
    const badObj = payload.find((item) => typeof item === 'object' && item !== null);
    if (badObj !== undefined) return serializeTypedMarker(member, [badObj as number], form);
    if (isSegmentIndex) {
      const validLen = token === 'IFCLINEINDEX' ? payload.length >= 2 : payload.length === 3;
      if (!validLen || !payload.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0)) {
        return refuse(invalidReason);
      }
      return serializeTypedMarker(member, payload as number[], form);
    }
    const isFixedArray = /^ARRAY\b/i.test(underlying);
    const min = isFixedArray ? Number(agg![2]) - Number(agg![1]) + 1 : Number(agg![1]);
    const max = isFixedArray ? min : (agg![2] === '?' ? Infinity : Number(agg![2]));
    if (payload.length < min || payload.length > max) return refuse(invalidReason);
    if (Object.prototype.hasOwnProperty.call(registry.entities, agg![3])) {
      const refs: string[] = [];
      for (const item of payload) {
        if (typeof item !== 'string') return refuse(invalidReason);
        const trimmed = item.trim();
        if (!/^#\d+$/.test(trimmed)) return refuse(invalidReason);
        refs.push(trimmed.replace(/^#0+(?=\d)/, '#'));
      }
      return `${token}((${refs.join(',')}))`;
    }
    const elemBase = resolveExpressBase(agg![3], registry) ?? agg![3].toUpperCase();
    if (elemBase === 'REAL' || elemBase === 'INTEGER') {
      const ok = elemBase === 'REAL'
        ? payload.every((n) => typeof n === 'number' && Number.isFinite(n))
        : payload.every((n) => typeof n === 'number' && Number.isSafeInteger(n));
      if (ok) {
        const items = serializeSlotValue(payload, { real: elemBase === 'REAL', whole: elemBase === 'INTEGER', note: form?.note });
        return `${token}(${items})`;
      }
    }
    return refuse(invalidReason);
  }
  if (Array.isArray(payload)) return refuse(invalidReason);
  return serializeTypedMarker(member, payload as string | number | boolean, form);
}
