/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import {
  assertParsedEntities, EntityExtractor, extractPropertiesOnDemand, extractQuantitiesOnDemand,
  getAttributeNamesForSchema, getAttributeTypeForSchema, getInheritanceChainAcrossSchemas,
  getUnreadRecords, measureUnit, resolveOwningIfcProjectId, type IfcDataStore,
} from '@ifc-lite/parser';
import type { IFCDataAccessor, IDSPropertyFacet } from '../types.js';
import { matchConstraint } from '../constraints/index.js';
import { evidence } from '../validation/evaluation-gaps.js';
import { PARTOF_REL_MAP } from './ancestors.js';
import { ownUnitOf } from './project-property.js';

interface PropertyGap {
  set?: string;
  name?: string;
  unitOnly?: boolean;
  reason: string;
}

// Same edge budget as the parser's complex quantity reader.
const MAX_MEMBER_REFERENCES = 4096;

function dimensioned(type?: string): boolean {
  return !!type && measureUnit(type)?.kind === 'typed';
}

/** Preserve evidence the value projection loses, including #42 versus 42.
 * Inspect only source records reached from a candidate, never arbitrary text. */
export function registerSourceEvidence(store: IfcDataStore, accessor: IFCDataAccessor): void {
  const assertReadable = () => assertParsedEntities(store, 'check');
  const unreadRecords = getUnreadRecords(store);
  // @raw-entity-enumeration-ok STEP evidence requires the original reference index
  if (!store.source?.length || !store.entityIndex?.byId) {
    evidence.set(accessor.getPropertySets, {
      propertyRisk: () => false,
      inspect: () => undefined,
      assertReadable,
      ...(unreadRecords.length ? { unreadRecords } : {}),
    });
    return;
  }
  const reader = new EntityExtractor(store.source);
  // @raw-entity-enumeration-ok resolve a single STEP reference, including deferred resource rows
  const ref = (id: number) => store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
  const related = (id: number, type: RelationshipType) =>
    store.relationships?.getRelated?.(id, type, 'inverse') ?? [];
  const missing = (id: number) => !ref(id);
  const reference = (id: number, index: number) => {
    const row = ref(id);
    if (!row || !reader.isReference(row, index)) return undefined;
    const target = reader.extractAttribute(row, index);
    return typeof target === 'number' ? target : undefined;
  };
  const brokenRef = (id: number, index: number) => {
    const target = reference(id, index);
    return target !== undefined && missing(target) ? target : undefined;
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

  // Complex children contribute to the named top-level member. Search each
  // reachable record once per root, without using the JS call stack. Charge
  // edges too, including repeated references in a wide list.
  function readMember(set: string, member: number, quantities: boolean): PropertyGap | undefined {
    const root = ref(member);
    if (!root) return { set, reason: `${set} refers to missing member #${member}.` };
    const gap = (detail: string): PropertyGap => {
      // Avoid decoding every property name on the ordinary, readable path.
      const label = reader.extractAttribute(root, 0);
      const name = typeof label === 'string' ? label : undefined;
      return { set, name, reason: `${set}.${name ?? '#' + member} ${detail}` };
    };
    const pending = [member];
    const seen = new Set<number>();
    let remaining = MAX_MEMBER_REFERENCES;
    let unit: number | undefined;
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const item = ref(id);
      if (!item) return gap(`refers to missing member #${id}.`);

      if (item.type === 'IFCCOMPLEXPROPERTY' || item.type === 'IFCPHYSICALCOMPLEXQUANTITY') {
        const children = reader.referencesInList(item, item.type === 'IFCCOMPLEXPROPERTY' ? 3 : 2);
        remaining -= children.length;
        if (remaining < 0) return gap('exceeds the complex member lookup limit.');
        for (const child of children) pending.push(child);
        continue;
      }

      // Only STEP reference tokens count. In particular a numerical measure
      // must never be interpreted as an express ID.
      const valueRef = (slot: number) =>
        brokenRef(id, slot) ?? reader.referencesInList(item, slot).find(missing);
      let value: number | undefined;
      switch (item.type) {
        case 'IFCPROPERTYSINGLEVALUE':
        case 'IFCPROPERTYLISTVALUE':
          value = valueRef(2);
          unit ??= brokenRef(id, 3);
          break;
        case 'IFCPROPERTYENUMERATEDVALUE': {
          value = valueRef(2);
          const enumeration = reference(id, 3);
          if (enumeration !== undefined) {
            const row = ref(enumeration);
            if (!row) value ??= enumeration;
            else if (row.type === 'IFCPROPERTYENUMERATION') unit ??= brokenRef(enumeration, 2);
          }
          break;
        }
        case 'IFCPROPERTYBOUNDEDVALUE':
          value = valueRef(2) ?? valueRef(3) ?? valueRef(5);
          unit ??= brokenRef(id, 4);
          break;
        case 'IFCPROPERTYREFERENCEVALUE':
          value = valueRef(3);
          break;
        case 'IFCPROPERTYTABLEVALUE':
          value = valueRef(2) ?? valueRef(3);
          unit ??= brokenRef(id, 5) ?? brokenRef(id, 6);
          break;
        default:
          if (quantities && item.type.startsWith('IFCQUANTITY')) {
            value = valueRef(3);
            unit ??= brokenRef(id, 2);
          }
      }
      // A missing value outweighs an unresolved unit anywhere in the group.
      if (value !== undefined) return gap(`refers to missing value #${value}.`);
    }
    if (unit !== undefined) return { ...gap(`refers to missing unit #${unit}.`), unitOnly: true };
    return undefined;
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
        for (const member of new Set(reader.referencesInList(row, quantities ? 5 : 4))) {
          const gap = readMember(set, member, quantities);
          if (gap) gaps.push(gap);
        }
      }
    }
    sets.set(id, gaps);
    return gaps;
  }

  const inherited = new Map<number, PropertyGap[]>();
  function readType(id: number): PropertyGap[] {
    const known = inherited.get(id);
    if (known) return known;
    const row = ref(id);
    // IfcTypeObject.HasPropertySets includes both property and quantity sets.
    const gaps = row ? [...new Set(reader.referencesInList(row, 5))].flatMap(readSet) : [];
    inherited.set(id, gaps);
    return gaps;
  }

  // The flat parser can emit Count = 0 for an unrelated entity. Only a
  // simple quantity can back a delivered measure, even inside a group.
  function sourceQuantityNames(id: number): Set<string> {
    const names = new Set<string>();
    const row = ref(id);
    if (row?.type !== 'IFCELEMENTQUANTITY') return names;

    const pending = reader.referencesInList(row, 5);
    const seen = new Set<number>();
    let remaining = MAX_MEMBER_REFERENCES - pending.length;
    if (remaining < 0) return names;
    while (pending.length) {
      const member = pending.pop()!;
      if (seen.has(member)) continue;
      seen.add(member);
      const item = ref(member);
      if (!item) continue;
      if (item.type === 'IFCPHYSICALCOMPLEXQUANTITY') {
        const children = reader.referencesInList(item, 2);
        remaining -= children.length;
        // Discard partial evidence if the walk cannot finish.
        if (remaining < 0) return new Set<string>();
        for (const child of children) pending.push(child);
      } else if (getInheritanceChainAcrossSchemas(item.type).includes('IfcPhysicalSimpleQuantity')) {
        const name = reader.extractAttribute(item, 0);
        if (typeof name === 'string' && name) names.add(name);
      }
    }
    return names;
  }

  // Mirror the bridge's occurrence-only readers. The merged accessor already
  // includes type members, which cannot be used as evidence of an override.
  function occurrenceSets(id: number) {
    const byName = new Map<string, Set<string>[]>();
    function add(set: string, names: Set<string>) {
      if (!set) return;
      const sets = byName.get(set);
      if (sets) sets.push(names);
      else byName.set(set, [names]);
    }

    const storedProperties = store.properties?.getForEntity?.(id);
    const properties = storedProperties?.length ? storedProperties : extractPropertiesOnDemand(store, id);
    for (const pset of properties) {
      if (pset.predefined) continue;
      const names = new Set<string>();
      for (const prop of pset.properties) {
        // An empty complex property can carry its UsageName as a fallback
        // value even though it has no members.
        if ('expressId' in prop && typeof prop.expressId === 'number') {
          const type = ref(prop.expressId)?.type;
          if (!type || !getInheritanceChainAcrossSchemas(type).includes('IfcProperty')) continue;
          if (type === 'IFCCOMPLEXPROPERTY' && (prop.value == null || prop.structure !== 'complex')) continue;
        }
        if (prop.name) names.add(prop.name);
      }
      add(pset.name, names);
    }

    const storedQuantities = store.quantities?.getForEntity?.(id);
    const quantities = storedQuantities?.length ? storedQuantities : extractQuantitiesOnDemand(store, id);
    for (const qset of quantities) {
      const valid = 'expressId' in qset && typeof qset.expressId === 'number'
        ? sourceQuantityNames(qset.expressId) : undefined;
      const names = new Set<string>();
      for (const { name } of qset.quantities) {
        if (!valid || valid.has(name)) names.add(name);
      }
      add(qset.name, names);
    }
    return byName;
  }

  const risks = new Map<number, PropertyGap[]>();
  function propertyGaps(id: number) {
    const known = risks.get(id);
    if (known) return known;
    const definitions = related(id, RelationshipType.DefinesByProperties);
    const gaps = definitions.flatMap(readSet);
    let own: ReturnType<typeof occurrenceSets> | undefined;
    for (const type of related(id, RelationshipType.DefinesByType)) {
      for (const gap of readType(type)) {
        const { set, name } = gap;
        if (set && name) {
          own ??= occurrenceSets(id);
          // Each same-named occurrence set inherits independently. Even one
          // without this exact member still exposes the broken type value.
          if (own.get(set)?.every(names => names.has(name))) continue;
        }
        gaps.push(gap);
      }
    }
    risks.set(id, gaps);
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
      if (gap.unitOnly && !facet.value) continue;
      if (gap.name ? !matchConstraint(facet.baseName, gap.name) : matches.length > 0) continue;
      return { expressId: id, reason: gap.reason };
    }
    if (reason && matches.some(p => p.value != null && dimensioned(p.dataType) && !ownUnitOf(p))) {
      return { expressId: null, reason };
    }
    return undefined;
  }

  evidence.set(accessor.getPropertySets, {
    assertReadable,
    ...(unreadRecords.length ? { unreadRecords } : {}),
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
