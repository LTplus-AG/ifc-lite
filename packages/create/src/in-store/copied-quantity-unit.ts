/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property, Quantity } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { findFileUnit, getAttributeNamesAcrossSchemas, measureUnit, readFileUnits, standardUnit, unitNameStatesScale, type IfcDataStore } from '@ifc-lite/parser';
import { deletedDefinitions } from './deleted-definitions.js';
import { refId } from './host-geometry-frame.js';
import { readFileRecord, type FileRecord } from './step-record-attrs.js';

const UNIT_RECORDS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCDERIVEDUNIT', 'IFCMONETARYUNIT'];

/** The set a value was read from, as the view lists it. */
interface SourceSet { readonly name: string; readonly globalId?: string }

interface FileSet {
  readonly name: string;
  readonly globalId: string | undefined;
  /** The `Unit` record of each member that states one, as an edit names it (`#30`). */
  readonly units: () => ReadonlyMap<string, string>;
}

function once<T>(read: () => T): () => T {
  let result: { value: T } | undefined;
  return () => (result ??= { value: read() }).value;
}

const text = (value: unknown): string => typeof value === 'string' ? value : '';

function readRecord(store: IfcDataStore, view: MutablePropertyView, id: number | null): FileRecord | null {
  try {
    return id === null ? null : readFileRecord(store, view, id);
  } catch {
    // swallow-ok: a record this reader refuses states no unit here; the copy keeps the name of its unit, and export reports one it cannot write
    return null;
  }
}

/** The file's sets `setIds` that `owner` still has. A deleted or detached one can have a namesake with other units. */
function fileSets(store: IfcDataStore, view: MutablePropertyView, owner: number, setIds: readonly number[] | undefined): FileSet[] {
  const isDeleted = deletedDefinitions(view, owner);
  return (setIds ?? []).flatMap(setId => {
    const set = readRecord(store, view, setId);
    if (!set || isDeleted(setId, set.type, set.attributes)) return [];
    const members = set.attributes[set.type.toUpperCase() === 'IFCELEMENTQUANTITY' ? 5 : 4];
    return [{
      name: text(set.attributes[2]), globalId: text(set.attributes[0]) || undefined,
      units: once(() => {
        const units = new Map<string, string>();
        for (const member of Array.isArray(members) ? members : []) {
          const record = readRecord(store, view, refId(member));
          const slot = record ? getAttributeNamesAcrossSchemas(record.type).indexOf('Unit') : -1;
          const unit = record && slot >= 0 ? refId(record.attributes[slot]) : null;
          const name = text(record?.attributes[0]);
          if (unit !== null && !units.has(name)) units.set(name, `#${unit}`);
        }
        return units;
      }),
    }];
  });
}

/** The unit record of the member `name` in the file set that `from` lists, and in no namesake of it. */
function memberUnitRecord(sets: readonly FileSet[], from: SourceSet, name: string): string | undefined {
  const named = sets.filter(set => set.name === from.name);
  const same = named.filter(set => set.globalId === (from.globalId || undefined));
  // A reader can list a set by the GlobalId it had before an edit; that is certain only without a namesake.
  const [set] = same.length ? same.filter(candidate => candidate.units().has(name)) : named.length === 1 ? named : [];
  return set?.units().get(name);
}

export interface CopiedUnits {
  /** The unit a copy of `quantity`, read from the set `from`, names; `null` when the session removed it. */
  quantity(from: SourceSet, quantity: Quantity): string | null | undefined;
  /** The unit a copy of `property` names, by the same rule: a unit read from the file states its size. */
  property(from: SourceSet, property: Property): string | undefined;
}

/**
 * The units that copies of `owner`'s values name (#14672). One the session
 * wrote has it in `unit`, one from the file in `explicitUnit`; left out, the
 * copy would be read in the project's unit. A unit the readers have no symbol
 * for, or whose symbol does not lead back to it, is named by its record.
 *
 * Make it once per source and use it for every member and target: it reads
 * each record of the file at most once.
 */
export function copiedUnits(store: IfcDataStore, view: MutablePropertyView, owner: number): CopiedUnits {
  const base = view.resolveBaseEntityId(owner);
  const quantitySets = once(() => fileSets(store, view, owner, store.onDemandQuantityMap?.get(base)));
  const propertySets = once(() => fileSets(store, view, owner, store.onDemandPropertyMap?.get(base)));
  const fileUnits = once(() => {
    // @raw-entity-enumeration-ok unit records of the file, less the deleted ones; `view` supplies their current attributes
    const ids = UNIT_RECORDS.flatMap(type => store.entityIndex.byType.get(type) ?? []).filter(id => !view.isDeleted(id));
    return readFileUnits(store, ids, view);
  });
  /** Whether the export finds the file's unit of `siScale` again by `name`. A file
   * can call another size `FOOT`, or two of its units by one name. */
  const leadsBack = (name: string, siScale: number, measure?: string): boolean => {
    const kind = measure ? measureUnit(measure) : undefined;
    const unitType = kind?.kind === 'typed' ? kind.unitType : kind?.kind === 'monetary' ? null : undefined;
    if (unitType !== null && standardUnit(name, unitType)) return unitNameStatesScale(name, siScale, unitType);
    const found = findFileUnit(fileUnits(), { name, unitType });
    return found !== null && found !== 'ambiguous';
  };
  return {
    quantity(from, quantity) {
      if (view.getQuantityMutation(owner, from.name, quantity.name)?.unitRemoved) return null;
      const { explicitUnit, explicitUnitSiScale } = quantity;
      // An edit that repeats the symbol of the file's own unit means that unit, so the copy gets it too.
      if (quantity.unit !== undefined && quantity.unit !== explicitUnit) return quantity.unit;
      if (explicitUnit === undefined ? !quantity.explicitUnitUnresolved
        : explicitUnitSiScale === undefined || leadsBack(explicitUnit, explicitUnitSiScale)) return explicitUnit;
      return memberUnitRecord(quantitySets(), from, quantity.name) ?? explicitUnit;
    },
    property(from, property) {
      const { unit, unitSiScale } = property;
      if (unit === undefined || unitSiScale === undefined || leadsBack(unit, unitSiScale, property.dataType)) return unit;
      return memberUnitRecord(propertySets(), from, property.name) ?? unit;
    },
  };
}
