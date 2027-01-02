/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Topic grouping strategies for converting IDS validation reports into BCF projects.
 */

import type { BCFProject } from './types.js';
import { unionBoundsForEveryKey, type EntityBoundsInput } from './ids-camera.js';
import {
  type IDSReportInput,
  type IDSSpecResultInput,
  type IDSEntityResultInput,
  type IDSRequirementResultInput,
  createTopic,
  createComment,
  createCardinalityFailureTopic,
  addTruncationNoticeTopic,
  buildEntityDescription,
  buildSpecDescription,
  buildRequirementComment,
  buildEntityViewpoint,
  buildMultiEntityViewpoint,
} from './ids-reporter-builders.js';

export const DEFAULT_PASS_TOPIC_TYPE = 'Info';
/**
 * Max comments per topic in per-specification grouping.
 * Prevents oversized topics when a spec fails hundreds of entities.
 * Remaining entities are summarized with a "... and N more" comment.
 */
const MAX_COMMENTS_PER_TOPIC = 50;

/** True when a requirement failed only because its input could not be evaluated. */
function isNotEvaluatedRequirement(
  spec: IDSSpecResultInput,
  entity: IDSEntityResultInput,
  req: IDSRequirementResultInput,
): boolean {
  if (req.status !== 'fail' || !req.failureReason || !spec.notEvaluated?.length) return false;
  return spec.notEvaluated.some(
    gap => (gap.expressId === null || gap.expressId === entity.expressId) && gap.reason === req.failureReason,
  );
}

function provenFailedRequirements(spec: IDSSpecResultInput, entity: IDSEntityResultInput): IDSRequirementResultInput[] {
  return entity.requirementResults.filter(r => r.status === 'fail' && !isNotEvaluatedRequirement(spec, entity, r));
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

/** One diagnostic per specification, including file-level gaps without entities. */
function addIncompleteTopic(project: BCFProject, spec: IDSSpecResultInput, author: string): void {
  const gaps = spec.notEvaluated ?? [];
  const lines = gaps.slice(0, MAX_COMMENTS_PER_TOPIC).map(({ expressId, reason }) =>
    expressId === null ? reason : `#${expressId}: ${reason}`);
  if (lines.length < gaps.length) {
    const remaining = gaps.length - lines.length;
    lines.push(`… and ${remaining} more ${remaining === 1 ? 'diagnostic' : 'diagnostics'}`);
  }
  const topic = createTopic({
    title: `${spec.specification.name} could not be checked`,
    description: lines.join('\n'),
    author, topicType: 'Info', labels: ['IDS', spec.specification.name],
  });
  project.topics.set(topic.guid, topic);
}

// ============================================================================
// Per-entity grouping (default — recommended)
// ============================================================================

/** How `entityBounds` and `entitySnapshots` are keyed. */
function boundsKeyOf(entity: IDSEntityResultInput): string {
  return `${entity.modelId}:${entity.expressId}`;
}

export interface BuildOptions {
  author: string;
  includePassingEntities?: boolean;
  failureTopicType: string;
  passTopicType?: string;
  maxTopics: number;
  failureColor: string;
  aspectRatio: number;
  entityBounds?: Map<string, EntityBoundsInput>;
  entitySnapshots?: Map<string, string>;
}

export function buildTopicsPerEntity(
  project: BCFProject,
  report: IDSReportInput,
  opts: BuildOptions,
): void {
  let topicCount = 0;
  let qualifyingCount = 0;

  for (const specResult of report.specificationResults) {
    if (specResult.notEvaluated?.length) {
      qualifyingCount++;
      if (topicCount < opts.maxTopics) {
        addIncompleteTopic(project, specResult, opts.author);
        topicCount++;
      }
      if (specResult.error) continue; // Mixed results retain their proven violations below.
    }
    if (specResult.status === 'not_applicable') continue;

    // A cardinality-only failure (required entity type matched zero
    // times, or all failing entities were unreadable) has no proven failing
    // entity to attach a per-entity topic to. Still iterate entityResults
    // afterwards so includePassingEntities emits any passing entities.
    const provenFailedCount = specResult.entityResults.filter(e => hasProvenEntityFailure(specResult, e)).length;
    if (specResult.status === 'fail' && needsCardinalityFallback(specResult, provenFailedCount)) {
      qualifyingCount++;
      if (topicCount < opts.maxTopics) {
        const topic = createCardinalityFailureTopic(specResult, opts.author, opts.failureTopicType);
        project.topics.set(topic.guid, topic);
        topicCount++;
      }
    }

    for (const entity of specResult.entityResults) {
      const isFailed = hasProvenEntityFailure(specResult, entity);
      // Skip passing entities unless requested, and skip unreadable-only entities
      // (already reported in the incomplete Info topic above).
      if (!isFailed && !(entity.passed && opts.includePassingEntities)) continue;

      qualifyingCount++;
      if (topicCount >= opts.maxTopics) continue;

      const failedReqs = provenFailedRequirements(specResult, entity);
      const totalReqs = entity.requirementResults.filter(
        r => r.status !== 'not_applicable' && !isNotEvaluatedRequirement(specResult, entity, r),
      ).length;

      const entityLabel = entity.entityName || `#${entity.expressId}`;

      // Build topic
      const topic = createTopic({
        title: `${entity.entityType}: ${entityLabel}`,
        description: buildEntityDescription(
          specResult,
          entity,
          failedReqs.length,
          totalReqs,
        ),
        author: opts.author,
        topicType: isFailed ? opts.failureTopicType : (opts.passTopicType ?? DEFAULT_PASS_TOPIC_TYPE),
        topicStatus: isFailed ? 'Open' : 'Closed',
        priority: isFailed ? (failedReqs.length === totalReqs ? 'High' : 'Medium') : undefined,
        labels: ['IDS', specResult.specification.name],
      });

      // Add viewpoint with isolation + selection + coloring + optional camera/snapshot
      // Viewpoint MUST be created first so comments can reference it via viewpointGuid
      let viewpointGuid: string | undefined;
      if (entity.globalId) {
        const boundsKey = boundsKeyOf(entity);
        const bounds = opts.entityBounds?.get(boundsKey);
        const snapshot = opts.entitySnapshots?.get(boundsKey);
        const viewpoint = buildEntityViewpoint(
          entity.globalId,
          isFailed ? opts.failureColor : undefined,
          bounds,
          opts.aspectRatio,
          snapshot,
        );
        topic.viewpoints.push(viewpoint);
        viewpointGuid = viewpoint.guid;
      }

      // Add a comment per failed requirement, linked to the viewpoint
      for (const req of failedReqs) {
        const comment = createComment({
          author: opts.author,
          comment: buildRequirementComment(req),
          viewpointGuid,
        });
        topic.comments.push(comment);
      }

      project.topics.set(topic.guid, topic);
      topicCount++;
    }
  }

  addTruncationNoticeTopic(project, opts.author, qualifyingCount - topicCount, 'entity');
}

// ============================================================================
// Per-specification grouping
// ============================================================================

export function buildTopicsPerSpecification(
  project: BCFProject,
  report: IDSReportInput,
  opts: Omit<BuildOptions, 'includePassingEntities' | 'passTopicType'>,
): void {
  let topicCount = 0;
  let qualifyingCount = 0;

  for (const specResult of report.specificationResults) {
    if (specResult.notEvaluated?.length) {
      qualifyingCount++;
      if (topicCount < opts.maxTopics) {
        addIncompleteTopic(project, specResult, opts.author);
        topicCount++;
      }
      if (specResult.error) continue; // Mixed results retain their proven violations below.
    }
    if (specResult.status !== 'fail') continue;
    qualifyingCount++;
    if (topicCount >= opts.maxTopics) continue;

    const failedEntities = specResult.entityResults.filter(e => hasProvenEntityFailure(specResult, e));
    const failedCount = specResult.notEvaluated?.length ? failedEntities.length : specResult.failedCount;

    const topic = createTopic({
      title: `[FAIL] ${specResult.specification.name}`,
      description: buildSpecDescription(specResult, failedCount),
      author: opts.author,
      topicType: opts.failureTopicType,
      topicStatus: 'Open',
      priority: failedCount > specResult.passedCount ? 'High' : 'Medium',
      labels: ['IDS', specResult.specification.name],
    });

    // Add viewpoint selecting all failed entities with globalIds (must be first for comment linking)
    const failedGuids = failedEntities
      .map(e => e.globalId)
      .filter((g): g is string => g !== undefined);

    let viewpointGuid: string | undefined;
    if (failedGuids.length > 0) {
      const viewpoint = buildMultiEntityViewpoint(
        failedGuids,
        opts.failureColor,
        unionBoundsForEveryKey(failedEntities.map(boundsKeyOf), opts.entityBounds),
        opts.aspectRatio,
      );
      topic.viewpoints.push(viewpoint);
      viewpointGuid = viewpoint.guid;
    }

    // Add comments for failed entities (capped to avoid huge topics), linked to viewpoint
    const maxCommentsPerTopic = MAX_COMMENTS_PER_TOPIC;
    const entitiesToComment = failedEntities.slice(0, maxCommentsPerTopic);

    for (const entity of entitiesToComment) {
      const entityLabel = entity.entityName || `#${entity.expressId}`;
      const failedReqs = provenFailedRequirements(specResult, entity);
      const failureSummary = failedReqs
        .map(r => r.failureReason ?? r.checkedDescription)
        .join('; ');

      const comment = createComment({
        author: opts.author,
        comment: `${entity.entityType}: ${entityLabel}${entity.globalId ? ` (${entity.globalId})` : ''}\n${failureSummary}`,
        viewpointGuid,
      });
      topic.comments.push(comment);
    }

    if (failedEntities.length > maxCommentsPerTopic) {
      const comment = createComment({
        author: opts.author,
        comment: `... and ${failedEntities.length - maxCommentsPerTopic} more failing entities`,
      });
      topic.comments.push(comment);
    }

    project.topics.set(topic.guid, topic);
    topicCount++;
  }

  addTruncationNoticeTopic(project, opts.author, qualifyingCount - topicCount, 'specification');
}

// ============================================================================
// Per-requirement grouping (like IfcOpenShell, but improved)
// ============================================================================

export function buildTopicsPerRequirement(
  project: BCFProject,
  report: IDSReportInput,
  opts: Omit<BuildOptions, 'includePassingEntities' | 'passTopicType'>,
): void {
  let topicCount = 0;
  let qualifyingCount = 0;

  for (const specResult of report.specificationResults) {
    if (specResult.notEvaluated?.length) {
      qualifyingCount++;
      if (topicCount < opts.maxTopics) {
        addIncompleteTopic(project, specResult, opts.author);
        topicCount++;
      }
      if (specResult.error) continue; // Mixed results retain their proven violations below.
    }
    if (specResult.status !== 'fail') continue;

    // Cardinality-only failure (or all failing entities were unreadable).
    const provenFailedEntities = specResult.entityResults.filter(e => hasProvenEntityFailure(specResult, e));
    if (needsCardinalityFallback(specResult, provenFailedEntities.length)) {
      qualifyingCount++;
      if (topicCount < opts.maxTopics) {
        const topic = createCardinalityFailureTopic(specResult, opts.author, opts.failureTopicType);
        project.topics.set(topic.guid, topic);
        topicCount++;
      }
      continue;
    }

    for (const entity of provenFailedEntities) {
      for (const req of provenFailedRequirements(specResult, entity)) {
        qualifyingCount++;
        if (topicCount >= opts.maxTopics) continue;

        const entityLabel = entity.entityName || `#${entity.expressId}`;

        const topic = createTopic({
          title: `${entity.entityType}: ${entityLabel} - ${req.failureReason ?? req.checkedDescription}`,
          description: `Specification: ${specResult.specification.name}\n${specResult.specification.description ?? ''}\n\nRequirement: ${req.checkedDescription}${entity.globalId ? `\nGlobalId: ${entity.globalId}` : ''}`,
          author: opts.author,
          topicType: opts.failureTopicType,
          topicStatus: 'Open',
          labels: ['IDS', specResult.specification.name],
        });

        // Viewpoint for single entity (must be first for comment linking)
        let viewpointGuid: string | undefined;
        if (entity.globalId) {
          const boundsKey = boundsKeyOf(entity);
          const bounds = opts.entityBounds?.get(boundsKey);
          const snapshot = opts.entitySnapshots?.get(boundsKey);
          const viewpoint = buildEntityViewpoint(
            entity.globalId,
            opts.failureColor,
            bounds,
            opts.aspectRatio,
            snapshot,
          );
          topic.viewpoints.push(viewpoint);
          viewpointGuid = viewpoint.guid;
        }

        // Single comment with full failure detail, linked to viewpoint
        const comment = createComment({
          author: opts.author,
          comment: buildRequirementComment(req),
          viewpointGuid,
        });
        topic.comments.push(comment);

        project.topics.set(topic.guid, topic);
        topicCount++;
      }
    }
  }

  addTruncationNoticeTopic(project, opts.author, qualifyingCount - topicCount, 'requirement failure');
}
