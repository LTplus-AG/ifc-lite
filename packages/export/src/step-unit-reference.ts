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
  editsInSets, getInheritanceChainAcrossSchemas, normalizeIfcTypeName, readFileUnits, unitChoices,
  type IfcEntity, type StandardUnit, type UnitChoices, type UnitNeed,
} from '@ifc-lite/parser';
import type { Quantity, QuantitySet } from '@ifc-lite/data';
import type { ExportPass } from './step-export-types.js';
import { decodeNativeSetLine, currentSetLine } from './step-native-set-record.js';
import { asMetadataReadView } from './step-overlay-property-base.js';
import type { EffectiveEntityIndex } from './effective-index.js';
import { omitsQuantityNumber } from './quantity-number-omission.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { escapeStepString, toStepReal } from './step-serialization.js';

export { editsInSets };

/** Where a unit is needed. */
export interface UnitUse extends UnitNeed {
  /** The set and member, for the warning. */
  subject: string;
  entityId: number;
  /** The class of a quantity. One the finished file leaves out loses no unit; a warning of its own names it (#14882). */
  quantityType?: string;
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

/** The units of the exported file. Which of them a name stands for is the parser's rule, as the properties card shows it too (#14775). */
export function unitsInFile(ctx: PropertySetContext, effective: EffectiveEntityIndex, canName = (id: number) => !effective.isDeleted(id)): UnitChoices {
  return unitChoices({
    store: ctx.dataStore,
    view: asMetadataReadView(ctx.mutationView),
    projectIds: () => effective.byType.get('IFCPROJECT') ?? [],
    idsOf: types => types.flatMap(type => effective.byType.get(type) ?? []).filter(id => !effective.isDeleted(id)),
    isDeleted: id => effective.isDeleted(id),
    canName,
  });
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
  const choices = unitsInFile(ctx, effective, id => pass.willBeEmitted(id) && !pass.withheldRefIds.has(id));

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
    reference(name, use) {
      if (leftOut(use.quantityType)) return null;
      const choice = choices.choose(name, use);
      if (choice.kind === 'record') return choice.id;
      if (choice.kind === 'project') return null;
      if (choice.kind === 'unwritable' && choice.reason === 'former project unit' && use.namedOnly
        && getInheritanceChainAcrossSchemas(effective.typeOf(use.entityId) ?? '').includes('IfcTypeObject')) {
        // The session gave the project another unit, in which `$` would now be read.
        throw new Error(`Type quantity ${use.subject} of #${use.entityId} names the unit ${JSON.stringify(name.trim())}, which the project no longer uses and no record it could reference states`);
      }
      if (choice.kind === 'unwritable') return lose(name.trim(), use.subject, use.entityId);
      const key = `${choice.unit.unitType}:${choice.unit.symbol}`;
      let id = written.get(key);
      if (id === undefined) {
        const added = unitLines(choice.unit, ctx.allocateExpressId);
        id = added.id;
        written.set(key, id);
        pending.push(...added.lines);
      }
      return id;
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
