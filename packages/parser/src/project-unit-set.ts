/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { measureUnit, measureUnitTypes } from './project-units-symbols.js';

/** A resolved display unit: the symbol to render plus the factor that converts a
 *  value in this unit to its canonical SI base (`mm` → `1e-3`, `m³/h` → `1/3600`,
 *  `°` → `0.01745…`). `1.0` for SI-base and monetary units. */
export interface ResolvedUnit {
  symbol: string;
  siScale: number;
  /** Additive SI offset, present only for an `IfcConversionBasedUnitWithOffset`
   *  (°F over kelvin): `si = value * siScale + siOffset`. */
  siOffset?: number;
}

/** The file's declared units, keyed by unit-type token. */
export class ProjectUnits {
  /** `null` for a declared unit whose scale could not be resolved (#4690): it
   *  shows no unit rather than the SI default, which would mislabel it. */
  private readonly byType: Map<string, ResolvedUnit | null>;
  private readonly monetaryUnit: ResolvedUnit | null;
  /** Kinds declared in a way that cannot be read. `'rest'`: every kind without a unit, as part of the assignment is broken. */
  private readonly unreadable: ReadonlySet<string> | 'rest';

  constructor(byType: Map<string, ResolvedUnit | null>, monetary: ResolvedUnit | null, unreadable: ReadonlySet<string> | 'rest' = new Set()) {
    this.byType = byType;
    this.monetaryUnit = monetary;
    this.unreadable = unreadable;
  }

  static empty(): ProjectUnits {
    return new ProjectUnits(new Map(), null);
  }

  /** The display unit for a property/quantity with IFC measure type
   *  `measureType`. Prefers the file's declared unit and falls back to the
   *  IFC-canonical SI default. `null` for dimensionless / non-measure types. */
  unitForMeasure(measureType: string): ResolvedUnit | null {
    const m = measureUnit(measureType);
    if (!m) return null;
    if (m.kind === 'dimensionless') return null;
    if (m.kind === 'monetary') return this.monetaryUnit;
    return this.unitForType(m.unitType, m.defaultSymbol);
  }

  /** The same for a unit-type token: the declared unit, the SI default when the file declares none, and `null` when
   *  the unit is not known and must not be shown as SI. */
  unitForType(unitType: string, defaultSymbol: string): ResolvedUnit | null {
    const declared = this.byType.get(unitType);
    return declared !== undefined ? declared : { symbol: defaultSymbol, siScale: 1.0 };
  }

  /** A declared unit whose scale could not be resolved is `undefined` here too. */
  resolvedForUnitType(unitType: string): ResolvedUnit | undefined {
    return this.byType.get(unitType) ?? undefined;
  }

  /** Whether the file says something about this kind that cannot be read, so that not even SI may be assumed for it. */
  isUnreadable(unitType: string): boolean {
    if (this.byType.get(unitType)) return false;
    return this.unreadable === 'rest' || this.unreadable.has(unitType);
  }

  monetary(): ResolvedUnit | null {
    return this.monetaryUnit;
  }

  get declaredCount(): number {
    return this.byType.size;
  }
}

const stated = new WeakMap<object, ProjectUnits>();

/**
 * State the units of a model whose own records cannot say them, such as one rebuilt from a shared room (#14923).
 * `extractProjectUnits` answers with these for that `entityIndex` from then on. A unit type missing in `known` counts
 * as not known, and never as SI; one that is `null` was declared, but cannot be read.
 */
export function declareProjectUnits(entityIndex: object, known: ReadonlyMap<string, ResolvedUnit | null>): void {
  const types = measureUnitTypes(), unreadable = new Set(types.filter((type) => known.get(type) === null));
  stated.set(entityIndex, new ProjectUnits(new Map(types.map((type) => [type, known.get(type) ?? null])), null, unreadable));
}

/** The units stated for this model, if any. */
export const declaredProjectUnits = (entityIndex: object): ProjectUnits | undefined => stated.get(entityIndex);
