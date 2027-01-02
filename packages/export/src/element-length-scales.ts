/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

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
import { splitStepListBody, unwrapStepListSlot, type StepRecordSlots } from './step-argument-parser.js';
import {
  createRecordDecoder,
  isDerivedSlot,
  isNullOrDerivedSlot,
  readBareEnum,
  readDerivedExponent,
  readEntityRef,
  readEntityRefList,
  readEnum,
  readFloat,
  readString,
  type RecordDecoder,
} from './step-unit-slots.js';

const MAX_COMPONENT_DEPTH = 8;
const MAX_UNIT_RESOLVE_DEPTH = 16;
const MAX_UNIT_RESOLVE_DECODES = 256;
const SI_UNIT_NAMES = new Set([
  'METRE', 'SQUARE_METRE', 'CUBIC_METRE', 'GRAM', 'SECOND', 'AMPERE', 'KELVIN', 'MOLE', 'CANDELA',
  'RADIAN', 'STERADIAN', 'HERTZ', 'NEWTON', 'PASCAL', 'JOULE', 'WATT', 'COULOMB', 'VOLT', 'FARAD',
  'OHM', 'SIEMENS', 'WEBER', 'TESLA', 'HENRY', 'DEGREE_CELSIUS', 'LUMEN', 'LUX', 'BECQUEREL', 'GRAY', 'SIEVERT',
]);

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

function siPrefixMultiplier(unit: StepRecordSlots): number {
  const prefix = readEnum(unit.slots[2]);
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

interface UnitWalk {
  path: number[];
  decodes: number;
}

interface ResolvedDeclaredUnit {
  hasSymbol: boolean;
  siScale: number;
}

function resolveDeclaredConversionFactor(decode: RecordDecoder, measureRef: number, walk: UnitWalk): number | null {
  if (++walk.decodes > MAX_UNIT_RESOLVE_DECODES) return null;
  const measure = decode(measureRef);
  if (!measure || measure.type !== 'IFCMEASUREWITHUNIT') return null;
  const value = readFloat(measure.slots[0]);
  const compRef = readEntityRef(measure.slots[1]);
  if (value === undefined || !Number.isFinite(value) || value <= 0 || compRef === undefined) return null;
  const comp = resolveDeclaredUnitWalk(decode, compRef, walk);
  const scale = comp === null ? NaN : value * comp.siScale;
  return Number.isFinite(scale) && scale > 0 ? scale : null;
}

function resolveDerivedElements(
  decode: RecordDecoder,
  unit: StepRecordSlots,
  walk: UnitWalk,
): { declared: boolean; resolved: ResolvedDeclaredUnit | null } {
  const list = unit.slots[0] === undefined ? null : unwrapStepListSlot(unit.slots[0]);
  let scale = 1.0, hasSymbol = false;
  for (const item of list === null ? [] : splitStepListBody(list.body)) {
    const elemRef = readEntityRef(item);
    if (elemRef === undefined || ++walk.decodes > MAX_UNIT_RESOLVE_DECODES) return { declared: true, resolved: null };
    const elem = decode(elemRef);
    if (!elem || elem.type !== 'IFCDERIVEDUNITELEMENT') return { declared: true, resolved: null };
    const unitRef = readEntityRef(elem.slots[0]);
    const resolved = unitRef === undefined ? null : resolveDeclaredUnitWalk(decode, unitRef, walk);
    if (resolved === null) return { declared: true, resolved: null };
    const exponent = readDerivedExponent(elem.slots[1]);
    scale *= Math.pow(resolved.siScale, exponent);
    if (resolved.hasSymbol && exponent !== 0) hasSymbol = true;
  }
  return hasSymbol ? { declared: true, resolved: { hasSymbol: true, siScale: scale } } : { declared: false, resolved: null };
}

function resolveDeclaredUnitWalk(decode: RecordDecoder, unitRef: number, walk: UnitWalk): ResolvedDeclaredUnit | null {
  if (walk.path.length >= MAX_UNIT_RESOLVE_DEPTH || walk.path.includes(unitRef) || ++walk.decodes > MAX_UNIT_RESOLVE_DECODES) {
    return null;
  }
  walk.path.push(unitRef);
  try {
    const unit = decode(unitRef);
    if (!unit) return null;
    if (unit.type === 'IFCSIUNIT') {
      const name = readEnum(unit.slots[3]);
      if (name === undefined || !SI_UNIT_NAMES.has(name)) return null;
      const prefix = isNullOrDerivedSlot(unit.slots[2]) ? null : readEnum(unit.slots[2]);
      const prefixMult = prefix === null ? 1.0 : (prefix === undefined ? undefined : SI_PREFIX_MULTIPLIERS[prefix]);
      if (prefixMult === undefined) return null;
      const power = name === 'SQUARE_METRE' ? 2 : name === 'CUBIC_METRE' ? 3 : 1;
      return { hasSymbol: true, siScale: (name === 'GRAM' ? 1e-3 : 1.0) * Math.pow(prefixMult, power) };
    }
    if (unit.type === 'IFCCONVERSIONBASEDUNIT') {
      const name = readString(unit.slots[2]) ?? '';
      const factorRef = readEntityRef(unit.slots[3]);
      const scale = (factorRef !== undefined ? resolveDeclaredConversionFactor(decode, factorRef, walk) : null)
        ?? (readEnum(unit.slots[1]) === 'LENGTHUNIT' ? CONVERSION_BASED_UNIT_FACTORS[name.toUpperCase()] ?? null : null);
      return scale === null ? null : { hasSymbol: name.replace(/'/g, '').trim().length > 0, siScale: scale };
    }
    if (unit.type === 'IFCDERIVEDUNIT') return resolveDerivedElements(decode, unit, walk).resolved;
    if (unit.type === 'IFCMONETARYUNIT') {
      const raw = readString(unit.slots[0]) ?? readEnum(unit.slots[0]) ?? '';
      const clean = raw.trim().replace(/^'+|'+$/g, '').replace(/^\.+|\.+$/g, '').trim();
      return { hasSymbol: clean.length > 0, siScale: 1.0 };
    }
    return null;
  } finally {
    walk.path.pop();
  }
}

/** Mirror Rust `ProjectUnits::resolve` declaration-table entry check for `LENGTHUNIT`. */
function declaresLengthUnit(decode: RecordDecoder, unitRef: number, unit: StepRecordSlots): boolean {
  if (readEnum(unit.slots[1]) !== 'LENGTHUNIT') return false;
  if (unit.type === 'IFCDERIVEDUNIT') {
    return resolveDerivedElements(decode, unit, { path: [unitRef], decodes: 1 }).declared;
  }
  return unit.type === 'IFCSIUNIT'
    || unit.type === 'IFCCONVERSIONBASEDUNIT'
    || unit.type === 'IFCCONVERSIONBASEDUNITWITHOFFSET'
    || unit.type === 'IFCCONTEXTDEPENDENTUNIT';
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
    if (isLaterProject && !sawDeclaredLengthType && declaresLengthUnit(decode, unitRef, unit)) {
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
