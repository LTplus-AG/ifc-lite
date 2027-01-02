/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decodeStepStringLiteral, stepRecordWidthRefusal, stepStringLiteralEnd } from '@ifc-lite/encoding';
import {
  CONVERSION_BASED_UNIT_FACTORS,
  extractLengthUnitScale,
  IfcParser,
  resolveEntityLengthUnitScale,
  resolveOwningIfcProjectId,
  scanIfcEntities,
  SI_PREFIX_MULTIPLIERS,
  type EntityRef,
} from '@ifc-lite/parser';
import { toIfcArrayBuffer } from './lod-geometry-utils.js';
import {
  splitStepListBody,
  splitTopLevelStepArguments,
  unwrapStepListSlot,
  type StepRecordSlots,
} from './step-argument-parser.js';
import { frameArgs, stepRecordFrame } from './step-record-frame.js';
import { isStepBlank, MAX_SOURCE_STEP_ID, parseStepNumber, skipStepTrivia } from './step-slot-grammar.js';

const UTF8 = new TextDecoder();
const MAX_COMPONENT_DEPTH = 8;
const MAX_TYPED_DEPTH = 64;

/**
 * Metres per length unit of each element: the scale of the project it belongs to (#14634). A file with one project has
 * one answer and is not parsed for relationships.
 */
export async function elementLengthScales(
  source: Uint8Array,
  index: { byId: Map<number, EntityRef>; byType: Map<string, number[]> },
): Promise<(expressId: number) => number> {
  const fileScale = extractLengthUnitScale(source, index);
  if ((index.byType.get('IFCPROJECT')?.length ?? 0) <= 1) return () => fileScale;
  const { relationships } = await new IfcParser().parseColumnar(toIfcArrayBuffer(source), { disableWorkerScan: true });
  const scales = new Map<number | undefined, number>();
  return (expressId) => {
    const project = resolveOwningIfcProjectId(index, relationships, expressId);
    let scale = scales.get(project);
    if (scale === undefined) scales.set(project, scale = resolveEntityLengthUnitScale(source, index, relationships, expressId));
    return scale;
  };
}

type RecordDecoder = (id: number) => StepRecordSlots | null;

function createRecordDecoder(source: Uint8Array, byId: Map<number, EntityRef>): RecordDecoder {
  return (id: number) => {
    const ref = byId.get(id);
    if (!ref) return null;
    const text = UTF8.decode(source.subarray(ref.byteOffset, ref.byteOffset + ref.byteLength));
    const frame = stepRecordFrame(text);
    if (frame === null || stepRecordWidthRefusal(text, frame.head.open + 1) !== undefined) return null;
    const slots = splitTopLevelStepArguments(frameArgs(text, frame));
    if (slots === null || slots.some(isStepBlank)) return null;
    return {
      prefix: text.slice(0, frame.head.open + 1),
      type: text.slice(frame.head.typeStart, frame.head.typeEnd).toUpperCase(),
      slots,
      suffix: text.slice(frame.close),
    };
  };
}

function unwrapTypedSlot(raw: string): string | undefined {
  let current = raw;
  for (let depth = 0; depth < MAX_TYPED_DEPTH; depth++) {
    const start = skipStepTrivia(current, 0);
    if (start < 0 || start >= current.length) return undefined;
    const c = current.charCodeAt(start);
    const isNameStart = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
    if (!isNameStart) return current;
    let end = start + 1;
    while (end < current.length) {
      const k = current.charCodeAt(end);
      if ((k >= 0x41 && k <= 0x5a) || (k >= 0x61 && k <= 0x7a) || (k >= 0x30 && k <= 0x39) || k === 0x5f) {
        end++;
      } else {
        break;
      }
    }
    const open = skipStepTrivia(current, end);
    if (open < 0 || current.charCodeAt(open) !== 0x28 /* ( */) return undefined;
    const list = unwrapStepListSlot(current.slice(open));
    if (list === null) return undefined;
    const items = splitStepListBody(list.body);
    if (items.length !== 1) return undefined;
    current = items[0];
  }
  return undefined;
}

/** Bare `#<digits>` entity reference only (never a bare integer or typed value), matching Rust `as_entity_ref`. */
function readEntityRef(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const start = skipStepTrivia(raw, 0);
  if (start < 0 || raw.charCodeAt(start) !== 0x23 /* # */) return undefined;
  let end = start + 1;
  while (end < raw.length && raw.charCodeAt(end) >= 0x30 && raw.charCodeAt(end) <= 0x39) end++;
  if (end === start + 1 || skipStepTrivia(raw, end) !== raw.length) return undefined;
  const id = Number(raw.slice(start + 1, end));
  return id <= MAX_SOURCE_STEP_ID ? id : undefined;
}

function isDerivedSlot(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const start = skipStepTrivia(raw, 0);
  return start >= 0 && raw.charCodeAt(start) === 0x2a /* * */ && skipStepTrivia(raw, start + 1) === raw.length;
}

function readBareEnum(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const start = skipStepTrivia(raw, 0);
  if (start < 0 || raw.charCodeAt(start) !== 0x2e /* . */) return undefined;
  let end = start + 1;
  while (end < raw.length && raw.charCodeAt(end) !== 0x2e) end++;
  if (end === start + 1 || end >= raw.length || skipStepTrivia(raw, end + 1) !== raw.length) return undefined;
  return raw.slice(start + 1, end).toUpperCase();
}

function readFloat(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const leaf = unwrapTypedSlot(raw);
  if (leaf === undefined) return undefined;
  const num = parseStepNumber(leaf);
  return Number.isNaN(num) ? undefined : num;
}

function readString(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const leaf = unwrapTypedSlot(raw);
  if (leaf === undefined) return undefined;
  const start = skipStepTrivia(leaf, 0);
  if (start < 0 || leaf.charCodeAt(start) !== 0x27 /* ' */) return undefined;
  const end = stepStringLiteralEnd(leaf, start);
  if (end < 0 || skipStepTrivia(leaf, end) !== leaf.length) return undefined;
  return decodeStepStringLiteral(leaf.slice(start + 1, end - 1));
}

function readEntityRefList(raw: string | undefined): number[] | null {
  if (raw === undefined) return null;
  const list = unwrapStepListSlot(raw);
  if (list === null) return null;
  const refs: number[] = [];
  for (const item of splitStepListBody(list.body)) {
    const id = readEntityRef(item);
    if (id !== undefined) refs.push(id);
  }
  return refs;
}

function siPrefixMultiplier(unit: StepRecordSlots): number {
  const leaf = unit.slots[2] === undefined ? undefined : unwrapTypedSlot(unit.slots[2]);
  const prefix = readBareEnum(leaf);
  return prefix === undefined ? 1.0 : (SI_PREFIX_MULTIPLIERS[prefix] ?? 1.0);
}

function namedLengthFactor(unit: StepRecordSlots): number | undefined {
  const name = readString(unit.slots[2]);
  return name === undefined ? undefined : CONVERSION_BASED_UNIT_FACTORS[name.toUpperCase()];
}

/** Mirror Rust `is_conversion(&unit, "LENGTHUNIT")` in `rust/core/src/units.rs`. */
function classifyLengthConversion(unit: StepRecordSlots): 'ratio' | 'refused' | 'other' {
  if (readBareEnum(unit.slots[1]) !== 'LENGTHUNIT') return 'other';
  switch (unit.type) {
    case 'IFCCONVERSIONBASEDUNIT':
      return 'ratio';
    case 'IFCCONVERSIONBASEDUNITWITHOFFSET':
      return readFloat(unit.slots[4]) === 0 && readEntityRef(unit.slots[3]) !== undefined ? 'ratio' : 'refused';
    case 'IFCCONTEXTDEPENDENTUNIT':
      return 'refused';
    default:
      return 'other';
  }
}

function readConversionValue(
  decode: RecordDecoder,
  factorRef: number,
): { value: number; componentRef: number | undefined } | null {
  const measure = decode(factorRef);
  if (!measure) return null;
  const value = readFloat(measure.slots[0]);
  if (value === undefined || !Number.isFinite(value) || value <= 0) return null;
  return { value, componentRef: readEntityRef(measure.slots[1]) };
}

/** Mirror Rust `component_scale(..., "LENGTHUNIT", depth)` in `rust/core/src/units.rs`. */
function resolveComponentScale(decode: RecordDecoder, unitRef: number | undefined, depth: number): number | null {
  if (unitRef === undefined) return null;
  const unit = decode(unitRef);
  if (!unit) return null;
  if (unit.type === 'IFCSIUNIT' && readBareEnum(unit.slots[1]) === 'LENGTHUNIT') {
    return siPrefixMultiplier(unit);
  }
  const conv = classifyLengthConversion(unit);
  if (conv !== 'ratio' || depth >= MAX_COMPONENT_DEPTH) return null;
  const named = namedLengthFactor(unit);
  if (named !== undefined) return named;
  const factorRef = readEntityRef(unit.slots[3]);
  if (factorRef === undefined) return null;
  const cv = readConversionValue(decode, factorRef);
  if (!cv) return null;
  const inner = resolveComponentScale(decode, cv.componentRef, depth + 1);
  return inner === null ? null : cv.value * inner;
}

/** Mirror Rust `conversion_factor_scale(..., "LENGTHUNIT")` in `rust/core/src/units.rs`. */
function resolveConversionFactorScale(decode: RecordDecoder, factorRef: number): number | null {
  const cv = readConversionValue(decode, factorRef);
  if (!cv) return null;
  const component = resolveComponentScale(decode, cv.componentRef, 0);
  if (component === null) return null;
  const scale = cv.value * component;
  return Number.isFinite(scale) && scale > 0 ? scale : null;
}

/**
 * Mirror Rust geometry length-unit refusal for one `IFCPROJECT` (`rust/core/src/units.rs`,
 * `rust/core/src/units_length.rs`, and `rust/core/src/project_units/scales.rs`).
 */
function isProjectLengthUnitRefused(decode: RecordDecoder, projectId: number, isLaterProject: boolean): boolean {
  const project = decode(projectId);
  if (!project) return true;
  if (project.type !== 'IFCPROJECT') return false;

  const unitsSlot = project.slots[8];
  const unitsRef = readEntityRef(unitsSlot);
  if (unitsRef === undefined) return isDerivedSlot(unitsSlot);

  const assignment = decode(unitsRef);
  if (!assignment || assignment.type !== 'IFCUNITASSIGNMENT') return true;
  const unitRefs = readEntityRefList(assignment.slots[0]);
  if (unitRefs === null) return true;

  let sawUnreadable = false;
  let sawDeclaredLengthType = false;
  for (const unitRef of unitRefs) {
    const unit = decode(unitRef);
    if (!unit) {
      // A later readable length unit still settles the question.
      sawUnreadable = true;
      continue;
    }
    if (unit.type === 'IFCSIUNIT' && readBareEnum(unit.slots[1]) === 'LENGTHUNIT') {
      return false;
    }
    const conv = classifyLengthConversion(unit);
    if (conv === 'refused') return true;
    if (conv === 'ratio') {
      if (namedLengthFactor(unit) !== undefined) return false;
      const factorRef = readEntityRef(unit.slots[3]);
      if (factorRef === undefined) {
        sawDeclaredLengthType = true;
        continue;
      }
      return resolveConversionFactorScale(decode, factorRef) === null;
    }
    if (unit.type === 'IFCDERIVEDUNIT' && readBareEnum(unit.slots[1]) === 'LENGTHUNIT') {
      sawDeclaredLengthType = true;
    }
  }
  return sawUnreadable || (isLaterProject && sawDeclaredLengthType);
}

/**
 * Whether any `IFCPROJECT` in `input` has a length unit that Rust geometry refuses.
 * Checked before LOD1 falls back to LOD0 boxes so a meshing failure before WASM emits
 * `unitRefused` never substitutes boxes for an unconfirmed scale, while still allowing
 * fallback boxes when geometry accepts the project's length unit.
 */
export async function hasUnusableProjectLengthUnit(input: ArrayBuffer | Uint8Array): Promise<boolean> {
  const buffer = toIfcArrayBuffer(input);
  const source = new Uint8Array(buffer);
  const { entityRefs } = await scanIfcEntities(buffer);
  const byId = new Map<number, EntityRef>();
  const projectIds: number[] = [];
  const seenProjects = new Set<number>();
  for (const ref of entityRefs) {
    const type = String(ref.type || '').toUpperCase();
    const entry: EntityRef = {
      expressId: ref.expressId,
      type,
      byteOffset: ref.byteOffset,
      byteLength: ref.byteLength,
      lineNumber: ref.lineNumber,
    };
    byId.set(entry.expressId, entry);
    if (type === 'IFCPROJECT' && !seenProjects.has(entry.expressId)) {
      seenProjects.add(entry.expressId);
      projectIds.push(entry.expressId);
    }
  }
  const decode = createRecordDecoder(source, byId);
  const activeProjectIds = projectIds.filter((id) => byId.get(id)?.type === 'IFCPROJECT');
  for (let i = 0; i < activeProjectIds.length; i++) {
    if (isProjectLengthUnitRefused(decode, activeProjectIds[i], i > 0)) return true;
  }
  return false;
}
