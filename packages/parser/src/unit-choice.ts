/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unit a value gets whose edit names one (`mm`, `MILLIMETRE`, `#30`). It is
 * decided here for both sides (#14775): the STEP export writes the answer
 * (#14672), and a reader of the session shows it before anything is saved.
 */

import type { IfcDataStore } from './columnar-parser.js';
import { readCurrentProjectUnits } from './current-project-units.js';
import { propertyRecord } from './current-property-record.js';
import type { MetadataReadView } from './effective-metadata-record.js';
import { getAttributeNamesForSchema, getAttributeTypeForSchema } from './ifc-schema.js';
import { findFileUnit, readFileUnits, standardUnit, type FileUnit, type StandardUnit } from './named-units.js';
import { extractProjectUnits, measureUnit, type ProjectUnits } from './project-units.js';
import { findSourceProjectLengthUnit, normalizeMapUnitName } from './source-project-length-unit.js';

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

/** The records a value may name, as the caller sees the file. */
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
  let projectUnits: ProjectUnits | undefined;

  /** Whether the record is a unit whose stated `UnitType` fits; `null` is money. */
  const fits = (id: number, unitType: string | null | undefined, namedOnly: boolean | undefined): boolean => {
    let record: ReturnType<typeof propertyRecord>;
    try {
      record = propertyRecord(store, id, view);
    } catch {
      // swallow-ok: a record that cannot be read is no unit, which every reader and writer of the value reports
      return false;
    }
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
    const id = store.source ? findSourceProjectLengthUnit(name, store, scope.projectIds(), each => scope.isDeleted(each)) : null;
    if (id === null) return null;
    if (standard || siScale !== undefined) {
      return findFileUnit(readFileUnits(store, [id], view), { name: unitName, unitType: 'LENGTHUNIT', siScale }) ? id : null;
    }
    const named = readFileUnits(store, scope.idsOf(UNIT_RECORDS), view)
      .filter(unit => unit.unitType === 'LENGTHUNIT' && normalizeMapUnitName(unit.symbol) === name);
    return named.every(unit => Math.abs(unit.siScale - named[0].siScale) <= 1e-9 * named[0].siScale) ? id : null;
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
    const read = (types: readonly string[]) => readFileUnits(store, scope.idsOf(types).filter(id => scope.canName(id)), view);
    const units = namedOnly ? namedUnits ??= read(NAMED_UNIT_RECORDS) : fileUnits ??= read(UNIT_RECORDS);
    const found = findFileUnit(units, { name: text, unitType, siScale });
    if (found === 'ambiguous') return { kind: 'unwritable' };
    if (found) return { kind: 'record', id: found.id };
    const standard = unitType === null ? null : standardUnit(text, unitType);
    if (standard && (siScale === undefined || Math.abs(standard.siScale - siScale) <= 1e-9 * siScale)) return { kind: 'standard', unit: standard };
    // `$` reads as the project's unit, so a name that is that unit loses nothing.
    projectUnits ??= extractProjectUnits(store.source, store.entityIndex);
    const states = (units: ProjectUnits | null) => {
      const inherited = measure && measureUnit(measure) ? units?.unitForMeasure(measure) : null;
      return inherited?.symbol === text && (siScale === undefined || inherited.siScale === siScale);
    };
    if (!states(projectUnits)) return { kind: 'unwritable' };
    return states(readCurrentProjectUnits(store, view, undefined, unitType ? new Set([unitType]) : undefined).value)
      ? { kind: 'project' } : { kind: 'unwritable', reason: 'former project unit' };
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
