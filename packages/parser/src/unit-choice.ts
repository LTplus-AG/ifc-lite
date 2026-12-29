/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unit a value gets whose edit names one (`mm`, `MILLIMETRE`, `#30`). It is
 * decided here for both sides (#14775): the STEP export writes the answer
 * (#14672), and a reader of the session shows it before anything is saved.
 */

import type { IfcDataStore } from './columnar-parser.js';
import { getReference } from './attribute-helpers.js';
import { propertyRecord } from './current-property-record.js';
import type { MetadataReadView } from './effective-metadata-record.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { getAttributeNamesForSchema, getAttributeTypeForSchema } from './ifc-schema.js';
import { findFileUnit, readFileUnits, standardUnit, type FileUnit, type StandardUnit } from './named-units.js';
import { derivedLengthPowerUnit } from './project-units-symbols.js';
import { extractProjectUnits, measureUnit } from './project-units.js';
import { isLengthUnitNamed, normalizeMapUnitName } from './source-project-length-unit.js';

/** What a value needs its unit to be. */
export interface UnitNeed {
  /** The IFC measure the value is written as (`IFCLENGTHMEASURE`), or another type name when it carries no dimension. */
  measure: string | undefined;
  /** The unit's SI factor, when the name was read from a record that gave one. */
  siScale?: number;
  /** A count has no unit, so none is looked for. */
  countOnly?: boolean;
  /** `Unit` of a quantity is an `IfcNamedUnit`: no derived unit and no currency, which a property can have. */
  namedOnly?: boolean;
}

export type UnitChoice =
  | { kind: 'record'; id: number }
  /** The file has no record of it, so one is added. */
  | { kind: 'standard'; unit: StandardUnit }
  /** `$` loses nothing: no unit is named, or the one the value reads in anyway. */
  | { kind: 'project' }
  /** With `reason`, the name is that of the unit the project had in the file, and `$` would now be read in another one. */
  | { kind: 'unwritable'; reason?: 'former project unit' };

/** The records a value may name, as the caller sees the file. The order of the ids does not matter. */
export interface UnitScope {
  store: IfcDataStore;
  view?: MetadataReadView;
  projectIds(): readonly number[];
  /** Ids of the live records of these classes, in upper case. */
  idsOf(types: readonly string[]): readonly number[];
  isDeleted(id: number): boolean;
  /** Whether a value may name the record. */
  canName(id: number): boolean;
}

export interface UnitChoices {
  choose(name: string, need: UnitNeed): UnitChoice;
  /** The project's own length unit of that name, or null. */
  assignedLength(name: string, need: Pick<UnitNeed, 'measure' | 'siScale'>): number | null;
}

const UNIT_RECORDS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCDERIVEDUNIT', 'IFCMONETARYUNIT'];
const NAMED_UNIT_RECORDS = UNIT_RECORDS.slice(0, 3);
/** The `UnitType` of a unit without a dimension of the schema's own, such as a percentage. */
const NO_DIMENSION = 'USERDEFINED';

/**
 * The `UnitType` a value of `measure` needs: `null` for money, `undefined` when
 * the type says nothing (an `IfcReal`). A ratio, a count or a pH value has no
 * dimension, so a unit that has one is never its unit.
 */
function neededUnitType(measure: string | undefined): string | null | undefined {
  const kind = measure ? measureUnit(measure) : undefined;
  if (!kind) return undefined;
  return kind.kind === 'typed' ? kind.unitType : kind.kind === 'monetary' ? null : NO_DIMENSION;
}

/**
 * What a quantity of `ifcType` (`IFCQUANTITYAREA`) needs. Its measure is the one
 * of `schema`, else of the newest one, as `IfcQuantityNumber` exists in IFC4X3 only.
 */
export function quantityUnitNeed(ifcType: string, schema: string): UnitNeed {
  const need = { countOnly: ifcType === 'IFCQUANTITYCOUNT', namedOnly: true };
  for (const each of [schema, 'IFC4X3']) {
    const attribute = getAttributeNamesForSchema(ifcType, each)[3];
    const measure = attribute && getAttributeTypeForSchema(ifcType, attribute, each);
    if (measure) return { ...need, measure };
  }
  return { ...need, measure: undefined };
}

/** Make one per file and state of the session: what it reads of the file is kept. */
export function unitChoices(scope: UnitScope): UnitChoices {
  const { store, view } = scope;
  let fileUnits: FileUnit[] | undefined;
  let namedUnits: FileUnit[] | undefined;
  let assignment: number[] | undefined;
  let formerUnits: ReturnType<typeof extractProjectUnits> | undefined;

  /** The record as the session has it: a unit can be renamed, resized, deleted or replaced in it. */
  const read = (id: number): ReturnType<typeof propertyRecord> => {
    try {
      return propertyRecord(store, id, view);
    } catch {
      // swallow-ok: a record that cannot be read is no unit, which every reader and writer of the value reports
      return null;
    }
  };

  /** The place of a record in the saved file: those of the file in their order, then the added ones. */
  const place = (id: number): number => {
    const ref = getEntityRefFromStore(store, id);
    return ref ? ref.byteOffset : Infinity;
  };
  const inFileOrder = (ids: readonly number[]): number[] => ids.map(id => ({ id, at: place(id) }))
    .sort((a, b) => (a.at === b.at ? a.id - b.id : a.at < b.at ? -1 : 1)).map(({ id }) => id);
  /**
   * Of several records that fit a name the first one is taken, and callers list
   * retyped and added records in different orders. Sorted here, class by class,
   * the session and the saved file agree on it (#14775).
   */
  const unitIds = (types: readonly string[]): number[] => types.flatMap(type => inFileOrder(scope.idsOf([type])));

  /** The units the project assigns now. A reader of the saved file takes its first project. */
  const assignedUnits = (): number[] => {
    if (assignment) return assignment;
    const [project] = inFileOrder(scope.projectIds());
    const context = project === undefined ? undefined : getReference(read(project)?.attributes[8]);
    const units = context === undefined || scope.isDeleted(context) ? undefined : read(context)?.attributes[0];
    return assignment = (Array.isArray(units) ? units : []).map(getReference).filter(id => id !== undefined).filter(id => !scope.isDeleted(id));
  };

  /** Whether the record is a unit whose stated `UnitType` fits; `null` is money. */
  const fits = (id: number, unitType: string | null | undefined, namedOnly: boolean | undefined): boolean => {
    const record = read(id);
    const type = record?.type.toUpperCase() ?? '';
    if (![...(namedOnly ? NAMED_UNIT_RECORDS : UNIT_RECORDS), 'IFCCONTEXTDEPENDENTUNIT'].includes(type)) return false;
    if (unitType === undefined) return true;
    if (type === 'IFCMONETARYUNIT') return unitType === null;
    const stated = record?.attributes[1];
    return typeof stated === 'string' && stated.replace(/\./g, '').toUpperCase() === unitType;
  };

  /**
   * `normalizeMapUnitName` drops every separator and then a plural S, so
   * `metre/s` would come back as a metre: a name it changed has to be a length
   * unit as it stands (#14672). A project may also call another size by that
   * name, so the size has to be the standard one, or `siScale` when the name was
   * read from a record; a name of the file's own must not stand for two sizes in it.
   */
  const assignedLength: UnitChoices['assignedLength'] = (unitName, { measure, siScale }) => {
    const needed = neededUnitType(measure);
    if (needed !== undefined && needed !== 'LENGTHUNIT') return null;
    const name = normalizeMapUnitName(unitName);
    const standard = standardUnit(unitName, 'LENGTHUNIT');
    if (!standard && name !== unitName.trim().toUpperCase().replace(/\s+/g, ' ')) return null;
    const id = assignedUnits().find(each => {
      const record = read(each);
      return record !== null && isLengthUnitNamed(record, name);
    });
    if (id === undefined) return null;
    const own = readFileUnits(store, [id], view);
    if (standard || siScale !== undefined) return findFileUnit(own, { name: unitName, unitType: 'LENGTHUNIT', siScale }) ? id : null;
    const named = readFileUnits(store, scope.idsOf(UNIT_RECORDS), view)
      .filter(unit => unit.unitType === 'LENGTHUNIT' && normalizeMapUnitName(unit.symbol) === name);
    // A size that cannot be read is compared with none: the name is the assigned unit's, as the file states it.
    return own.every(({ siScale: size }) => named.every(unit => Math.abs(unit.siScale - size) <= 1e-9 * size)) ? id : null;
  };

  const choose: UnitChoices['choose'] = (name, { measure, siScale, countOnly, namedOnly }) => {
    const text = name.trim();
    if (text === '') return { kind: 'project' };
    // Without its project a file has no unit context; the Rust writer leaves the unit out too (#14048).
    if (countOnly || !scope.projectIds().length) return { kind: 'unwritable' };
    const unitType = neededUnitType(measure);
    // The readers show a unit they have no symbol for as its own record. An edit can name any record, so it has to fit the value.
    if (/^#[1-9]\d*$/.test(text)) {
      const id = Number(text.slice(1));
      return scope.canName(id) && fits(id, unitType, namedOnly) ? { kind: 'record', id } : { kind: 'unwritable' };
    }
    const assigned = siScale === undefined ? assignedLength(text, { measure }) : null;
    if (assigned !== null) return { kind: 'record', id: assigned };
    const nameable = (types: readonly string[]) => readFileUnits(store, unitIds(types).filter(id => scope.canName(id)), view);
    const units = namedOnly ? namedUnits ??= nameable(NAMED_UNIT_RECORDS) : fileUnits ??= nameable(UNIT_RECORDS);
    const found = findFileUnit(units, { name: text, unitType, siScale });
    if (found === 'ambiguous') return { kind: 'unwritable' };
    if (found) return { kind: 'record', id: found.id };
    const standard = unitType === null ? null : standardUnit(text, unitType);
    if (standard && (siScale === undefined || Math.abs(standard.siScale - siScale) <= 1e-9 * siScale)) return { kind: 'standard', unit: standard };
    // `$` reads as the project's unit, so a name that is that unit loses nothing.
    const states = (unit: Pick<FileUnit, 'symbol' | 'siScale'> | null | undefined) => unit?.symbol === text && (siScale === undefined || unit.siScale === siScale);
    const kind = measure ? measureUnit(measure) : undefined;
    if (!kind || kind.kind === 'dimensionless') return { kind: 'unwritable' };
    const id = assignedUnits().find(each => fits(each, unitType, false));
    let projectUnit: Pick<FileUnit, 'symbol' | 'siScale'> | null | undefined;
    if (id !== undefined) {
      projectUnit = readFileUnits(store, [id], view)[0];
    } else if (kind.kind === 'typed') {
      const power = kind.unitType === 'AREAUNIT' ? 2 : kind.unitType === 'VOLUMEUNIT' ? 3 : null;
      const lengthId = power ? assignedUnits().find(each => fits(each, 'LENGTHUNIT', false)) : undefined;
      if (power && lengthId !== undefined) {
        const length = readFileUnits(store, [lengthId], view)[0];
        projectUnit = length ? derivedLengthPowerUnit(length, power, kind.defaultSymbol) : null;
      } else {
        projectUnit = { symbol: kind.defaultSymbol, siScale: 1 };
      }
    } else {
      projectUnit = null;
    }
    if (states(projectUnit)) return { kind: 'project' };
    formerUnits ??= extractProjectUnits(store.source, store.entityIndex);
    return { kind: 'unwritable', ...(states(formerUnits.unitForMeasure(measure!)) ? { reason: 'former project unit' } : {}) };
  };
  return { choose, assignedLength };
}

/**
 * What an edit does to the unit a type's quantity has in the file. The unit is
 * `kept` as it stands while the quantity keeps its kind, also one that cannot be
 * read, and an edit that repeats its `symbol` means that unit. It is `dropped`
 * when the quantity becomes another kind and the edit names no unit.
 */
export function editedQuantityUnit(
  edit: { unit?: string; unitRemoved?: boolean } | undefined, sameKind: boolean, symbol: string | undefined,
): 'kept' | 'removed' | 'dropped' | { named: string } {
  if (edit?.unitRemoved) return 'removed';
  if (edit?.unit !== undefined && !(sameKind && edit.unit === symbol)) return { named: edit.unit };
  return sameKind ? 'kept' : 'dropped';
}
