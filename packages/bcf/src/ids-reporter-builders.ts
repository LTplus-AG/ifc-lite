/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS-to-BCF input types and topic, comment, description, and viewpoint builders.
 */

import type { BCFProject, BCFTopic, BCFComment, BCFViewpoint } from './types.js';
import { generateUuid } from '@ifc-lite/encoding';
import { computeCameraFromBounds, type EntityBoundsInput } from './ids-camera.js';

// ============================================================================
// Internal BCF helpers (avoiding index.js import to prevent jszip dependency)
// ============================================================================

export function createTopic(opts: {
  title: string;
  description?: string;
  author: string;
  topicType?: string;
  topicStatus?: string;
  priority?: string;
  labels?: string[];
}): BCFTopic {
  return {
    guid: generateUuid(),
    title: opts.title,
    description: opts.description,
    topicType: opts.topicType ?? 'Issue',
    topicStatus: opts.topicStatus ?? 'Open',
    priority: opts.priority,
    creationDate: new Date().toISOString(),
    creationAuthor: opts.author,
    labels: opts.labels,
    comments: [],
    viewpoints: [],
  };
}

export function createComment(opts: {
  author: string;
  comment: string;
  viewpointGuid?: string;
}): BCFComment {
  return {
    guid: generateUuid(),
    date: new Date().toISOString(),
    author: opts.author,
    comment: opts.comment,
    viewpointGuid: opts.viewpointGuid,
  };
}

// ============================================================================
// Input types (structurally compatible with @ifc-lite/ids types, no import needed)
// ============================================================================

/** Input for the BCF reporter — structurally matches IDSValidationReport */
export interface IDSReportInput {
  /** IDS document title */
  title: string;
  /** Optional IDS document description */
  description?: string;
  /** Results per specification */
  specificationResults: IDSSpecResultInput[];
}

/** Specification result — structurally matches IDSSpecificationResult */
export interface IDSSpecResultInput {
  specification: {
    name: string;
    description?: string;
  };
  status: 'pass' | 'fail' | 'not_applicable';
  applicableCount: number;
  passedCount: number;
  failedCount: number;
  entityResults: IDSEntityResultInput[];
  error?: string;
  notEvaluated?: ReadonlyArray<{ expressId: number | null; reason: string }>;
  /**
   * Present when the specification declares minOccurs/maxOccurs. A
   * cardinality-only failure (e.g. a required entity type entirely
   * absent from the model) has `applicableCount === 0` and an empty
   * `entityResults` — there is no entity to attach a per-entity topic
   * to, so grouping strategies that iterate `entityResults` must fall
   * back to this to avoid dropping the failure silently.
   */
  cardinalityResult?: {
    passed: boolean;
    actualCount: number;
    minExpected?: number;
    maxExpected?: number | 'unbounded';
    message: string;
  };
}

/** Entity result — structurally matches IDSEntityResult */
export interface IDSEntityResultInput {
  expressId: number;
  modelId: string;
  entityType: string;
  entityName?: string;
  globalId?: string;
  passed: boolean;
  requirementResults: IDSRequirementResultInput[];
}

/** Requirement result — structurally matches IDSRequirementResult */
export interface IDSRequirementResultInput {
  status: 'pass' | 'fail' | 'not_applicable';
  facetType: string;
  checkedDescription: string;
  failureReason?: string;
  actualValue?: string;
  expectedValue?: string;
}

/**
 * Build the topic for a specification that FAILED on cardinality alone
 * (its applicability matched zero entities and minOccurs required at
 * least one). There is no entity to attach a per-entity or
 * per-requirement topic to, so grouping strategies that iterate
 * `entityResults` need this fallback or the failure never appears in
 * the exported BCF file at all.
 */
export function createCardinalityFailureTopic(
  specResult: IDSSpecResultInput,
  author: string,
  failureTopicType: string,
): BCFTopic {
  const message = specResult.cardinalityResult?.message ?? 'Cardinality requirement not satisfied';
  const count = specResult.cardinalityResult?.actualCount ?? specResult.applicableCount;
  const noun = count === 1 ? 'entity' : 'entities';
  return createTopic({
    title: `${specResult.specification.name}: cardinality requirement not met`,
    description: `Specification: ${specResult.specification.name}\n${specResult.specification.description ?? ''}\n\n${message} (${count} applicable ${noun} matched).`,
    author,
    topicType: failureTopicType,
    topicStatus: 'Open',
    priority: 'High',
    labels: ['IDS', specResult.specification.name, 'cardinality'],
  });
}

/**
 * Add a synthetic "Info" topic recording that `maxTopics` cut off `remaining`
 * further items. Without this, a large model silently drops entities past
 * the cap with no trace in the exported BCF file — the same silent-loss
 * shape `MAX_COMMENTS_PER_TOPIC`'s "... and N more" comment exists to avoid
 * for comments within one topic.
 */
export function addTruncationNoticeTopic(
  project: BCFProject,
  author: string,
  remaining: number,
  itemLabel: string,
): void {
  if (remaining <= 0) return;
  const topic = createTopic({
    title: `... and ${remaining} more ${itemLabel}${remaining === 1 ? '' : 's'} (truncated at maxTopics)`,
    description: `The IDS validation report contained more ${itemLabel}s than the configured maxTopics limit. ${remaining} additional ${remaining === 1 ? 'entry was' : 'entries were'} not exported as BCF topics.`,
    author,
    topicType: 'Info',
    topicStatus: 'Open',
    labels: ['IDS', 'truncated'],
  });
  project.topics.set(topic.guid, topic);
}

// ============================================================================
// Helpers — Description builders
// ============================================================================

export function buildEntityDescription(
  specResult: IDSSpecResultInput,
  entity: IDSEntityResultInput,
  failedCount: number,
  totalCount: number,
): string {
  const lines: string[] = [];

  if (!entity.passed) {
    lines.push(`IDS Validation Failure — ${failedCount} of ${totalCount} requirements failed`);
  } else {
    lines.push('IDS Validation Passed — all requirements satisfied');
  }

  lines.push('');
  lines.push(`Specification: ${specResult.specification.name}`);
  if (specResult.specification.description) {
    lines.push(`Description: ${specResult.specification.description}`);
  }
  lines.push(`Entity Type: ${entity.entityType}`);
  if (entity.globalId) {
    lines.push(`GlobalId: ${entity.globalId}`);
  }
  if (entity.entityName) {
    lines.push(`Name: ${entity.entityName}`);
  }

  return lines.join('\n');
}

export function buildSpecDescription(
  specResult: IDSSpecResultInput,
  failedCount = specResult.failedCount,
): string {
  const lines: string[] = [];

  lines.push(`IDS Specification Failure — ${failedCount} of ${specResult.applicableCount} entities failed`);

  if (specResult.specification.description) {
    lines.push('');
    lines.push(specResult.specification.description);
  }

  lines.push('');
  lines.push(`Applicable: ${specResult.applicableCount}`);
  lines.push(`Passed: ${specResult.passedCount}`);
  lines.push(`Failed: ${failedCount}`);
  if (specResult.cardinalityResult?.passed === false) {
    lines.push(`Cardinality: ${specResult.cardinalityResult.message}`);
  }

  return lines.join('\n');
}

export function buildRequirementComment(req: IDSRequirementResultInput): string {
  const lines: string[] = [];

  lines.push(`[${req.facetType}] ${req.checkedDescription}`);

  if (req.failureReason) {
    lines.push(`Failure: ${req.failureReason}`);
  }
  if (req.expectedValue) {
    lines.push(`Expected: ${req.expectedValue}`);
  }
  if (req.actualValue) {
    lines.push(`Actual: ${req.actualValue}`);
  }

  return lines.join('\n');
}

// ============================================================================
// Helpers — Viewpoint builders
// ============================================================================

/**
 * Build a viewpoint for a single entity: selected, isolated, colored.
 * Optionally includes a perspective camera computed from entity bounds,
 * and a snapshot image if provided.
 */
export function buildEntityViewpoint(
  globalId: string,
  failureColor: string | undefined,
  bounds: EntityBoundsInput | undefined,
  aspectRatio: number,
  snapshot?: string,
): BCFViewpoint {
  // Create independent component objects to prevent mutation side effects
  const viewpoint: BCFViewpoint = {
    guid: generateUuid(),
    components: {
      selection: [{ ifcGuid: globalId }],
      visibility: {
        defaultVisibility: false,
        exceptions: [{ ifcGuid: globalId }],
      },
    },
  };

  if (failureColor) {
    viewpoint.components!.coloring = [
      {
        color: failureColor,
        components: [{ ifcGuid: globalId }],
      },
    ];
  }

  // Compute camera from bounds (viewer Y-up → BCF Z-up)
  if (bounds) {
    viewpoint.perspectiveCamera = computeCameraFromBounds(bounds, aspectRatio);
  }

  // Attach snapshot
  if (snapshot) {
    viewpoint.snapshot = snapshot;
  }

  return viewpoint;
}

/**
 * Build a viewpoint for multiple entities: all selected and visible, colored.
 * Used by per-specification grouping where one topic covers many entities.
 *
 * `bounds` is the union of the entities' boxes (see `unionBounds`), so the
 * camera frames the whole failing set rather than whichever entity came first.
 */
export function buildMultiEntityViewpoint(
  globalIds: string[],
  failureColor: string | undefined,
  bounds: EntityBoundsInput | undefined,
  aspectRatio: number,
): BCFViewpoint {
  // Use independent arrays per field to prevent mutation side effects
  const viewpoint: BCFViewpoint = {
    guid: generateUuid(),
    components: {
      selection: globalIds.map(id => ({ ifcGuid: id })),
      visibility: {
        defaultVisibility: false,
        exceptions: globalIds.map(id => ({ ifcGuid: id })),
      },
    },
  };

  if (failureColor) {
    viewpoint.components!.coloring = [
      {
        color: failureColor,
        components: globalIds.map(id => ({ ifcGuid: id })),
      },
    ];
  }

  if (bounds) {
    viewpoint.perspectiveCamera = computeCameraFromBounds(bounds, aspectRatio);
  }

  return viewpoint;
}
