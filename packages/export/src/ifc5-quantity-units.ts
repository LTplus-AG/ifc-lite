/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The SI scale of a quantity in an IFCX export, from the units of the project
 * as the session has them (#15039). Each kind of unit is looked at on its own:
 * the file's own units answer for every kind that no edit touched.
 */

import { QuantityType, type Quantity } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveMetadataRecord, extractProjectUnits, readCurrentProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import type { QuantityOrigin } from './ifc5-quantity-read.js';

type ProjectUnits = ReturnType<typeof extractProjectUnits>;
interface SiUnit { symbol: string; measure: string; unitType: string; lengthPower?: number }

const LENGTH: SiUnit = { symbol: 'm', measure: 'IfcLengthMeasure', unitType: 'LENGTHUNIT', lengthPower: 1 };
export const SI_UNITS: Partial<Record<QuantityType, SiUnit>> = {
  [QuantityType.Length]: LENGTH,
  [QuantityType.Area]: { symbol: 'm²', measure: 'IfcAreaMeasure', unitType: 'AREAUNIT', lengthPower: 2 },
  [QuantityType.Volume]: { symbol: 'm³', measure: 'IfcVolumeMeasure', unitType: 'VOLUMEUNIT', lengthPower: 3 },
  [QuantityType.Weight]: { symbol: 'kg', measure: 'IfcMassMeasure', unitType: 'MASSUNIT' },
  [QuantityType.Time]: { symbol: 's', measure: 'IfcTimeMeasure', unitType: 'TIMEUNIT' },
};

/** The records that say in slot 1 what they are a unit of. */
const TYPED_UNITS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCCONTEXTDEPENDENTUNIT', 'IFCDERIVEDUNIT'];
/** Every other record the units of a project are made of, apart from the project itself. An edit there can touch any kind. */
const SHARED_RECORDS = ['IFCUNITASSIGNMENT', 'IFCDERIVEDUNITELEMENT', 'IFCMEASUREWITHUNIT'];
/** `IfcProject.UnitsInContext`. */
const UNITS_IN_CONTEXT = 8;

/** The kinds of unit an edit touched; `null` for any. A new unit counts only through the record that names it. */
function touchedKinds(store: IfcDataStore, view: MutablePropertyView | null): ReadonlySet<string> | null {
  const kinds = new Set<string>();
  // Older integrations can supply view shims without records to edit.
  if (typeof view?.getPositionalMutationsForEntity !== 'function') return kinds;
  const replaced = (id: number): boolean => view.isDeleted(id) || Boolean(view.getEntityTypeMutation?.(id));
  const edited = (id: number): boolean =>
    replaced(id) || Boolean(view.getPositionalMutationsForEntity(id)?.size) || view.getAttributeMutationsForEntity(id).length > 0;
  // @raw-entity-enumeration-ok it asks which records of the file were edited; the view answers for each of them
  const byType = store.entityIndex?.byType;
  if (!byType) return kinds;
  const projects = byType.get('IFCPROJECT') ?? [];
  if (projects.length === 0) return view.getNewEntitiesOfType?.('IFCPROJECT').next().done === false ? null : kinds;
  if (projects.some((id) => replaced(id) || view.getPositionalMutationsForEntity(id)?.has(UNITS_IN_CONTEXT)
    || view.getAttributeMutationsForEntity(id).some(({ name }) => name === 'UnitsInContext'))) return null;
  if (SHARED_RECORDS.some((type) => byType.get(type)?.some(edited))) return null;
  for (const id of TYPED_UNITS.flatMap((type) => byType.get(type) ?? []).filter(edited)) {
    for (const record of [effectiveMetadataRecord(store, id), effectiveMetadataRecord(store, id, view)]) {
      if (record) kinds.add(String(record.attributes[1]).replace(/\./g, '').trim().toUpperCase());
    }
  }
  return kinds;
}

export class Ifc5QuantityUnits {
  private readonly touched: ReadonlySet<string> | null;
  private readonly source: ProjectUnits | null;
  private readonly current = new Map<string, ProjectUnits | null>();

  constructor(private readonly store: IfcDataStore, private readonly view: MutablePropertyView | null) {
    this.touched = touchedKinds(store, view);
    this.source = store.source?.length ? extractProjectUnits(store.source, store.entityIndex) : null;
  }

  private isTouched({ unitType }: SiUnit): boolean {
    return this.touched === null || this.touched.has(unitType);
  }

  /** The scale the project declares in `units`; `undefined` where it declares none, `null` where it cannot be read. */
  private declared(si: SiUnit, units: ProjectUnits | null): number | null | undefined {
    if (!units || units.unitForMeasure(si.measure) === null) return null;
    const scale = units.resolvedForUnitType(si.unitType)?.siScale;
    return scale === undefined || Number.isFinite(scale) ? scale : null;
  }

  /** `declared` with the edits of the session. */
  private now(si: SiUnit): number | null | undefined {
    const { unitType } = si;
    if (!this.isTouched(si)) return this.source ? this.declared(si, this.source) : undefined;
    let units = this.current.get(unitType);
    if (units === undefined) {
      // One kind at a time: an unreadable unit then costs only the quantities that need it.
      units = readCurrentProjectUnits(this.store, this.view ?? undefined, undefined, new Set([unitType])).value;
      this.current.set(unitType, units);
    }
    return this.declared(si, units);
  }

  private length(): number | null {
    const scale = this.now(LENGTH);
    if (scale !== undefined) return scale;
    if (this.source) return 1;
    // @raw-entity-enumeration-ok count source IfcProject records on a sourceless tabular store to detect multi-project ambiguity
    const multiProject = this.store.sourceKind === 'tabular' && (this.store.entityIndex?.byType.get('IFCPROJECT')?.length ?? 0) > 1;
    if (this.store.lengthUnitUnknown || multiProject) return null;
    return this.store.lengthUnitScale ?? 1;
  }

  private isChanged(si: SiUnit): boolean {
    return this.isTouched(si) && (this.now(si) === null || this.now(si) !== this.declared(si, this.source));
  }

  /**
   * `null` where the unit cannot be read, where its edit leaves the size of a measured value open, or where the value
   * has more than one possible origin and they do not agree.
   */
  scaleOf(quantity: Quantity, origins: readonly QuantityOrigin[]): number | null {
    const [scale, ...others] = origins.map((origin) => this.scaleFrom(quantity, origin));
    return others.every((other) => other === scale) ? scale : null;
  }

  private scaleFrom({ type, explicitUnitSiScale, explicitUnitUnresolved }: Quantity, origin: QuantityOrigin): number | null {
    const si = SI_UNITS[type];
    if (explicitUnitUnresolved || !si) return explicitUnitUnresolved ? null : 1;
    if (explicitUnitSiScale !== undefined) return Number.isFinite(explicitUnitSiScale) ? explicitUnitSiScale : null;
    if (si === LENGTH) return this.length();
    const own = this.now(si);
    if (si.lengthPower === undefined) return own === undefined ? 1 : own;
    // A session gives an area or a volume it measured in the unit the file declares for it, else in m² or m³: never in
    // powers of the length unit. It measures with the units of the file, so an edit of one of the two leaves the size open.
    if (origin === 'derived') return this.isChanged(si) || this.isChanged(LENGTH) ? null : this.declared(si, this.source) ?? 1;
    if (own !== undefined || origin === 'entered') return own === undefined ? 1 : own;
    // Without a unit of its own, an area or a volume of the file is in powers of the length unit, which may be the unreadable one.
    const length = this.length();
    if (length === null) return null;
    // A tabular store without STEP bytes (server-opened model) knows at most its length scale, not whether the file
    // declared m²/m³ separately, so when length !== 1 a file area or volume without its own unit is unknown (#15311).
    if (!this.source && this.store.sourceKind === 'tabular' && length !== 1) return null;
    return length ** si.lengthPower;
  }
}
