/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** IDS (Information Delivery Specification) types, per buildingSMART IDS 1.0. */

import type { IDSConstraint } from './constraint-types.js';
import type { IDSPreviewFlags } from './preview/types.js';
import type {
  IDSDocument,
  IDSSpecification,
  IDSRequirement,
  RequirementOptionality,
  IDSFacet,
  FacetType,
  PartOfRelation,
} from './document-types.js';

export type {
  IDSDocument,
  IDSInfo,
  IDSSpecification,
  IFCVersion,
  IDSApplicability,
  IDSRequirement,
  RequirementOptionality,
  IDSFacet,
  FacetType,
  IDSEntityFacet,
  IDSAttributeFacet,
  IDSPropertyFacet,
  IDSClassificationFacet,
  IDSMaterialFacet,
  IDSPartOfFacet,
  PartOfRelation,
} from './document-types.js';

// ============================================================================
// Constraint Types
// ============================================================================

export type {
  IDSConstraint,
  IDSSimpleValue,
  IDSPatternConstraint,
  IDSEnumerationConstraint,
  IDSBoundsConstraint,
} from './constraint-types.js';

// ============================================================================
// Validation Result Types (generalised — issue #5138)
//
// The general report shapes live in `./report-types.js` (kept separate so
// this file stays under its module-size budget) and are re-exported below.
// `IDSSpecification` already structurally satisfies `SpecificationSummary`,
// so IDS specifications flow into a `SpecificationResult` unchanged.
// `IDSRequirement` does NOT satisfy `RequirementSummary` — it has no
// `label` — so `IDSRequirementResult.requirement` carries the real
// `IDSRequirement` enriched with a `label` derived from the
// already-computed `checkedDescription` (see `validator.ts`), rather than
// a fabricated object. That enrichment is what lets the IDS-specific
// result types below be zero-duplication NARROWINGS of the general ones.
// ============================================================================
// Local bindings only for names referenced below; the rest are re-exported.
import type {
  RequirementSummary,
  RequirementResult,
  EntityResult,
  SpecificationResult,
  ValidationReport,
  ValidationModelInfo,
} from './report-types.js';
export type {
  ValidationSource,
  SpecificationSummary,
  RequirementSummary,
  CheckKind,
  FailureReasonCode,
  SetResult,
  RequirementResult,
  EntityResult,
  SpecificationResult,
  ValidationReport,
  ValidationModelInfo,
} from './report-types.js';

/**
 * Complete IDS validation report — the `source.kind === 'ids'` narrowing of
 * {@link ValidationReport}. `specificationResults` is narrowed too (not just
 * `source`): every IDS consumer below needs `requirement.facet` and
 * `specification.applicability`, which the general `SpecificationResult`
 * shape doesn't carry. `IDSSpecificationResult` is itself a narrowing of
 * `SpecificationResult` (see above), so this stays a proper subtype of
 * `ValidationReport` — assignable wherever the general shape is expected
 * (e.g. `idsSlice`'s `idsValidationReport: ValidationReport | null`).
 */
export type IDSValidationReport = Omit<ValidationReport, 'source' | 'specificationResults'> & {
  source: { kind: 'ids'; document: IDSDocument };
  specificationResults: IDSSpecificationResult[];
};

/** @deprecated Use {@link ValidationModelInfo}. Kept as an alias — identical shape. */
export type IDSModelInfo = ValidationModelInfo;

/** Summary statistics for the entire validation */
export interface IDSValidationSummary {
  /** Total specifications checked */
  totalSpecifications: number;
  /** Specifications that passed */
  passedSpecifications: number;
  /** Specifications that failed */
  failedSpecifications: number;
  /** Subset of failures without a definite violation because a check was unreadable. */
  notEvaluatedSpecifications?: number;
  /** Total entities checked across all specifications */
  totalEntitiesChecked: number;
  /** Entities that passed all requirements */
  totalEntitiesPassed: number;
  /** Entities that failed one or more requirements */
  totalEntitiesFailed: number;
  /** Overall pass rate (0-100) */
  overallPassRate: number;
}

/** Cardinality check result */
export interface IDSCardinalityResult {
  /** Whether cardinality constraint was satisfied */
  passed: boolean;
  /** Actual count of applicable entities */
  actualCount: number;
  /** Expected minimum */
  minExpected?: number;
  /** Expected maximum */
  maxExpected?: number | 'unbounded';
  /** Human-readable message */
  message: string;
}

/**
 * Result for a single requirement check against an IDS specification — the
 * `IDSRequirement`-typed narrowing of {@link RequirementResult}. `requirement`
 * carries the real parsed requirement (facet, cardinalityRaw, …), enriched
 * with the `label` the general shape requires (see the note above
 * {@link ValidationSource}).
 */
export type IDSRequirementResult = Omit<RequirementResult, 'requirement' | 'facetType'> & {
  requirement: IDSRequirement & Pick<RequirementSummary, 'label'>;
  facetType: FacetType;
};

/** Result for a single entity against an IDS specification. */
export type IDSEntityResult = Omit<EntityResult, 'requirementResults'> & {
  requirementResults: IDSRequirementResult[];
};

/** Result for a single specification against an IDS document. */
export type IDSSpecificationResult = Omit<SpecificationResult, 'specification' | 'entityResults'> & {
  specification: IDSSpecification;
  entityResults: IDSEntityResult[];
};

/** Detailed failure information */
export interface IDSFailureDetail {
  /** Failure type */
  type: FailureType;
  /**
   * Field that failed, as a bare name (e.g., "Name", "Pset_WallCommon.FireRating").
   * When a missing-name facet names a pattern or enumeration rather than one
   * value, this is the constraint's description and equals `expected`.
   */
  field?: string;
  /** Actual value found */
  actual?: string;
  /** Expected value or constraint description */
  expected?: string;
  /** Additional context */
  context?: Record<string, string>;
}

/** Types of validation failures */
export type FailureType =
  // Entity failures
  | 'ENTITY_TYPE_MISMATCH'
  | 'PREDEFINED_TYPE_MISMATCH'
  | 'PREDEFINED_TYPE_MISSING'
  // Attribute failures
  | 'ATTRIBUTE_MISSING'
  | 'ATTRIBUTE_VALUE_MISMATCH'
  | 'ATTRIBUTE_PATTERN_MISMATCH'
  // Property failures
  | 'PSET_MISSING'
  | 'PROPERTY_MISSING' | 'PROPERTY_EMPTY' // empty: null/''/UNKNOWN, not "wrong" (#6117)
  | 'PROPERTY_VALUE_MISMATCH'
  | 'PROPERTY_DATATYPE_MISMATCH'
  | 'PROPERTY_DATATYPE_UNKNOWN' // property found, its dataType is not known here (#5224)
  | 'PROPERTY_OUT_OF_BOUNDS'
  // Classification failures
  | 'CLASSIFICATION_MISSING'
  | 'CLASSIFICATION_SYSTEM_MISMATCH'
  | 'CLASSIFICATION_VALUE_MISMATCH'
  | 'CLASSIFICATION_UNRESOLVED' // classified, but attributes unreadable here (#3948)
  // Material failures
  | 'MATERIAL_MISSING'
  | 'MATERIAL_VALUE_MISMATCH'
  | 'MATERIAL_UNRESOLVED' // materially associated, but attributes unreadable here (#5227)
  // PartOf failures
  | 'PARTOF_RELATION_MISSING'
  | 'PARTOF_ENTITY_MISMATCH'
  | 'PARTOF_PREDEFINED_TYPE_MISMATCH'
  | 'PARTOF_PREDEFINED_TYPE_MISSING'
  // Prohibited failures
  | 'PROHIBITED_ATTRIBUTE_EXISTS'
  | 'PROHIBITED_PROPERTY_EXISTS'
  | 'PROHIBITED_CLASSIFICATION_EXISTS'
  | 'PROHIBITED_MATERIAL_EXISTS';

export type {
  IFCDataAccessor,
  PropertyValueResult,
  PropertySetInfo,
  ClassificationInfo,
  MaterialInfo,
  ParentInfo,
} from './accessor-types.js';

// ============================================================================
// Validator Options
// ============================================================================

/** Options for the validation process */
export interface ValidatorOptions {
  /** Translation service for human-readable output */
  translator?: TranslationService;
  /** Maximum entities to validate (for preview/sampling) */
  maxEntities?: number;
  /** Progress callback */
  onProgress?: (progress: ValidationProgress) => void;
  /** Whether to include passing entities in results (default: true) */
  includePassingEntities?: boolean;
  /**
   * How often (ms of CPU work) the validator yields to the event loop
   * so a host UI can repaint and progress callbacks become visible
   * (default: 40). Validation is otherwise pure CPU work whose awaits
   * resolve through microtasks only — without these yields a browser
   * cannot paint a single frame for the whole run.
   */
  yieldEveryMs?: number;
  /** IDS 1.1 PREVIEW: required to validate a document that uses 1.1 candidate features. */
  preview?: IDSPreviewFlags;
}

/** Validation progress information */
export interface ValidationProgress {
  /** Current phase */
  phase: 'filtering' | 'validating' | 'complete';
  /** Current specification index */
  specificationIndex: number;
  /** Total specifications */
  totalSpecifications: number;
  /** Entities processed in current specification */
  entitiesProcessed: number;
  /** Total entities to process in current specification */
  totalEntities: number;
  /** Overall percentage (0-100) */
  percentage: number;
}

// ============================================================================
// Translation Service Interface
// ============================================================================

/** Supported locales for translation */
export type SupportedLocale = 'en' | 'de' | 'fr' | 'it' | 'ru';

/** Translation service interface */
export interface TranslationService {
  /** Current locale */
  readonly locale: SupportedLocale;

  /** Translate a key with optional parameters */
  t(key: string, params?: Record<string, string | number>): string;

  /** Describe a facet in human-readable form */
  describeFacet(
    facet: IDSFacet,
    context: 'applicability' | 'requirement'
  ): string;

  /** Describe a constraint value */
  describeConstraint(constraint: IDSConstraint): string;

  /** Describe a failure reason */
  describeFailure(result: IDSRequirementResult): string;

  /** Describe a requirement */
  describeRequirement(requirement: IDSRequirement): string;

  /** Get status text */
  getStatusText(status: 'pass' | 'fail' | 'not_applicable'): string;

  /** Get optionality text */
  getOptionalityText(optionality: RequirementOptionality): string;

  /** Get relationship description */
  getRelationDescription(relation: PartOfRelation): string;
}
