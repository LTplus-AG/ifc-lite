/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  getEntitiesIfc2x3,
  getEntitiesIfc4Express,
  getEntitiesIfc4x3,
  getNonEntityTypeNamesUpper,
  resolveSchemaEntityAttributeNames,
  type IfcEntityInfo,
} from '@ifc-lite/data';
import { describe, expect, it } from 'vitest';
import { resolveEffectiveEntityRecord } from './effective-entity-record.js';
import { getAllAttributesForEntity, getEntityMetadata, getSchemaRegistry } from './generated/schema-registry.js';
import { getSchemaRegistryForVersion, type SchemaVersionWithRegistry } from './generated/schema-registry-by-version.js';
import {
  ENTITY_NAME_ALIASES,
  getAttributeNamesAcrossSchemas,
  getAttributeNamesForSchema,
  getInheritanceChain,
  isInstantiable,
  isKnownType,
  isQueryableObjectType,
  normalizeIfcTypeName,
  resolveAttributeNamesForSchema,
  resolveEntityNameAlias,
} from './ifc-schema.js';

const VERSIONS: readonly SchemaVersionWithRegistry[] = ['IFC2X3', 'IFC4', 'IFC4X3'];

const DATA_TABLES: Record<SchemaVersionWithRegistry, () => readonly IfcEntityInfo[]> = {
  IFC2X3: getEntitiesIfc2x3,
  IFC4: getEntitiesIfc4Express,
  IFC4X3: getEntitiesIfc4x3,
};

function buildDataUnion(): {
  union: Map<string, IfcEntityInfo>;
  nonEntities: Set<string>;
} {
  const union = new Map<string, IfcEntityInfo>();
  for (const version of VERSIONS) {
    for (const entity of DATA_TABLES[version]()) {
      union.set(entity.name.toUpperCase(), entity);
    }
  }
  const pin = getSchemaRegistry();
  const nonEntities = new Set<string>([
    ...getNonEntityTypeNamesUpper(),
    ...Object.keys(pin.types).map((name) => name.toUpperCase()),
    ...Object.keys(pin.enums).map((name) => name.toUpperCase()),
    ...Object.keys(pin.selects).map((name) => name.toUpperCase()),
  ]);
  return { union, nonEntities };
}

function dataInheritanceChain(union: Map<string, IfcEntityInfo>, type: string): string[] {
  const upper = type.toUpperCase();
  const canonical = resolveEntityNameAlias(type);
  const start = union.get(canonical.toUpperCase());
  if (!start) return [];
  const chain: string[] = [];
  const seen = new Set<string>();
  if (Object.hasOwn(ENTITY_NAME_ALIASES, upper)) chain.push(type);
  let cursor: IfcEntityInfo | undefined = start;
  while (cursor && !seen.has(cursor.name)) {
    chain.push(cursor.name);
    seen.add(cursor.name);
    cursor = cursor.parent ? union.get(cursor.parent.toUpperCase()) : undefined;
  }
  return chain;
}

describe('parser schema helpers match @ifc-lite/data entity tables without bundling them', () => {
  it('matches isKnownType, isInstantiable, normalizeIfcTypeName, inheritance, and union attributes for every entity', () => {
    const { union, nonEntities } = buildDataUnion();
    const realEntityCount = [...union.keys()].filter((upper) => !nonEntities.has(upper)).length;
    expect(realEntityCount).toBeGreaterThan(950);

    for (const [upper, info] of union) {
      const isRealEntity = !nonEntities.has(upper);
      const expectedKnown = isRealEntity || getEntityMetadata(upper) !== undefined;
      expect(isKnownType(upper), `isKnownType(${upper})`).toBe(expectedKnown);
      expect(isKnownType(info.name), `isKnownType(${info.name})`).toBe(expectedKnown);

      const expectedInstantiable = isRealEntity
        ? !info.abstract
        : (getEntityMetadata(upper) ? !getEntityMetadata(upper)!.isAbstract : false);
      expect(isInstantiable(upper), `isInstantiable(${upper})`).toBe(expectedInstantiable);

      const expectedName = isRealEntity
        ? info.name
        : (getEntityMetadata(upper)?.name ?? upper);
      expect(normalizeIfcTypeName(upper), `normalizeIfcTypeName(${upper})`).toBe(expectedName);

      if (isRealEntity) {
        const expectedChain = dataInheritanceChain(union, upper);
        expect(getInheritanceChain(upper), `getInheritanceChain(${upper})`).toEqual(expectedChain);
        const expectedQueryable = expectedChain.includes('IfcObjectDefinition') && !expectedChain.includes('IfcTypeObject');
        expect(isQueryableObjectType(upper), `isQueryableObjectType(${upper})`).toBe(expectedQueryable);
      } else {
        expect(getInheritanceChain(upper), `non-entity getInheritanceChain(${upper})`).toEqual([]);
      }

      const pinnedAttrs = getAllAttributesForEntity(upper).map((attr) => attr.name);
      const expectedUnionAttrs = pinnedAttrs.length > 0 ? pinnedAttrs : [...info.attributes];
      expect(getAttributeNamesAcrossSchemas(upper), `getAttributeNamesAcrossSchemas(${upper})`).toEqual(expectedUnionAttrs);
    }

    for (const alias of Object.keys(ENTITY_NAME_ALIASES)) {
      expect(getInheritanceChain(alias), `alias chain ${alias}`).toEqual(dataInheritanceChain(union, alias));
      const canonical = resolveEntityNameAlias(alias);
      const expectedAttrs = [...(union.get(canonical.toUpperCase())?.attributes ?? [])];
      expect(getAttributeNamesAcrossSchemas(alias), `alias attrs ${alias}`).toEqual(expectedAttrs);
    }
  });

  it.each([undefined, 'IFC2X3', 'IFC4', 'IFC4X3', 'IFC5'] as const)(
    'matches resolveAttributeNamesForSchema and getAttributeNamesForSchema for schema=%s',
    (schema) => {
      const { union, nonEntities } = buildDataUnion();
      const family: SchemaVersionWithRegistry | undefined =
        schema === 'IFC2X3' || schema === 'IFC4' || schema === 'IFC4X3' ? schema : undefined;
      const registry = family ? getSchemaRegistryForVersion(family) : undefined;
      const registryByUpper = new Map(
        registry ? Object.entries(registry.entities).map(([name, meta]) => [name.toUpperCase(), meta] as const) : [],
      );

      for (const upper of union.keys()) {
        let expected: string[] | undefined;
        const regMeta = registryByUpper.get(upper);
        if (regMeta?.allAttributes) {
          expected = regMeta.allAttributes.map((attr) => attr.name);
        } else if (getEntityMetadata(upper)) {
          expected = getAllAttributesForEntity(upper).map((attr) => attr.name);
        } else if (!nonEntities.has(upper)) {
          const bundled = resolveSchemaEntityAttributeNames(upper, family);
          expected = bundled ? [...bundled] : undefined;
        }
        expect(resolveAttributeNamesForSchema(upper, schema), `${String(schema)}:${upper}`).toEqual(expected);
        expect(getAttributeNamesForSchema(upper, schema), `get ${String(schema)}:${upper}`).toEqual(expected ?? []);
      }
    },
  );

  it.each(VERSIONS)('matches PredefinedType retype domain for every %s entity', (version) => {
    const schemaEntities = DATA_TABLES[version]();
    const ifc4ByUpper = new Map(getEntitiesIfc4Express().map((entity) => [entity.name.toUpperCase(), entity.predefinedTypes] as const));
    const versionByUpper = new Map(schemaEntities.map((entity) => [entity.name.toUpperCase(), entity.predefinedTypes] as const));

    let checked = 0;
    for (const entity of schemaEntities) {
      const targetNames = resolveAttributeNamesForSchema(entity.name, version);
      if (!targetNames) continue;
      const predefinedIdx = targetNames.indexOf('PredefinedType');
      if (predefinedIdx < 0) continue;

      const domain = versionByUpper.get(entity.name.toUpperCase()) ?? ifc4ByUpper.get(entity.name.toUpperCase());
      if (!domain) continue;
      checked++;

      const source = { type: 'IfcRoot', attributes: ["'0'", null, "'n'", null] };
      for (const symbol of domain) {
        const validRecord = resolveEffectiveEntityRecord(
          source,
          { retype: entity.name, predefinedType: symbol, named: [], positional: [] },
          version,
        );
        expect(validRecord.attributes[predefinedIdx], `${version}:${entity.name}:${symbol}`).toBe(`.${symbol}.`);
      }

      const unknownRecord = resolveEffectiveEntityRecord(
        source,
        { retype: entity.name, predefinedType: '__NOT_IN_DOMAIN__', named: [], positional: [] },
        version,
      );
      expect(unknownRecord.attributes[predefinedIdx], `${version}:${entity.name}:unknown`).toBe('.USERDEFINED.');

      const carriedSource = {
        type: entity.name,
        attributes: targetNames.map((_, index) => (index === predefinedIdx ? '.__STALE_ENUM__.' : null)),
      };
      const clearedRecord = resolveEffectiveEntityRecord(
        carriedSource,
        { retype: entity.name, named: [], positional: [] },
        version,
      );
      expect(clearedRecord.attributes[predefinedIdx], `${version}:${entity.name}:cleared`).toBeNull();
    }
    expect(checked).toBeGreaterThan(80);
  });
});
