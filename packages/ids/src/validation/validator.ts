/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS Validator - Main validation engine
 */

import type {
  IDSDocument,
  IDSSpecification,
  IDSValidationReport,
  IDSSpecificationResult,
  IDSEntityResult,
  ValidationModelInfo,
  IFCDataAccessor,
  ValidatorOptions,
  ValidationProgress,
} from '../types.js';
import { facetPasses, filterByFacet } from '../facets/index.js';
import { ApplicabilityPropertyIndex } from './property-index.js';
import { guardHostProgress, isAbortError, unevaluableSpecificationResult } from './unevaluable-specification.js';
import { boundedPassRate } from './pass-rate.js';
import { requirementsToCheck } from './prohibited-specification.js';
import { assertIds11Allowed } from '../preview/features.js';
import { yieldToTask } from '@ifc-lite/data';
import { createCachedAccessor } from './cached-accessor.js';
import {
  type DescriptionCache,
  validateEntityRequirements,
  checkCardinality,
  calculateSummary,
} from './requirement-evaluator.js';
export { formatFailureReason } from './format-failure-reason.js';
export { createCachedAccessor } from './cached-accessor.js';
export { calculateSummary } from './requirement-evaluator.js';

const nowMs = (): number =>
  typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now();

/**
 * Time-budgeted yielder. Validation is pure CPU work whose awaits all
 * resolve through microtasks, so without real event-loop yields a
 * browser host cannot paint a single frame for the whole run — the
 * progress UI stays frozen no matter how often onProgress fires.
 */
function createYielder(budgetMs: number): () => Promise<void> | undefined {
  let lastYield = nowMs();
  return () => {
    if (nowMs() - lastYield < budgetMs) return undefined;
    // `yieldToTask`, deliberately NOT `scheduler.yield()`: that continuation
    // runs ahead of React's queued render, so the progress panel never committed.
    return yieldToTask().then(() => {
      lastYield = nowMs();
    });
  };
}

type MaybeYield = ReturnType<typeof createYielder>;

/**
 * Validate an IFC model against an IDS document
 */
export async function validateIDS(
  document: IDSDocument,
  accessor: IFCDataAccessor,
  modelInfo: ValidationModelInfo,
  options: ValidatorOptions = {}
): Promise<IDSValidationReport> {
  const onProgress = guardHostProgress(options.onProgress);
  assertIds11Allowed(document, options.preview, 'validateIDS'); // ADR-011: no silent 1.1 skips
  const cachedAccessor = createCachedAccessor(accessor);
  const descriptionCache: DescriptionCache = new Map();
  const maybeYield = createYielder(options.yieldEveryMs ?? 40);
  const propertyIndex = new ApplicabilityPropertyIndex(cachedAccessor, document);

  const specificationResults: IDSSpecificationResult[] = [];
  const totalSpecs = document.specifications.length;

  for (let i = 0; i < totalSpecs; i++) {
    const spec = document.specifications[i];

    // Report progress
    if (onProgress) {
      onProgress({
        phase: 'filtering',
        specificationIndex: i,
        totalSpecifications: totalSpecs,
        entitiesProcessed: 0,
        totalEntities: 0,
        percentage: Math.floor((i / totalSpecs) * 100),
      });
    }

    // Let the host paint between specifications even when individual
    // specs are fast.
    await maybeYield();

    let result: IDSSpecificationResult;
    try {
      result = await validateSpecification(
        spec,
        cachedAccessor,
        modelInfo,
        options,
        descriptionCache,
        maybeYield,
        propertyIndex,
        (progress) => {
          if (onProgress) {
            onProgress({
              ...progress,
              specificationIndex: i,
              totalSpecifications: totalSpecs,
              percentage: Math.floor(
                ((i + progress.entitiesProcessed / Math.max(progress.totalEntities, 1)) /
                  totalSpecs) *
                  100
              ),
            });
          }
        }
      );
    } catch (err) {
      // A specification that cannot be evaluated (a rejected `xs:pattern`, #4259,
      // or any other error) fails with the reason and the run goes on (#7482);
      // an exception from the host's onProgress (checked first) or its cancellation ends it.
      if (onProgress?.threw(err) || isAbortError(err)) throw err;
      result = unevaluableSpecificationResult(spec, err);
    }

    specificationResults.push(result);
  }

  // Report completion
  if (onProgress) {
    onProgress({
      phase: 'complete',
      specificationIndex: totalSpecs,
      totalSpecifications: totalSpecs,
      entitiesProcessed: 0,
      totalEntities: 0,
      percentage: 100,
    });
  }

  const summary = calculateSummary(specificationResults);

  return {
    source: { kind: 'ids', document },
    modelInfo: [modelInfo],
    timestamp: new Date(),
    summary,
    specificationResults,
  };
}

/**
 * Validate a single specification against the model
 */
async function validateSpecification(
  spec: IDSSpecification,
  accessor: IFCDataAccessor,
  modelInfo: ValidationModelInfo,
  options: ValidatorOptions,
  descriptionCache: DescriptionCache,
  maybeYield: MaybeYield,
  propertyIndex: ApplicabilityPropertyIndex,
  onProgress?: (progress: Omit<ValidationProgress, 'specificationIndex' | 'totalSpecifications' | 'percentage'>) => void
): Promise<IDSSpecificationResult> {
  const { translator, maxEntities, includePassingEntities = true } = options;
  const modelId = modelInfo.modelId;

  // Phase 1: Find applicable entities
  const applicableIds = await findApplicableEntities(spec, accessor, maybeYield, propertyIndex, onProgress);

  // Apply max entities limit if specified
  const idsToCheck = maxEntities
    ? applicableIds.slice(0, maxEntities)
    : applicableIds;
  // Phase 2: per-entity checks, built per run (specs are edited in place between runs).
  const checks = requirementsToCheck(spec);
  const entityResults: IDSEntityResult[] = [];
  const totalEntities = idsToCheck.length;

  for (let i = 0; i < totalEntities; i++) {
    const expressId = idsToCheck[i];

    // Report progress periodically
    if (onProgress && i % 100 === 0) {
      onProgress({
        phase: 'validating',
        entitiesProcessed: i,
        totalEntities,
      });
    }
    if ((i & 31) === 0) await maybeYield();

    const entityResult = validateEntityRequirements(
      spec, checks,
      expressId,
      modelId,
      accessor,
      descriptionCache,
      translator
    );

    // Include result based on options
    if (includePassingEntities || !entityResult.passed) {
      entityResults.push(entityResult);
    }
  }

  // Calculate pass/fail counts
  let passedCount = 0;
  let failedCount = 0;

  for (const result of entityResults) {
    if (result.passed) {
      passedCount++;
    } else {
      failedCount++;
    }
  }

  // If we filtered out passing entities, adjust the passed count
  if (!includePassingEntities) {
    passedCount = totalEntities - failedCount;
  }

  // Check cardinality
  const cardinalityResult = checkCardinality(spec, applicableIds.length);

  // Determine overall status
  let status: 'pass' | 'fail' | 'not_applicable' = 'pass';
  if (applicableIds.length === 0) {
    // No applicable entities - check if that's allowed by cardinality
    if (cardinalityResult?.passed === false) {
      status = 'fail';
    } else if (cardinalityResult?.passed === true) {
      // Cardinality explicitly satisfied (e.g., prohibited spec with 0 matches)
      status = 'pass';
    } else {
      status = 'not_applicable';
    }
  } else if (failedCount > 0 || cardinalityResult?.passed === false) {
    status = 'fail';
  }

  let passRate =
    totalEntities > 0
      ? boundedPassRate(passedCount, totalEntities)
      : status === 'fail'
        ? 0
        : 100;

  // `passRate` above is derived from `passedCount`/`totalEntities` alone,
  // same as `status`'s `failedCount` branch — but `status` also fails on
  // `cardinalityResult`, which `passRate` never sees (#5212). A spec whose
  // matched entities ALL individually satisfy their requirements while the
  // *set* is too large/small (e.g. `maxOccurs: 2` with 3 matches, no
  // per-entity failures) computed `passedCount === totalEntities`, so the
  // formula above lands on 100 even though `status` is `'fail'`. Clamp
  // only that disagreement: a spec with genuine per-entity failures already
  // reports a `passRate < 100` from the formula above and is left alone.
  if (status === 'fail' && passRate === 100) {
    passRate = 0;
  }

  return {
    specification: spec,
    status,
    applicableCount: applicableIds.length,
    passedCount,
    failedCount,
    passRate,
    entityResults,
    cardinalityResult,
  };
}

/**
 * Find entities that match the applicability criteria
 */
async function findApplicableEntities(
  spec: IDSSpecification,
  accessor: IFCDataAccessor,
  maybeYield: MaybeYield,
  propertyIndex: ApplicabilityPropertyIndex,
  onProgress?: (progress: Omit<ValidationProgress, 'specificationIndex' | 'totalSpecifications' | 'percentage'>) => void
): Promise<number[]> {
  const applicabilityFacets = spec.applicability.facets;

  if (applicabilityFacets.length === 0) {
    // No applicability - applies to all entities
    return accessor.getAllEntityIds();
  }

  // Use first entity facet for broadphase filtering
  let candidateIds: number[] | undefined;
  for (const facet of applicabilityFacets) {
    const filtered = filterByFacet(facet, accessor);
    if (filtered !== undefined) {
      candidateIds = filtered;
      break;
    }
  }

  // If no broadphase filter, check all entities
  if (candidateIds === undefined) {
    candidateIds = accessor.getAllEntityIds();
  }

  // Index-assisted narrowing: property facets with literal pset/name
  // collapse to inverted-index lookups (built once per run). The result
  // is a candidate SUPERSET — the confirmation loop below remains the
  // source of truth, so index conservatism can never change verdicts.
  for (const facet of applicabilityFacets) {
    if (facet.type !== 'property') continue;
    // Building the index over a spec's candidates is the slowest phase of
    // a large run (cold property extraction) — surface its progress so
    // the host UI advances during it instead of sitting frozen.
    const narrowed = await propertyIndex.narrow(
      facet,
      candidateIds,
      maybeYield,
      onProgress
        ? (processed, total) =>
            onProgress({ phase: 'filtering', entitiesProcessed: processed, totalEntities: total })
        : undefined
    );
    if (narrowed !== undefined) candidateIds = narrowed;
  }

  // Filter candidates by all applicability facets. With property-only
  // applicability the candidate set is the whole model, so this scan is
  // where large runs spend most of their time — report progress and
  // yield so the host UI stays responsive.
  const applicableIds: number[] = [];
  const totalCandidates = candidateIds.length;

  for (let i = 0; i < totalCandidates; i++) {
    const expressId = candidateIds[i];

    if (onProgress && totalCandidates > 8192 && (i & 8191) === 0) {
      onProgress({
        phase: 'filtering',
        entitiesProcessed: i,
        totalEntities: totalCandidates,
      });
    }
    if ((i & 255) === 0) await maybeYield();

    let matches = true;

    for (const facet of applicabilityFacets) {
      // Boolean-only check: this loop runs per candidate entity per
      // specification and only ever needs the verdict — the failure
      // diagnostics the full checker builds for every miss used to
      // dominate whole-run CPU.
      if (!facetPasses(facet, expressId, accessor)) {
        matches = false;
        break;
      }
    }

    if (matches) {
      applicableIds.push(expressId);
    }
  }

  return applicableIds;
}
