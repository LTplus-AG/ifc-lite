/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS (Information Delivery Specification) to BCF Reporter
 *
 * Creates BCF projects from IDS validation results, generating one topic
 * per failing entity with failure details as comments and viewpoints that
 * isolate and select the failing element.
 *
 * This is a pure function with no viewer/React dependencies — it can be
 * used headlessly (CLI, server-side, tests) as well as from the viewer.
 *
 * Inspired by IfcOpenShell's ifctester BCF reporter, but improved:
 * - Groups failures per entity (not per requirement×entity) to avoid topic flood
 * - Uses comments for requirement details instead of cramming into title
 * - Isolates the failing element (defaultVisibility=false)
 * - Colors the failing element red
 * - Sets topic metadata (type, status, priority, labels)
 * - Configurable grouping strategies
 */

import type { BCFProject } from './types.js';
import { generateUuid } from '@ifc-lite/encoding';
import { DEFAULT_ASPECT_RATIO, requireAspectRatioOption, requireCamerasForVersion } from './ids-camera.js';
import type { EntityBoundsInput } from './ids-camera.js';
import { fillMissingSnapshots } from './placeholder-snapshot.js';
import { namesAuthor } from './author.js';
import type { IDSReportInput } from './ids-reporter-builders.js';
import {
  DEFAULT_PASS_TOPIC_TYPE,
  buildTopicsPerEntity,
  buildTopicsPerSpecification,
  buildTopicsPerRequirement,
} from './ids-reporter-grouping.js';

export type { EntityBoundsInput } from './ids-camera.js';
export type {
  IDSReportInput,
  IDSSpecResultInput,
  IDSEntityResultInput,
  IDSRequirementResultInput,
} from './ids-reporter-builders.js';

// ============================================================================
// Internal BCF helpers (avoiding index.js import to prevent jszip dependency)
// ============================================================================

function createProject(name: string, version: '2.1' | '3.0'): BCFProject {
  return {
    version,
    projectId: generateUuid(),
    name,
    topics: new Map(),
  };
}

// ============================================================================
// Export options
// ============================================================================

/** Options for the BCF IDS export */
export interface IDSBCFExportOptions {
  /** Author email for BCF topics (default: "ids-validator@ifc-lite") */
  author?: string;
  /** Project name (default: IDS document title) */
  projectName?: string;
  /** BCF version (default: "2.1") */
  version?: '2.1' | '3.0';
  /**
   * Topic grouping strategy:
   * - "per-entity": One topic per failing entity, requirements as comments (default)
   * - "per-specification": One topic per failing specification, entities as comments
   * - "per-requirement": One topic per (specification, requirement, entity) — like IfcOpenShell
   */
  topicGrouping?: 'per-entity' | 'per-specification' | 'per-requirement';
  /** Include passing entities as Info topics (default: false) */
  includePassingEntities?: boolean;
  /** Topic type for failures (default: "Error") */
  failureTopicType?: string;
  /** Topic type for passes (default: "Info") */
  passTopicType?: string;
  /** Maximum topics to create — safety valve for large models (default: 1000) */
  maxTopics?: number;
  /** ARGB hex color for failing elements in viewpoints (default: "FFFF3333" — red) */
  failureColor?: string;
  /**
   * Entity bounds map for computing per-entity camera positions.
   * Key: "modelId:expressId", Value: bounding box in viewer Y-up coordinates.
   * When provided, viewpoints will include a perspective camera framing the entity.
   */
  entityBounds?: Map<string, EntityBoundsInput>;
  /**
   * Viewport aspect ratio (width / height) for computed cameras.
   *
   * BCF 3.0's `visinfo.xsd` requires `<AspectRatio>` on every camera, and an
   * IDS export is headless -- the camera is derived from entity bounds, so
   * there is no viewport to read one from. Defaults to 16/9, the convention
   * when no viewport exists; pass the real viewport ratio when the export runs
   * beside one. 2.1 has no such element, so this changes nothing there.
   *
   * The viewer's own IDS export (`apps/viewer/src/hooks/useIDS.ts`, where it
   * builds `exportOptions` for `createBCFFromIDSReport`) sets none today; it
   * is the call site to wire `Camera.getAspect()` into if that dialog ever
   * offers 3.0, which it currently does not.
   */
  aspectRatio?: number;
  /**
   * Entity snapshot map for attaching screenshots to viewpoints.
   * Key: "modelId:expressId", Value: data URL (PNG).
   * When provided, viewpoints will include the snapshot image; the rest get a placeholder PNG (#7974).
   */
  entitySnapshots?: Map<string, string>;
}

// ============================================================================
// Constants
// ============================================================================

const DEFAULT_AUTHOR = 'ids-validator@ifc-lite';
const DEFAULT_MAX_TOPICS = 1000;
const DEFAULT_FAILURE_COLOR = 'FFFF3333'; // Opaque red
const DEFAULT_FAILURE_TOPIC_TYPE = 'Error';

// ============================================================================
// Main export function
// ============================================================================

/**
 * Create a BCF project from IDS validation results.
 *
 * Each failing entity becomes a BCF topic with:
 * - Title: "{EntityType}: {EntityName}"
 * - Description: specification context + failure summary
 * - Comments: one per failed requirement with full details
 * - Viewpoint: entity selected, isolated, colored red
 *
 * @param report - IDS validation results
 * @param options - Export configuration
 * @returns BCF project ready for writeBCF()
 */
export function createBCFFromIDSReport(
  report: IDSReportInput,
  options: IDSBCFExportOptions = {},
): BCFProject {
  const {
    author: givenAuthor,
    projectName,
    version = '2.1',
    topicGrouping = 'per-entity',
    includePassingEntities = false,
    failureTopicType = DEFAULT_FAILURE_TOPIC_TYPE,
    passTopicType = DEFAULT_PASS_TOPIC_TYPE,
    maxTopics = DEFAULT_MAX_TOPICS,
    failureColor = DEFAULT_FAILURE_COLOR,
    aspectRatio: requestedAspectRatio = DEFAULT_ASPECT_RATIO,
    entityBounds,
    entitySnapshots,
  } = options;

  // Checked here, where the caller set it, rather than left to writeBCF --
  // which can only name a viewpoint GUID this file generated (#3849).
  const aspectRatio = requireAspectRatioOption(requestedAspectRatio);
  // A blank author names nobody: the same as leaving it out.
  const author = namesAuthor(givenAuthor) ? givenAuthor : DEFAULT_AUTHOR;

  const project = createProject(projectName ?? report.title, version);

  switch (topicGrouping) {
    case 'per-entity':
      buildTopicsPerEntity(project, report, {
        author,
        includePassingEntities,
        failureTopicType,
        passTopicType,
        maxTopics,
        failureColor,
        aspectRatio,
        entityBounds,
        entitySnapshots,
      });
      break;
    case 'per-specification':
      buildTopicsPerSpecification(project, report, {
        author,
        failureTopicType,
        maxTopics,
        failureColor,
        aspectRatio,
        entityBounds,
        entitySnapshots,
      });
      break;
    case 'per-requirement':
      buildTopicsPerRequirement(project, report, {
        author,
        failureTopicType,
        maxTopics,
        failureColor,
        aspectRatio,
        entityBounds,
        entitySnapshots,
      });
      break;
  }

  // Refuse an unwritable 3.0 project here, where the caller can still see
  // which option produced it, rather than leaving it to writeBCF (#3849).
  requireCamerasForVersion(project);
  fillMissingSnapshots(project); // BIMcollab and others ignore snapshot-less viewpoints (#7974)

  return project;
}
