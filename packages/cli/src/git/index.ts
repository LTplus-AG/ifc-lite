/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Git-native IFC diff, three-way merge, and setup drivers (`git-diff`, `git-merge`, and `git-setup`).
 */

export {
  DEFAULT_MAX_GIT_ENTITIES,
  DEFAULT_MAX_GIT_IFC_BYTES,
  GitIfcError,
  GitIfcInputError,
  GitIfcLimitError,
  MAX_STEP_GRAPH_NODES,
  isGitNullPath,
  loadGitStepModel,
  parseGitStepBytes,
  readBoundedIfcBytes,
  resolveMaxBytes,
  resolveMaxEntities,
  sanitizeTerminalText,
} from './errors.js';
export type { GitIfcErrorCode, LoadedGitStepModel } from './errors.js';

export { formatGitDiffReport, runGitDiff } from './git-diff-engine.js';
export type {
  GitDiffContentMatchItem,
  GitDiffContentMatchSummary,
  GitDiffInput,
  GitDiffResult,
} from './git-diff-engine.js';
export type {
  AttributeChange,
  ElementDiffDetail,
  ElementSummary,
  GeometryDiffDetail,
} from './element-details.js';
export type { PropertyChange, QuantityChange } from './element-values.js';

export { formatGitMergeConflicts, runGitMerge } from './git-merge-engine.js';
export type {
  GitMergeConflictReport,
  GitMergeContentAlignment,
  GitMergeInput,
  GitMergeResult,
} from './git-merge-engine.js';
export type { MergeResolveStrategy } from './step-merge-apply.js';

export { buildGitSetupPlan, formatGitSetupOutput, runGitSetup } from './git-setup-engine.js';
export type { GitSetupOptions, GitSetupPlan, GitSetupResult, GitSetupScope } from './git-setup-engine.js';
