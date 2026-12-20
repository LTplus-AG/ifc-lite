/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SectionCapHatchId, SectionCapStyle } from '@/store/types';
import { UNIT_ALTERNATIVES } from '@/lib/units/alternatives';
import { invalidInput } from './refusals';

const SECTION_CAP_PATTERNS: readonly SectionCapHatchId[] = [
  'solid', 'diagonal', 'crossHatch', 'horizontal', 'vertical', 'concrete', 'brick', 'insulation',
];

function parseRgbaTuple(value: unknown, field: string): [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4) {
    throw invalidInput('invalid-value', `${field} must be a 4-number RGBA tuple.`);
  }
  const r = value[0];
  const g = value[1];
  const b = value[2];
  const a = value[3];
  if (
    !(0 in value) || !(1 in value) || !(2 in value) || !(3 in value)
    || typeof r !== 'number' || !Number.isFinite(r)
    || typeof g !== 'number' || !Number.isFinite(g)
    || typeof b !== 'number' || !Number.isFinite(b)
    || typeof a !== 'number' || !Number.isFinite(a)
  ) {
    throw invalidInput('invalid-value', `${field} must contain four finite numbers.`);
  }
  return [r, g, b, a];
}

function parseFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidInput('invalid-value', `${field} must be a finite number.`);
  }
  return value;
}

/** Narrow a schema-validated JSON object input into a plain record without type assertions. */
export function parseRecordInput(raw: unknown): Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalidInput('invalid-value', 'Operation input must be an object.');
  }
  return Object.fromEntries(Object.entries(raw));
}

/** Narrow a schema-validated `preferences.unitOverride` payload. */
export function parseUnitOverrideInput(raw: unknown): { unit_type: string; option_id: string | null } {
  const rec = parseRecordInput(raw);
  if (typeof rec.unit_type !== 'string' || !Object.hasOwn(UNIT_ALTERNATIVES, rec.unit_type)) {
    throw invalidInput('invalid-value', 'Unknown IFC unit type.');
  }
  if (rec.option_id !== null && typeof rec.option_id !== 'string') {
    throw invalidInput('invalid-value', 'Display unit option_id must be a string or null.');
  }
  return { unit_type: rec.unit_type, option_id: rec.option_id };
}

/** Narrow a schema-validated `section.capStyle` patch, rejecting null fields and omitting undefined keys. */
export function parseSectionCapStylePatch(raw: unknown): Partial<SectionCapStyle> {
  const rec = parseRecordInput(raw);
  if (Object.values(rec).some(value => value === null)) {
    throw invalidInput('invalid-value', 'Cap fields cannot be null.');
  }
  const patch: Partial<SectionCapStyle> = {};
  if (rec.fillColor !== undefined) patch.fillColor = parseRgbaTuple(rec.fillColor, 'fillColor');
  if (rec.strokeColor !== undefined) patch.strokeColor = parseRgbaTuple(rec.strokeColor, 'strokeColor');
  if (rec.pattern !== undefined) {
    const matched = SECTION_CAP_PATTERNS.find(candidate => candidate === rec.pattern);
    if (!matched) throw invalidInput('invalid-value', 'Unknown section cap hatch pattern.');
    patch.pattern = matched;
  }
  if (rec.fillMode !== undefined) {
    if (rec.fillMode !== 'uniform' && rec.fillMode !== 'element') {
      throw invalidInput('invalid-value', 'Unknown section cap fill mode.');
    }
    patch.fillMode = rec.fillMode;
  }
  if (rec.spacingPx !== undefined) patch.spacingPx = parseFiniteNumber(rec.spacingPx, 'spacingPx');
  if (rec.angleRad !== undefined) patch.angleRad = parseFiniteNumber(rec.angleRad, 'angleRad');
  if (rec.secondaryAngleRad !== undefined) patch.secondaryAngleRad = parseFiniteNumber(rec.secondaryAngleRad, 'secondaryAngleRad');
  if (rec.widthPx !== undefined) patch.widthPx = parseFiniteNumber(rec.widthPx, 'widthPx');
  return patch;
}
