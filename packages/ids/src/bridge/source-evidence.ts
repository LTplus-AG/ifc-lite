/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import {
  EntityExtractor, getAttributeNamesForSchema, getAttributeTypeForSchema,
  measureUnit, resolveOwningIfcProjectId, type IfcDataStore,
} from '@ifc-lite/parser';
import type { IFCDataAccessor, IDSPropertyFacet } from '../types.js';
import { matchConstraint } from '../constraints/index.js';
import { evidence } from '../validation/evaluation-gaps.js';
import { PARTOF_REL_MAP } from './ancestors.js';
import { ownUnitOf } from './project-property.js';

interface PropertyGap {
  set?: string;
  name?: string;
  reason: string;
}

function dimensioned(type?: string): boolean {
  return !!type && measureUnit(type)?.kind === 'typed';
}

/** Preserve evidence the value projection loses, including #42 versus 42.
 * Inspect only source records reached from a candidate, never arbitrary text. */
export function registerSourceEvidence(store: IfcDataStore, accessor: IFCDataAccessor): void {
  // @raw-entity-enumeration-ok STEP evidence requires the original reference index
  if (!store.source?.length || !store.entityIndex?.byId) return;
  const reader = new EntityExtractor(store.source);
  // @raw-entity-enumeration-ok resolve a single STEP reference, including deferred resource rows
  const ref = (id: number) => store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
  const related = (id: number, type: RelationshipType) =>
    store.relationships?.getRelated?.(id, type, 'inverse') ?? [];
  const missing = (id: number) => !ref(id);
  const brokenRef = (id: number, index: number) => {
    const row = ref(id);
    if (!row || !reader.isReference(row, index)) return undefined;
    const target = reader.extractAttribute(row, index);
    return typeof target === 'number' && missing(target) ? target : undefined;
  };

  // @raw-entity-enumeration-ok project units are source metadata, not the candidate population
  const projects = store.entityIndex.byType?.get('IFCPROJECT') ?? [];
  const units = new Map<number, string | undefined>();
  function projectGap(id: number) {
    const project = projects.length > 1
      ? resolveOwningIfcProjectId(store.entityIndex, store.relationships, id) ?? projects[0]
      : projects[0];
    if (project === undefined) return undefined;
    if (!units.has(project)) {
      const target = brokenRef(project, 8);
      units.set(project, target === undefined ? undefined : `IfcProject.UnitsInContext refers to missing #${target}.`);
    }
    return units.get(project);
  }

  const sets = new Map<number, PropertyGap[]>();
  function readSet(id: number): PropertyGap[] {
    const known = sets.get(id);
    if (known) return known;
    const gaps: PropertyGap[] = [];
    const row = ref(id);
    if (!row) gaps.push({ reason: `Property definition #${id} is missing.` });
    else if (row.type === 'IFCPROPERTYSET' || row.type === 'IFCELEMENTQUANTITY') {
      const quantities = row.type === 'IFCELEMENTQUANTITY';
      const set = reader.extractAttribute(row, 2);
      if (typeof set === 'string') {
        for (const member of reader.referencesInList(row, quantities ? 5 : 4)) {
          const item = ref(member);
          if (!item) {
            gaps.push({ set, reason: `${set} refers to missing member #${member}.` });
            continue;
          }
          const unit = quantities ? brokenRef(member, 2)
            : item.type === 'IFCPROPERTYSINGLEVALUE' ? brokenRef(member, 3) : undefined;
          if (unit === undefined) continue;
          const name = reader.extractAttribute(item, 0);
          if (typeof name === 'string') {
            gaps.push({ set, name, reason: `${set}.${name} refers to missing unit #${unit}.` });
          }
        }
      }
    }
    sets.set(id, gaps);
    return gaps;
  }

  const risks = new Map<number, PropertyGap[]>();
  function propertyGaps(id: number) {
    let gaps = risks.get(id);
    if (!gaps) {
      const definitions = related(id, RelationshipType.DefinesByProperties);
      gaps = definitions.flatMap(readSet);
      risks.set(id, gaps);
    }
    return gaps;
  }

  function property(id: number, facet: IDSPropertyFacet, cached: IFCDataAccessor) {
    const gaps = propertyGaps(id);
    const reason = facet.value && projectGap(id);
    if (!gaps.length && !reason) return undefined;
    const matches = cached.getPropertySets(id)
      .filter(s => matchConstraint(facet.propertySet, s.name))
      .flatMap(s => s.properties.filter(p => matchConstraint(facet.baseName, p.name)));
    for (const gap of gaps) {
      if (gap.set && !matchConstraint(facet.propertySet, gap.set)) continue;
      if (gap.name ? !facet.value || !matchConstraint(facet.baseName, gap.name) : matches.length > 0) continue;
      return { expressId: id, reason: gap.reason };
    }
    if (reason && matches.some(p => p.value != null && dimensioned(p.dataType) && !ownUnitOf(p))) {
      return { expressId: null, reason };
    }
    return undefined;
  }

  evidence.set(accessor.getPropertySets, {
    propertyRisk: id => propertyGaps(id).length > 0 || !!projectGap(id),
    inspect(id, facet, cached) {
      switch (facet.type) {
        case 'entity': return undefined;
        case 'property': return property(id, facet, cached);
        case 'attribute': {
          const row = ref(id);
          if (!row) return undefined;
          const names = getAttributeNamesForSchema(row.type, store.schemaVersion);
          for (const [index, name] of names.entries()) {
            if (!matchConstraint(facet.name, name, { caseInsensitive: true })) continue;
            const target = brokenRef(id, index);
            if (target !== undefined) return { expressId: id, reason: `${name} refers to missing #${target}.` };
            const reason = facet.value && projectGap(id);
            if (reason && dimensioned(getAttributeTypeForSchema(row.type, name, store.schemaVersion))
              && typeof cached.getAttribute(id, name) === 'number') return { expressId: null, reason };
          }
          return undefined;
        }
        case 'material':
        case 'classification':
        case 'partOf': {
          const edges = facet.type === 'material' ? [RelationshipType.AssociatesMaterial]
            : facet.type === 'classification' ? [RelationshipType.AssociatesClassification]
            : facet.anyRelation ? Object.values(PARTOF_REL_MAP).flat() : PARTOF_REL_MAP[facet.relation];
          for (const edge of edges) {
            const target = related(id, edge).find(missing);
            if (target !== undefined) return { expressId: id, reason: `${facet.type} refers to missing #${target}.` };
          }
          return undefined;
        }
      }
    },
  });
}
