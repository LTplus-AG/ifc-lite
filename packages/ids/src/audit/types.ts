/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Public types for IDS document auditing.
 *
 * The auditor inspects an IDS document for authoring issues — invalid XML,
 * missing required attributes, IFC entities or property sets that don't
 * exist for the declared IFC version, malformed restrictions, etc.
 *
 * This is distinct from `IDSValidationReport` (which describes how an IFC
 * model conforms to a valid IDS).
 */

import type {
  FacetType,
  IDSDocument,
  IFCVersion,
  SupportedLocale,
  TranslationService,
} from '../types.js';
import type { IDSPreviewFlags } from '../preview/types.js';

export type { IDSAuditMessageKey } from '../translation/locales/audit-en.js';

/** Severity buckets for audit issues. */
export type IDSAuditSeverity = 'error' | 'warning' | 'info';

/**
 * Stable string-literal codes for every audit issue the library can raise.
 *
 * The leading prefix always matches `IDSAuditIssue.severity`:
 * - `E_*` — `error`
 * - `W_*` — `warning`
 * - `I_*` — `info`
 *
 * Codes are grouped by source: `E_PARSE_*` (parser shim), `E_XSD_*` /
 * `W_XSD_*` (XSD-level checks), `E_IFC_*` / `W_IFC_*` (IFC schema cross-
 * checks), `E_RESTRICTION_*` / `W_RESTRICTION_*` / `W_REGEX_*` /
 * `E_REGEX_*` / `E_CARDINALITY_*` / `W_CARDINALITY_*` (coherence checks).
 *
 * Stable across minor versions — additions are backwards-compatible.
 */
export type IDSAuditCode =
  // Parser
  | 'E_PARSE_XML' // error
  | 'E_PARSE_ROOT' // error
  | 'E_PARSE_FACET' // error
  | 'E_PARSE_UNKNOWN' // error
  // XSD
  | 'E_XSD_REQUIRED_ATTR' // error
  | 'W_XSD_MISSING_TITLE' // warning: <info><title> missing or empty
  | 'E_XSD_ENUM' // error
  | 'E_XSD_PATTERN' // error
  | 'E_XSD_STRUCTURE' // error
  | 'W_XSD_NO_REQUIREMENTS' // warning: specification has no <requirements>
  | 'E_XSD_SCHEMA_LOCATION' // error
  | 'W_XSD_DEPRECATED' // warning
  // IFC schema cross-checks
  | 'E_IFC_ENTITY_UNKNOWN' // error
  | 'E_IFC_PREDEF_TYPE_INVALID' // error
  | 'E_IFC_PSET_UNKNOWN' // error
  | 'W_IFC_PSET_RESERVED_PREFIX' // warning
  | 'E_IFC_PSET_NOT_APPLICABLE' // error: standard property set does not apply to the target entity
  | 'E_IFC_PROP_NOT_IN_PSET' // error: property is not part of the standard property set
  | 'E_IFC_DATATYPE_MISMATCH' // error: declared @dataType disagrees with the standard property type
  /** @deprecated Replaced by `E_IFC_DATATYPE_MISMATCH`; never emitted. Kept for type compatibility. */
  | 'W_IFC_DATATYPE_MISMATCH' // warning (deprecated alias, never emitted)
  | 'E_IFC_ATTR_UNKNOWN_FOR_ENTITY' // error
  | 'E_IFC_PARTOF_RELATION' // error
  | 'E_IFC_PARTOF_ENTITY' // error
  // Restriction & cardinality coherence
  | 'E_RESTRICTION_EMPTY' // error
  | 'W_RESTRICTION_EMPTY_ENTRY' // warning: xs:enumeration contains an empty entry
  | 'E_RESTRICTION_RANGE' // error
  | 'W_RESTRICTION_LENGTH_CONFLICT' // warning: xs:length combined with xs:minLength/xs:maxLength
  | 'E_RESTRICTION_BASE_MISMATCH' // error
  | 'E_RESTRICTION_VALUE_MISMATCH' // error
  | 'E_RESTRICTION_FACET_UNPARSEABLE' // error
  | 'W_REGEX_UNVERIFIED' // warning
  | 'E_REGEX_UNSAFE' // error
  | 'E_CARDINALITY_INVALID' // error
  | 'W_CARDINALITY_PROHIBITED_APPLICABILITY' // warning
  // IFC dataType
  | 'E_IFC_DATATYPE_UNKNOWN' // error
  // Entity requirements (IDS-007): an entity name not in upper case, and a
  // requirement entity no applicable entity can ever be
  | 'E_IFC_ENTITY_CASE' // error
  | 'E_IFC_ENTITY_IMPOSSIBLE' // error
  // IDS 1.1 PREVIEW only (raised only with `preview: { ids11: true }`): a
  // 1.1 candidate feature in use, and duplicate specification identifiers (#339)
  | 'I_IDS11_PREVIEW_FEATURE' // info
  | 'W_IDS11_IDENTIFIER_DUPLICATE'; // warning

/** A single audit finding. */
export interface IDSAuditIssue {
  /** Severity bucket. `error` issues fail the audit; `warning`/`info` do not. */
  severity: IDSAuditSeverity;
  /** Stable string-literal code for programmatic dispatch. */
  code: IDSAuditCode;
  /** Human-readable message. Localised via the translator if one is provided. */
  message: string;
  /** XPath-ish path into the document (e.g., `specifications[0].applicability.facets[1]`). */
  path: string;
  /**
   * Optional 1-based source line of the offending node, when the parser
   * exposes it. Present mainly for `E_PARSE_*` issues.
   */
  line?: number;
  /** Optional 1-based source column for the offending node. */
  column?: number;
  /** Originating facet type when the issue is tied to a specific facet. */
  facetType?: FacetType;
  /** Optional structured detail for callers that want to render rich UI. */
  detail?: Record<string, string | number | undefined>;
}

/** Aggregate audit result. */
export interface IDSAuditReport {
  /**
   * Overall status:
   * - `valid`   — no issues raised
   * - `warning` — only `warning` / `info` issues
   * - `error`   — at least one `error` issue
   */
  status: 'valid' | 'warning' | 'error';
  /** Every issue, in document order, regardless of severity. */
  issues: IDSAuditIssue[];
  /**
   * The parsed document, if parsing succeeded. Even partially-malformed
   * documents may produce a parsed object — callers can render whatever
   * portion was salvaged.
   */
  parsedDocument?: IDSDocument;
}

/** Options for `auditIDSDocument` / `auditIDSStructure`. */
export interface IDSAuditOptions {
  /**
   * Run XSD-level checks (default `true`). Controls structural and enum
   * checks against `ids.xsd`.
   */
  xsdValidation?: boolean;
  /**
   * Cross-check facets against the IFC schema (entities, predefined types,
   * pset/property names, attribute names) for the spec's declared IFC
   * version. Default `true`. Disable to skip the network of lazy IFC
   * schema-data lookups.
   */
  ifcSchemaChecks?: boolean;
  /**
   * Override the IFC version used for cross-checks. Useful when the
   * authoring tool has its own source of truth (e.g., a menubar selector
   * in `ids-flow`). When omitted, each specification's declared
   * `ifcVersion` is used.
   */
  ifcVersion?: IFCVersion;
  /**
   * Run coherence checks (restrictions, cardinality). Default `true`.
   */
  coherenceChecks?: boolean;
  /**
   * IDS 1.1 PREVIEW (unstable). With `ids11`, the document is parsed with
   * the 1.1 candidates, their XML shapes are accepted, each use is reported
   * as `I_IDS11_PREVIEW_FEATURE`, and duplicate specification identifiers
   * are a warning (#339). Default: IDS 1.0 rules only.
   */
  preview?: IDSPreviewFlags;
  /**
   * Locale for audit issue messages (`'en'`, `'de'`, `'fr'`, `'it'`, `'ru'`).
   * Ignored when `translator` is also provided. Default `'en'`.
   */
  locale?: SupportedLocale;
  /**
   * Translation service used to localise `IDSAuditIssue.message` from
   * `audit.<detail.key>` templates. Takes precedence over `locale`.
   */
  translator?: TranslationService;
}
