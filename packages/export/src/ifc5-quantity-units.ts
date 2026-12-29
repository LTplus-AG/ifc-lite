/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The SI scale of a quantity in an IFCX export, from the units of the project
 * its element belongs to (#15081), as the session has them (#15039). Each kind
 * of unit is looked at on its own: the file's own units answer for every kind
 * that no edit touched.
 */

import { QuantityType, type Quantity } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { declaredProjectUnits, effectiveMetadataRecord, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5ProjectUnits, type ProjectUnit } from './ifc5-project-units.js';
import type { QuantityOrigin } from './ifc5-quantity-read.js';

interface SiUnit { symbol: string; unitType: string; lengthPower?: number }

const LENGTH: SiUnit = { symbol: 'm', unitType: 'LENGTHUNIT', lengthPower: 1 };
export const SI_UNITS: Partial<Record<QuantityType, SiUnit>> = {
  [QuantityType.Length]: LENGTH,
  [QuantityType.Area]: { symbol: 'm²', unitType: 'AREAUNIT', lengthPower: 2 },
  [QuantityType.Volume]: { symbol: 'm³', unitType: 'VOLUMEUNIT', lengthPower: 3 },
  [QuantityType.Weight]: { symbol: 'kg', unitType: 'MASSUNIT' },
  [QuantityType.Time]: { symbol: 's', unitType: 'TIMEUNIT' },
};

/** The records that say in slot 1 what they are a unit of. */
const TYPED_UNITS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCCONTEXTDEPENDENTUNIT', 'IFCDERIVEDUNIT'];
/** Every other record the units of a project are made of, apart from the project itself. An edit there can touch any kind. */
const SHARED_RECORDS = ['IFCUNITASSIGNMENT', 'IFCDERIVEDUNITELEMENT', 'IFCMEASUREWITHUNIT'];

/** The kinds of unit an edit touched; `null` for any. A new unit counts only through the record that names it. */
function touchedKinds(store: IfcDataStore, view: MutablePropertyView | null, units: Ifc5ProjectUnits): ReadonlySet<string> | null {
  // The file knows no units of a project the session added, nor of a new assignment.
  if (units.projectsEdited) return null;
  // Without its source an edited record does not say what it was a unit of.
  if (units.edited && !store.source?.length) return null;
  const kinds = new Set<string>();
  // Older integrations can supply view shims without records to edit.
  if (typeof view?.getPositionalMutationsForEntity !== 'function') return kinds;
  const replaced = (id: number): boolean => view.isDeleted(id) || Boolean(view.getEntityTypeMutation?.(id));
  const edited = (id: number): boolean =>
    replaced(id) || Boolean(view.getPositionalMutationsForEntity(id)?.size) || view.getAttributeMutationsForEntity(id).length > 0;
  // @raw-entity-enumeration-ok it asks which records of the file were edited; the view answers for each of them
  const byType = store.entityIndex?.byType;
  if (!byType) return kinds;
  if (SHARED_RECORDS.some((type) => byType.get(type)?.some(edited))) return null;
  for (const id of TYPED_UNITS.flatMap((type) => byType.get(type) ?? []).filter(edited)) {
    for (const record of [effectiveMetadataRecord(store, id), effectiveMetadataRecord(store, id, view)]) {
      if (!record) continue;
      const kind = record.attributes[1];
      if (typeof kind !== 'string') return null;
      kinds.add(kind.replace(/\./g, '').trim().toUpperCase());
    }
  }
  return kinds;
}

export class Ifc5QuantityUnits {
  private readonly touched: ReadonlySet<string> | null;
  private readonly units: Ifc5ProjectUnits;
  /** The session measures every element with the units the file gives this project; `undefined` where it has none. */
  private readonly measuredIn: number | undefined;
  /** For a model without a STEP source, such as one a server opened: the size of its length unit, `null` where that is not known. */
  private readonly tabularLength: number | null | undefined;

  constructor(store: IfcDataStore, view: MutablePropertyView | null, parentOf: ReadonlyMap<number, number>) {
    this.units = new Ifc5ProjectUnits(store, view, parentOf);
    this.touched = touchedKinds(store, view, this.units);
    this.measuredIn = this.units.opened[0];
    this.tabularLength = this.lengthOfTabular(store);
  }

  /**
   * Such a model has no records of units. It can say how large its length unit is (#15311), which is certain for one
   * project only: of several it does not say whose unit that is. `undefined` for any other model, and for one whose
   * units were all stated.
   */
  private lengthOfTabular(store: IfcDataStore): number | null | undefined {
    if (store.sourceKind !== 'tabular' || store.source?.length || declaredProjectUnits(store.entityIndex) !== undefined) return undefined;
    const isCertain = !store.lengthUnitUnknown && !this.units.edited && this.units.opened.length < 2;
    return isCertain && store.lengthUnitSource !== 'default' ? store.lengthUnitScale ?? null : null;
  }

  private tabularScale(length: number | null, { lengthPower }: SiUnit, origin: QuantityOrigin): number | null {
    if (lengthPower === 1) return length;
    // It says nothing about the units of weights and times.
    if (lengthPower === undefined) return null;
    // The session measures in m² and m³. The file may have named another unit than the one that follows from its
    // lengths. In a file in metres that is taken to be m² and m³.
    return origin !== 'file' || length === 1 ? 1 : null;
  }

  private isTouched({ unitType }: SiUnit): boolean {
    return this.touched === null || this.touched.has(unitType);
  }

  /** The same, and for an area or a volume also an edit of the length unit, which it can follow. */
  private canDiffer(si: SiUnit): boolean {
    return this.isTouched(si) || (si.lengthPower !== undefined && this.isTouched(LENGTH));
  }

  /** Whether an edit changed a unit the session measures with, or left it open. */
  private isChanged(si: SiUnit): boolean {
    if (!this.canDiffer(si)) return false;
    const before = this.units.unitOfProject(this.measuredIn, si.unitType, true), after = this.units.unitOfProject(this.measuredIn, si.unitType);
    return after === null || before === null || before.siScale !== after.siScale;
  }

  /**
   * `null` where the unit cannot be read or is not known, where its edit leaves the size of a measured value open, or
   * where the value has more than one possible origin and they do not agree.
   */
  scaleOf(quantity: Quantity, origins: readonly QuantityOrigin[], entityId: number): number | null {
    const [scale, ...others] = origins.map((origin) => this.scaleFrom(quantity, origin, entityId));
    return others.every((other) => other === scale) ? scale : null;
  }

  /** The unit of a number of the file that names none itself; `null` where it is not known, or where the kind has none. */
  inheritedUnit(type: QuantityType, entityId: number): ProjectUnit | null {
    const si = SI_UNITS[type];
    if (!si) return null;
    if (this.tabularLength !== undefined) {
      const siScale = this.tabularScale(this.tabularLength, si, 'file');
      return siScale === null ? null : { siScale };
    }
    // What no edit touched is as in the file, which reads some units that an edited assignment refuses.
    return this.units.unitOf(entityId, si.unitType, scaleOfUnit, !this.canDiffer(si));
  }

  private scaleFrom({ type, explicitUnitSiScale, explicitUnitUnresolved }: Quantity, origin: QuantityOrigin, entityId: number): number | null {
    const si = SI_UNITS[type];
    if (explicitUnitUnresolved || !si) return explicitUnitUnresolved ? null : 1;
    if (explicitUnitSiScale !== undefined) return Number.isFinite(explicitUnitSiScale) ? explicitUnitSiScale : null;
    if (origin === 'file') return this.inheritedUnit(type, entityId)?.siScale ?? null;
    if (this.tabularLength !== undefined) return this.tabularScale(this.tabularLength, si, origin);
    if (si === LENGTH || si.lengthPower === undefined) return this.units.unitOfProject(this.measuredIn, si.unitType, !this.isTouched(si))?.siScale ?? null;
    // A session measures areas and volumes in the first project's unit, deriving omitted ones from its length unit (#14995).
    // An edit of either unit leaves a measured value's size open.
    if (origin === 'derived' && (this.isChanged(si) || this.isChanged(LENGTH))) return null;
    return this.units.unitOfProject(this.measuredIn, si.unitType, !this.canDiffer(si))?.siScale ?? null;
  }
}

/** What a unit does to a number, for elements that belong to none of several projects. */
const scaleOfUnit = ({ siScale }: ProjectUnit): number => siScale;
