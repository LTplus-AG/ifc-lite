/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  CONVERSION_BASED_UNIT_FACTORS,
  IfcParser,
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

interface ProjectLengthUnit {
  scale: number;
  refused: boolean;
}

function activeProjectIdsFromIndex(
  index: { byId: Map<number, EntityRef>; byType: Map<string, number[]> },
): number[] {
  const seen = new Set<number>();
  const active: number[] = [];
  for (const id of index.byType.get('IFCPROJECT') ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (String(index.byId.get(id)?.type || '').toUpperCase() === 'IFCPROJECT') {
      active.push(id);
    }
  }
  return active;
}

/**
 * Metres per length unit of each element: the scale of the project it belongs to (#14634). A file with one project has
 * one answer and is not parsed for relationships.
 */
export async function elementLengthScales(
  source: Uint8Array,
  index: { byId: Map<number, EntityRef>; byType: Map<string, number[]> },
): Promise<(expressId: number) => number> {
  const activeProjectIds = activeProjectIdsFromIndex(index);
  const { firstScale, byProjectId } = resolveProjectLengthUnits(source, index.byId, activeProjectIds);
  if (activeProjectIds.length <= 1) return () => firstScale;
  const { relationships } = await new IfcParser().parseColumnar(toIfcArrayBuffer(source), { disableWorkerScan: true });
  const projectIndex = {
    byId: index.byId,
    byType: new Map<string, number[]>([['IFCPROJECT', activeProjectIds]]),
  };
  return (expressId) => {
    const project = resolveOwningIfcProjectId(projectIndex, relationships, expressId);
    return project === undefined ? firstScale : (byProjectId.get(project)?.scale ?? firstScale);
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
 * Mirror Rust geometry length-unit resolution and refusal for one `IFCPROJECT`
 * (`rust/core/src/units.rs`, `rust/core/src/units_length.rs`, and
 * `rust/core/src/project_units/scales.rs`).
 */
function resolveProjectLengthUnit(
  decode: RecordDecoder,
  projectId: number,
  firstProject: ProjectLengthUnit | undefined,
): ProjectLengthUnit {
  const inherited = firstProject ?? { scale: 1.0, refused: false };
  const project = decode(projectId);
  if (!project) return { scale: 1.0, refused: true };
  if (project.type !== 'IFCPROJECT') return inherited;

  const unitsSlot = project.slots[8];
  const unitsRef = readEntityRef(unitsSlot);
  if (unitsRef === undefined) {
    return isDerivedSlot(unitsSlot) ? { scale: 1.0, refused: true } : inherited;
  }

  const assignment = decode(unitsRef);
  if (!assignment || assignment.type !== 'IFCUNITASSIGNMENT') return { scale: 1.0, refused: true };
  const unitRefs = readEntityRefList(assignment.slots[0]);
  if (unitRefs === null) return { scale: 1.0, refused: true };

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
      return { scale: siPrefixMultiplier(unit), refused: false };
    }
    const conv = classifyLengthConversion(unit);
    if (conv === 'refused') return { scale: 1.0, refused: true };
    if (conv === 'ratio') {
      const named = namedLengthFactor(unit);
      if (named !== undefined) return { scale: named, refused: false };
      const factorRef = readEntityRef(unit.slots[3]);
      if (factorRef === undefined) {
        sawDeclaredLengthType = true;
        continue;
      }
      const scale = resolveConversionFactorScale(decode, factorRef);
      return scale === null ? { scale: 1.0, refused: true } : { scale, refused: false };
    }
    if (firstProject !== undefined && !sawDeclaredLengthType && declaresLengthUnit(decode, unitRef, unit)) {
      sawDeclaredLengthType = true;
    }
  }
  if (sawUnreadable || (firstProject !== undefined && sawDeclaredLengthType)) {
    return { scale: 1.0, refused: true };
  }
  return inherited;
}

function resolveProjectLengthUnits(
  source: Uint8Array,
  byId: Map<number, EntityRef>,
  activeProjectIds: readonly number[],
): { firstScale: number; byProjectId: Map<number, ProjectLengthUnit>; hasRefused: boolean } {
  const byProjectId = new Map<number, ProjectLengthUnit>();
  if (activeProjectIds.length === 0) {
    return { firstScale: 1.0, byProjectId, hasRefused: false };
  }
  const decode = createRecordDecoder(source, byId);
  const first = resolveProjectLengthUnit(decode, activeProjectIds[0], undefined);
  byProjectId.set(activeProjectIds[0], first);
  let hasRefused = first.refused;
  for (let i = 1; i < activeProjectIds.length; i++) {
    const resolved = resolveProjectLengthUnit(decode, activeProjectIds[i], first);
    byProjectId.set(activeProjectIds[i], resolved);
    if (resolved.refused) hasRefused = true;
  }
  return { firstScale: first.scale, byProjectId, hasRefused };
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
    if (type === 'IFCPROJECT') projectIds.push(entry.expressId);
  }
  const activeProjectIds = activeProjectIdsFromIndex({ byId, byType: new Map([['IFCPROJECT', projectIds]]) });
  return resolveProjectLengthUnits(source, byId, activeProjectIds).hasRefused;
}
