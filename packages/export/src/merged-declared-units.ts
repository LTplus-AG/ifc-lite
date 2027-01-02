/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The units a model's project declares, as the merge compares them. Twin of
 * `rust/export/src/merged/declared_units.rs`.
 *
 * Not the parser's `ProjectUnits`: that reader takes a conversion factor given
 * in another conversion-based unit (`GON` as 0.9 `DEGREE`, a foot as 12 inches)
 * at face value, and does not say which unit it could not resolve.
 */

import { EntityExtractor, SI_PREFIX_MULTIPLIERS, type IfcDataStore } from '@ifc-lite/parser';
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

/** The bounds of core's `UnitWalk`: the units on one path, and the records read for one declared unit. */
const MAX_PATH = 16;
const MAX_READS = 256;

/** SI unit names whose prefix is raised to a power. */
const PREFIX_POWER: Readonly<Record<string, number>> = { SQUARE_METRE: 2, CUBIC_METRE: 3 };
const GRAM_IN_KILOGRAMS = 1e-3;

const nameOf = (value: unknown): string => (typeof value === 'string' ? value.trim().toUpperCase() : '');
/** An enumeration value, without the dots it is written between. */
const token = (value: unknown): string => nameOf(value).replace(/^\.|\.$/g, '');
const usable = (scale: number): number => (Number.isFinite(scale) && scale > 0 ? scale : NaN);

type ReadEntity = (id: unknown) => { type: string; attributes: readonly unknown[] } | null;

function siScale(attributes: readonly unknown[]): number {
  const [prefix, name] = [token(attributes[2]), token(attributes[3])];
  const base = name === 'GRAM' ? GRAM_IN_KILOGRAMS : 1;
  return name === '' ? NaN : base * (prefix === '' ? 1 : SI_PREFIX_MULTIPLIERS[prefix] ?? NaN) ** (PREFIX_POWER[name] ?? 1);
}

/**
 * The SI scale of a unit, following the units it is made of: a square foot as
 * 0.0929 metres to the power of 2. NaN when any of them cannot be read, or when
 * the file's references run in a circle or past the bounds.
 */
function unitScale(readAny: ReadEntity, declared: unknown): number {
  const path = new Set<unknown>();
  let reads = 0;
  const read: ReadEntity = id => (++reads > MAX_READS ? null : readAny(id));

  const conversionScale = ([, , , factorId]: readonly unknown[]): number => {
    const factor = read(factorId);
    if (factor?.type.toUpperCase() !== 'IFCMEASUREWITHUNIT') return NaN;
    const typed = factor.attributes[0];
    const value = Array.isArray(typed) && typed.length === 2 && typeof typed[0] === 'string' && /^IFC[A-Z0-9_]+$/i.test(typed[0]) ? typed[1] : typed;
    return typeof value === 'number' ? usable(value) * scaleOf(factor.attributes[1]) : NaN;
  };
  const derivedScale = ([elements]: readonly unknown[]): number => {
    if (!Array.isArray(elements) || elements.length === 0) return NaN;
    let product = 1;
    for (const id of elements) {
      const [unit, exponent] = read(id)?.attributes ?? [];
      const scale = typeof exponent === 'number' ? scaleOf(unit) : NaN;
      if (Number.isNaN(scale)) return NaN;
      product *= scale ** (exponent as number);
    }
    return product;
  };
  const scaleOf = (id: unknown): number => {
    if (path.has(id) || path.size >= MAX_PATH) return NaN;
    const unit = read(id);
    if (!unit) return NaN;
    path.add(id);
    const type = unit.type.toUpperCase();
    const scale = type === 'IFCSIUNIT' ? siScale(unit.attributes)
      : type === 'IFCCONVERSIONBASEDUNIT' ? conversionScale(unit.attributes)
      : type === 'IFCDERIVEDUNIT' ? derivedScale(unit.attributes) : NaN;
    path.delete(id);
    return scale;
  };
  return usable(scaleOf(declared));
}

/** The units of each project of the model: an already merged file can have several. The first is the one its length scale comes from. */
export function readDeclaredUnits({ source, entityIndex }: IfcDataStore): [DeclaredUnits, ...DeclaredUnits[]] {
  if (!source) return [new Map()];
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
  // @raw-entity-enumeration-ok the same snapshot's own projects
  const [first, ...others] = entityIndex.byType.get('IFCPROJECT') ?? [];
  const unitsOf = (project: number | undefined) => projectUnits(read(read(project)?.attributes[8])?.attributes[0], read, text);
  return [unitsOf(first), ...others.map(unitsOf)];
}

function projectUnits(members: unknown, read: ReadEntity, text: (id: number) => string | undefined): DeclaredUnits {
  const declared = new Map<string, DeclaredUnit>();
  if (!Array.isArray(members)) return declared;
  for (const member of members) {
    const unit = read(member);
    if (!unit) continue;
    const { attributes } = unit;
    let unitType = token(attributes[1]);
    let scale = NaN;
    let name = nameOf(attributes[2]);
    switch (unit.type.toUpperCase()) {
      case 'IFCMONETARYUNIT':
        [unitType, name] = [CURRENCY, token(attributes[0])];
        break;
      case 'IFCSIUNIT':
        name = token(attributes[3]);
        // Kelvin and degrees Celsius share a scale but not a zero.
        scale = name === 'DEGREE_CELSIUS' ? NaN : unitScale(read, member);
        break;
      case 'IFCCONVERSIONBASEDUNIT':
        scale = unitScale(read, member);
        break;
      case 'IFCDERIVEDUNIT':
        scale = unitScale(read, member);
        name = Number.isNaN(scale) ? stepContentKey(text(member) ?? '', text) ?? '' : '';
        break;
      case 'IFCCONVERSIONBASEDUNITWITHOFFSET':
      case 'IFCCONTEXTDEPENDENTUNIT':
        break;
      default:
        continue;
    }
    if (unitType !== '' && !declared.has(unitType)) declared.set(unitType, { scale, name });
  }
  return declared;
}
