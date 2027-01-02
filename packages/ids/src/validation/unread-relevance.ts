/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sound class-scoped relevance for unread STEP records.
 *
 * A standalone product/element class (e.g. `IFCDOOR`, `IFCWALLSTANDARDCASE`)
 * can only affect rules whose applicability (or `partOf` target) can match a
 * class in its IFC inheritance chain. Auxiliary/shared classes (relationships,
 * properties, quantities, materials, classifications, types/styles, units,
 * project/context, spatial containers, groups, assemblies, openings, ports,
 * resources) or unreadable/unknown classes (`null`) conservatively affect
 * every rule.
 */

import {
  getInheritanceChainAcrossSchemas,
  getInheritanceChainForEntity,
  getSchemaRegistryForVersion,
  resolveEntityNameAlias,
  type UnreadRecord,
} from '@ifc-lite/parser';
import { matchConstraint } from '../constraints/index.js';
import { rowsForOccurrence } from '../facets/ifc2x3-type-mapping.js';
import type { IDSConstraint, IDSEntityFacet, IDSFacet, IDSSpecification } from '../types.js';

/** Base classes whose instances can affect checks on OTHER entities. */
const AUXILIARY_BASE_CLASSES: ReadonlySet<string> = new Set([
  'IFCRELATIONSHIP',
  'IFCPROPERTYDEFINITION',
  'IFCPROPERTYABSTRACTION',
  'IFCPHYSICALQUANTITY',
  'IFCMATERIALDEFINITION',
  'IFCMATERIALLIST',
  'IFCMATERIALUSAGEDEFINITION',
  'IFCMATERIALPROPERTIES',
  'IFCMATERIALRELATIONSHIP',
  'IFCEXTERNALREFERENCE',
  'IFCEXTERNALINFORMATION',
  'IFCCLASSIFICATION',
  'IFCCLASSIFICATIONREFERENCE',
  'IFCTYPEOBJECT',
  'IFCNAMEDUNIT',
  'IFCDERIVEDUNIT',
  'IFCMONETARYUNIT',
  'IFCUNITASSIGNMENT',
  'IFCMEASUREWITHUNIT',
  'IFCCONTEXT',
  'IFCSPATIALELEMENT',
  'IFCSPATIALSTRUCTUREELEMENT',
  'IFCGROUP',
  'IFCSYSTEM',
  'IFCZONE',
  'IFCELEMENTASSEMBLY',
  'IFCGEOTECHNICALASSEMBLY',
  'IFCFEATUREELEMENT',
  'IFCPORT',
  'IFCVIRTUALELEMENT',
  'IFCREPRESENTATION',
  'IFCREPRESENTATIONCONTEXT',
  'IFCREPRESENTATIONITEM',
  'IFCPRODUCTREPRESENTATION',
  'IFCOBJECTPLACEMENT',
  'IFCOWNERHISTORY',
]);

const SCHEMA_VERSIONS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;
let schemaEntitiesByUpper: Array<Map<string, { name: string; parent?: string }>> | undefined;

function getSchemaEntitiesByUpper(): Array<Map<string, { name: string; parent?: string }>> {
  if (!schemaEntitiesByUpper) {
    schemaEntitiesByUpper = SCHEMA_VERSIONS.map((version) => {
      const map = new Map<string, { name: string; parent?: string }>();
      for (const entity of Object.values(getSchemaRegistryForVersion(version).entities)) {
        map.set(entity.name.toUpperCase(), entity);
      }
      return map;
    });
  }
  return schemaEntitiesByUpper;
}

const TRANSITIVE_ELEMENT_PARTOF_RELATIONS: ReadonlySet<string> = new Set([
  'IfcRelAggregates',
  'IfcRelNests',
  'IfcRelVoidsElement IfcRelFillsElement',
]);

/**
 * Returns the UPPERCASE inheritance lineage for a STEP type name unioned across
 * IFC2X3, IFC4, and IFC4X3, or an empty set when the class is unknown across
 * all bundled IFC schemas.
 */
export function unreadTypeLineage(entityType: string): ReadonlySet<string> {
  const upper = entityType.toUpperCase();
  const canonicalUpper = resolveEntityNameAlias(upper).toUpperCase();
  const chain = getInheritanceChainAcrossSchemas(upper);
  const ifc4Chain = getInheritanceChainForEntity(chain[0] ?? entityType);
  const lineage = new Set<string>();
  for (const cls of chain) lineage.add(cls.toUpperCase());
  for (const cls of ifc4Chain) lineage.add(cls.toUpperCase());
  for (const map of getSchemaEntitiesByUpper()) {
    let cursor = map.get(upper) ?? map.get(canonicalUpper);
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor.name)) {
      seen.add(cursor.name);
      lineage.add(cursor.name.toUpperCase());
      cursor = cursor.parent ? map.get(cursor.parent.toUpperCase()) : undefined;
    }
  }
  if (lineage.size === 0) return lineage;
  lineage.add(upper);
  // IFC4X3 renamed IfcBuildingElement -> IfcBuiltElement; include both aliases.
  if (lineage.has('IFCBUILTELEMENT')) lineage.add('IFCBUILDINGELEMENT');
  if (lineage.has('IFCBUILDINGELEMENT')) lineage.add('IFCBUILTELEMENT');
  return lineage;
}

/**
 * True only for standalone `IfcElement` classes that cannot alter facet checks
 * on disjoint entity classes. Unknown or auxiliary classes return false so
 * callers treat them conservatively as affecting every rule.
 */
export function isStandaloneElementClass(entityType: string): boolean {
  const lineage = unreadTypeLineage(entityType);
  if (lineage.size === 0 || !lineage.has('IFCELEMENT')) return false;
  for (const cls of lineage) {
    if (AUXILIARY_BASE_CLASSES.has(cls)) return false;
  }
  return true;
}

function constraintMatchesAnyClass(
  constraint: IDSConstraint,
  lineage: ReadonlySet<string>,
): boolean {
  for (const cls of lineage) {
    try {
      if (matchConstraint(constraint, cls, { caseInsensitive: true })) return true;
    } catch {
      // Unparseable or unsafe pattern: stay conservative.
      return true;
    }
  }
  return false;
}

function partOfFacetTargetsLineage(facet: IDSFacet, lineage: ReadonlySet<string>): boolean {
  if (facet.type !== 'partOf') return false;
  if (facet.anyRelation || TRANSITIVE_ELEMENT_PARTOF_RELATIONS.has(facet.relation)) return true;
  return !facet.entity || constraintMatchesAnyClass(facet.entity.name, lineage);
}

/**
 * True if an unread STEP record could change the verdict of `spec`.
 */
export function unreadRecordAffectsIdsSpec(
  record: UnreadRecord,
  spec: IDSSpecification,
  schemaVersion?: string,
): boolean {
  if (!record.entityType) return true;
  if (!isStandaloneElementClass(record.entityType)) return true;

  const baseLineage = unreadTypeLineage(record.entityType);
  const lineage = new Set<string>(baseLineage);
  // Mirror `entity-facet.ts`: IFC2X3 occurrence-type aliases apply ONLY to
  // IFC2X3 models and ONLY to the record's actual occurrence class, not ancestors.
  if ((schemaVersion ?? '').toUpperCase() === 'IFC2X3') {
    for (const row of rowsForOccurrence(record.entityType.toUpperCase())) {
      lineage.add(row.alias);
    }
  }

  for (const facet of spec.applicability.facets) {
    if (partOfFacetTargetsLineage(facet, lineage)) return true;
  }
  for (const req of spec.requirements) {
    if (partOfFacetTargetsLineage(req.facet, lineage)) return true;
  }

  const entityFacets = spec.applicability.facets.filter(
    (facet): facet is IDSEntityFacet => facet.type === 'entity',
  );
  if (entityFacets.length === 0) return true;

  return entityFacets.every((facet) => constraintMatchesAnyClass(facet.name, lineage));
}
