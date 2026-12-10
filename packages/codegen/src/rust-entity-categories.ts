/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared entity categorization and enum-tag ordering for Rust codegen.
 *
 * `IfcType` variants are emitted in category order (not raw EXPRESS file order);
 * keeping the ordering function here lets both `rust-generator.ts` and
 * standalone `generateTypeNameParser(schema)` assign identical `u16` enum tags.
 */

import type { EntityDefinition, ExpressSchema } from './generator-schema.js';
import { getInheritanceChain } from './generator-schema.js';

/** Categorize entities for organized Rust enum / type-id output. */
export function categorizeEntities(
  schema: ExpressSchema,
): Record<string, EntityDefinition[]> {
  const categories: Record<string, EntityDefinition[]> = {
    'Spatial Structure': [],
    'Building Elements': [],
    Openings: [],
    MEP: [],
    'Geometry Representations': [],
    'Geometry Primitives': [],
    Profiles: [],
    Curves: [],
    Surfaces: [],
    Relationships: [],
    Properties: [],
    Materials: [],
    'Presentation & Style': [],
    'Core & Common': [],
    Other: [],
  };

  for (const entity of schema.entities) {
    const name = entity.name;
    const chain = getInheritanceChain(entity, schema);

    if (
      name.includes('Site') ||
      name.includes('Building') ||
      name.includes('Storey') ||
      name.includes('Space') ||
      name.includes('Project') ||
      chain.includes('IfcSpatialStructureElement')
    ) {
      categories['Spatial Structure'].push(entity);
    } else if (
      chain.includes('IfcBuildingElement') ||
      name.includes('Wall') ||
      name.includes('Slab') ||
      name.includes('Beam') ||
      name.includes('Column')
    ) {
      categories['Building Elements'].push(entity);
    } else if (
      name.includes('Door') ||
      name.includes('Window') ||
      name.includes('Opening')
    ) {
      categories['Openings'].push(entity);
    } else if (
      name.includes('Pipe') ||
      name.includes('Duct') ||
      name.includes('Cable') ||
      chain.includes('IfcDistributionElement')
    ) {
      categories['MEP'].push(entity);
    } else if (
      name.includes('Representation') ||
      name.includes('Shape') ||
      name.includes('GeometricSet')
    ) {
      categories['Geometry Representations'].push(entity);
    } else if (
      name.includes('Solid') ||
      name.includes('Brep') ||
      name.includes('Boolean') ||
      name.includes('Csg') ||
      name.includes('FaceSet')
    ) {
      categories['Geometry Primitives'].push(entity);
    } else if (name.includes('Profile')) {
      categories['Profiles'].push(entity);
    } else if (
      name.includes('Curve') ||
      name.includes('Polyline') ||
      name.includes('Circle') ||
      name.includes('Ellipse') ||
      name.includes('Line') ||
      name.includes('Spline')
    ) {
      categories['Curves'].push(entity);
    } else if (name.includes('Surface') || name.includes('Plane')) {
      categories['Surfaces'].push(entity);
    } else if (name.startsWith('IfcRel')) {
      categories['Relationships'].push(entity);
    } else if (
      name.includes('Property') ||
      name.includes('Quantity') ||
      name.includes('Value')
    ) {
      categories['Properties'].push(entity);
    } else if (name.includes('Material')) {
      categories['Materials'].push(entity);
    } else if (
      name.includes('Style') ||
      name.includes('Colour') ||
      name.includes('Presentation')
    ) {
      categories['Presentation & Style'].push(entity);
    } else if (
      name.includes('Root') ||
      name.includes('Object') ||
      name.includes('Product') ||
      name.includes('Element') ||
      name.includes('Resource')
    ) {
      categories['Core & Common'].push(entity);
    } else {
      categories['Other'].push(entity);
    }
  }

  for (const key of Object.keys(categories)) {
    if (categories[key].length === 0) {
      delete categories[key];
    }
  }

  return categories;
}

/** Build the UPPERCASE entity name -> `IfcType` `u16` tag map in enum variant order. */
export function buildEntityTagMap(schema: ExpressSchema): Map<string, number> {
  const tagByUpper = new Map<string, number>();
  let tag = 0;
  for (const entities of Object.values(categorizeEntities(schema))) {
    for (const entity of entities) {
      tagByUpper.set(entity.name.toUpperCase(), tag++);
    }
  }
  return tagByUpper;
}
