/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC schema cross-checks for IDS `<entity>` facets and candidate resolution.
 */

import {
  findEntity,
  type IfcEntityInfo,
  type IfcSchemaVersion,
} from '@ifc-lite/data';
import { assertGuardedRegexPattern, UnsafeRegexPatternError } from '@ifc-lite/regex-guard';
import type { IDSConstraint, IDSEntityFacet } from '../../types.js';
import { formatAuditMessage } from '../messages.js';
import type { IDSAuditIssue } from '../types.js';
import { rowForAlias, rowsForOccurrence } from '../../facets/ifc2x3-type-mapping.js';
import { auditEntityNameCase } from './entity-requirement.js';

export async function auditEntityFacet(
  facet: IDSEntityFacet,
  version: IfcSchemaVersion,
  path: string,
  issues: IDSAuditIssue[]
): Promise<void> {
  auditEntityNameCase(facet, path, issues);
  if (facet.name.type !== 'simpleValue') {
    // Pattern / enumeration / bounds: cross-check is impossible without
    // resolving every match, so we skip — a regex like `IFC.*` is valid.
    return;
  }
  const name = facet.name.value;
  if (!name) return;

  // IFC2X3 has no IfcAirTerminal & co.: the IDS occurrence/type mapping
  // table lets a facet name the IFC4 class, matched through its IFC2X3
  // type object, whose predefined types are then the ones that apply.
  const mapped = version === 'IFC2X3' ? rowForAlias(name.toUpperCase()) : undefined;
  const entity = await findEntity(version, mapped ? mapped.typeEntity : name);
  if (!entity) {
    const detail = { key: 'entityUnknown', value: name, version };
    issues.push({
      severity: 'error',
      code: 'E_IFC_ENTITY_UNKNOWN',
      message: formatAuditMessage('entityUnknown', detail),
      path: `${path}.name`,
      facetType: 'entity',
      detail,
    });
    return;
  }
  await auditPredefinedType(facet, entity, version, `${path}.predefinedType`, issues);
}

/**
 * A predefinedType constraint needs a PredefinedType somewhere IDS looks
 * for one (IDS-008): on the entity, or on its type object (IFC2X3 IfcWall
 * has none, IfcWallType does). IFC2X3's IfcInventory has neither (only
 * `InventoryType`), so a predefinedType on it can never match (corpus:
 * partof/invalid-a_group_predefined_type_must_match_exactly_1_2, listing
 * IFC2X3 and IFC4). Generic IFC2X3 occurrences typed through the IDS
 * mapping table (IfcFlowTerminal, …) are left alone.
 */
export async function auditPredefinedType(
  facet: IDSEntityFacet,
  entity: IfcEntityInfo,
  version: IfcSchemaVersion,
  path: string,
  issues: IDSAuditIssue[]
): Promise<void> {
  if (!facet.predefinedType) return;
  if (entity.predefinedTypes.length > 0) {
    checkPredefinedType(facet.predefinedType, entity, version, path, issues);
    return;
  }
  const typeObject = await findEntity(version, `${entity.name}Type`);
  if (typeObject && typeObject.predefinedTypes.length > 0) {
    checkPredefinedType(facet.predefinedType, typeObject, version, path, issues);
    return;
  }
  if (typeObject || rowsForOccurrence(entity.name.toUpperCase()).length > 0) return;
  const detail = { key: 'predefinedTypeUnsupported', entity: entity.name, version };
  issues.push({
    severity: 'error',
    code: 'E_IFC_PREDEF_TYPE_INVALID',
    message: formatAuditMessage('predefinedTypeUnsupported', detail),
    path,
    facetType: 'entity',
    detail,
  });
}

function checkPredefinedType(
  c: IDSConstraint,
  entity: IfcEntityInfo,
  version: IfcSchemaVersion,
  path: string,
  issues: IDSAuditIssue[]
): void {
  // A USERDEFINED-capable enum accepts any value: IDS matches it against
  // ObjectType / ElementType / ProcessType when PredefinedType is
  // USERDEFINED (corpus: entity/pass-a_predefined_type_may_specify_a_user_
  // defined_*_type, pass-restrictions_can_be_specified_for_the_predefined_type_*).
  const userDefined = entity.predefinedTypes.includes('USERDEFINED');
  const valid = (v: string): boolean =>
    userDefined || entity.predefinedTypes.includes(v.toUpperCase());
  switch (c.type) {
    case 'simpleValue': {
      const v = c.value;
      if (v && !valid(v)) {
        const detail = { key: 'predefinedTypeInvalid', value: v, entity: entity.name, version };
        issues.push({
          severity: 'error',
          code: 'E_IFC_PREDEF_TYPE_INVALID',
          message: formatAuditMessage('predefinedTypeInvalid', detail),
          path,
          facetType: 'entity',
          detail,
        });
      }
      break;
    }
    case 'enumeration': {
      for (const v of c.values) {
        if (v && !valid(v)) {
          const detail = { key: 'predefinedTypeEnumInvalid', value: v, entity: entity.name, version };
          issues.push({
            severity: 'error',
            code: 'E_IFC_PREDEF_TYPE_INVALID',
            message: formatAuditMessage('predefinedTypeEnumInvalid', detail),
            path,
            facetType: 'entity',
            detail,
          });
        }
      }
      break;
    }
    case 'pattern': {
      // Reject a catastrophic-backtracking or over-long pattern before
      // ever compiling it — reported as its own error issue, distinct
      // from an ordinary malformed pattern (which the coherence pass
      // already covers via W_REGEX_UNVERIFIED / the catch below).
      try {
        assertGuardedRegexPattern(c.pattern);
      } catch (err) {
        const isUnsafe = err instanceof UnsafeRegexPatternError;
        const key = isUnsafe ? 'predefinedTypePatternUnsafe' : 'predefinedTypePatternRejected';
        const detail = isUnsafe
          ? { key, pattern: c.pattern, entity: entity.name, version, reason: err.reason }
          : { key, pattern: c.pattern, entity: entity.name, version };
        issues.push({
          severity: 'error',
          code: 'E_REGEX_UNSAFE',
          message: formatAuditMessage(key, detail),
          path,
          facetType: 'entity',
          detail,
        });
        break;
      }
      if (userDefined) break;
      // If the pattern compiles, test each known predefined type to be
      // sure at least one matches. Otherwise warn (pattern syntax check
      // already produces W_REGEX_UNVERIFIED).
      try {
        const rx = new RegExp(`^${c.pattern}$`);
        const anyMatch = entity.predefinedTypes.some((p) => rx.test(p));
        if (!anyMatch) {
          const detail = { key: 'predefinedTypePatternNoMatch', pattern: c.pattern, entity: entity.name, version };
          issues.push({
            severity: 'error',
            code: 'E_IFC_PREDEF_TYPE_INVALID',
            message: formatAuditMessage('predefinedTypePatternNoMatch', detail),
            path,
            facetType: 'entity',
            detail,
          });
        }
      } catch {
        // swallow-ok: malformed pattern syntax is already reported as W_REGEX_UNVERIFIED by the coherence audit pass
      }
      break;
    }
    case 'bounds':
      // Bounds make no sense on a predefined-type enum — XSD audit will
      // already have flagged the structural mismatch indirectly.
      break;
  }
  // Conjunctive siblings (IDS-010) must hold too, so each is checked like the primary.
  if (c.type !== 'simpleValue') {
    c.and?.forEach((sibling, i) => checkPredefinedType(sibling, entity, version, `${path}.and[${i}]`, issues));
  }
}

/**
 * Resolve the set of candidate entity names matched by an entity facet's
 * `name` constraint. simpleValue → singleton list; enumeration → its
 * values; pattern → entity names from the schema that match the regex.
 * Returns an empty list when the constraint can't be resolved.
 */
export async function resolveEntityCandidates(
  facet: IDSEntityFacet,
  version: IfcSchemaVersion
): Promise<string[]> {
  switch (facet.name.type) {
    case 'simpleValue':
      return facet.name.value ? [facet.name.value] : [];
    case 'enumeration':
      return facet.name.values.filter((v) => !!v);
    case 'pattern': {
      // A pattern this package's ReDoS guard rejects resolves to no
      // candidates, same as any other uncompilable pattern below — the
      // guard's own call site (`checkPredefinedType` above, and the
      // constraint matcher used during actual model validation) is what
      // reports the safety issue; this resolver's job is only to avoid
      // ever running `.test()` against a rejected pattern.
      try {
        assertGuardedRegexPattern(facet.name.pattern);
      } catch {
        return [];
      }
      try {
        const rx = new RegExp(`^${facet.name.pattern}$`);
        const { getEntities } = await import('@ifc-lite/data');
        const list = await getEntities(version);
        return list
          .filter((e) => rx.test(e.name.toUpperCase()) || rx.test(e.name))
          .map((e) => e.name);
      } catch {
        // Empty means "no candidates resolved", and the one caller skips the
        // pset-applicability cross-check in that case rather than reporting a
        // pass. Bad patterns are already reported by the coherence audit; a
        // failure to load the schema entity list is reported by every other
        // check in this file, all of which need it.
        return [];
      }
    }
    default:
      return [];
  }
}
