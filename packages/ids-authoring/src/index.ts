/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/ids-authoring — the headless IDS authoring core.
 *
 * Every authoring surface (UI, AI agent, imports, CLI, MCP) changes an IDS
 * only by dispatching the typed operations defined here.
 */

export { uuidv7, deriveId, isUuid, type Uuid, type UuidV7Source } from './uuid.js';

// Document model (IDS-016)
export {
  STUDIO_SCHEMA_VERSION,
  type StudioDocument,
  type NodeIndex,
  type SpecNodes,
  type FacetNodes,
  type NodeKind,
  type NodeLocation,
  type Section,
  type StudioMeta,
  type Provenance,
  type SourceSpan,
  type CommentThread,
  type Suppression,
  type CustomPsetDecl,
  type UserDefinedTypeDecl,
  type RevisionInfo,
} from './document/types.js';
export type { FacetFieldName } from './document/fields.js';
export { fromIdsDocument, createStudioDocument, type FromIdsOptions } from './document/from-ids.js';
export { locateNode, verifyNodeIndex } from './document/node-index.js';

// Operation vocabulary v1 (IDS-017, IDS-018)
export {
  OPS_VERSION,
  type Op,
  type StudioOp,
  type PrimitiveOp,
  type CompoundOp,
  type OpKind,
  type OpOfKind,
  type Scalar,
  type XsdBase,
  type ConstraintDraft,
  type RawConstraint,
  type ValueInput,
  type FacetDraft,
  type ConstraintIds,
  type InfoField,
  type SpecCardinality,
  type SpecTextField,
  type SpecPatch,
  type FacetPatch,
  type RequirementSnapshot,
  type OpTemplate,
  type TemplateOp,
  type CommentDraft,
  type BsddClassSnapshot,
  type BsddEntityRef,
  type BsddNewSpec,
  type BsddPropertySelection,
  type BsddPropertySnapshot,
} from './ops/types.js';
export { OP_KINDS, validateOp, getOpJsonSchema, type OpValidation } from './ops/schema.js';
export { validateJson, type JsonSchema, type SchemaError } from './ops/json-schema-lite.js';
export { normaliseValue, facetFromDraft, DraftError } from './ops/draft.js';

// Reducer (IDS-019)
export { apply, OpApplyError, type ApplyResult } from './reducer/apply.js';

// Grounding gate (IDS-021, IDS-022, IDS-023)
export { checkOps } from './gate/check.js';
export { rebaseRestriction } from './gate/values.js';
export { createGateContext, type GateContext, type VersionTables } from './gate/context.js';
export type { GateCode, GateCandidate, GateIssue, GateResult } from './gate/types.js';

// History, transactions, persistence boundary (IDS-024)
export {
  createStudioState,
  commit,
  undo,
  redo,
  canUndo,
  canRedo,
  beginTransaction,
  DEFAULT_HISTORY_LIMIT,
  type StudioState,
  type History,
  type HistoryEntry,
  type HistorySource,
  type CommitInfo,
  type Transaction,
} from './history/history.js';
export {
  toPersisted,
  fromPersisted,
  createMemoryPersistenceAdapter,
  PERSISTED_FORMAT,
  type PersistenceAdapter,
  type PersistedStudioState,
  type PersistedSummary,
} from './history/persistence.js';

// Sidecar and .idsz bundle (IDS-025)
export {
  createSidecar,
  serializeSidecar,
  parseSidecar,
  attachSidecar,
  fingerprintIds,
  SIDECAR_FILENAME,
  SIDECAR_FORMAT,
  SIDECAR_SNAPSHOT_VERSION,
  type StudioSidecar,
  type SidecarSnapshot,
  type CreateSidecarOptions,
  type AttachResult,
  type AttachOptions,
} from './sidecar/sidecar.js';
export { writeIdsz, readIdsz, type IdszContent } from './sidecar/idsz.js';

// Re-identification (IDS-026)
export { reidentify, type ReidentifyReport, type ReidentifyOptions } from './match/reidentify.js';
export type { MatchStep, FacetMatchStep } from './match/cascade.js';

// Semantic diff and plain-language changelog (IDS-104)
export * from './diff/index.js';

// Three-way merge and conflict view model (IDS-106)
export * from './merge/index.js';

// Revisions, sign-off and hash chain (IDS-107)
export * from './revision/index.js';

// IDS test suites: model, runner, JUnit, view model (IDS-110)
export * from './testing/index.js';

// Comment threads in the sidecar (IDS-108)
export {
  commentThreads,
  extractMentions,
  type CommentAnchor,
  type CommentThreadView,
  type CommentView,
  type CommentsView,
} from './comments/view.js';

// Plain-language rendering (IDS-027)
export { describeFacet } from './render/describe.js';

// Lint engine (IDS-046)
export { createLintContext } from './lint/context.js';
export { createLinter, lintDocument, lintDocsUrl, type Linter, type LinterOptions } from './lint/engine.js';
export { checkQuickFix } from './lint/fix.js';
export { LINT_RULES } from './lint/rules/index.js';
export { explainXsdPattern, type PatternExplanation } from './lint/rules/xsd-regex.js';
export type {
  Diagnostic,
  DocumentRule,
  FacetView,
  Finding,
  LintArea,
  LintContext,
  LintOptions,
  LintResult,
  LintRule,
  LintRuleMeta,
  LintSeverity,
  QuickFix,
  RuleInput,
  SpecRule,
  SpecView,
  SuppressedDiagnostic,
} from './lint/types.js';

// Headless surfaces: CLI, MCP, SDK, Flow (IDS-115, IDS-118)
export { readStudioDocument, studioDocumentFromIds, parseStudioDocument } from './headless/read.js';
export {
  formatIds,
  writeIdsChecked,
  writeStudioDocument,
  type IdsWriter,
  type WriteOutcome,
  type WriteFailure,
  type FormatOutcome,
} from './headless/write.js';
export { nodePath } from './headless/node-path.js';
export { diffIds, type IdsDiff, type IdsDiffEntry, type IdsDiffChange } from './headless/diff.js';
export { applyOpsGated, type GatedApplyResult } from './headless/apply-gated.js';
export {
  searchSchema,
  describeEntity,
  describePset,
  type SchemaKind,
  type SchemaHit,
  type SchemaSearchOptions,
  type EntityDescription,
  type PsetDescription,
} from './headless/schema-lookup.js';

// bSDD: source port, HTTP client, picker view model (IDS-069)
export {
  BsddHttpError,
  BsddUnavailableError,
  type BsddAllowedValue,
  type BsddClass,
  type BsddClassOptions,
  type BsddClassProperty,
  type BsddClassRef,
  type BsddClassSummary,
  type BsddDictionary,
  type BsddSearchPage,
  type BsddSearchQuery,
  type BsddSource,
  type BsddStatus,
  type BsddUriRecord,
} from './bsdd/types.js';
export { createHttpBsddSource, BSDD_API_BASE, type HttpBsddSourceOptions } from './bsdd/http-source.js';
export {
  cardFromClass,
  cardFromSummary,
  createBsddSearch,
  initialPickerFilters,
  type BsddClassCard,
  type BsddPickerFilters,
  type BsddPropertyPreview,
  type BsddSearch,
  type BsddSearchOptions,
  type BsddSearchPhase,
  type BsddSearchState,
  type BsddSearchTimers,
} from './bsdd/picker.js';

// bSDD class → classification / entity facets (IDS-070)
export {
  bsddInsertOp,
  entityChoices,
  snapshotBsddClass,
  splitRelatedEntity,
  type BsddInsertMode,
  type BsddInsertRequest,
} from './bsdd/insert.js';

// bSDD property → requirement mapping table (IDS-071)
export {
  BSDD_DATA_TYPES,
  BsddMappingError,
  mapBsddDataType,
  mapBsddProperty,
  type BsddDataTypeRule,
  type BsddMappingNote,
  type BsddMappingNoteCode,
  type BsddPropertyMapping,
} from './bsdd/mapping.js';

// Dictionary → IDS generator (IDS-072)
export {
  buildClassTree,
  effectiveProperties,
  loadClassesWithAncestors,
  type BsddClassTreeNode,
} from './bsdd/dictionary.js';
export {
  planDictionaryIds,
  previewDictionaryIds,
  type DictionaryIdsInput,
  type DictionaryIdsOptions,
  type DictionaryIdsPlan,
  type DictionaryIdsPreview,
  type PlannedSpec,
} from './bsdd/generator.js';

// bSDD URI health (IDS-073); its lint rules are in LINT_RULES (IDSL-BSDD-001…003), the gate rule is GATE-BSDD-001
export {
  checkUriHealth,
  collectDocUris,
  createBsddUriIndex,
  URI_HEALTH_TTL_MS,
  type BsddUriIndex,
  type DocUri,
  type UriHealthOptions,
  type UriHealthReport,
} from './bsdd/uri-health.js';

// bSDD offline cache (IDS-074)
export {
  createCachedBsddSource,
  createMemoryBsddStore,
  loadUriIndex,
  type BsddCacheEntry,
  type BsddCacheKind,
  type BsddCacheStore,
  type CachedBsddSource,
  type CachedBsddSourceOptions,
} from './bsdd/cache.js';
export { createIndexedDbBsddStore, type IndexedDbBsddStoreOptions } from './bsdd/idb-store.js';

// Foreign-format import: IDS-Light YAML/JSON and requirement sheets, each committed as one import transaction
export { importIdsLight } from './import/ids-light.js';
export { MAX_IMPORT_BYTES, TOO_LARGE, type ImportOutcome } from './import/plan.js';
export { detectSheetColumns, findHeaderRow, importSheet, sheetTableFromGrid, type SheetTable } from './import/sheet.js';
