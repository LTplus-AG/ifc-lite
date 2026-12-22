/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC schema cross-checks for IDS `<partOf>` facets.
 */

import {
  findEntity,
  getPartOfRelations,
  isEntitySubtypeOf,
  type IfcSchemaVersion,
} from '@ifc-lite/data';
import type { IDSEntityFacet, IDSFacet } from '../../types.js';
import { formatAuditMessage } from '../messages.js';
import type { IDSAuditIssue } from '../types.js';
import { auditPredefinedType } from './entity-audit.js';

export async function auditPartOfFacet(
  facet: Extract<IDSFacet, { type: 'partOf' }>,
  version: IfcSchemaVersion,
  path: string,
  applicabilityEntity: IDSEntityFacet | undefined,
  issues: IDSAuditIssue[]
): Promise<void> {
  const relations = await getPartOfRelations(version);
  // The parser normalises unrecognised relations to a fallback enum
  // value; when it does, it preserves the original string in
  // `rawRelation`. Prefer the raw value for cross-checking so we can
  // flag bogus inputs.
  const probe = facet.rawRelation ?? facet.relation;
  const probeUpper = probe.toUpperCase();
  const relation = relations.find((r) => r.relation === probeUpper);
  // No relation (IDS 1.0, #7401): any part-of relation qualifies, so an
  // entity or member passes when one of them admits it.
  const candidates = facet.anyRelation ? relations : relation ? [relation] : [];
  const relationLabel = facet.anyRelation ? 'any partOf relation' : facet.relation;
  if (candidates.length === 0) {
    const detail = { key: 'partOfRelationInvalid', value: probe, version };
    issues.push({
      severity: 'error',
      code: 'E_IFC_PARTOF_RELATION',
      message: formatAuditMessage('partOfRelationInvalid', detail),
      path: `${path}.relation`,
      facetType: 'partOf',
      detail,
    });
    return;
  }
  if (
    facet.entity &&
    facet.entity.name.type === 'simpleValue' &&
    facet.entity.name.value
  ) {
    const name = facet.entity.name.value;
    const entity = await findEntity(version, name);
    if (!entity) {
      const detail = { key: 'partOfEntityUnknown', value: name, version };
      issues.push({
        severity: 'error',
        code: 'E_IFC_PARTOF_ENTITY',
        message: formatAuditMessage('partOfEntityUnknown', detail),
        path: `${path}.entity.name`,
        facetType: 'partOf',
        detail,
      });
      return;
    }
    // Upstream (`PartOfRelationInformation`) further constrains the
    // partOf entity to be a subtype of the relation's `owner`. Apply
    // that too — it's the most useful signal for catching e.g.
    // "IFCRELCONTAINEDINSPATIALSTRUCTURE on an IfcWindow" mistakes.
    const ownerName = [...new Set(candidates.map((r) => r.owner))].join('" or "');
    const ok = await anySubtypeOf(version, entity.name, candidates.map((r) => r.owner));
    if (!ok) {
      const key = facet.anyRelation ? 'partOfOwnerInvalidAny' : 'partOfOwnerInvalid';
      const detail = {
        key,
        value: entity.name,
        required: ownerName,
        relation: relationLabel,
        version,
      };
      issues.push({
        severity: 'error',
        code: 'E_IFC_PARTOF_ENTITY',
        message: formatAuditMessage(key, detail),
        path: `${path}.entity.name`,
        facetType: 'partOf',
        detail,
      });
    }
    await auditPredefinedType(facet.entity, entity, version, `${path}.entity.predefinedType`, issues);
  }
  // The applicability entity (the "thing we're filtering on") must be a
  // subtype of the relation's `member` constraint, e.g. an
  // `IfcRelNests` requirement only makes sense if the applicability
  // entity is itself an `IfcObjectDefinition`.
  if (
    applicabilityEntity &&
    applicabilityEntity.name.type === 'simpleValue' &&
    applicabilityEntity.name.value
  ) {
    const appName = applicabilityEntity.name.value;
    const memberName = [...new Set(candidates.map((r) => r.member))].join('" or "');
    const memberOk = await anySubtypeOf(version, appName, candidates.map((r) => r.member));
    if (!memberOk) {
      const key = facet.anyRelation ? 'partOfMemberInvalidAny' : 'partOfMemberInvalid';
      const detail = {
        key,
        applicability: appName,
        required: memberName,
        relation: relationLabel,
        version,
      };
      issues.push({
        severity: 'error',
        code: 'E_IFC_PARTOF_ENTITY',
        message: formatAuditMessage(key, detail),
        path: `${path}.relation`,
        facetType: 'partOf',
        detail,
      });
    }
  }
}

async function anySubtypeOf(
  version: IfcSchemaVersion,
  name: string,
  supertypes: readonly string[]
): Promise<boolean> {
  for (const supertype of supertypes) {
    if (await isEntitySubtypeOf(version, name, supertype)) return true;
  }
  return false;
}
