/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DERIVED, enumeration, int, list, type StepRecords, type StepToken } from './step-records.js';

type Unit = readonly [type: string, name: string, prefix?: string];

/** Metre, radian, square metre and cubic metre, which every file has. */
const ALWAYS: readonly Unit[] = [['LENGTHUNIT', 'METRE'], ['PLANEANGLEUNIT', 'RADIAN'], ['AREAUNIT', 'SQUARE_METRE'], ['VOLUMEUNIT', 'CUBIC_METRE']];
/** Units of the measures that only some files have, in the order they are written. */
const BY_MEASURE: ReadonlyMap<string, Unit> = new Map<string, Unit>([
  ['IfcMassMeasure', ['MASSUNIT', 'GRAM', 'KILO']], ['IfcPowerMeasure', ['POWERUNIT', 'WATT']],
  ['IfcThermodynamicTemperatureMeasure', ['THERMODYNAMICTEMPERATUREUNIT', 'KELVIN']], ['IfcPressureMeasure', ['PRESSUREUNIT', 'PASCAL']],
  ['IfcElectricVoltageMeasure', ['ELECTRICVOLTAGEUNIT', 'VOLT']], ['IfcElectricCurrentMeasure', ['ELECTRICCURRENTUNIT', 'AMPERE']],
  ['IfcTimeMeasure', ['TIMEUNIT', 'SECOND']],
]);
const FLOW = 'IfcVolumetricFlowRateMeasure';

/** The units of a project. Which of them it has is known once everything else is written. */
export class Units {
  private readonly used = new Set<string>();
  private readonly assignment: ReturnType<StepRecords['reserve']>;

  constructor(private readonly records: StepRecords) {
    this.assignment = records.reserve('IfcUnitAssignment');
  }

  get reference(): StepToken {
    return this.assignment.reference;
  }

  /** Say that a value of this data type is in the file. */
  use(measure: string): void {
    this.used.add(measure);
  }

  finish(): void {
    const { records, used } = this;
    const base = ALWAYS.map(unit => this.si(unit));
    const others = new Map([...BY_MEASURE].filter(([measure]) => used.has(measure)).map(([measure, unit]) => [measure, this.si(unit)]));
    const element = (Unit: StepToken, exponent: number): StepToken => records.add('IfcDerivedUnitElement', { Unit, Exponent: int(exponent) });
    const flow = used.has(FLOW) ? [records.add('IfcDerivedUnit', {
      Elements: list([element(base[3], 1), element(others.get('IfcTimeMeasure') ?? this.si(['TIMEUNIT', 'SECOND']), -1)]),
      UnitType: enumeration('VOLUMETRICFLOWRATEUNIT'),
    })] : [];
    this.assignment.write({ Units: list([...base, ...others.values(), ...flow]) });
  }

  private si([type, name, prefix]: Unit): StepToken {
    return this.records.add('IfcSIUnit', {
      Dimensions: DERIVED, UnitType: enumeration(type), Prefix: prefix === undefined ? undefined : enumeration(prefix), Name: enumeration(name),
    });
  }
}
