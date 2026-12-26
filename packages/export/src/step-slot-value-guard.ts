/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-shaped value guard for declared `text` and `reference` STEP slots
 * (#15350). Enforces leaf kind and exact aggregate depth, refusing the whole
 * slot on any mismatch or unsupported object so edits retain their old token
 * and created records omit the slot with a warning.
 */

import type { IfcAttributeValue } from '@ifc-lite/parser';
import type { StepSlotShape } from './attribute-slot-types.js';
import { escapeStepString, TextEditValue, UNSUPPORTED_STEP_VALUE_REASON, type SlotForm } from './step-serialization.js';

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
