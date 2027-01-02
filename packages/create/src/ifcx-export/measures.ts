/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** IFC data types of the value types of ifcx-param, and which of them a standard property may have for a value. */

import type { ExportValue } from '@ifc-lite/ifcx';

export type ValueKind = ExportValue['kind'];

/** The type of a value in a set of the export. */
export const MEASURES: Readonly<Record<ValueKind, string>> = {
  length: 'IfcLengthMeasure', angle: 'IfcPlaneAngleMeasure', area: 'IfcAreaMeasure', volume: 'IfcVolumeMeasure',
  mass: 'IfcMassMeasure', power: 'IfcPowerMeasure', temperatureDifference: 'IfcThermodynamicTemperatureMeasure',
  pressure: 'IfcPressureMeasure', time: 'IfcTimeMeasure', voltage: 'IfcElectricVoltageMeasure',
  current: 'IfcElectricCurrentMeasure', volumetricFlow: 'IfcVolumetricFlowRateMeasure', dimensionless: 'IfcReal',
  integer: 'IfcInteger', boolean: 'IfcBoolean', string: 'IfcLabel', enum: 'IfcLabel', reference: 'IfcLabel',
};

type Takes = (value: number) => boolean;
const any: Takes = () => true;
const positive: Takes = value => value > 0;

/** The data types of a standard property that take a value of a kind, with the rule its number has to meet. */
export const TAKES: Readonly<Partial<Record<ValueKind, Readonly<Record<string, Takes>>>>> = {
  length: { IfcLengthMeasure: any, IfcPositiveLengthMeasure: positive, IfcNonNegativeLengthMeasure: value => value >= 0 },
  angle: { IfcPlaneAngleMeasure: any, IfcPositivePlaneAngleMeasure: positive },
  ...Object.fromEntries((['area', 'volume', 'mass', 'power', 'pressure', 'time', 'voltage', 'current', 'volumetricFlow'] as const)
    .map(kind => [kind, { [MEASURES[kind]]: any }])),
  // A temperature is no difference of two, so that kind takes none.
  dimensionless: {
    IfcReal: any, IfcRatioMeasure: any, IfcPositiveRatioMeasure: positive, IfcNormalisedRatioMeasure: value => value >= 0 && value <= 1,
  },
  integer: { IfcInteger: any, IfcCountMeasure: any },
  boolean: { IfcBoolean: any, IfcLogical: any },
  string: { IfcText: any, IfcLabel: any, IfcIdentifier: any },
  enum: { IfcText: any, IfcLabel: any },
};
