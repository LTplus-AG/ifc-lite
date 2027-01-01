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

import { QuantityType, type Quantity } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { QUANTITY_TYPE_NAMES, parseV5aKey, type TypedPropertyValue } from '@ifc-lite/ifcx';
import { setMemberKey } from './ifc5-export-helpers.js';
import { isIfcxStore } from './ifc5-ifcx-compose.js';
import { Ifc5QuantityReader, type QuantityOrigin } from './ifc5-quantity-read.js';
import { Ifc5QuantityUnits, SI_UNITS } from './ifc5-quantity-units.js';

/** A quantity that is missing in the exported file. */
export interface Ifc5LeftOutQuantity {
  entityId: number;
  setName: string;
  quantityName: string;
  /** A rejected edit can leave the original quantity in the file (#14820). */
  warning?: string;
  /**
   * `no-official-name`: only names of the official IFC5 schema were asked for, and it has none for this one,
   * or the name stands for something else there, such as an area called `Length`.
   * `name-taken`: another value of the same element is written under the same key.
   * `unknown-unit`: its unit is not known. The unit declared for it cannot be read, or the file has several projects
   * with different ones and does not say which of them the element belongs to, or the model no longer has its source to
   * look it up, or a server opened it and does not say the unit. Or an edit of the project's units left its size open, or it is open whether the value is of the file or
   * measured, and the two have different units.
   * `not-writable`: the value is no number or too large in SI units, or its name cannot be a part of a key.
   * `grouped`: an `IfcPhysicalComplexQuantity`, which groups other quantities. IFCX has no form for it.
   * `unreadable`: the record of the quantity or of its set has no value that can be read, for example after an edit,
   * or the session shows another value and cannot say whether it measured it.
   * A member without a name is given as `#id`.
   */
  reason: 'no-official-name' | 'name-taken' | 'unknown-unit' | 'not-writable' | 'grouped' | 'unreadable';
}

/** What the official names of quantities stand for. A reader knows only the name and takes the type and the unit from it. */
const OFFICIAL_TYPES = new Map<string, QuantityType>([
  ...['Height', 'Width', 'Length', 'Depth'].map((name) => [name, QuantityType.Length] as const),
  ...['NetArea', 'NetSideArea', 'CrossSectionArea'].map((name) => [name, QuantityType.Area] as const),
  ...['Volume', 'NetVolume'].map((name) => [name, QuantityType.Volume] as const),
]);

/** Headless note when a sourceless tabular (server-opened) model converted lengths with the project scale (#15311). */
const SERVER_LENGTH_UNIT_NOTE =
  'The server does not send units set on single values, so a length with a unit of its own may be exported wrongly; opening the file directly avoids this';

/** Writes the quantities of one export and notes those it leaves out. */
export class Ifc5QuantityWriter {
  readonly leftOut: Ifc5LeftOutQuantity[] = [];
  private readonly reader: Ifc5QuantityReader;
  private readonly units: Ifc5QuantityUnits | null;
  private readonly sourcelessTabular: boolean;
  private usedServerProjectLength = false;

  /** `parentOf` is the tree of the export: it says which project, and so which units, an element belongs to. */
  constructor(store: IfcDataStore, view: MutablePropertyView | null, private readonly onlyKnown: boolean, parentOf: ReadonlyMap<number, number>) {
    this.reader = new Ifc5QuantityReader(store, view, (entityId, setName, quantityName, warning) => {
      this.leftOut.push({ entityId, setName, quantityName, reason: 'not-writable', warning });
    });
    this.units = isIfcxStore(store) ? null : new Ifc5QuantityUnits(store, view, parentOf);
    this.sourcelessTabular = !store.source?.length && store.sourceKind === 'tabular';
  }

  /** Set once per export when at least one length was scaled with a non-1 project factor on a server-opened model. */
  get serverLengthUnitNote(): string | undefined {
    return this.usedServerProjectLength ? SERVER_LENGTH_UNIT_NOTE : undefined;
  }

  /** The value in SI units with the symbol of its unit; `null` where the unit cannot be read. */
  private converted(entityId: number, quantity: Quantity, origins: readonly QuantityOrigin[]): { value: number; unit?: string; assumedProjectLength?: boolean } | null {
    const { type, value, unit, explicitUnit, explicitUnitSiScale } = quantity;
    // A unit an edit names, or one an IFCX file states: the value belongs to it.
    if (unit !== undefined && unit !== explicitUnit) return { value, unit };
    const si = SI_UNITS[type];
    if (!this.units || !si) return { value };
    const scale = this.units.scaleOf(quantity, origins, entityId);
    if (scale === null) return null;
    const assumedProjectLength = this.sourcelessTabular && type === QuantityType.Length && explicitUnitSiScale === undefined && scale !== 1;
    // 2.7 rather than the 2.7000000000000002 that a factor of 0.001 leaves.
    return { value: scale === 1 ? value : Number((value * scale).toPrecision(15)), unit: si.symbol, assumedProjectLength };
  }

  write(attributes: Record<string, unknown>, entityId: number): void {
    for (const { setName, quantity, origins, missing } of this.reader.read(entityId)) {
      const reason = missing ?? this.writeOne(attributes, entityId, setName, quantity, origins);
      if (reason) this.leftOut.push({ entityId, setName, quantityName: quantity.name, reason });
    }
  }

  private writeOne(attributes: Record<string, unknown>, entityId: number, setName: string, quantity: Quantity, origins: readonly QuantityOrigin[]): Ifc5LeftOutQuantity['reason'] | null {
    const { name, type } = quantity;
    const key = setMemberKey(setName, name);
    const parsed = parseV5aKey(key);
    if (!Number.isFinite(quantity.value) || parsed?.setName !== setName || parsed.name !== name) return 'not-writable';
    const converted = this.converted(entityId, quantity, origins);
    if (!converted) return 'unknown-unit';
    const { value, unit, assumedProjectLength } = converted;
    // JSON has no infinity: it would become `null` without a word.
    if (!Number.isFinite(value)) return 'not-writable';

    // The official schema gives a number and no unit, so only an SI value of the type the name stands for fits there.
    const flatKey = `bsi::ifc::prop::${name}`;
    const known = OFFICIAL_TYPES.get(name) === type && (unit === undefined || unit === SI_UNITS[type]?.symbol);
    const flatFree = known && !Object.hasOwn(attributes, flatKey);
    if (flatFree) attributes[flatKey] = value;
    if (this.onlyKnown) {
      if (!known) return 'no-official-name';
      if (flatFree) { if (assumedProjectLength) this.usedServerProjectLength = true; return null; }
      return attributes[flatKey] === value ? null : 'name-taken';
    }

    const typed: TypedPropertyValue = { type: QUANTITY_TYPE_NAMES[type] ?? QUANTITY_TYPE_NAMES[QuantityType.Number], value, ...(unit ? { unit } : {}) };
    if (Object.hasOwn(attributes, key)) return JSON.stringify(attributes[key]) === JSON.stringify(typed) ? null : 'name-taken';
    attributes[key] = typed;
    if (assumedProjectLength) this.usedServerProjectLength = true;
    return null;
  }
}
