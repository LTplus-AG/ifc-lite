/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The SI scale of a quantity in an IFCX export, from the units of the project
 * as the session has them (#15039). The file's own units answer as long as no
 * unit was edited.
 */

import { QuantityType, type Quantity } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractProjectUnits, quantitySiScale, readCurrentProjectUnits, type IfcDataStore } from '@ifc-lite/parser';

type ProjectUnits = ReturnType<typeof extractProjectUnits>;

export const SI_UNITS: Partial<Record<QuantityType, { symbol: string; measure: string; unitType: string }>> = {
  [QuantityType.Length]: { symbol: 'm', measure: 'IfcLengthMeasure', unitType: 'LENGTHUNIT' },
  [QuantityType.Area]: { symbol: 'm²', measure: 'IfcAreaMeasure', unitType: 'AREAUNIT' },
  [QuantityType.Volume]: { symbol: 'm³', measure: 'IfcVolumeMeasure', unitType: 'VOLUMEUNIT' },
  [QuantityType.Weight]: { symbol: 'kg', measure: 'IfcMassMeasure', unitType: 'MASSUNIT' },
  [QuantityType.Time]: { symbol: 's', measure: 'IfcTimeMeasure', unitType: 'TIMEUNIT' },
};
const LENGTH_POWER: Partial<Record<QuantityType, number>> = { [QuantityType.Length]: 1, [QuantityType.Area]: 2, [QuantityType.Volume]: 3 };

/** Every record the units of a project are made of, apart from the project itself. */
const UNIT_RECORDS = [
  'IFCUNITASSIGNMENT', 'IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCCONTEXTDEPENDENTUNIT',
  'IFCDERIVEDUNIT', 'IFCDERIVEDUNITELEMENT', 'IFCMEASUREWITHUNIT',
];
/** `IfcProject.UnitsInContext`. */
const UNITS_IN_CONTEXT = 8;

/** Whether the session changed a record the project's units come from. A new unit counts only through the record that names it. */
function unitsEdited(store: IfcDataStore, view: MutablePropertyView | null): boolean {
  // Older integrations can supply view shims without records to edit.
  if (typeof view?.getPositionalMutationsForEntity !== 'function') return false;
  const replaced = (id: number): boolean => view.isDeleted(id) || Boolean(view.getEntityTypeMutation?.(id));
  // @raw-entity-enumeration-ok it asks which records of the file were edited; the view answers for each of them
  const byType = store.entityIndex?.byType;
  if (!byType) return false;
  const projects = byType.get('IFCPROJECT') ?? [];
  if (projects.length === 0) return view.getNewEntitiesOfType?.('IFCPROJECT').next().done === false;
  return projects.some((id) => replaced(id) || view.getPositionalMutationsForEntity(id)?.has(UNITS_IN_CONTEXT)
      || view.getAttributeMutationsForEntity(id).some(({ name }) => name === 'UnitsInContext'))
    || UNIT_RECORDS.some((type) => byType.get(type)?.some((id) =>
      replaced(id) || Boolean(view.getPositionalMutationsForEntity(id)?.size) || view.getAttributeMutationsForEntity(id).length > 0));
}

export class Ifc5QuantityUnits {
  /** The session changed the units of the project. */
  readonly edited: boolean;
  private readonly source: ProjectUnits | null;
  private readonly current = new Map<string, ProjectUnits | null>();

  constructor(private readonly store: IfcDataStore, private readonly view: MutablePropertyView | null) {
    this.edited = unitsEdited(store, view);
    this.source = !this.edited && store.source?.length ? extractProjectUnits(store.source, store.entityIndex) : null;
  }

  /** One unit at a time: an unreadable one then costs only the quantities that need it. */
  private currentUnits(unitType: string): ProjectUnits | null {
    let units = this.current.get(unitType);
    if (units === undefined) {
      units = readCurrentProjectUnits(this.store, this.view ?? undefined, undefined, new Set([unitType])).value;
      this.current.set(unitType, units);
    }
    return units;
  }

  /** `null` where the unit cannot be read. */
  scaleOf(quantity: Quantity): number | null {
    const { type, explicitUnitSiScale, explicitUnitUnresolved } = quantity;
    const si = SI_UNITS[type];
    if (explicitUnitUnresolved || !si) return explicitUnitUnresolved ? null : 1;
    if (explicitUnitSiScale !== undefined) return Number.isFinite(explicitUnitSiScale) ? explicitUnitSiScale : null;
    let units = this.edited ? this.currentUnits(si.unitType) : this.source;
    if (!units) return this.edited ? null : (this.store.lengthUnitScale ?? 1) ** (LENGTH_POWER[type] ?? 0);
    if (units.unitForMeasure(si.measure) === null) return null;
    // Without a unit of its own, an area or a volume is in powers of the length unit, which may be the unreadable one.
    if (LENGTH_POWER[type] !== undefined && !units.resolvedForUnitType(si.unitType)) {
      if (this.edited) units = this.currentUnits('LENGTHUNIT');
      if (!units || units.unitForMeasure('IfcLengthMeasure') === null) return null;
    }
    const scale = quantitySiScale(quantity, units);
    return Number.isFinite(scale) ? scale : null;
  }
}
