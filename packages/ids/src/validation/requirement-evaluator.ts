/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-entity requirement evaluation, cardinality checking, and specification
 * summary calculation for the IDS validator.
 */

import type {
  IDSSpecification,
  IDSRequirement,
  IDSEntityResult,
  IDSRequirementResult,
  IDSValidationSummary,
  IDSCardinalityResult,
  IFCDataAccessor,
  TranslationService,
  SpecificationResult,
} from '../types.js';
import { formatConstraint } from '../constraints/index.js';
import { unverifiableBounds } from '../facets/unverifiable-bounds.js';
import { checkFacet } from '../facets/index.js';
import { formatFailureReason, formatRequirementDescription } from './format-failure-reason.js';
import type { EvaluationGaps } from './evaluation-gaps.js';
import { boundedPassRate } from './pass-rate.js';

/**
 * Per-run cache for requirement descriptions. A requirement's checked
 * description is entity-independent, yet it used to be re-formatted for
 * every entity result — for enumeration constraints that meant building
 * the same multi-KB string thousands of times.
 */
export type DescriptionCache = Map<IDSRequirement, {
  checkedDescription: string;
  boundsFailure?: { type: 'UNVERIFIABLE_BOUNDS'; reason: string };
}>;

/**
 * Validate requirements for a single entity
 */
export function validateEntityRequirements(
  spec: IDSSpecification, checks: readonly IDSRequirement[],
  expressId: number,
  modelId: string,
  accessor: IFCDataAccessor,
  descriptionCache: DescriptionCache,
  gaps: EvaluationGaps,
  translator?: TranslationService
): IDSEntityResult {
  const requirementResults: IDSRequirementResult[] = [];
  let allPassed = true;

  // A prohibited specification adds a failing check per element (#7403).
  for (const requirement of checks) {
    const result = checkRequirement(requirement, expressId, accessor, descriptionCache, translator);
    const gap = gaps.inspect(expressId, requirement.facet);
    if (gap) {
      const reason = descriptionCache.get(requirement)?.boundsFailure?.reason ?? gap.reason;
      gaps.record({ expressId: gap.expressId, reason });
      result.status = 'fail';
      result.failureReason = reason;
    } else if (result.status === 'fail') {
      gaps.definiteFailure = true;
    }
    requirementResults.push(result);
    if (result.status === 'fail') allPassed = false;
  }

  return {
    expressId,
    modelId,
    entityType: accessor.getEntityType(expressId) || 'Unknown',
    entityName: accessor.getEntityName(expressId),
    globalId: accessor.getGlobalId(expressId),
    passed: allPassed && spec.maxOccurs !== 0,
    requirementResults,
  };
}

/** Failures meaning "could not be verified", never a prohibition's pass. */
const UNVERIFIABLE_FAILURES: ReadonlySet<string> = new Set([
  'CLASSIFICATION_UNRESOLVED', 'MATERIAL_UNRESOLVED', 'PROPERTY_DATATYPE_UNKNOWN', 'UNVERIFIABLE_BOUNDS',
]);

/**
 * Check a single requirement against an entity
 */
function checkRequirement(
  requirement: IDSRequirement,
  expressId: number,
  accessor: IFCDataAccessor,
  descriptionCache: DescriptionCache,
  translator?: TranslationService
): IDSRequirementResult {
  // Both the description and restriction validity are fixed for this run.
  // Keep the internal failure separate from the public facet mismatch (#15686).
  let cached = descriptionCache.get(requirement);
  if (!cached) {
    const checkedDescription = translator
      ? translator.describeRequirement(requirement)
      : formatRequirementDescription(requirement);
    cached = { checkedDescription };
    const bounds = unverifiableBounds(requirement.facet);
    if (bounds) {
      const reason = translator && bounds.unparseableFacets?.length
        ? translator.describeConstraint(bounds)
        : formatConstraint(bounds);
      cached.boundsFailure = {
        type: 'UNVERIFIABLE_BOUNDS',
        reason: translator ? translator.t('failures.unknown', { reason }) : `Cannot verify ${reason}`,
      };
    }
    descriptionCache.set(requirement, cached);
  }
  const { checkedDescription, boundsFailure } = cached;
  const facetResult = checkFacet(requirement.facet, expressId, accessor);

  // What cannot be verified fails even a prohibition, keeping its reason (#3996, #5224, #5227).
  let status: 'pass' | 'fail' | 'not_applicable';
  let failureReason: string | undefined;
  const unverifiable = UNVERIFIABLE_FAILURES.has(boundsFailure?.type ?? facetResult.failure?.type ?? '');
  switch (unverifiable ? 'required' : requirement.optionality) {
    case 'required':
      if (boundsFailure) {
        status = 'fail';
        failureReason = boundsFailure.reason;
        break;
      }
      status = facetResult.passed ? 'pass' : 'fail';
      if (!facetResult.passed) {
        failureReason = translator
          ? translator.describeFailure({
              requirement: { ...requirement, label: '' },
              status: 'fail',
              facetType: requirement.facet.type,
              checkedDescription: '',
              actualValue: facetResult.actualValue,
              expectedValue: facetResult.expectedValue,
              failure: facetResult.failure,
            })
          : formatFailureReason(facetResult);
      }
      break;

    case 'optional':
      // Per IDS spec: `optional` means "if present, must satisfy".
      // - Pass when the facet matches.
      // - Pass when the facet is wholly absent (the missing-attribute /
      //   missing-property failure types).
      // - **Fail** when the facet is present but its value/datatype is
      //   wrong — `optional` does not give a free pass to bad data.
      if (facetResult.passed) {
        status = 'pass';
      } else {
        const missingFailures = new Set([
          'ATTRIBUTE_MISSING',
          'PROPERTY_MISSING', 'PROPERTY_EMPTY', // absent value (#6117)
          'PSET_MISSING',
          'CLASSIFICATION_MISSING',
          'MATERIAL_MISSING',
          'PARTOF_RELATION_MISSING',
          // The nested predefinedType of an entity / partOf facet is an
          // "attribute" of the target entity — when it's wholly unset (no PredefinedType, no fallback
          // ObjectType/parent predefinedType at all) that's the same
          // "wholly absent" shape as ATTRIBUTE_MISSING, not "bad data".
          'PREDEFINED_TYPE_MISSING',
          'PARTOF_PREDEFINED_TYPE_MISSING',
        ]);
        if (
          facetResult.failure?.type &&
          missingFailures.has(facetResult.failure.type)
        ) {
          status = 'pass';
        } else {
          status = 'fail';
          failureReason = translator
            ? translator.describeFailure({
                requirement: { ...requirement, label: '' },
                status: 'fail',
                facetType: requirement.facet.type,
                checkedDescription: '',
                actualValue: facetResult.actualValue,
                expectedValue: facetResult.expectedValue,
                failure: facetResult.failure,
              })
            : formatFailureReason(facetResult);
        }
      }
      break;

    case 'prohibited':
      status = facetResult.passed ? 'fail' : 'pass'; // Inverse logic
      if (status === 'fail') {
        failureReason = translator
          ? translator.t('failures.prohibited', {
              field: requirement.facet.type, actual: facetResult.actualValue ?? '?',
            })
          : `Prohibited: found ${facetResult.actualValue}`;
      }
      break;

    default:
      status = facetResult.passed ? 'pass' : 'fail';
  }

  return {
    // `IDSRequirement` has no `label` of its own (#5138 §5) — the
    // generalised `RequirementResult.requirement: RequirementSummary`
    // needs one, so it is derived here from the description already
    // computed for this requirement rather than fabricated.
    requirement: { ...requirement, label: checkedDescription },
    status,
    facetType: requirement.facet.type,
    checkedDescription,
    failureReason,
    actualValue: facetResult.actualValue,
    expectedValue: facetResult.expectedValue,
    failure: facetResult.failure,
  };
}

/**
 * Check cardinality constraints
 */
export function checkCardinality(
  spec: IDSSpecification,
  applicableCount: number
): IDSCardinalityResult | undefined {
  if (spec.minOccurs === undefined && spec.maxOccurs === undefined) {
    return undefined;
  }

  // The XML parser canonicalises the IDS 1.0 default — an
  // `<applicability>` without explicit `minOccurs` becomes `1`
  // (REQUIRED) — so we don't have to fall back here. The `?? 0`
  // covers exotic specs that omit applicability entirely but still
  // declare `maxOccurs`.
  const minExpected = spec.minOccurs ?? 0;
  const maxExpected = spec.maxOccurs;

  let passed = true;
  const messages: string[] = [];

  if (applicableCount < minExpected) {
    passed = false;
    messages.push(`Expected at least ${minExpected}, found ${applicableCount}`);
  }

  if (maxExpected !== 'unbounded' && maxExpected !== undefined) {
    if (applicableCount > maxExpected) {
      passed = false;
      messages.push(`Expected at most ${maxExpected}, found ${applicableCount}`);
    }
  }

  return {
    passed,
    actualCount: applicableCount,
    minExpected: spec.minOccurs,
    maxExpected: spec.maxOccurs,
    message: messages.length > 0 ? messages.join('; ') : 'Cardinality satisfied',
  };
}

/** Exported (#5138 PR 3): the rule engine is a second `SpecificationResult[]`
 *  producer needing the identical summary algorithm. */
export function calculateSummary(
  specificationResults: readonly SpecificationResult[]
): IDSValidationSummary {
  let totalSpecifications = specificationResults.length;
  let passedSpecifications = 0;
  let failedSpecifications = 0;
  let notEvaluatedSpecifications = 0;
  let totalEntitiesChecked = 0;
  let totalEntitiesPassed = 0;
  let totalEntitiesFailed = 0;

  for (const result of specificationResults) {
    if (result.status === 'pass') {
      passedSpecifications++;
    } else if (result.status === 'fail') {
      failedSpecifications++;
      if (result.notEvaluated?.length && result.error) notEvaluatedSpecifications++;
    }

    totalEntitiesChecked += result.applicableCount;
    totalEntitiesPassed += result.passedCount;
    totalEntitiesFailed += result.failedCount;
  }

  let overallPassRate = boundedPassRate(totalEntitiesPassed, totalEntitiesChecked);

  // Same disagreement as the per-spec `passRate` (#5212), one level up: a
  // cardinality-failed spec whose matched entities all individually pass
  // contributes fully to `totalEntitiesPassed` and nothing to
  // `totalEntitiesFailed`, so the aggregate can land on 100 while
  // `failedSpecifications > 0` in the same summary object. Clamp only that
  // disagreement — a summary where some entity failures are already
  // counted keeps its real (already-under-100) aggregate rate.
  if (failedSpecifications > 0 && overallPassRate === 100) {
    overallPassRate = 0;
  }

  return {
    totalSpecifications,
    passedSpecifications,
    failedSpecifications,
    ...(notEvaluatedSpecifications && { notEvaluatedSpecifications }),
    totalEntitiesChecked,
    totalEntitiesPassed,
    totalEntitiesFailed,
    overallPassRate,
  };
}
