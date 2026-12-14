/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Type definitions for the IDS validation state slice.
 */

import type { FilterGroup } from '@ifc-lite/rules';
import type {
  IDSAuditReport,
  IDSDocument,
  ValidationReport,
  SpecificationResult,
  EntityResult,
  SupportedLocale,
  ValidationProgress,
} from '@ifc-lite/ids';
import type { IdsErrorState } from '../../hooks/ids/resolveValidationTarget.js';
import type { IDSFocusVisibilityOwnership } from '../../lib/ids/visibility-ownership.js';
import type { ValidationReportSnapshot } from '@/lib/validation/reports/history';
import type { CurrentValidationReport } from './idsSlice.validation-report.js';

/** Display options for IDS visualization */
export interface IDSDisplayOptions {
  /** Highlight failed entities in 3D view */
  highlightFailed: boolean;
  /** Highlight passed entities in 3D view */
  highlightPassed: boolean;
  /** Color for failed entities [R, G, B, A] */
  failedColor: [number, number, number, number];
  /** Color for passed entities [R, G, B, A] */
  passedColor: [number, number, number, number];
}

/** IDS filter mode */
export type IDSFilterMode = 'all' | 'failed' | 'passed';

/**
 * Scope for the isolate/color controls.
 * - 'ids': act on the whole validation report (every specification combined)
 * - 'spec': act on the currently active specification only
 */
export type IDSIsolationScope = 'ids' | 'spec';

/**
 * Which IDS isolate action is currently applied, so the panel can show the
 * active button as pressed and toggle it off on a second click. `null` when
 * IDS is not isolating.
 */
export type IDSIsolateMode = 'failed' | 'passed' | 'involved' | null;

/**
 * How the rest of the model is shown when a single IDS result ROW is activated
 * (#2867) — the same three modes, the same names and the same persistence as
 * the clash panel's `ClashFocusMode`, because it is the same action:
 *
 * - 'highlight': keep the whole model visible;
 * - 'isolate':   hide everything except the activated element;
 * - 'ghost':     fade the rest to translucent context (X-Ray).
 *
 * A workspace preference: it survives a report clear and a panel switch, like
 * `clashFocusMode`, so the user picks how they review once rather than per
 * row.
 */
export type IDSFocusMode = 'highlight' | 'isolate' | 'ghost';

export interface IdsTargetFilter { groups: FilterGroup[]; activeGroup: number }

export interface IDSSliceState {
  /** Null validates the whole selected model; a filter narrows candidates for the next run. */
  idsTargetFilter: IdsTargetFilter | null;
  /** Loaded IDS document */
  idsDocument: IDSDocument | null;
  /**
   * Audit report for the loaded IDS document itself — flags authoring
   * issues (missing attributes, invalid IFC entity references, regex
   * errors, etc.). Distinct from `idsValidationReport`, which describes
   * how an IFC model conforms to the IDS.
   */
  idsAuditReport: IDSAuditReport | null;
  /** Whether the audit pipeline is currently running. */
  idsAuditing: boolean;
  /** Validation report (#5138: generalised over its source; today always `source.kind === 'ids'`). */
  idsValidationReport: ValidationReport | null;
  /** Unsaved completion-time evidence for the current report. */
  currentValidationReport: CurrentValidationReport | null;
  /** `idsValidationReport.source.kind`, mirrored so consumers can gate without null-checking the report. */
  validationSource: 'ids' | 'rules' | null;
  /** Currently active specification (for filtering results) */
  idsActiveSpecificationId: string | null;
  /** Currently selected entity in results */
  idsActiveEntityId: { modelId: string; expressId: number } | null;
  /** IDS panel visibility */
  idsPanelVisible: boolean;
  /** Loading state */
  idsLoading: boolean;
  /** Validation progress */
  idsProgress: ValidationProgress | null;
  /** Error message: a caught-exception string, or a catalogued resolver error. */
  idsError: IdsErrorState | null;
  /** Current locale for translations */
  idsLocale: SupportedLocale;
  /** Display options */
  idsDisplayOptions: IDSDisplayOptions;
  /** Filter mode (show all, failed only, passed only) */
  idsFilterMode: IDSFilterMode;
  /**
   * Whether the isolate/color controls act on the whole report ('ids',
   * default) or on the active specification only ('spec'). In 'spec' mode,
   * selecting a specification isolates its involved elements (passed green,
   * failed red) so they can be reviewed in context — per issue #1236.
   */
  idsIsolationScope: IDSIsolationScope;
  /** Which isolate action is currently applied (drives toggle + active state) */
  idsIsolateMode: IDSIsolateMode;
  /**
   * How activating a single result row presents the rest of the model
   * (#2867). Persistent user preference — see {@link IDSFocusMode}.
   */
  idsFocusMode: IDSFocusMode;
  /**
   * The CLAIM the row focus holds on the shared isolation/ghost channels —
   * what it installed and where — so a teardown can release exactly that and
   * nothing else. `null` means the row focus owns neither channel. See
   * `lib/ids/visibility-ownership.ts`.
   */
  idsFocusVisibilityOwned: IDSFocusVisibilityOwnership;
  /** Report colours on (default) or off = original colours (#6373); a new report turns them on. */
  idsColorsShown: boolean;
  /** `colorPresentationRevision` of IDS's last paint; see `lib/ids/color-ownership.ts`. */
  idsColorRevision: number | null;
  /** Cached set of failed entity IDs for efficient lookup */
  idsFailedEntityIds: Set<string>; // "modelId:expressId" format
  /** Cached set of passed entity IDs */
  idsPassedEntityIds: Set<string>;
}

export interface IDSSlice extends IDSSliceState {
  setIdsTargetFilter: (update: (previous: IdsTargetFilter | null) => IdsTargetFilter | null) => void;
  // Document actions
  setIdsDocument: (document: IDSDocument | null) => void;
  clearIdsDocument: () => void;

  // Audit actions
  setIdsAuditReport: (report: IDSAuditReport | null) => void;
  setIdsAuditing: (auditing: boolean) => void;

  // Validation actions
  setIdsValidationReport: (report: ValidationReport | null, snapshot?: ValidationReportSnapshot) => void;
  markValidationReportSaved: (report: ValidationReport, id: string) => void;
  clearIdsValidationReport: () => void;
  setIdsProgress: (progress: ValidationProgress | null) => void;

  // Selection actions
  setIdsActiveSpecification: (specId: string | null) => void;
  setIdsActiveEntity: (ref: { modelId: string; expressId: number } | null) => void;

  // UI actions
  setIdsPanelVisible: (visible: boolean) => void;
  toggleIdsPanel: () => void;
  setIdsLoading: (loading: boolean) => void;
  setIdsError: (error: IdsErrorState | null) => void;
  setIdsLocale: (locale: SupportedLocale) => void;
  setIdsDisplayOptions: (options: Partial<IDSDisplayOptions>) => void;
  setIdsFilterMode: (mode: IDSFilterMode) => void;
  setIdsIsolationScope: (scope: IDSIsolationScope) => void;
  setIdsIsolateMode: (mode: IDSIsolateMode) => void;
  setIdsFocusMode: (mode: IDSFocusMode) => void;
  setIdsFocusVisibilityOwned: (owned: IDSFocusVisibilityOwnership) => void;
  setIdsColorsShown: (shown: boolean) => void;
  setIdsColorRevision: (revision: number | null) => void;

  // Utility getters
  getActiveSpecificationResult: () => SpecificationResult | null;
  getFailedEntitiesForSpec: (specId: string) => EntityResult[];
  getPassedEntitiesForSpec: (specId: string) => EntityResult[];
  getEntityResultById: (modelId: string, expressId: number) => EntityResult | null;
  isEntityFailed: (modelId: string, expressId: number) => boolean;
  isEntityPassed: (modelId: string, expressId: number) => boolean;
}
