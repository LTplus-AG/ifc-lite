/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The units a model's project declares, as the merge compares them. Twin of
 * `rust/export/src/merged/declared_units.rs`.
 *
 * Not the parser's `ProjectUnits`: that reader takes a conversion factor given
 * in another conversion-based unit (`GON` as 0.9 `DEGREE`) at face value, and
 * does not say which unit it could not resolve.
 */

import { EntityExtractor, extractProjectUnits, SI_PREFIX_MULTIPLIERS, type IfcDataStore } from '@ifc-lite/parser';
import { stepContentKey } from './merged-content-key.js';

export interface DeclaredUnit {
  /** In SI, or NaN when the name is all there is to compare. */
  scale: number;
  /** Uppercased; empty when the record has none. A derived unit without a readable scale goes by its content key. */
  name: string;
}

/** By `UnitType` token, and an `IfcMonetaryUnit` by {@link CURRENCY}. The first declaration of a type counts. */
export type DeclaredUnits = ReadonlyMap<string, DeclaredUnit>;

export const CURRENCY = 'MONETARYUNIT';

/** Longer conversion chains, and cyclic ones, are unresolved. */
const MAX_CHAIN = 16;

/** SI unit names whose prefix is raised to a power, or whose own scale is not 1. */
const PREFIX_POWER: Readonly<Record<string, number>> = { SQUARE_METRE: 2, CUBIC_METRE: 3 };
const GRAM_IN_KILOGRAMS = 1e-3;

const token = (value: unknown): string => (typeof value === 'string' ? value.replace(/\./g, '').trim().toUpperCase() : '');
const usable = (scale: number | undefined): number => (scale !== undefined && Number.isFinite(scale) && scale > 0 ? scale : NaN);

type ReadEntity = (id: unknown) => { type: string; attributes: readonly unknown[] } | null;

function siScale(attributes: readonly unknown[]): number {
  const [prefix, name] = [token(attributes[2]), token(attributes[3])];
  const base = name === 'GRAM' ? GRAM_IN_KILOGRAMS : 1;
  // Kelvin and degrees Celsius share a scale but not a zero.
  return name === '' || name === 'DEGREE_CELSIUS' ? NaN
    : base * (prefix === '' ? 1 : SI_PREFIX_MULTIPLIERS[prefix] ?? NaN) ** (PREFIX_POWER[name] ?? 1);
}

/** The SI scale of a conversion-based unit, following the units its factor is given in. */
function conversionScale(read: ReadEntity, attributes: readonly unknown[], depth = 0): number {
  const factor = read(attributes[3]);
  if (depth >= MAX_CHAIN || factor?.type.toUpperCase() !== 'IFCMEASUREWITHUNIT') return NaN;
  const typed = factor.attributes[0];
  const value = Array.isArray(typed) && typed.length === 2 ? typed[1] : typed;
  const unit = read(factor.attributes[1]);
  if (typeof value !== 'number' || !unit) return NaN;
  switch (unit.type.toUpperCase()) {
    case 'IFCSIUNIT': return usable(value) * siScale(unit.attributes);
    case 'IFCCONVERSIONBASEDUNIT': return usable(value) * conversionScale(read, unit.attributes, depth + 1);
    default: return NaN;
  }
}

export function readDeclaredUnits({ source, entityIndex }: IfcDataStore): DeclaredUnits {
  const declared = new Map<string, DeclaredUnit>();
  if (!source) return declared;
  const extractor = new EntityExtractor(source);
  const read: ReadEntity = id => {
    // @raw-entity-enumeration-ok MergedExporter reads a reparsed effective STEP snapshot, so its source units are current
    const ref = typeof id === 'number' ? entityIndex.byId.get(id) : undefined;
    return ref ? extractor.extractEntity(ref) : null;
  };
  const text = (id: number): string | undefined => {
    // @raw-entity-enumeration-ok the same snapshot's records
    const ref = entityIndex.byId.get(id);
    return ref && source.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength);
  };
  // @raw-entity-enumeration-ok the same snapshot's own project
  const project = read(entityIndex.byType.get('IFCPROJECT')?.[0]);
  const members = read(project?.attributes[8])?.attributes[0];
  if (!Array.isArray(members)) return declared;
  const parsed = extractProjectUnits(source, entityIndex);

  for (const member of members) {
    const unit = read(member);
    if (!unit) continue;
    const { attributes } = unit;
    let unitType = token(attributes[1]);
    let scale = NaN;
    let name = token(attributes[2]);
    switch (unit.type.toUpperCase()) {
      case 'IFCMONETARYUNIT':
        [unitType, name] = [CURRENCY, token(attributes[0])];
        break;
      case 'IFCSIUNIT':
        [scale, name] = [siScale(attributes), token(attributes[3])];
        break;
      case 'IFCCONVERSIONBASEDUNIT':
        scale = conversionScale(read, attributes);
        break;
      case 'IFCDERIVEDUNIT':
        // The table's entry is the first of this type, and so is the one kept here.
        scale = usable(parsed.resolvedForUnitType(unitType)?.siScale);
        name = Number.isNaN(scale) ? stepContentKey(text(member) ?? '', text) ?? '' : '';
        break;
      case 'IFCCONVERSIONBASEDUNITWITHOFFSET':
      case 'IFCCONTEXTDEPENDENTUNIT':
        break;
      default:
        continue;
    }
    if (unitType !== '' && !declared.has(unitType)) declared.set(unitType, { scale: usable(scale), name });
  }
  return declared;
}
