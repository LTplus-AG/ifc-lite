/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared Git diff, three-way merge, and setup engine for `.ifc` files.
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
  type GitIfcErrorCode,
  type LoadedGitStepModel,
} from './errors.js';
export {
  formatGitDiffReport,
  runGitDiff,
  type GitDiffContentMatchSummary,
  type GitDiffInput,
  type GitDiffResult,
} from './git-diff-engine.js';
export {
  formatGitMergeConflicts,
  runGitMerge,
  type GitMergeConflictReport,
  type GitMergeContentAlignment,
  type GitMergeInput,
  type GitMergeResult,
} from './git-merge-engine.js';
export type { MergeResolveStrategy } from './step-merge-apply.js';
export {
  buildGitSetupPlan,
  formatGitSetupOutput,
  runGitSetup,
  type GitSetupOptions,
  type GitSetupPlan,
  type GitSetupResult,
  type GitSetupScope,
} from './git-setup-engine.js';
