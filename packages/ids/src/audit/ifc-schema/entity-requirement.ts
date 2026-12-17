/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Entity-name checks that need more than one facet (IDS-007).
 *
 * - IDS entity names are upper case (`IFCWALL`); `IfcWall` names nothing
 *   (corpus: entity/invalid-entities_must_be_specified_as_uppercase_strings).
 * - An entity facet in the requirements is checked against the elements the
 *   applicability selects, by exact class (IDS 1.0 entity facets do not match
 *   subclasses). When no class the requirement admits is one the
 *   applicability admits, every applicable element fails, so the
 *   specification can only ever fail (corpus: entity/invalid-an_entity_not_
 *   matching_the_specified_class_should_fail, …_subclasses_are_not_considered_
 *   as_matching, …_as_a_xsd_regex_pattern_1_2, …_as_an_enumeration_3_3).
 */

import type { IfcSchemaVersion } from '@ifc-lite/data';
import type { IDSEntityFacet } from '../../types.js';
import { formatAuditMessage } from '../messages.js';
import type { IDSAuditIssue } from '../types.js';

export type EntityResolver = (facet: IDSEntityFacet, version: IfcSchemaVersion) => Promise<string[]>;

/** Literal entity names (simple value or enumeration) must be written in upper case. */
export function auditEntityNameCase(facet: IDSEntityFacet, path: string, issues: IDSAuditIssue[]): void {
  const names = facet.name.type === 'simpleValue' ? [facet.name.value]
    : facet.name.type === 'enumeration' ? facet.name.values
      : [];
  for (const name of names) {
    if (!name || name === name.toUpperCase()) continue;
    const detail = { key: 'entityNameCase', value: name, expected: name.toUpperCase() };
    issues.push({
      severity: 'error',
      code: 'E_IFC_ENTITY_CASE',
      message: formatAuditMessage('entityNameCase', detail),
      path: `${path}.name`,
      facetType: 'entity',
      detail,
    });
  }
}

export async function auditEntityRequirement(
  requirement: IDSEntityFacet,
  applicability: IDSEntityFacet | undefined,
  version: IfcSchemaVersion,
  resolve: EntityResolver,
  path: string,
  issues: IDSAuditIssue[],
): Promise<void> {
  if (!applicability) return;
  const [applicable, required] = await Promise.all([resolve(applicability, version), resolve(requirement, version)]);
  // An unresolvable side (bad pattern, unknown schema) proves nothing.
  if (applicable.length === 0 || required.length === 0) return;
  const admitted = new Set(required.map((name) => name.toUpperCase()));
  if (applicable.some((name) => admitted.has(name.toUpperCase()))) return;
  const detail = {
    key: 'entityRequirementImpossible',
    required: preview(required),
    applicable: preview(applicable),
    version,
  };
  issues.push({
    severity: 'error',
    code: 'E_IFC_ENTITY_IMPOSSIBLE',
    message: formatAuditMessage('entityRequirementImpossible', detail),
    path: `${path}.name`,
    facetType: 'entity',
    detail,
  });
}

function preview(names: readonly string[]): string {
  const shown = names.slice(0, 5).map((n) => n.toUpperCase()).join(', ');
  return names.length > 5 ? `${shown}, … ${names.length - 5} more` : shown;
}
