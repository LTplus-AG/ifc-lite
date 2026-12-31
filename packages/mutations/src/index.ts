/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/mutations - Mutation tracking for IFC data
 */

export * from './types.js';
export {
  MutablePropertyView,
  type NamedPropertyExtractor,
  type PropertyExtractor,
  type QuantityExtractor,
  type QuantityBaseRevision,
  type AttributeExtractor,
} from './mutable-property-view.js';
export type { PredefinedSetLookup, PredefinedSetRef } from './effective-detaches.js';
export { OVERLAY_BYTE_OFFSET } from './overlay-constants.js';
export {
  StoreEditor,
  setEntityTypeNormalizer,
  type EntityTypeNormalizer,
} from './store-editor.js';
export { PARAMETER_VALUES_SET, parameterValuesRefusal } from './parameter-values-set.js';
export { ChangeSetManager } from './change-set.js';
export { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
export { replayPropertyMutation } from './property-replay.js';
export { replayQuantityMutation } from './quantity-replay.js';
export { recordsInEffect } from './settled-journal.js';
export { recordSessionMutation } from './session-history.js';
export type { DraftPurpose, ExpressIdLimit } from './express-id-watermark.js';
export { ExpressIdsExhaustedError, highestExistingExpressId, reserveExpressIds } from './express-id-watermark.js';
export { storeHasSourceEntity } from './source-entity-index.js';
export {
  iterateEffectiveEntityIds,
  type EntityEnumerationSource,
  type EffectiveEntityId,
} from './effective-entity-enumeration.js';
export { MutationGuardError, type MutationGuard } from './mutation-guard.js';
export {
  BulkQueryEngine,
  type SelectionCriteria,
  type BulkAction,
  type BulkQuery,
  type BulkQueryPreview,
  type BulkQueryResult,
} from './bulk-query-engine.js';
export { BULK_WRITABLE_ATTRIBUTES, effectiveClass } from './bulk-attribute-action.js';
export {
  CsvConnector,
  type CsvRow,
  type MatchStrategy,
  type PropertyMapping,
  type DataMapping,
  type MatchResult,
  type ImportStats,
  type CsvImportFailure,
  type ImportProgress,
  type CsvParseOptions,
} from './csv-connector.js';
export { buildMatchContext, matchRowAgainstContext } from './csv-match.js';
export { parseValue, PARSE_INVALID } from './csv-parse-value.js';
export { parseCsv, resolveTargetPset } from './csv-text.js';
export {
  namedEditsAfterClassChange,
  resolvePredefinedTypeChoice,
  type PredefinedTypeResolution,
  type PredefinedTypeSourceKind,
} from './predefined-type-domain.js';
export {
  changeSetToOps,
  deriveEntityIdentity,
  type ChangeSetOp,
  type ChangeSetOpsResult,
  type DerivedIdentityEntry,
  type EntityIdentityResolver,
} from './change-set-to-ops.js';

export type { EntityOperation, EntityOperationEffect, EntityPreparationOptions, PreparedEntityOperations } from './cooperative-operation-types.js';

export { snapshotOverlay, restoreOverlay, OverlaySourceMismatchError } from './overlay-snapshot.js';
export { overlayRestoreCount } from './overlay-restores.js';
export {
  journalRewriteCount,
  forgottenCreatedEntities,
  type ForgottenCreatedEntitySnapshot,
} from './overlay-ownership-state.js';
export type { OverlaySnapshotV1, OverlaySnapshotHistory, OverlaySnapshotOptions, OverlayRestoreOptions, OverlayRestoreResult } from './overlay-snapshot-types.js';

export type { EntityChangeTracker } from './overlay-change-tracker.js';
export { prepareMutationViewMerge } from './merge-overlay-state.js';
export {
  removedMemberIds, renameHiddenIds, deletePassesThroughMember, memberHiddenByRemoval, type RenameHiddenIds,
} from './rename-member-visibility.js';
export {
  SetRenameConflictError, withRemoteApply, isRemoteApply, getPriorSetNames, type SetRenameKind,
} from './set-rename-edits.js';
