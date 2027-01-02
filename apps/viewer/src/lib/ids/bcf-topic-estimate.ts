/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How many BCF topics an IDS report produces, BEFORE exporting it (#5824).
 *
 * `createBCFFromIDSReport` (`@ifc-lite/bcf`) stops at `maxTopics` and adds
 * one "truncated" Info topic, but nothing told the user beforehand: the
 * dialog defaulted to one topic per failing entity, so a requirement that
 * failed on 5,000 walls silently became 1,000 topics plus a note. This counts
 * exactly what each grouping's builder in `packages/bcf/src/ids-reporter.ts`
 * counts as a qualifying item (its `qualifyingCount`), so the dialog can
 * show the number and warn above the cap. `bcf-topic-estimate.test.ts` pins
 * the two against each other on real reporter output.
 */

import type {
  IDSEntityResultInput,
  IDSReportInput,
  IDSRequirementResultInput,
  IDSSpecResultInput,
} from '@ifc-lite/bcf';

/** The topic cap the viewer passes to `createBCFFromIDSReport` (its package default). */
export const IDS_BCF_MAX_TOPICS = 1000;

export type IdsBcfTopicGrouping = 'per-entity' | 'per-specification' | 'per-requirement';

export interface IdsBcfTopicEstimateInput {
  topicGrouping: IdsBcfTopicGrouping;
  includePassingEntities: boolean;
}

function isNotEvaluatedRequirement(
  spec: IDSSpecResultInput,
  entity: IDSEntityResultInput,
  req: IDSRequirementResultInput,
): boolean {
  if (req.status !== 'fail' || !req.failureReason || !spec.notEvaluated?.length) return false;
  const reason = req.failureReason;
  return spec.notEvaluated.some(gap =>
    (gap.expressId === null || gap.expressId === entity.expressId) &&
    (gap.reason === reason || gap.reason.startsWith(`${reason} `) ||
      gap.reason.endsWith(` ${reason}`) || gap.reason.includes(` ${reason} `)),
  );
}

function hasProvenEntityFailure(spec: IDSSpecResultInput, entity: IDSEntityResultInput): boolean {
  if (entity.passed) return false;
  if (!spec.notEvaluated?.length) return true;
  const failed = entity.requirementResults.filter(r => r.status === 'fail');
  return failed.length === 0 || failed.some(r => !isNotEvaluatedRequirement(spec, entity, r));
}

function needsCardinalityFallback(spec: IDSSpecResultInput, provenFailedCount: number): boolean {
  return spec.entityResults.length === 0 ||
    (Boolean(spec.notEvaluated?.length) && provenFailedCount === 0 && spec.cardinalityResult?.passed === false);
}

/** Topics the report yields for `settings` before the cap is applied. */
export function estimateIdsBcfTopicCount(
  report: Pick<IDSReportInput, 'specificationResults'>,
  { topicGrouping, includePassingEntities }: IdsBcfTopicEstimateInput,
): number {
  let count = 0;
  for (const spec of report.specificationResults) {
    if (spec.notEvaluated?.length) {
      count++;
      if (spec.error) continue;
    }
    switch (topicGrouping) {
      case 'per-specification':
        if (spec.status === 'fail') count++;
        break;
      case 'per-entity': {
        if (spec.status === 'not_applicable') break;
        const provenFailedCount = spec.entityResults.filter(e => hasProvenEntityFailure(spec, e)).length;
        if (spec.status === 'fail' && needsCardinalityFallback(spec, provenFailedCount)) { count++; break; }
        for (const entity of spec.entityResults) {
          if (hasProvenEntityFailure(spec, entity) || (entity.passed && includePassingEntities)) count++;
        }
        break;
      }
      case 'per-requirement': {
        if (spec.status !== 'fail') break;
        const provenFailedEntities = spec.entityResults.filter(e => hasProvenEntityFailure(spec, e));
        if (needsCardinalityFallback(spec, provenFailedEntities.length)) { count++; break; }
        for (const entity of provenFailedEntities) {
          for (const req of entity.requirementResults) {
            if (req.status === 'fail' && !isNotEvaluatedRequirement(spec, entity, req)) count++;
          }
        }
        break;
      }
    }
  }
  return count;
}
