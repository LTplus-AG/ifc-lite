/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantities as IFCX attributes (#14955), next to the properties in
 * `ifc5-pset-properties.ts` and with the same two keys:
 *
 *  - `bsi::ifc::prop::<Name>` for the few names the official IFC5 schema
 *    defines, a plain number;
 *  - `bsi::ifc::v5a::<Set>::<Name>` for every quantity when the caller asked for
 *    all of them (`onlyKnownProperties: false`), with its type and unit.
 *
 * IFCX has no project units, and its readers take a length as metres. So a value
 * in the units of a STEP file is written in SI units: 3000 mm become 3 m.
 */

import { QuantityType, type Quantity, type QuantitySet } from '@ifc-lite/data';
import { extractProjectUnits, extractQuantitiesOnDemand, quantitySiScale, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { QUANTITY_TYPE_NAMES, V5A_ATTR_PREFIX, parseV5aKey, type TypedPropertyValue } from '@ifc-lite/ifcx';

/** A quantity that is missing in the exported file. */
export interface Ifc5LeftOutQuantity {
  entityId: number;
  setName: string;
  quantityName: string;
  /**
   * `no-official-name`: only names of the official IFC5 schema were asked for, and it has none for this one,
   * or the name stands for something else there, such as an area called `Length`.
   * `name-taken`: another value of the same element is written under the same key.
   * `unknown-unit`: the file declares a unit for it that cannot be read.
   * `not-writable`: the value is no number or too large in SI units, or its name cannot be a part of a key.
   */
  reason: 'no-official-name' | 'name-taken' | 'unknown-unit' | 'not-writable';
}

const SI_UNITS: Partial<Record<QuantityType, { symbol: string; measure: string; unitType: string }>> = {
  [QuantityType.Length]: { symbol: 'm', measure: 'IfcLengthMeasure', unitType: 'LENGTHUNIT' },
  [QuantityType.Area]: { symbol: 'm²', measure: 'IfcAreaMeasure', unitType: 'AREAUNIT' },
  [QuantityType.Volume]: { symbol: 'm³', measure: 'IfcVolumeMeasure', unitType: 'VOLUMEUNIT' },
  [QuantityType.Weight]: { symbol: 'kg', measure: 'IfcMassMeasure', unitType: 'MASSUNIT' },
  [QuantityType.Time]: { symbol: 's', measure: 'IfcTimeMeasure', unitType: 'TIMEUNIT' },
};
/** What the official names of quantities stand for. A reader knows only the name and takes the type and the unit from it. */
const OFFICIAL_TYPES = new Map<string, QuantityType>([
  ...['Height', 'Width', 'Length', 'Depth'].map((name) => [name, QuantityType.Length] as const),
  ...['NetArea', 'NetSideArea', 'CrossSectionArea'].map((name) => [name, QuantityType.Area] as const),
  ...['Volume', 'NetVolume'].map((name) => [name, QuantityType.Volume] as const),
]);
const LENGTH_POWER: Partial<Record<QuantityType, number>> = { [QuantityType.Length]: 1, [QuantityType.Area]: 2, [QuantityType.Volume]: 3 };

/** Read an entity's quantity sets with the edits applied, also where the parser deferred them. */
function readQuantitySets(store: IfcDataStore, view: MutablePropertyView | null, entityId: number): readonly QuantitySet[] {
  const base = (id: number): QuantitySet[] => {
    const eager = store.quantities?.getForEntity(id) ?? [];
    return eager.length > 0 || !store.onDemandQuantityMap?.has(id) ? eager : extractQuantitiesOnDemand(store, id);
  };
  // Older integrations can supply property-only view shims.
  return typeof view?.getQuantitiesForEntity === 'function' ? view.getQuantitiesForEntity(entityId, base) : base(entityId);
}

/** Writes the quantities of one export and notes those it leaves out. */
export class Ifc5QuantityWriter {
  readonly leftOut: Ifc5LeftOutQuantity[] = [];
  private readonly units: ReturnType<typeof extractProjectUnits> | null;
  private readonly fromIfcx: boolean;

  constructor(private readonly store: IfcDataStore, private readonly view: MutablePropertyView | null, private readonly onlyKnown: boolean) {
    this.fromIfcx = store.schemaVersion === 'IFC5';
    this.units = !this.fromIfcx && store.source?.length ? extractProjectUnits(store.source, store.entityIndex) : null;
  }

  /** The value in SI units with the symbol of its unit; `null` where the unit cannot be read. */
  private converted(quantity: Quantity): { value: number; unit?: string } | null {
    const { type, value, unit, explicitUnit } = quantity;
    // A unit an edit names, or one an IFCX file states: the value belongs to it.
    if (unit !== undefined && unit !== explicitUnit) return { value, unit };
    if (this.fromIfcx) return { value };
    const si = SI_UNITS[type];
    if (!si) return { value };
    let scale = quantity.explicitUnitSiScale ?? (this.store.lengthUnitScale ?? 1) ** (LENGTH_POWER[type] ?? 0);
    if (this.units) {
      if (quantity.explicitUnitSiScale === undefined) {
        if (this.units.unitForMeasure(si.measure) === null) return null;
        // Without a unit of its own, an area or a volume is in powers of the length unit, which may be the unreadable one.
        const fromLength = LENGTH_POWER[type] !== undefined && !this.units.resolvedForUnitType(si.unitType);
        if (fromLength && this.units.unitForMeasure('IfcLengthMeasure') === null) return null;
      }
      scale = quantitySiScale(quantity, this.units);
    }
    if (quantity.explicitUnitUnresolved || !Number.isFinite(scale)) return null;
    // 2.7 rather than the 2.7000000000000002 that a factor of 0.001 leaves.
    return { value: scale === 1 ? value : Number((value * scale).toPrecision(15)), unit: si.symbol };
  }

  write(attributes: Record<string, unknown>, entityId: number): void {
    for (const { name: setName, quantities } of readQuantitySets(this.store, this.view, entityId)) {
      for (const quantity of quantities) {
        const reason = this.writeOne(attributes, setName, quantity);
        if (reason) this.leftOut.push({ entityId, setName, quantityName: quantity.name, reason });
      }
    }
  }

  private writeOne(attributes: Record<string, unknown>, setName: string, quantity: Quantity): Ifc5LeftOutQuantity['reason'] | null {
    const { name, type } = quantity;
    const key = `${V5A_ATTR_PREFIX}${setName}::${name}`;
    const parsed = parseV5aKey(key);
    if (!Number.isFinite(quantity.value) || parsed?.setName !== setName || parsed.name !== name) return 'not-writable';
    const converted = this.converted(quantity);
    if (!converted) return 'unknown-unit';
    const { value, unit } = converted;
    // JSON has no infinity: it would become `null` without a word.
    if (!Number.isFinite(value)) return 'not-writable';

    // The official schema gives a number and no unit, so only an SI value of the type the name stands for fits there.
    const flatKey = `bsi::ifc::prop::${name}`;
    const known = OFFICIAL_TYPES.get(name) === type && (unit === undefined || unit === SI_UNITS[type]?.symbol);
    const flatFree = known && !Object.hasOwn(attributes, flatKey);
    if (flatFree) attributes[flatKey] = value;
    if (this.onlyKnown) return !known ? 'no-official-name' : flatFree || attributes[flatKey] === value ? null : 'name-taken';

    const typed: TypedPropertyValue = { type: QUANTITY_TYPE_NAMES[type] ?? QUANTITY_TYPE_NAMES[QuantityType.Number], value, ...(unit ? { unit } : {}) };
    if (Object.hasOwn(attributes, key)) return JSON.stringify(attributes[key]) === JSON.stringify(typed) ? null : 'name-taken';
    attributes[key] = typed;
    return null;
  }
}
