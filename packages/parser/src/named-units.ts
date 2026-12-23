/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * From a unit's name to the unit (#14672). The readers turn an `IfcUnit` into
 * the symbol they show (`mm`, `m²`, `°`); a writer that is handed that symbol,
 * or an IFC name such as `MILLIMETRE`, needs the way back: the file's own
 * record of that unit, or what to write when the file has none.
 *
 * A name is matched WHOLE and within one dimension, and two units that share a
 * name but not a scale are never chosen between.
 */

import type { IfcDataStore } from './columnar-parser.js';
import { propertyRecord } from './current-property-record.js';
import type { MetadataReadView } from './effective-metadata-record.js';
import { EntityExtractor } from './entity-extractor.js';
import { resolveUnitByRef, type UnitEntityReader } from './project-units.js';
import { conversionUnitSymbol, siUnitSymbolAndScale } from './project-units-symbols.js';
import { normalizeMapUnitName } from './source-project-length-unit.js';
import { SI_PREFIX_MULTIPLIERS } from './unit-extractor.js';

/** A unit with a fixed definition: an SI unit, or a conversion of one. */
export interface StandardUnit {
  /** `IfcUnitEnum` token, such as `LENGTHUNIT`. */
  unitType: string;
  symbol: string;
  siScale: number;
  /** The `IfcSIUnit`: the unit itself, or the one `conversion` is stated in. */
  si: { prefix: string | null; name: string };
  /** Set for an `IfcConversionBasedUnit`: one of it is `factor` of `si`. */
  conversion?: { name: string; factor: number };
}

/** A unit record of a file, as the readers resolve it. */
export interface FileUnit {
  id: number;
  /** `null` for a monetary unit, which has no `UnitType`. */
  unitType: string | null;
  symbol: string;
  siScale: number;
  siOffset?: number;
}

/** The unit a value is stated in: its name, and what is known of it. */
export interface UnitRequest {
  name: string;
  /** `IfcUnitEnum` token the value's measure needs; `null` for money; omitted when the measure does not say. */
  unitType?: string | null;
  /** SI factor, when the name was read from a record that gave one. */
  siScale?: number;
}

const SI_UNITS: ReadonlyArray<readonly [unitType: string, name: string]> = [
  ['LENGTHUNIT', 'METRE'], ['AREAUNIT', 'SQUARE_METRE'], ['VOLUMEUNIT', 'CUBIC_METRE'],
  ['MASSUNIT', 'GRAM'], ['TIMEUNIT', 'SECOND'], ['PLANEANGLEUNIT', 'RADIAN'],
  ['SOLIDANGLEUNIT', 'STERADIAN'], ['THERMODYNAMICTEMPERATUREUNIT', 'KELVIN'],
  ['THERMODYNAMICTEMPERATUREUNIT', 'DEGREE_CELSIUS'], ['ELECTRICCURRENTUNIT', 'AMPERE'],
  ['ELECTRICVOLTAGEUNIT', 'VOLT'], ['ELECTRICRESISTANCEUNIT', 'OHM'], ['ELECTRICCAPACITANCEUNIT', 'FARAD'],
  ['ELECTRICCHARGEUNIT', 'COULOMB'], ['ELECTRICCONDUCTANCEUNIT', 'SIEMENS'], ['POWERUNIT', 'WATT'],
  ['ENERGYUNIT', 'JOULE'], ['FORCEUNIT', 'NEWTON'], ['PRESSUREUNIT', 'PASCAL'], ['FREQUENCYUNIT', 'HERTZ'],
  ['INDUCTANCEUNIT', 'HENRY'], ['ILLUMINANCEUNIT', 'LUX'], ['LUMINOUSFLUXUNIT', 'LUMEN'],
  ['LUMINOUSINTENSITYUNIT', 'CANDELA'], ['MAGNETICFLUXUNIT', 'WEBER'], ['MAGNETICFLUXDENSITYUNIT', 'TESLA'],
  ['AMOUNTOFSUBSTANCEUNIT', 'MOLE'], ['ABSORBEDDOSEUNIT', 'GRAY'], ['DOSEEQUIVALENTUNIT', 'SIEVERT'],
  ['RADIOACTIVITYUNIT', 'BECQUEREL'],
];

const US_SURVEY_FOOT = 'US SURVEY FOOT';

/** Each name is one {@link conversionUnitSymbol} reads back as the same unit. */
const CONVERSION_UNITS: ReadonlyArray<readonly [
  unitType: string, name: string, factor: number, prefix: string | null, siName: string, aliases?: readonly string[],
]> = [
  ['LENGTHUNIT', 'INCH', 0.0254, null, 'METRE', ['INCHES']],
  ['LENGTHUNIT', 'FOOT', 0.3048, null, 'METRE', ['FEET']],
  ['LENGTHUNIT', US_SURVEY_FOOT, 1200 / 3937, null, 'METRE'],
  ['LENGTHUNIT', 'YARD', 0.9144, null, 'METRE'],
  ['LENGTHUNIT', 'MILE', 1609.344, null, 'METRE'],
  ['AREAUNIT', 'SQUARE INCH', 0.00064516, null, 'SQUARE_METRE', ['in²', 'SQUARE INCHES']],
  ['AREAUNIT', 'SQUARE FOOT', 0.09290304, null, 'SQUARE_METRE', ['ft²', 'SQUARE FEET']],
  ['AREAUNIT', 'SQUARE YARD', 0.83612736, null, 'SQUARE_METRE', ['yd²']],
  ['AREAUNIT', 'ACRE', 4046.8564224, null, 'SQUARE_METRE'],
  ['VOLUMEUNIT', 'CUBIC INCH', 0.000016387064, null, 'CUBIC_METRE', ['in³', 'CUBIC INCHES']],
  ['VOLUMEUNIT', 'CUBIC FOOT', 0.028316846592, null, 'CUBIC_METRE', ['ft³', 'CUBIC FEET']],
  ['VOLUMEUNIT', 'CUBIC YARD', 0.764554857984, null, 'CUBIC_METRE', ['yd³']],
  ['VOLUMEUNIT', 'LITRE', 0.001, null, 'CUBIC_METRE', ['l']],
  ['PLANEANGLEUNIT', 'DEGREE', Math.PI / 180, null, 'RADIAN', ['deg']],
  ['PLANEANGLEUNIT', 'GON', Math.PI / 200, null, 'RADIAN', ['GRAD']],
  ['MASSUNIT', 'POUND', 0.45359237, 'KILO', 'GRAM'],
  ['MASSUNIT', 'OUNCE', 0.028349523125, 'KILO', 'GRAM'],
  ['MASSUNIT', 'TONNE', 1000, 'KILO', 'GRAM'],
  ['FORCEUNIT', 'POUND-FORCE', 4.4482216152605, null, 'NEWTON'],
  ['FORCEUNIT', 'KIP', 4448.2216152605, null, 'NEWTON'],
  ['PRESSUREUNIT', 'PSI', 6894.757293168361, null, 'PASCAL'],
  ['PRESSUREUNIT', 'BAR', 100000, null, 'PASCAL'],
  ['ENERGYUNIT', 'BTU', 1055.05585262, null, 'JOULE'],
  ['TIMEUNIT', 'MIN', 60, null, 'SECOND', ['MINUTE']],
  ['TIMEUNIT', 'HOUR', 3600, null, 'SECOND'],
  ['TIMEUNIT', 'DAY', 86400, null, 'SECOND'],
];

/** Symbols differ by case (`Mg`, `mg`), so only their spellings are folded: `m²`, `m2`, `m^2`. */
const symbolKey = (text: string): string => text.trim()
  .replace(/²/g, '2').replace(/³/g, '3').replace(/\^(?=\d)/g, '').replace(/μ/g, 'µ');

/**
 * The words of a unit's name, or `null` for anything that is not plain words. A
 * rate, a product or a power (`l/s`, `N·m`, `m^2`) is a symbol and never a name,
 * and the words stay apart: `m in` and `bar s` are not a minute and two bars.
 */
const nameKey = (text: string): string | null => {
  const words = text.trim().toUpperCase();
  return /^[A-Z][A-Z _.-]*$/.test(words)
    ? words.replace(/[ _.-]+/g, ' ').trim().replace('METER', 'METRE').replace('LITER', 'LITRE') : null;
};

interface UnitTables { bySymbol: Map<string, StandardUnit[]>; byName: Map<string, StandardUnit[]> }
let tables: UnitTables | undefined;

function unitTables(): UnitTables {
  if (tables) return tables;
  const bySymbol = new Map<string, StandardUnit[]>();
  const byName = new Map<string, StandardUnit[]>();
  const add = (map: Map<string, StandardUnit[]>, key: string, unit: StandardUnit) => {
    const units = map.get(key);
    if (!units) map.set(key, [unit]);
    else if (!units.includes(unit)) units.push(unit);
  };
  /** Also as one word: `SQUAREMETRE`. An alias that is a symbol (`ft²`) is no name. */
  const addName = (name: string, unit: StandardUnit) => {
    const key = nameKey(name);
    if (key !== null) for (const spelling of new Set([key, key.replace(/ /g, '')])) add(byName, spelling, unit);
  };
  for (const [unitType, name] of SI_UNITS) {
    for (const prefix of [null, ...Object.keys(SI_PREFIX_MULTIPLIERS)]) {
      const resolved = siUnitSymbolAndScale(name, prefix)!;
      const unit: StandardUnit = { unitType, symbol: resolved.symbol, siScale: resolved.scale, si: { prefix, name } };
      add(bySymbol, symbolKey(unit.symbol), unit);
      addName(`${prefix ?? ''}${name}`, unit);
      if (prefix) addName(`${prefix} ${name}`, unit);
      // `SQUARE MILLIMETRE` as well as IFC's own `MILLI` + `SQUARE_METRE`.
      const power = /^(SQUARE|CUBIC)_(METRE)$/.exec(name);
      if (power && prefix) addName(`${power[1]} ${prefix}${power[2]}`, unit);
    }
  }
  for (const [unitType, name, factor, prefix, siName, aliases = []] of CONVERSION_UNITS) {
    const base = siUnitSymbolAndScale(siName, prefix)!;
    const symbol = conversionUnitSymbol(name);
    const unit: StandardUnit = {
      unitType, symbol, siScale: factor * base.scale, si: { prefix, name: siName }, conversion: { name, factor },
    };
    for (const alias of [symbol, ...aliases]) add(bySymbol, symbolKey(alias), unit);
    for (const alias of [name, ...aliases]) addName(alias, unit);
  }
  return tables = { bySymbol, byName };
}

/**
 * The standard unit a symbol (`mm`, `ft`) or a name (`MILLIMETRE`, `feet`)
 * stands for, or `null` when it names none, or several and `unitType` does not
 * decide (`T` is a tesla, `t` a tonne, and the two are never confused). A unit
 * made of several (`l/s`, `kN/m`) is none of them.
 */
export function standardUnit(name: string, unitType?: string): StandardUnit | null {
  const { bySymbol, byName } = unitTables();
  const one = (units: readonly StandardUnit[] | undefined): StandardUnit | null => {
    const fitting = units?.filter(unit => unitType === undefined || unit.unitType === unitType);
    return fitting?.length === 1 ? fitting[0] : null;
  };
  const symbol = one(bySymbol.get(symbolKey(name)));
  if (symbol) return symbol;
  // Re-ordered spellings of the US survey foot, `foot (US survey)`, are known to the map-unit reader.
  const survey = /^[A-Z _.,()-]+$/i.test(name) && normalizeMapUnitName(name) === US_SURVEY_FOOT;
  const key = survey ? US_SURVEY_FOOT : nameKey(name);
  if (key === null) return null;
  // One plural S of a word, not of an abbreviation: `ls` is no litre.
  return one(byName.get(key)) ?? (/[A-Z]{3}S$/.test(key) ? one(byName.get(key.slice(0, -1))) : null);
}

/** Records one unit may read within the budgeted walk, which does not count those that only exist in a session. */
const MAX_UNIT_RECORDS = 8192;
/** Records one unit may read past the walk's depth cap, as the native readers allow (#7353). */
const MAX_NESTED_UNIT_RECORDS = 512;

/**
 * Resolve one unit through `read`, within the bounds of the parsed-source walk (#7547). `nested` asks for one nested
 * deeper as well, within the native readers' limit; that is too slow for every unit of a file. A cycle, a longer
 * chain, a fan-out or a record that cannot be read leaves the unit unresolved: a unit never stops an export (#14672).
 */
export function resolveCurrentUnit(store: IfcDataStore, extractor: EntityExtractor, id: number, read: UnitEntityReader, nested = false): ReturnType<typeof resolveUnitByRef> {
  // @raw-entity-enumeration-ok unit records are read by id; `read` supplies their current attributes
  const index = { byId: { get: (ref: number) => store.entityIndex.byId.get(ref) ?? store.deferredEntityIndex?.get(ref) } };
  const resolve = (limit: number, budgeted: boolean) => {
    let reads = 0;
    return resolveUnitByRef(extractor, index, id, ref => {
      if (++reads > limit) return null;
      try {
        return read(ref);
      } catch {
        // swallow-ok: the unit stays unresolved, which every reader and writer of the value reports
        return null;
      }
    }, budgeted);
  };
  return resolve(MAX_UNIT_RECORDS, true) ?? (nested ? resolve(MAX_NESTED_UNIT_RECORDS, false) : null);
}

/** Resolve the unit records among `ids`, as `view` has them. A unit without a scale (`IfcContextDependentUnit`) is left out. */
export function readFileUnits(store: IfcDataStore, ids: Iterable<number>, view?: MetadataReadView): FileUnit[] {
  const extractor = new EntityExtractor(store.source);
  // @raw-entity-enumeration-ok unit records are read by id; `view` supplies their current attributes
  const index = { byId: { get: (id: number) => store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id) } };
  const units: FileUnit[] = [];
  for (const id of ids) {
    const entry = view ? resolveCurrentUnit(store, extractor, id, ref => propertyRecord(store, ref, view, extractor))
      : resolveUnitByRef(extractor, index, id);
    if (!entry || (entry.unitType === null) !== entry.monetary) continue;
    units.push({ id, unitType: entry.unitType, ...entry.resolved });
  }
  return units;
}

const sameScale = (a: number, b: number, tolerance = 1e-9): boolean => Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b));

/** Files round a factor to about seven digits; the US survey foot is 2e-6 off the foot and is not one. */
const ROUNDED_FACTOR = 1e-7;

/**
 * Whether `name` alone leads back to a unit of `siScale`. Not when it is the
 * name of a standard unit of another size: a file may call 0.3048006 m a `FOOT`.
 */
export function unitNameStatesScale(name: string, siScale: number, unitType?: string): boolean {
  const standard = standardUnit(name, unitType);
  return !standard || sameScale(standard.siScale, siScale, ROUNDED_FACTOR);
}

/**
 * The unit of `units` that `request` names. The name of a standard unit means
 * that unit, so a record that only shares the name and has another factor is
 * not it; `siScale` asks for the record of that size instead. Any other name is
 * the symbol the readers show. `'ambiguous'` when several fit and do not say
 * the same, `null` when none does.
 */
export function findFileUnit(units: readonly FileUnit[], request: UnitRequest): FileUnit | 'ambiguous' | null {
  const { name, unitType, siScale } = request;
  const eligible = units.filter(unit => (unitType === undefined || unit.unitType === unitType)
    && (siScale === undefined || sameScale(unit.siScale, siScale)));
  const wanted = symbolKey(name);
  if (wanted === '') return null;
  const standard = unitType === null ? null : standardUnit(name, unitType);
  let found = standard && siScale === undefined ? [] : eligible.filter(unit => symbolKey(unit.symbol) === wanted);
  if (!found.length && standard) {
    found = eligible.filter(unit => unit.unitType === standard.unitType && unit.siOffset === undefined
      && sameScale(unit.siScale, standard.siScale, ROUNDED_FACTOR)
      // A kelvin and a degree Celsius have the same scale and are not the same unit.
      && (standard.unitType !== 'THERMODYNAMICTEMPERATUREUNIT' || symbolKey(unit.symbol) === symbolKey(standard.symbol)));
  }
  if (!found.length) return null;
  const [first] = found;
  const agree = found.every(unit => unit.unitType === first.unitType && sameScale(unit.siScale, first.siScale)
    && unit.siOffset === first.siOffset)
    // Two currencies can share a symbol: the yen and the yuan.
    && (first.unitType !== null || found.length === 1);
  return agree ? first : 'ambiguous';
}
