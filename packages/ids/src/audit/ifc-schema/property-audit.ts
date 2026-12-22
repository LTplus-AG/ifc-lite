/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC schema cross-checks for IDS `<property>` facets.
 */

import {
  findDataType,
  findEntity,
  findPropertySet,
  getPropertySets,
  isEntitySubtypeOf,
  RESERVED_PSET_PREFIXES,
  type IfcSchemaVersion,
} from '@ifc-lite/data';
import type { IDSEntityFacet, IDSFacet } from '../../types.js';
import { formatAuditMessage } from '../messages.js';
import type { IDSAuditIssue } from '../types.js';
import { checkDataTypeMatch, checkRestrictionBase, checkSimpleValueLexical } from './datatype-check.js';
import { resolveEntityCandidates } from './entity-audit.js';

export async function auditPropertyFacet(
  facet: Extract<IDSFacet, { type: 'property' }>,
  version: IfcSchemaVersion,
  path: string,
  applicabilityEntity: IDSEntityFacet | undefined,
  issues: IDSAuditIssue[]
): Promise<void> {
  // Always cross-check the @dataType when present, even before pset
  // existence — an invalid IFC dataType is its own error class.
  if (facet.dataType && facet.dataType.type === 'simpleValue') {
    const dt = facet.dataType.value;
    if (dt) {
      const found = await findDataType(version, dt);
      if (!found) {
        const detail = { key: 'dataTypeUnknown', value: dt, version };
        issues.push({
          severity: 'error',
          code: 'E_IFC_DATATYPE_UNKNOWN',
          message: formatAuditMessage('dataTypeUnknown', detail),
          path: `${path}.dataType`,
          facetType: 'property',
          detail,
        });
      } else if (facet.value) {
        // Restriction-base compatibility (upstream Report 303): when a
        // <value> is set with an xs:restriction, its base must match the
        // dataType's backing type.
        checkRestrictionBase(
          facet.value,
          found.backingType,
          dt,
          `${path}.value`,
          issues
        );
        checkSimpleValueLexical(facet.value, found.backingType, dt, `${path}.value`, 'property', issues);
      }
    }
  }

  if (facet.propertySet.type !== 'simpleValue') return;
  const psetName = facet.propertySet.value;
  if (!psetName) return;
  const pset = await findPropertySet(version, psetName);

  // Reserved-prefix check: `Pset_*` and `Qto_*` are reserved for
  // buildingSMART-published sets. Mirrors `IdsProperty.cs` upstream.
  const isReserved = RESERVED_PSET_PREFIXES.some((p) => psetName.startsWith(p));
  if (!pset) {
    if (isReserved && (await canVerifyReservedSet(version, psetName))) {
      const key = psetName.startsWith('Qto_') ? 'qtoReservedPrefix' : 'psetReservedPrefix';
      const detail = { key, value: psetName, version };
      issues.push({
        severity: 'warning',
        code: 'W_IFC_PSET_RESERVED_PREFIX',
        message: formatAuditMessage(key, detail),
        path: `${path}.propertySet`,
        facetType: 'property',
        detail,
      });
    }
    return;
  }

  // Applicability cross-check: warn when the spec restricts applicability
  // to an entity that isn't on the pset's `applicableEntities` list (or
  // a subtype of one). Works for simpleValue entity names and for
  // pattern/enumeration constraints — in the latter case we resolve
  // candidate entity names by matching the constraint against the
  // schema's full entity list.
  if (applicabilityEntity && pset.applicableEntities.length > 0) {
    const candidates = await resolveEntityCandidates(
      applicabilityEntity,
      version
    );
    if (candidates.length > 0) {
      // Type/occurrence duality: a pset declared applicable to an
      // occurrence class (e.g. `IfcElement`) is equally applicable to that
      // class's companion *type* entity (`IfcElementType`) — IFC lets the
      // same pset attach to either the occurrence or its type, and a type
      // pset propagates to its occurrences. The standard validators honour
      // this. Without it, an IDS that targets type entities (e.g.
      // `IfcActuatorType`) with a standard element pset (e.g.
      // `Pset_ManufacturerTypeInformation`, whose `applicableEntities` is
      // just `IfcElement`) is wrongly flagged as inapplicable. (#1441)
      const applicable = await expandWithCompanionTypes(
        version,
        pset.applicableEntities
      );
      const anyMatches = (
        await Promise.all(
          candidates.map((c) => psetApplies(version, c, applicable))
        )
      ).some(Boolean);
      if (!anyMatches) {
        const label =
          candidates.length === 1 ? candidates[0] : `{${candidates.join(', ')}}`;
        const detail = { key: 'psetNotApplicable', pset: pset.name, entity: label, version };
        issues.push({
          severity: 'error',
          code: 'E_IFC_PSET_NOT_APPLICABLE',
          message: formatAuditMessage('psetNotApplicable', detail),
          path: `${path}.propertySet`,
          facetType: 'property',
          detail,
        });
      }
    }
  }

  if (facet.baseName.type === 'simpleValue') {
    const propName = facet.baseName.value;
    if (propName) {
      const prop = pset.properties.find((p) => p.name === propName);
      if (!prop) {
        const detail = { key: 'propertyNotInPset', property: propName, pset: pset.name, version };
        issues.push({
          severity: 'error',
          code: 'E_IFC_PROP_NOT_IN_PSET',
          message: formatAuditMessage('propertyNotInPset', detail),
          path: `${path}.baseName`,
          facetType: 'property',
          detail,
        });
      } else if (
        facet.dataType &&
        facet.dataType.type === 'simpleValue' &&
        facet.dataType.value
      ) {
        checkDataTypeMatch(
          prop,
          facet.dataType.value,
          path,
          pset.name,
          propName,
          issues
        );
      }
    }
  }
}

async function psetApplies(
  version: IfcSchemaVersion,
  entityName: string,
  applicable: readonly string[]
): Promise<boolean> {
  for (const candidate of applicable) {
    if (await isEntitySubtypeOf(version, entityName, candidate)) return true;
  }
  return false;
}

/**
 * Expand a pset's `applicableEntities` (always occurrence classes in the
 * buildingSMART data) with each class's companion *type* entity, so the
 * applicability check accepts an IDS that targets type entities.
 *
 * Standard psets list only the occurrence class — e.g.
 * `Pset_ManufacturerTypeInformation` → `["IfcElement"]` — yet IFC permits
 * attaching the same pset to the corresponding type (`IfcElementType` and
 * its subtypes), and many IDS specs do exactly that. Classes without a
 * type twin (e.g. `IfcSite`, `IfcMaterial`) contribute nothing. (#1441)
 *
 * IFC4+ entity rows carry an authoritative `typeEntity` link. IFC2X3 rows
 * omit it, so we fall back to the `<Occurrence>Type` naming convention —
 * but only when that type entity actually exists in the schema version,
 * so we never invent a non-existent class.
 */
async function expandWithCompanionTypes(
  version: IfcSchemaVersion,
  applicable: readonly string[]
): Promise<string[]> {
  const expanded = new Set<string>(applicable);
  for (const name of applicable) {
    const entity = await findEntity(version, name);
    if (!entity) continue;
    if (entity.typeEntity) {
      expanded.add(entity.typeEntity);
      continue;
    }
    const namedType = `${name}Type`;
    if (await findEntity(version, namedType)) expanded.add(namedType);
  }
  return [...expanded];
}

/** Memoised "does this schema version have any `Qto_*` set?" lookup. */
const quantitySetCoverage = new Map<IfcSchemaVersion, boolean>();

async function versionHasQuantitySets(
  version: IfcSchemaVersion
): Promise<boolean> {
  const cached = quantitySetCoverage.get(version);
  if (cached !== undefined) return cached;
  const sets = await getPropertySets(version);
  const has = sets.some((p) => p.name.startsWith('Qto_'));
  quantitySetCoverage.set(version, has);
  return has;
}

/**
 * Whether the reserved-prefix warning can be trusted for `name` in this
 * version — i.e. whether our schema tables are complete enough to assert
 * "this reserved name is not a known standard set".
 *
 * `Pset_*` coverage is complete across all versions. Quantity sets (`Qto_*`)
 * are not: the upstream IDS-Audit-tool data only enumerates them for IFC4X3,
 * so IFC2X3/IFC4 carry no `Qto_*` rows at all. Without that data we cannot
 * tell an authoring typo from a real standard set we simply do not have
 * (e.g. `Qto_SpaceBaseQuantities`, which is standard in IFC4), so suppressing
 * the warning is the honest choice rather than emitting a false positive.
 * Verifying `Qto_*` against an incomplete table caused #1442. We deliberately
 * do not backfill a synthesised per-version quantity-set list, since entity
 * existence alone cannot prove a set belongs to an earlier schema version.
 */
async function canVerifyReservedSet(
  version: IfcSchemaVersion,
  name: string
): Promise<boolean> {
  if (!name.startsWith('Qto_')) return true;
  return versionHasQuantitySets(version);
}
