/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StringTable } from './string-table.js';

// Keep positive IDs for STEP unit entities and -1 for no unit. IFCX spells
// a literal unit symbol rather than referring to an IFC entity.
export function literalUnitId(symbol: string, strings: StringTable): number {
  return -2 - strings.intern(symbol);
}

/** The measures of IFC, without `Ifc` and `Measure`, by the symbol of their SI unit. The parser's `measureUnit` has the same pairs. */
const SI_UNIT_MEASURES: Readonly<Record<string, string>> = {
  m: 'LENGTH POSITIVELENGTH NONNEGATIVELENGTH',
  'm²': 'AREA',
  'm³': 'VOLUME SECTIONMODULUS',
  kg: 'MASS',
  s: 'TIME',
  rad: 'PLANEANGLE POSITIVEPLANEANGLE',
  sr: 'SOLIDANGLE',
  K: 'THERMODYNAMICTEMPERATURE',
  A: 'ELECTRICCURRENT',
  V: 'ELECTRICVOLTAGE',
  'Ω': 'ELECTRICRESISTANCE',
  F: 'ELECTRICCAPACITANCE',
  C: 'ELECTRICCHARGE',
  S: 'ELECTRICCONDUCTANCE',
  W: 'POWER SOUNDPOWER',
  J: 'ENERGY',
  N: 'FORCE',
  Pa: 'PRESSURE MODULUSOFELASTICITY SHEARMODULUS SOUNDPRESSURE',
  Hz: 'FREQUENCY',
  H: 'INDUCTANCE',
  lx: 'ILLUMINANCE',
  lm: 'LUMINOUSFLUX',
  cd: 'LUMINOUSINTENSITY',
  Wb: 'MAGNETICFLUX',
  T: 'MAGNETICFLUXDENSITY',
  mol: 'AMOUNTOFSUBSTANCE',
  Gy: 'ABSORBEDDOSE',
  Sv: 'DOSEEQUIVALENT',
  Bq: 'RADIOACTIVITY',
  'm³/s': 'VOLUMETRICFLOWRATE',
  'kg/s': 'MASSFLOWRATE',
  'kg/m³': 'MASSDENSITY IONCONCENTRATION',
  'kg/m': 'MASSPERLENGTH',
  'm/s': 'LINEARVELOCITY',
  'm/s²': 'ACCELERATION',
  'rad/s': 'ANGULARVELOCITY',
  '1/s': 'ROTATIONALFREQUENCY INTEGERCOUNTRATE',
  'N·m': 'TORQUE',
  'N/m': 'LINEARFORCE LINEARSTIFFNESS',
  'N/m²': 'PLANARFORCE MODULUSOFLINEARSUBGRADEREACTION',
  'N·m/rad': 'ROTATIONALSTIFFNESS',
  'W/(m²·K)': 'THERMALTRANSMITTANCE THERMALADMITTANCE',
  'W/(m·K)': 'THERMALCONDUCTIVITY',
  'm²·K/W': 'THERMALRESISTANCE',
  '1/K': 'THERMALEXPANSIONCOEFFICIENT',
  'J/(kg·K)': 'SPECIFICHEATCAPACITY',
  'W/m²': 'HEATFLUXDENSITY',
  'J/kg': 'HEATINGVALUE',
  'Pa·s': 'DYNAMICVISCOSITY',
  'm²/s': 'KINEMATICVISCOSITY MOISTUREDIFFUSIVITY',
  'm⁴': 'MOMENTOFINERTIA',
  'm⁵': 'SECTIONALAREAINTEGRAL',
  'm⁶': 'WARPINGCONSTANT',
  'N·m²': 'WARPINGMOMENT',
  'N·m/m': 'LINEARMOMENT',
  'kg/m²': 'AREADENSITY',
  '1/m': 'CURVATURE',
  'kg/mol': 'MOLECULARWEIGHT',
  'kg/(s·m·Pa)': 'VAPORPERMEABILITY',
  'm³/kg': 'ISOTHERMALMOISTURECAPACITY',
  'K/m': 'TEMPERATUREGRADIENT',
  'K/s': 'TEMPERATURERATEOFCHANGE',
  dB: 'SOUNDPOWERLEVEL SOUNDPRESSURELEVEL',
  'N/m³': 'MODULUSOFSUBGRADEREACTION',
  'N/rad': 'MODULUSOFROTATIONALSUBGRADEREACTION',
  'kg·m²': 'ROTATIONALMASS',
  'cd/lm': 'LUMINOUSINTENSITYDISTRIBUTION',
};
const SI_UNIT_OF_MEASURE: ReadonlyMap<string, string> = new Map(Object.entries(SI_UNIT_MEASURES).flatMap(([symbol, measures]) =>
  measures.split(' ').map((measure) => [`IFC${measure}MEASURE`, symbol] as const)));

/**
 * Whether a number of this measure with this unit, as an IFCX file states it, is an SI value already.
 * Any other pair has no size here: a length in `s` is a mistake, and what `ft` means only the file it came from knows.
 */
export function isSiUnitOf(dataType: string | undefined, symbol: string): boolean {
  return dataType !== undefined && SI_UNIT_OF_MEASURE.get(dataType.toUpperCase()) === symbol;
}

export function readLiteralUnit(id: number | undefined, strings: StringTable): string | undefined {
  return id !== undefined && id <= -2 ? strings.get(-2 - id) : undefined;
}
