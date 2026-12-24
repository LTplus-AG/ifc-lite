/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Display units mirror rust/core/src/project_units/. Both use unit_symbol_vectors.json.
import type { EntityRef } from './types.js';
import { EntityExtractor } from './entity-extractor.js';
import { getReference } from './attribute-helpers.js';
import type { IfcSourceBytes } from './source-bytes.js';
import {
  conversionUnitSymbol,
  currencySymbol,
  measureUnit,
  siUnitSymbolAndScale,
  type MeasureUnit,
} from './project-units-symbols.js';
import { CONVERSION_BASED_UNIT_FACTORS } from './unit-extractor.js';
import { chargeRead, composeWithinLimit, enterDerived, enterUnit, leaveDerived, newUnitWalk, once, type UnitPlace, type UnitWalk } from './project-unit-walk.js';

export type { MeasureUnit };
export { measureUnit };

/** A resolved display unit: the symbol to render plus the factor that converts a
 *  value in this unit to its canonical SI base (`mm` → `1e-3`, `m³/h` → `1/3600`,
 *  `°` → `0.01745…`). `1.0` for SI-base and monetary units. */
export interface ResolvedUnit {
  symbol: string;
  siScale: number;
  /** Additive SI offset, present only for an `IfcConversionBasedUnitWithOffset`
   *  (°F over kelvin): `si = value * siScale + siOffset`. */
  siOffset?: number;
}

/** Native current point provider; omitted readers retain parsed-source semantics. */
export type UnitEntityReader = (expressId: number) => { type: string; attributes: readonly unknown[] } | null;

/** Expected refusal of a current native context; source-only defaults stay unchanged. */
export class ProjectUnitReadError extends Error {}

interface EntityByIdIndexLike {
  byId: { get(expressId: number): EntityRef | undefined };
}

interface EntityIndexLike extends EntityByIdIndexLike {
  byType: Map<string, number[]>;
}

// ============================================================================
// Unit-assignment resolution (mirror project_units/mod.rs)
// ============================================================================

/** The file's declared units, keyed by unit-type token. */
export class ProjectUnits {
  /** `null` for a declared unit whose scale could not be resolved (#4690): it
   *  shows no unit rather than the SI default, which would mislabel it. */
  private readonly byType: Map<string, ResolvedUnit | null>;
  private readonly monetaryUnit: ResolvedUnit | null;

  constructor(byType: Map<string, ResolvedUnit | null>, monetary: ResolvedUnit | null) {
    this.byType = byType;
    this.monetaryUnit = monetary;
  }

  static empty(): ProjectUnits {
    return new ProjectUnits(new Map(), null);
  }

  /** The display unit for a property/quantity with IFC measure type
   *  `measureType`. Prefers the file's declared unit and falls back to the
   *  IFC-canonical SI default. `null` for dimensionless / non-measure types. */
  unitForMeasure(measureType: string): ResolvedUnit | null {
    const m = measureUnit(measureType);
    if (!m) return null;
    if (m.kind === 'dimensionless') return null;
    if (m.kind === 'monetary') return this.monetaryUnit;
    const declared = this.byType.get(m.unitType);
    return declared !== undefined ? declared : { symbol: m.defaultSymbol, siScale: 1.0 };
  }

  /** A declared unit whose scale could not be resolved is `undefined` here too. */
  resolvedForUnitType(unitType: string): ResolvedUnit | undefined {
    return this.byType.get(unitType) ?? undefined;
  }

  monetary(): ResolvedUnit | null {
    return this.monetaryUnit;
  }

  get declaredCount(): number {
    return this.byType.size;
  }
}

interface UnitEntry {
  unitType: string | null;
  resolved: ResolvedUnit;
  monetary: boolean;
}

/** A {@link UnitEntry} whose type is readable but whose scale is not (#4690). */
interface DeclaredUnit extends Omit<UnitEntry, 'resolved'> {
  resolved: ResolvedUnit | null;
}

/** Resolve a single unit entity by expressId (used for the assignment loop and
 *  for per-property / per-quantity `Unit` overrides). One bounded walk per
 *  call: a cycle is unresolved, never a throw. On the parsed-source path so is
 *  a chain past the depth cap or a unit whose charged reads run past the budget,
 *  while native callers keep their own read limit (#7547). A flat derived unit,
 *  as the schema types it, is never charged. */
export function resolveUnitByRef(
  extractor: EntityExtractor,
  entityIndex: EntityByIdIndexLike,
  ref: number,
  readEntity?: UnitEntityReader,
): UnitEntry | null {
  const walk = newUnitWalk(!readEntity);
  const entry = resolveUnit(extractor, entityIndex, ref, readEntity, walk);
  return walk.refused ? null : entry;
}

function resolveUnit(extractor: EntityExtractor, entityIndex: EntityByIdIndexLike,
  ref: number, readEntity: UnitEntityReader | undefined, walk: UnitWalk, place: UnitPlace = 'unit'): UnitEntry | null {
  const entry = walkDeclaredUnit(extractor, entityIndex, ref, readEntity, walk, place);
  return entry?.resolved ? { ...entry, resolved: entry.resolved } : null;
}

/** The only way into {@link resolveDeclaredUnit}: a cycle, or on the parsed-source
 *  path a chain past the depth cap, is refused before anything is read (#7547). */
function walkDeclaredUnit(extractor: EntityExtractor, entityIndex: EntityByIdIndexLike,
  ref: number, readEntity: UnitEntityReader | undefined, walk: UnitWalk, place: UnitPlace = 'unit'): DeclaredUnit | null {
  if (!enterUnit(walk, ref)) return null;
  try {
    return resolveDeclaredUnit(extractor, entityIndex, ref, readEntity, walk, place);
  } finally {
    walk.path.delete(ref);
  }
}

// Unit records whose UnitType is attribute 1. Anything else falls through to the strict walk.
const TYPED_UNITS = new Set(['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCCONTEXTDEPENDENTUNIT', 'IFCDERIVEDUNIT']);

const cleanEnum = (v: unknown): string | null =>
  typeof v === 'string' ? v.replace(/\./g, '').trim().toUpperCase() : null;

function resolveDeclaredUnit(
  extractor: EntityExtractor,
  entityIndex: EntityByIdIndexLike,
  ref: number,
  readEntity: UnitEntityReader | undefined,
  walk: UnitWalk,
  place: UnitPlace,
): DeclaredUnit | null {
  // @raw-entity-enumeration-ok resolve a declared unit from the parsed source index
  const entRef = entityIndex.byId.get(ref);
  // Free at the top level and for a named unit in the top-level unit; else charged before the read (#7547).
  if (!chargeRead(walk, entRef, place)) return null;
  const entity = readEntity ? readEntity(ref) : entRef ? extractor.extractEntity(entRef) : null;
  if (!entity) return null;
  const attrs = entity.attributes ?? [];
  switch (entity.type.toUpperCase()) {
    case 'IFCCONTEXTDEPENDENTUNIT':
      // Declared without an SI conversion. An omitted unit alone can inherit the default.
      return { unitType: cleanEnum(attrs[1]), resolved: null, monetary: false };
    case 'IFCSIUNIT': {
      // [1]=UnitType, [2]=Prefix, [3]=Name
      const unitType = cleanEnum(attrs[1]);
      const name = typeof attrs[3] === 'string' ? attrs[3] : null;
      const prefixAttr = attrs[2];
      const prefix = prefixAttr === null || prefixAttr === undefined || prefixAttr === '$' ? null
        : typeof prefixAttr === 'string' ? prefixAttr : '';
      const res = name ? siUnitSymbolAndScale(name, prefix) : undefined;
      return { unitType, resolved: res ? { symbol: res.symbol, siScale: res.scale } : null, monetary: false };
    }
    case 'IFCCONVERSIONBASEDUNIT':
    case 'IFCCONVERSIONBASEDUNITWITHOFFSET': {
      // [1]=UnitType, [2]=Name, [3]=ConversionFactor, [4]=ConversionOffset
      const withOffset = entity.type.toUpperCase() === 'IFCCONVERSIONBASEDUNITWITHOFFSET';
      const unitType = cleanEnum(attrs[1]);
      const name = typeof attrs[2] === 'string' ? attrs[2] : '';
      // A factor the file does not resolve falls back to the name's known
      // factor, from the linear table the geometry length scale reads, so only
      // for a LENGTHUNIT; anything else is left unresolved rather than guessed
      // at 1.0 (#4690).
      const namedFactor = unitType === 'LENGTHUNIT' ? CONVERSION_BASED_UNIT_FACTORS[name.toUpperCase()] : undefined;
      const scale = (typeof attrs[3] === 'number'
        ? conversionFactorScale(extractor, entityIndex, attrs[3], readEntity, withOffset, walk)
        : null) ?? (readEntity ? undefined : namedFactor);
      const symbol = conversionUnitSymbol(name);
      if (!withOffset) return { unitType, resolved: scale === undefined ? null : { symbol, siScale: scale }, monetary: false };
      // The offset is the value of this unit at the SI zero (°F over kelvin:
      // -459.67), so `si = (value - offset) * factor`; an unreadable one
      // leaves the unit unresolved rather than converted without it.
      const offset = attrs[4];
      const resolved = scale === undefined || typeof offset !== 'number' || !Number.isFinite(offset)
        ? null
        : { symbol, siScale: scale, siOffset: offset === 0 ? 0 : -offset * scale };
      return { unitType, resolved, monetary: false };
    }
    case 'IFCDERIVEDUNIT': {
      // [0]=Elements (list of refs), [1]=UnitType
      enterDerived(walk);
      const unitType = cleanEnum(attrs[1]);
      const elemRefs = Array.isArray(attrs[0]) ? attrs[0] : [];
      const parts: Array<[string, number]> = [];
      let scale = 1.0;
      let incomplete = false;
      for (const er of elemRefs) {
        const elementRef = readEntity ? getReference(er) : typeof er === 'number' ? er : undefined;
        if (elementRef === undefined) { incomplete = true; continue; }
        const el = resolveDerivedElement(extractor, entityIndex, elementRef, readEntity, walk);
        if (el) {
          scale *= Math.pow(el.unitScale, el.exponent);
          parts.push([el.symbol, el.exponent]);
        } else {
          incomplete = true; // a factor we cannot read: the product is not this unit's scale (#4833)
        }
      }
      leaveDerived(walk);
      // Unresolved when incomplete, also with no readable element at all, or past the engine's string limit (#7547).
      const symbol = incomplete ? undefined : composeWithinLimit(parts);
      if (symbol === undefined) return { unitType, resolved: null, monetary: false };
      if (symbol.length === 0) return null;
      return { unitType, resolved: { symbol, siScale: scale }, monetary: false };
    }
    case 'IFCMONETARYUNIT': {
      // [0]=Currency (IfcLabel string in IFC4+, IfcCurrencyEnum in IFC2x3)
      const currency = typeof attrs[0] === 'string' ? attrs[0] : '';
      return { unitType: null, resolved: { symbol: currencySymbol(currency), siScale: 1.0 }, monetary: true };
    }
    default:
      return null;
  }
}

function resolveDerivedElement(
  extractor: EntityExtractor,
  entityIndex: EntityByIdIndexLike,
  elemRef: number,
  readEntity: UnitEntityReader | undefined,
  walk: UnitWalk,
): { symbol: string; unitScale: number; exponent: number } | null {
  // @raw-entity-enumeration-ok resolve an element of a parsed derived unit
  const ref = entityIndex.byId.get(elemRef);
  if (!chargeRead(walk, ref, 'element')) return null;
  const elem = readEntity ? readEntity(elemRef) : ref ? extractor.extractEntity(ref) : null;
  if (!elem || elem.type.toUpperCase() !== 'IFCDERIVEDUNITELEMENT') return null;
  const attrs = elem.attributes ?? [];
  const unitRef = attrs[0];
  if (typeof unitRef !== 'number') return null;
  const exponent = typeof attrs[1] === 'number' ? Math.trunc(attrs[1]) : 1;
  // @raw-entity-enumeration-ok a named unit in the top-level unit is resolved once per walk (#7547)
  const entry = once(walk, entityIndex.byId.get(unitRef), 'unit', () => resolveUnit(extractor, entityIndex, unitRef, readEntity, walk));
  if (!entry) return null;
  return { symbol: entry.resolved.symbol, unitScale: entry.resolved.siScale, exponent };
}

/** A product of two sound factors can still overflow or round to zero (#14048). */
const usableScale = (scale: number): number | null => Number.isFinite(scale) && scale > 0 ? scale : null;

function conversionFactorScale(extractor: EntityExtractor, entityIndex: EntityByIdIndexLike, measureRef: number,
  readEntity: UnitEntityReader | undefined, withOffset: boolean, walk: UnitWalk): number | null {
  // @raw-entity-enumeration-ok read the source measure in a conversion-based unit
  const ref = entityIndex.byId.get(measureRef);
  if (!chargeRead(walk, ref, 'factor')) return null;
  const measure = readEntity ? readEntity(measureRef) : ref ? once(walk, ref, 'factor', () => extractor.extractEntity(ref)) : null;
  if (!measure || measure.type.toUpperCase() !== 'IFCMEASUREWITHUNIT') return null;
  // [0]=ValueComponent (number or [type, number]), [1]=UnitComponent
  const [valueAttr, compRef] = measure.attributes ?? [];
  const value = Array.isArray(valueAttr) && valueAttr.length === 2 ? valueAttr[1] : valueAttr;
  if (typeof value !== 'number' || usableScale(value) === null) return null;

  // A dangling or unreadable UnitComponent leaves the factor unknown, not SI
  // (#4690). A component that is not an IfcSIUnit is resolved as a unit of its
  // own, as in Rust; one with an offset, or under one, leaves it unknown too.
  // @raw-entity-enumeration-ok follow the source unit component reference
  const cRef = typeof compRef === 'number' ? entityIndex.byId.get(compRef) : undefined;
  // A native reader's record decides its type: an edit may have retyped or added it.
  const current = readEntity && typeof compRef === 'number' ? readEntity(compRef) : null;
  const compType = (readEntity ? current : cRef)?.type.toUpperCase();
  if (typeof compRef === 'number' && compType && compType !== 'IFCSIUNIT') {
    const unit = withOffset ? null : once(walk, cRef, 'factorUnit', () => resolveUnit(extractor, entityIndex, compRef, readEntity, walk, 'factorUnit'));
    return !unit || unit.resolved.siOffset ? null : usableScale(value * unit.resolved.siScale);
  }
  if (!chargeRead(walk, cRef, 'factorUnit')) return null;
  const comp = readEntity ? current : cRef ? once(walk, cRef, 'factorUnit', () => extractor.extractEntity(cRef)) : null;
  if (comp?.type.toUpperCase() !== 'IFCSIUNIT') return null;
  const cAttrs = comp.attributes ?? [];
  const name = typeof cAttrs[3] === 'string' ? cAttrs[3] : null;
  // An offset over a unit that has its own offset (°C) would need both.
  if (withOffset && name?.replace(/\./g, '').toUpperCase() === 'DEGREE_CELSIUS') return null;
  const prefixAttr = cAttrs[2];
  const prefix = prefixAttr === null || prefixAttr === undefined || prefixAttr === '$' ? null
    : typeof prefixAttr === 'string' ? prefixAttr : '';
  const res = name ? siUnitSymbolAndScale(name, prefix) : null;
  return res ? usableScale(value * res.scale) : null;
}

/**
 * Resolve the file's declared units from `IFCPROJECT → IFCUNITASSIGNMENT`.
 * `projectId` defaults to the file's first IFCPROJECT (pass explicitly,
 * from `resolveOwningIfcProjectId`, for an entity owning a later one).
 * Source-only reads never throw: an absent/malformed assignment yields an
 * empty resolver. An optional current provider refuses unreadable native
 * contexts with ProjectUnitReadError instead of guessing their units.
 */
export function extractProjectUnits(
  source: Uint8Array | IfcSourceBytes,
  entityIndex: EntityIndexLike,
  projectId?: number,
  readEntity?: UnitEntityReader,
  /** Native reads only: skip declared units outside these unit types. */
  types?: ReadonlySet<string>,
): ProjectUnits {
  if (readEntity) {
    const point = readEntity;
    let reads = 0;
    readEntity = id => {
      if (++reads > 512) throw new ProjectUnitReadError('Native project unit dependencies exceed the read limit');
      return point(id);
    };
  }
  const byType = new Map<string, ResolvedUnit | null>();
  let monetary: ResolvedUnit | null = null;

  // @raw-entity-enumeration-ok project units come from the parsed IfcProject, not a live session overlay
  const resolvedId = projectId ?? entityIndex.byType.get('IFCPROJECT')?.[0];
  if (resolvedId === undefined) return new ProjectUnits(byType, monetary);
  // @raw-entity-enumeration-ok dereference the parsed project whose unit assignment is being read
  const projectRef = entityIndex.byId.get(resolvedId);
  if (!projectRef && !readEntity) return new ProjectUnits(byType, monetary);

  const extractor = new EntityExtractor(source);
  const project = readEntity ? readEntity(resolvedId) : extractor.extractEntity(projectRef!);
  if (!project || project.type.toUpperCase() !== 'IFCPROJECT') {
    if (readEntity) throw new ProjectUnitReadError('Native project unit context is unreadable');
    return new ProjectUnits(byType, monetary);
  }

  // IFCPROJECT[8] = UnitsInContext (IFCUNITASSIGNMENT)
  const unitsRef = (project.attributes ?? [])[8];
  // A saved $ declares no project units. Both load paths use SI defaults (#11591).
  if (unitsRef === null) return new ProjectUnits(byType, monetary);
  if (typeof unitsRef !== 'number') {
    if (readEntity) throw new ProjectUnitReadError('Native project unit assignment reference is unreadable');
    return new ProjectUnits(byType, monetary);
  }
  // @raw-entity-enumeration-ok dereference the parsed IfcUnitAssignment from IfcProject
  const assignmentRef = entityIndex.byId.get(unitsRef);
  if (!assignmentRef && !readEntity) return new ProjectUnits(byType, monetary);
  const assignment = readEntity ? readEntity(unitsRef) : extractor.extractEntity(assignmentRef!);
  if (!assignment || assignment.type.toUpperCase() !== 'IFCUNITASSIGNMENT') {
    if (readEntity) throw new ProjectUnitReadError('Native project unit assignment is unreadable');
    return new ProjectUnits(byType, monetary);
  }
  const unitList = (assignment.attributes ?? [])[0];
  if (!Array.isArray(unitList)) {
    if (readEntity) throw new ProjectUnitReadError('Native project unit assignment members are unreadable');
    return new ProjectUnits(byType, monetary);
  }
  if (readEntity && (unitList.length === 0 || unitList.length > 512)) {
    throw new ProjectUnitReadError(unitList.length === 0
      ? 'Native project unit assignment is empty' : 'Native project unit assignment exceeds the read limit');
  }

  for (const ref of unitList) {
    const unitRef = readEntity ? getReference(ref) : typeof ref === 'number' ? ref : undefined;
    if (unitRef === undefined) {
      if (readEntity) throw new ProjectUnitReadError('Native project unit assignment member is unreadable');
      continue;
    }
    let reader = readEntity;
    if (readEntity && types) {
      const point = readEntity;
      const unit = point(unitRef);
      const type = unit?.type.toUpperCase();
      const kind = type && TYPED_UNITS.has(type) ? cleanEnum(unit?.attributes[1]) : null;
      if (type === 'IFCMONETARYUNIT' || (kind && !types.has(kind))) continue;
      reader = id => id === unitRef ? unit : point(id);
    }
    const walk = newUnitWalk(!reader);
    const walked = walkDeclaredUnit(extractor, entityIndex, unitRef, reader, walk);
    // A refused walk keeps the unit declared, unresolved, never a partial scale (#7547).
    const entry = walked && walk.refused ? { ...walked, resolved: null } : walked;
    if (readEntity && (!entry?.resolved || !Number.isFinite(entry.resolved.siScale) || entry.resolved.siScale <= 0)) {
      throw new ProjectUnitReadError('Native project unit is unresolved or unsupported');
    }
    if (!entry) continue;
    if (entry.monetary) {
      monetary ??= entry.resolved;
    } else if (entry.unitType && !byType.has(entry.unitType)) {
      byType.set(entry.unitType, entry.resolved);
    } else if (readEntity && entry.unitType) {
      throw new ProjectUnitReadError('Native project unit assignment repeats a unit type');
    }
  }

  return new ProjectUnits(byType, monetary);
}
