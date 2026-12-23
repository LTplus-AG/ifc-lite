/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getEntitiesIfc4Express, getEntitiesIfc4x3, type IfcEntityInfo } from '@ifc-lite/data';

/** The two targets of the export mapping: IFC4 ADD2 TC1 and IFC4.3 ADD2. */
export type ExportSchemaName = 'IFC4' | 'IFC4X3';

/** What the export asks of a target schema. */
export interface TargetSchema {
  readonly name: ExportSchemaName;
  entity(name: string): IfcEntityInfo | undefined;
  /** Whether `name` is `ancestor` or below it. */
  isA(name: string, ancestor: string): boolean;
  /** The entity that occurrences of a class are written as, `undefined` when the export may not write one. */
  occurrenceEntity(className: string): IfcEntityInfo | undefined;
  /** The class that is written for one the documentation deprecates: another that it names, or the class itself. */
  writtenForDeprecated(className: string): string | undefined;
  /** The entity that types occurrences of a class, `undefined` without one that can be written. */
  typeEntity(className: string): IfcEntityInfo | undefined;
}

/** Classes that the documentation of both schemas deprecates and the validation service takes. */
const TOLERATED = new Set(['IfcDistributionElement', 'IfcFurnishingElement']);
/**
 * Classes that IFC4.3 deprecates, with the one class its documentation names instead. For `IfcCivilElement` it names
 * a choice. IFC4 deprecates the `StandardCase` classes alone, which are written as their base.
 */
const DEPRECATED_4X3: ReadonlyMap<string, string | undefined> = new Map([
  ['IfcCivilElement', undefined], ['IfcElectricDistributionBoard', 'IfcDistributionBoard'],
]);
/** Classes that both schemas deprecate as the class of an element, though not as the parent of a more exact one. */
const TOO_GENERAL = new Set([
  'IfcFlowFitting', 'IfcFlowSegment', 'IfcFlowTerminal', 'IfcFlowController', 'IfcFlowMovingDevice', 'IfcFlowStorageDevice',
  'IfcFlowTreatmentDevice', 'IfcEnergyConversionDevice',
]);

const schemas = new Map<ExportSchemaName, TargetSchema>();

function build(name: ExportSchemaName): TargetSchema {
  const entities = new Map((name === 'IFC4' ? getEntitiesIfc4Express() : getEntitiesIfc4x3()).map(entity => [entity.name, entity]));
  const entity = (key: string): IfcEntityInfo | undefined => entities.get(key);
  const isA = (key: string, ancestor: string): boolean => {
    for (let at = entity(key); at; at = at.parent === undefined ? undefined : entity(at.parent)) if (at.name === ancestor) return true;
    return false;
  };
  const replacementOf = (className: string): string | undefined =>
    name === 'IFC4X3' ? DEPRECATED_4X3.get(className.replace(/Type$/, '')) : undefined;
  const occurrenceEntity = (className: string): IfcEntityInfo | undefined => {
    const base = replacementOf(className) ?? className.replace(/StandardCase$/, '');
    const found = isA(base, 'IfcElement') ? entity(base) : undefined;
    return found?.abstract || TOO_GENERAL.has(base) || (name === 'IFC4X3' && DEPRECATED_4X3.has(base)) ? undefined : found;
  };
  return {
    name, entity, isA, occurrenceEntity,
    writtenForDeprecated: className => replacementOf(className) ?? (TOLERATED.has(className.replace(/Type$/, '')) ? className : undefined),
    typeEntity(className) {
      const base = occurrenceEntity(className.replace(/Type$/, ''));
      const type = base && entity(`${base.name}Type`);
      return type?.abstract ? undefined : type;
    },
  };
}

export function targetSchema(name: ExportSchemaName): TargetSchema {
  let schema = schemas.get(name);
  if (!schema) schemas.set(name, schema = build(name));
  return schema;
}
