/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `Unit` reference of a generated property or quantity (#14672). An edit
 * names its unit (`mm`, `MILLIMETRE`), the record needs the express id of an
 * `IfcUnit`: the file's own record of that unit, else one written with the
 * value. A value saved without its unit reads in the project's unit, a silent
 * 1000x for 30 mm in a metre file, so a unit that can be neither found nor
 * written is reported in the export's warnings.
 */

import {
  extractProjectUnits, findFileUnit, getAttributeNamesForSchema, getAttributeTypeForSchema, getInheritanceChainAcrossSchemas, measureUnit, normalizeIfcTypeName, normalizeMapUnitName,
  readCurrentProjectUnits, readFileUnits, standardUnit, type FileUnit, type IfcEntity, type ProjectUnits, type StandardUnit,
} from '@ifc-lite/parser';
import type { Quantity, QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { ExportPass } from './step-export-types.js';
import { decodeNativeSetLine, currentSetLine } from './step-native-set-record.js';
import { asMetadataReadView } from './step-overlay-property-base.js';
import type { EffectiveEntityIndex } from './effective-index.js';
import { findLengthUnitReference } from './step-map-unit.js';
import { omitsQuantityNumber } from './quantity-number-omission.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { escapeStepString, toStepReal } from './step-serialization.js';

/** Where a unit is needed. */
export interface UnitUse {
  /** The IFC measure the value is written as (`IFCLENGTHMEASURE`), or another type name when it carries no dimension. */
  measure: string | undefined;
  /** The set and member, for the warning. */
  subject: string;
  entityId: number;
  /** The class of a quantity. One the finished file leaves out loses no unit; a warning of its own names it (#14882). */
  quantityType?: string;
  /** The unit's SI factor, when the name was read from a record that gave one. */
  siScale?: number;
  /** A count has no unit, so none is looked for. */
  countOnly?: boolean;
  /** `Unit` of a quantity is an `IfcNamedUnit`: no derived unit and no currency, which a property can have. */
  namedOnly?: boolean;
}

type ReportedUse = Pick<UnitUse, 'subject' | 'entityId' | 'quantityType'>;

export interface UnitWriter {
  /** The express id to write as `Unit`, or `null` for `$`. */
  reference(name: string, use: UnitUse): number | null;
  /** The file's own unit of a value that changed its kind and so lost it. `null` is a unit that is no reference, or cannot be told. */
  reportDropped(id: number | null, use: ReportedUse): void;
  /** A unit the source states but nothing can read a name from, so no other record can stand in for it. */
  reportUnreadable(use: ReportedUse): void;
  /** The records of the units written since the last call. */
  takeLines(): string[];
  /** One warning for each unit that was not written, naming the first few values it belongs to, with the ids of all their elements. */
  warnings(): { message: string; recordIds: readonly number[] }[];
}

/** Values a warning names before it only counts the rest. */
const NAMED_VALUES = 3;
/** The unit name a value without a readable one is listed under; no edit can name it, names are trimmed. */
const UNREADABLE = '';

const UNIT_RECORDS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCDERIVEDUNIT', 'IFCMONETARYUNIT'];
const UNIT_REFERENCE_TARGETS = new Set([...UNIT_RECORDS, 'IFCCONTEXTDEPENDENTUNIT']);
const NOT_NAMED_UNITS = new Set(['IFCDERIVEDUNIT', 'IFCMONETARYUNIT']);
/** The `UnitType` of a unit without a dimension of the schema's own, such as a percentage. */
const NO_DIMENSION = 'USERDEFINED';

/** `IfcDimensionalExponents` and measure of each dimension {@link standardUnit} has a conversion in. */
const CONVERSION_DIMENSIONS: Readonly<Record<string, readonly [exponents: string, measure: string]>> = {
  LENGTHUNIT: ['1,0,0,0,0,0,0', 'IFCLENGTHMEASURE'],
  AREAUNIT: ['2,0,0,0,0,0,0', 'IFCAREAMEASURE'],
  VOLUMEUNIT: ['3,0,0,0,0,0,0', 'IFCVOLUMEMEASURE'],
  PLANEANGLEUNIT: ['0,0,0,0,0,0,0', 'IFCPLANEANGLEMEASURE'],
  MASSUNIT: ['0,1,0,0,0,0,0', 'IFCMASSMEASURE'],
  TIMEUNIT: ['0,0,1,0,0,0,0', 'IFCTIMEMEASURE'],
  FORCEUNIT: ['1,1,-2,0,0,0,0', 'IFCFORCEMEASURE'],
  PRESSUREUNIT: ['-1,1,-2,0,0,0,0', 'IFCPRESSUREMEASURE'],
  ENERGYUNIT: ['2,1,-2,0,0,0,0', 'IFCENERGYMEASURE'],
};

function unitLines(unit: StandardUnit, allocate: () => number): { id: number; lines: string[] } {
  const prefix = unit.si.prefix ? `.${unit.si.prefix}.` : '$';
  const siUnit = `IFCSIUNIT(*,.${unit.unitType}.,${prefix},.${unit.si.name}.);`;
  if (!unit.conversion) {
    const id = allocate();
    return { id, lines: [`#${id}=${siUnit}`] };
  }
  const [exponents, measure] = CONVERSION_DIMENSIONS[unit.unitType];
  const [dimensions, si, factor, id] = [allocate(), allocate(), allocate(), allocate()];
  return { id, lines: [
    `#${dimensions}=IFCDIMENSIONALEXPONENTS(${exponents});`,
    `#${si}=${siUnit}`,
    `#${factor}=IFCMEASUREWITHUNIT(${measure}(${toStepReal(unit.conversion.factor)}),#${si});`,
    `#${id}=IFCCONVERSIONBASEDUNIT(#${dimensions},.${unit.unitType}.,'${escapeStepString(unit.conversion.name)}',#${factor});`,
  ] };
}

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

/** Whether a length unit can be the unit of a value of `measure`. */
export function isLengthMeasure(measure: string | undefined): boolean {
  const needed = neededUnitType(measure);
  return needed === undefined || needed === 'LENGTHUNIT';
}

/**
 * The project's length unit of that name, or null. `normalizeMapUnitName` drops
 * every separator and then a plural S, so `metre/s` would come back as a metre:
 * a name it changed has to be a length unit as it stands (#14672). A project
 * may also call another size by that name, so the size has to be the standard
 * one, or `siScale` when the name was read from a record; a name of the file's
 * own must not stand for two sizes in it.
 */
export function findUnitId(ctx: PropertySetContext, unitName: string, effective: EffectiveEntityIndex, siScale?: number): number | null {
  const name = normalizeMapUnitName(unitName);
  const standard = standardUnit(unitName, 'LENGTHUNIT');
  if (!standard && name !== unitName.trim().toUpperCase().replace(/\s+/g, ' ')) return null;
  const id = findLengthUnitReference(name, effective, { dataStore: ctx.dataStore, entityExtractor: ctx.entityExtractor });
  if (id === null) return null;
  const read = (ids: Iterable<number>) => readFileUnits(ctx.dataStore, ids, asMetadataReadView(ctx.mutationView));
  if (standard || siScale !== undefined) return findFileUnit(read([id]), { name: unitName, unitType: 'LENGTHUNIT', siScale }) ? id : null;
  const named = read(UNIT_RECORDS.flatMap(type => effective.byType.get(type) ?? []).filter(unit => !effective.isDeleted(unit)))
    .filter(unit => unit.unitType === 'LENGTHUNIT' && normalizeMapUnitName(unit.symbol) === name);
  return named.every(unit => Math.abs(unit.siScale - named[0].siScale) <= 1e-9 * named[0].siScale) ? id : null;
}

/** A record with the session's edits, or null when it cannot be read: a unit does not stop the writer. */
function readRecord(ctx: PropertySetContext, id: number): IfcEntity | null {
  try {
    const line = currentSetLine(ctx, id);
    return line === null ? null : decodeNativeSetLine(line, id);
  } catch {
    // swallow-ok: the value is then written without the unit, which is reported, or an element is named by its id
    return null;
  }
}

/** An element as a user can find it: `IfcBeam "Beam" (#20)`. */
function describeElement(ctx: PropertySetContext, pass: ExportPass, entityId: number): string {
  const name = readRecord(ctx, entityId)?.attributes[2];
  const type = normalizeIfcTypeName(pass.effective.typeOf(entityId) ?? '');
  return `${type}${typeof name === 'string' && name !== '' ? ` ${JSON.stringify(name)}` : ''} (#${entityId})`.trimStart();
}

/** One per export: the units it adds are shared by every value that names them. */
export function createUnitWriter(ctx: PropertySetContext, pass: ExportPass): UnitWriter {
  const { effective } = pass;
  const written = new Map<string, number>();
  const lost = new Map<string, { count: number; first: { subject: string; entityId: number }[]; elements: Set<number> }>();
  let pending: string[] = [];
  let fileUnits: FileUnit[] | undefined;
  let projectUnits: ProjectUnits | undefined;
  /** The project's units as the session leaves them, by the `UnitType` they were read for; null when they cannot be read. */
  const currentUnits = new Map<string | null | undefined, ProjectUnits | null>();
  const currentProjectUnits = (unitType: string | null | undefined): ProjectUnits | null => {
    let units = currentUnits.get(unitType);
    if (units === undefined) {
      units = readCurrentProjectUnits(ctx.dataStore, asMetadataReadView(ctx.mutationView), undefined, unitType ? new Set([unitType]) : undefined).value;
      currentUnits.set(unitType, units);
    }
    return units;
  };
  const canName = (id: number) => pass.willBeEmitted(id) && !pass.withheldRefIds.has(id);
  const isNamedUnit = (id: number) => !NOT_NAMED_UNITS.has(effective.typeOf(id) ?? '');
  const unitsOfFile = () => fileUnits ??= readFileUnits(ctx.dataStore,
    UNIT_RECORDS.flatMap(type => effective.byType.get(type) ?? []).filter(canName), asMetadataReadView(ctx.mutationView));

  /** The `UnitType` a unit record states, `null` for money; `undefined` when it cannot be read. */
  const statedUnitType = (id: number): string | null | undefined => {
    if (effective.typeOf(id) === 'IFCMONETARYUNIT') return null;
    const stated = readRecord(ctx, id)?.attributes[1];
    return typeof stated === 'string' ? stated.replace(/\./g, '').toUpperCase() : undefined;
  };

  const lose = (name: string, subject: string, entityId: number) => {
    const entry = lost.get(name) ?? { count: 0, first: [], elements: new Set() };
    entry.count++;
    entry.elements.add(entityId);
    if (entry.first.length < NAMED_VALUES) entry.first.push({ subject, entityId });
    lost.set(name, entry);
    return null;
  };

  const leftOut = (quantityType: string | undefined) => quantityType !== undefined && omitsQuantityNumber(quantityType, pass.countSchema);

  return {
    reference(name, { measure, subject, entityId, quantityType, siScale, countOnly, namedOnly }) {
      const text = name.trim();
      if (text === '' || leftOut(quantityType)) return null;
      // Without its project a file has no unit context; the Rust writer leaves the unit out too (#14048).
      if (countOnly || !effective.byType.get('IFCPROJECT')?.length) return lose(text, subject, entityId);
      const unitType = neededUnitType(measure);
      // The readers show a unit they have no symbol for as its own record. An edit can name any record, so it has to fit the value.
      if (/^#[1-9]\d*$/.test(text)) {
        const id = Number(text.slice(1));
        const fits = canName(id) && UNIT_REFERENCE_TARGETS.has(effective.typeOf(id) ?? '') && (!namedOnly || isNamedUnit(id))
          && (unitType === undefined || statedUnitType(id) === unitType);
        return fits ? id : lose(text, subject, entityId);
      }
      if (isLengthMeasure(measure) && siScale === undefined) {
        const assigned = findUnitId(ctx, text, effective);
        if (assigned !== null) return assigned;
      }
      const found = findFileUnit(namedOnly ? unitsOfFile().filter(unit => isNamedUnit(unit.id)) : unitsOfFile(), { name: text, unitType, siScale });
      if (found === 'ambiguous') return lose(text, subject, entityId);
      if (found) return found.id;
      const standard = unitType === null ? null : standardUnit(text, unitType);
      if (standard && (siScale === undefined || Math.abs(standard.siScale - siScale) <= 1e-9 * siScale)) {
        const key = `${standard.unitType}:${standard.symbol}`;
        let id = written.get(key);
        if (id === undefined) {
          const added = unitLines(standard, ctx.allocateExpressId);
          id = added.id;
          written.set(key, id);
          pending.push(...added.lines);
        }
        return id;
      }
      // `$` reads as the project's unit, so a name that is that unit loses nothing.
      projectUnits ??= extractProjectUnits(ctx.dataStore.source, ctx.dataStore.entityIndex);
      const inheritsFrom = (units: ProjectUnits | null) => {
        const inherited = measure && measureUnit(measure) ? units?.unitForMeasure(measure) : null;
        return inherited?.symbol === text && (siScale === undefined || inherited.siScale === siScale);
      };
      if (inheritsFrom(projectUnits)) {
        if (inheritsFrom(currentProjectUnits(unitType))) return null;
        // The session gave the project another unit, in which `$` would now be read.
        if (namedOnly && getInheritanceChainAcrossSchemas(effective.typeOf(entityId) ?? '').includes('IfcTypeObject')) {
          throw new Error(`Type quantity ${subject} of #${entityId} names the unit ${JSON.stringify(text)}, which the project no longer uses and no record it could reference states`);
        }
      }
      return lose(text, subject, entityId);
    },
    reportDropped(id, { subject, entityId, quantityType }) {
      if (leftOut(quantityType)) return;
      const symbol = id === null ? undefined : readFileUnits(ctx.dataStore, [id], asMetadataReadView(ctx.mutationView))[0]?.symbol;
      lose(symbol ?? UNREADABLE, subject, entityId);
    },
    reportUnreadable({ subject, entityId, quantityType }) { if (!leftOut(quantityType)) lose(UNREADABLE, subject, entityId); },
    takeLines() {
      const lines = pending;
      pending = [];
      return lines;
    },
    warnings: () => [...lost].map(([name, { count, first, elements }]) => {
      const named = first.map(({ subject, entityId }) => `${subject} of ${describeElement(ctx, pass, entityId)}`).join(', ');
      const more = count > first.length ? ` and ${count - first.length} more` : '';
      const message = `${name === UNREADABLE ? 'A unit without a readable name' : `The unit ${JSON.stringify(name)}`} could not be written for `
        + `${count === 1 ? named : `${count} values: ${named}${more}`}. `
        + `${count === 1 ? 'The value was' : 'The values were'} saved without a unit and will be read in the project's unit.`;
      return { message, recordIds: [...elements] };
    }),
  };
}

/**
 * The measure `ifcType` states its value in, such as `IfcAreaMeasure` for
 * `IFCQUANTITYAREA`: by the schema that is written, else by the newest one, as
 * `IfcQuantityNumber` exists in IFC4X3 only.
 */
export function quantityMeasure(ifcType: string, schema: string): string | undefined {
  for (const each of [schema, 'IFC4X3']) {
    const attribute = getAttributeNamesForSchema(ifcType, each)[3];
    const measure = attribute && getAttributeTypeForSchema(ifcType, attribute, each);
    if (measure) return measure;
  }
  return undefined;
}

/** The session's edit of a member, if it is one of that set. */
export type EditInSet = (qset: QuantitySet, name: string) => ReturnType<MutablePropertyView['getQuantityMutation']>;

/**
 * Reads the edits of one entity set by set. The view keeps an edit by set and
 * member name, and applies it to the first of several sets of that name that
 * has the member; `qsets` are the entity's sets in that order.
 */
export function editsInSets(view: MutablePropertyView | null, entityId: number, qsets: readonly QuantitySet[]): EditInSet {
  const owners = new Map<string, Map<string, QuantitySet>>();
  for (const qset of qsets) {
    let members = owners.get(qset.name);
    if (!members) owners.set(qset.name, members = new Map());
    for (const { name } of qset.quantities) if (!members.has(name)) members.set(name, qset);
  }
  return (qset, name) => (owners.get(qset.name)?.get(name) ?? qset) === qset ? view?.getQuantityMutation?.(entityId, qset.name, name) : undefined;
}

/**
 * The quantities of the source set, by name: their types, and the `Unit` they
 * state. `null` is one that cannot be told: it is no reference, or the name
 * occurs twice and nothing says which of the two an edited row is.
 */
function sourceQuantityUnits(ctx: PropertySetContext, setId: number): ReadonlyMap<string, { types: Set<string>; unit: number | null | undefined }> {
  const units = new Map<string, { types: Set<string>; unit: number | null | undefined }>();
  const members = readRecord(ctx, setId)?.attributes[5];
  if (!Array.isArray(members)) return units;
  for (const member of members) {
    const entity = typeof member === 'number' ? readRecord(ctx, member) : null;
    const name = entity?.attributes[0];
    if (!entity || typeof name !== 'string') continue;
    const slot = entity.attributes[2] ?? undefined;
    const unit = typeof slot === 'number' || slot === undefined ? slot : null;
    const type = entity.type.toUpperCase();
    const known = units.get(name);
    if (!known) { units.set(name, { types: new Set([type]), unit }); continue; }
    known.types.add(type);
    if (known.unit !== undefined || unit !== undefined) known.unit = null;
  }
  return units;
}

/**
 * The unit a regenerated quantity keeps from its source record: every quantity
 * the session did not give another unit or another kind. An edit that repeats
 * the symbol shown for the file's own unit means that unit, whatever its size. A quantity that
 * changed its kind loses the unit, and that is reported. The counterpart of `editedSourceMemberUnits` for properties (#12545).
 * Call it once per entity: what all of its sets share is read only once.
 */
export function keptQuantityUnits(
  ctx: PropertySetContext, pass: ExportPass, { entityId, qsets, replaces, definitions }: ExportPass['newQuantitySets'][number],
): (qset: QuantitySet) => (quantity: Quantity, ifcType: string) => number | undefined {
  const view = ctx.mutationView;
  if (typeof view?.getQuantityMutation !== 'function') return () => () => undefined;
  const editOf = editsInSets(view, entityId, qsets);
  // Of several source sets of one name, the one that was read into a `qset` has its GlobalId; null is one that two sets have.
  let byGlobalId: Map<unknown, number | null> | undefined;
  const sameNamedSource = (globalId: string) => {
    if (!byGlobalId) {
      byGlobalId = new Map();
      for (const id of new Set(definitions?.map(({ psetId }) => psetId))) {
        if (pass.effective.typeOf(id) !== 'IFCELEMENTQUANTITY') continue;
        const stated = readRecord(ctx, id)?.attributes[0];
        byGlobalId.set(stated, byGlobalId.has(stated) ? null : id);
      }
    }
    return byGlobalId.get(globalId) ?? undefined;
  };
  return qset => {
    const setName = qset.name, replaced = replaces.get(setName);
    const setId = replaced === null && qset.globalId ? sameNamedSource(qset.globalId) : replaced?.setId;
    // A set created anew under the name of a deleted one owes the old one nothing.
    if (setId === undefined || view.isQuantitySetDeleted?.(entityId, setName)) return () => undefined;
    let units: ReturnType<typeof sourceQuantityUnits> | undefined;
    return (quantity, ifcType) => {
      const edit = editOf(qset, quantity.name);
      if (edit?.unitRemoved || (edit?.unit !== undefined && edit.unit !== quantity.explicitUnit)) return undefined;
      units ??= sourceQuantityUnits(ctx, setId);
      const source = units.get(quantity.name);
      if (!source || source.unit === undefined) return undefined;
      if (source.types.has(ifcType)) {
        return source.unit !== null && pass.willBeEmitted(source.unit) && !pass.withheldRefIds.has(source.unit) ? source.unit : undefined;
      }
      if (!edit) return undefined;
      ctx.units?.reportDropped(source.unit, { subject: `${setName}.${quantity.name}`, entityId, quantityType: ifcType });
      return undefined;
    };
  };
}
