/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property, Quantity } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, findFileUnit, measureUnit, readFileUnits, standardUnit, unitNameStatesScale, type FileUnit, type IfcDataStore } from '@ifc-lite/parser';
import { refId } from './host-geometry-frame.js';
import { readFileRecord, type FileRecord } from './step-record-attrs.js';

const UNIT_RECORDS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCDERIVEDUNIT', 'IFCMONETARYUNIT'];

/** The set a value was read from, as the view lists it. */
interface SourceSet { readonly name: string; readonly globalId?: string }

export interface CopiedUnits {
  /** The unit a copy of `quantity`, read from the set `from`, names; `null` when the session removed it. */
  quantity(from: SourceSet, quantity: Quantity): string | null | undefined;
  /** The unit a copy of `property` names, by the same rule: a unit read from the file states its size. */
  property(property: Property): string | undefined;
}

function once<T>(read: () => T): () => T {
  let result: { value: T } | undefined;
  return () => (result ??= { value: read() }).value;
}

/**
 * The units that copies of `owner`'s values name (#14672). One the session
 * wrote has it in `unit`, one from the file in `explicitUnit`; left out, the
 * copy would be read in the project's unit.
 *
 * A value from the file brings the symbol and the size of its unit. If the
 * symbol alone leads to another size, the copy names the file's unit record
 * that has both. No set is looked up for that, so a renamed set, a renamed
 * member or a redirected relationship cannot lead to another value's unit.
 *
 * Make it once per source and use it for every member and target: it reads
 * each record of the file at most once.
 */
export function copiedUnits(store: IfcDataStore, view: MutablePropertyView, owner: number): CopiedUnits {
  const fileUnits = once(() => {
    // @raw-entity-enumeration-ok unit records of the file, less the deleted ones; `view` supplies their current attributes
    const ids = UNIT_RECORDS.flatMap(type => store.entityIndex.byType.get(type) ?? []).filter(id => !view.isDeleted(id));
    return { now: readFileUnits(store, ids, view), saved: once(() => readFileUnits(store, ids)) };
  });
  const single = (found: FileUnit | 'ambiguous' | null): FileUnit | null => found === 'ambiguous' ? null : found;
  /** How a copy names the file's unit `name` of the size `siScale` and, for a temperature, the offset `siOffset`. */
  const named = (name: string, siScale: number, measure?: string, siOffset = 0): string | undefined => {
    const kind = measure ? measureUnit(measure) : undefined;
    const unitType = kind?.kind === 'typed' ? kind.unitType : kind?.kind === 'monetary' ? null : undefined;
    // A file can give a unit a name that the export would read as a reference to another record.
    const isReference = /^#\d+$/.test(name.trim());
    const isStandard = unitType !== null && standardUnit(name, unitType) !== null;
    if (isStandard && siOffset === 0 && unitNameStatesScale(name, siScale, unitType)) return name;
    const sized = (units: readonly FileUnit[]) => findFileUnit(units.filter(unit => (unit.siOffset ?? 0) === siOffset), { name, unitType, siScale });
    const found = sized(fileUnits().now), record = single(found);
    // A file can call another size `FOOT`, or two of its units by one name.
    if (record) return !isStandard && !isReference && single(findFileUnit(fileUnits().now, { name, unitType })) ? name : `#${record.id}`;
    // The quantity reader shows the file. If the session gave that unit another size, the copy follows it, as the original does.
    const resized = found ? null : single(sized(fileUnits().saved()));
    if (resized) return `#${resized.id}`;
    // The record is gone or not the only one, and the bare name could mean another unit. With the size in it, it fits none, so the export reports it as lost.
    return isStandard || isReference || !found ? `${name} (${siScale} in SI units)` : name;
  };
  const unresolved = unresolvedUnits(store, view, owner);
  return {
    quantity(from, quantity) {
      if (view.getQuantityMutation(owner, from.name, quantity.name, { includeReplaced: true })?.unitRemoved) return null;
      const { unit, explicitUnit, explicitUnitSiScale } = quantity;
      // An edit that repeats the symbol of the file's own unit means that unit, so the copy gets it too.
      if (unit !== undefined && unit !== explicitUnit) return unit;
      if (quantity.explicitUnitUnresolved) return unresolved(from, quantity.name);
      return explicitUnit === undefined || explicitUnitSiScale === undefined ? unit : named(explicitUnit, explicitUnitSiScale);
    },
    property({ unit, unitSiScale, unitSiOffset, dataType }) {
      return unit === undefined || unitSiScale === undefined ? unit : named(unit, unitSiScale, dataType, unitSiOffset);
    },
  };
}

/**
 * The `Unit` record (`#37`) of a quantity whose unit the readers cannot convert:
 * they say neither its symbol nor its size, so only the quantity's own record
 * tells. It counts only if it is certain, that is, if the element has exactly
 * one set of that name and GlobalId, with exactly one member of that name.
 * Otherwise the copy states no unit.
 */
function unresolvedUnits(store: IfcDataStore, view: MutablePropertyView, owner: number): (from: SourceSet, name: string) => string | undefined {
  const sets = once(() => extractQuantitiesOnDemand(store, view.resolveBaseEntityId(owner), view));
  const read = (id: number | null): FileRecord | null => {
    try {
      return id === null ? null : readFileRecord(store, view, id);
    } catch {
      // swallow-ok: a record this reader refuses states no unit here, and the copy is written without one
      return null;
    }
  };
  /** By set record, then by member name: the unit, or `undefined` for a name that occurs twice. */
  const unitsBySet = new Map<number, Map<unknown, string | undefined>>();
  const unitsOf = (setId: number) => {
    let units = unitsBySet.get(setId);
    if (units) return units;
    unitsBySet.set(setId, units = new Map());
    const members = read(setId)?.attributes[5];
    for (const member of Array.isArray(members) ? members : []) {
      const attributes = read(refId(member))?.attributes;
      if (!attributes) continue;
      const unit = refId(attributes[2]), name = attributes[0];
      units.set(name, unit === null || units.has(name) ? undefined : `#${unit}`);
    }
    return units;
  };
  return (from, name) => {
    if (!from.globalId) return undefined;
    const same = sets().filter(set => set.name === from.name && set.globalId === from.globalId);
    const setId = same.length === 1 && 'expressId' in same[0] ? same[0].expressId : undefined;
    return typeof setId === 'number' ? unitsOf(setId).get(name) : undefined;
  };
}
