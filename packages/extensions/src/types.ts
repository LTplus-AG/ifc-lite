/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared types for @ifc-lite/extensions.
 *
 * The manifest schema mirrors `docs/architecture/ai-customization/01-extension-model.md §1`.
 * Capability grammar mirrors `02-security.md §3`. Keep this file in sync with
 * the RFC; the schema is authoritative.
 */

// ============================================================================
// Primitive helpers
// ============================================================================

/** JSON-serialisable value. Substrate for stored configuration. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

// ============================================================================
// Result type — used everywhere validation can fail.
// ============================================================================

export interface ValidationError {
  /** JSONPath-like path into the input (e.g. `contributes.toolbar[0].command`). */
  path: string;
  /** Stable error code for programmatic handling. */
  code: ValidationErrorCode;
  /** Human-readable message. */
  message: string;
  /** Optional remediation hint shown to authors / repair loop. */
  hint?: string;
}

export type ValidationErrorCode =
  | 'required'
  | 'type_mismatch'
  | 'unknown_field'
  | 'invalid_value'
  | 'invalid_format'
  | 'invalid_capability'
  | 'invalid_when'
  | 'invalid_slot'
  | 'invalid_id'
  | 'invalid_semver'
  | 'invalid_engine_range'
  | 'invalid_activation'
  | 'invalid_reference'
  | 'invalid_widget'
  | 'invalid_manifest_version' | 'ambiguous_authority'; // charter rules, authority/charter.ts

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: ValidationError[] };

// ============================================================================
// Capability grammar
// ============================================================================

export type CapabilityScope =
  | 'model'
  | 'viewer'
  | 'export'
  | 'storage'
  | 'network' | 'semantic'
  | 'secret'
  | 'command'
  | 'ui';

/** Parsed capability — produced by `parseCapability`. */
export interface Capability {
  /** The original capability string (for round-tripping). */
  raw: string;
  scope: CapabilityScope;
  action: string;
  /**
   * Target pattern, if a `:target` was provided. `undefined` means the
   * capability has no target (e.g. `model.read`, `model.create`).
   */
  target?: CapabilityTarget;
}

export interface CapabilityTarget {
  /** Original target string, lowercased for network.fetch DNS matching. */
  raw: string;
  /** Pre-compiled matcher segments — see `capability/match.ts`. */
  segments: CapabilityTargetSegment[];
  /** True iff the target is `*` (matches anything). */
  isUniversalWildcard: boolean;
}

export type CapabilityTargetSegment =
  | { kind: 'literal'; value: string }
  | { kind: 'glob' }; // matches a single segment

export type RiskTier = 'green' | 'yellow' | 'red';

export interface CapabilityRisk {
  capability: Capability;
  /** Stable catalogue identifier for UI localization and analytics. */
  capabilityId: string;
  tier: RiskTier;
  /** Stable explanation for the computed tier and description. */
  reasonCode:
    | 'catalogue'
    | 'unknown-capability'
    | 'missing-required-target'
    | 'universal-wildcard-target'
    | 'host-pattern-wildcard'
    | 'target-pattern-wildcard'
    | 'specific-network-host';
  /** Plain-English diagnostic for logs, prompts, and non-localized consumers. */
  description: string;
}

/** Result of diffing two capability sets. */
export interface CapabilityDiff {
  added: Capability[];
  removed: Capability[];
  unchanged: Capability[];
}

// ============================================================================
// When clause language
// ============================================================================

export type WhenExpression =
  | { kind: 'literal'; value: string | number | boolean }
  | { kind: 'identifier'; name: string }
  | { kind: 'not'; operand: WhenExpression }
  | { kind: 'and'; left: WhenExpression; right: WhenExpression }
  | { kind: 'or'; left: WhenExpression; right: WhenExpression }
  | { kind: 'compare'; op: WhenCompareOp; left: WhenExpression; right: WhenExpression };

export type WhenCompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=';

/** Context values available to `when` clauses. Extend cautiously. */
export interface WhenContext {
  [key: string]: WhenValue;
}

export type WhenValue = string | number | boolean | undefined;

// ============================================================================
// Activation events
// ============================================================================

export type ActivationEvent =
  | 'onStartup'
  | 'onModelLoad'
  | `onCommand:${string}`
  | `onLens:${string}`
  | `onExporter:${string}`
  | `onIdsValidator:${string}`
  | `onSchema:${string}`
  | `onSlot:${string}`;

// ============================================================================
// Manifest schema (v1)
// ============================================================================

export interface ExtensionManifest {
  manifestVersion: 1;
  id: string;
  name: string;
  description: string;
  version: string;
  author?: ManifestAuthor;
  license?: string;
  engines: { ifcLiteSdk: string };
  capabilities: string[];
  activation: ActivationEvent[];
  contributes?: ManifestContributions;
  entry: ManifestEntry;
  tests?: ManifestTest[];
  l10n?: Record<string, Record<string, string>>;
  readme?: string;
}

export interface ManifestAuthor {
  name: string;
  url?: string;
  email?: string;
}

export interface ManifestEntry {
  activate?: string;
  deactivate?: string;
  commands?: Record<string, string>;
  triggers?: Record<string, string>;
}

export interface ManifestContributions {
  commands?: CommandContribution[];
  toolbar?: ToolbarContribution[];
  dock?: DockContribution[];
  contextMenu?: ContextMenuContribution[];
  keybindings?: KeybindingContribution[];
  lenses?: LensContribution[];
  exporters?: ExporterContribution[];
  idsValidators?: IdsValidatorContribution[];
  statusBar?: StatusBarContribution[];
  /**
   * Flow graphs the extension ships, distributed via the `.iflx` bundle.
   *
   * Added without a manifest-version bump on purpose: the contributions
   * validator ignores keys it does not know, so an older host simply skips
   * `flows` and loads the rest of the extension. Bumping the version would buy
   * nothing for that, and would make every newly authored bundle — flows or
   * not — unloadable by older viewers.
   */
  flows?: FlowGraphContribution[];
}

export interface CommandContribution {
  id: string;
  title: string;
  description?: string;
  icon?: string;
  paletteCategory?: string;
}

export type ToolbarSlot = 'toolbar.left' | 'toolbar.right' | 'toolbar.center';

export interface ToolbarContribution {
  command: string;
  slot: ToolbarSlot;
  when?: string;
  order?: number;
}

/**
 * Runtime shape published into the slot registry for toolbar slots.
 * Extends the manifest `ToolbarContribution` with the linked
 * command's `icon` and `title` so the host renderer can show the
 * authored icon + a meaningful tooltip without re-querying the
 * manifest. The loader populates these from `contributes.commands`
 * at manifest-to-slot translation time.
 */
export interface ResolvedToolbarContribution extends ToolbarContribution {
  /** Icon key from the command (see icon registry in the host). */
  icon?: string;
  /** Human-readable command title — shown as tooltip / aria-label. */
  title?: string;
}

export type DockSlot = 'dock.left' | 'dock.right' | 'dock.bottom';

export interface DockContribution {
  id: string;
  slot: DockSlot;
  title: string;
  icon?: string;
  widget: string;
  when?: string;
}

export type ContextMenuSlot =
  | 'contextMenu.entity'
  | 'contextMenu.canvas'
  | 'contextMenu.tree';

export interface ContextMenuContribution {
  command: string;
  slot: ContextMenuSlot;
  when?: string;
  group?: string;
}

/**
 * Runtime context-menu payload — same enrichment story as
 * `ResolvedToolbarContribution`. Loader fills `icon` + `title` from
 * the linked command so the menu can render the authored icon and
 * meaningful label.
 */
export interface ResolvedContextMenuContribution extends ContextMenuContribution {
  icon?: string;
  title?: string;
}

export interface KeybindingContribution {
  command: string;
  key: string;
  when?: string;
}

export interface LensContribution {
  id: string;
  name: string;
  description?: string;
  evaluator: string;
}

export interface ExporterContribution {
  id: string;
  name: string;
  mimeType: string;
  extension: string;
  handler: string;
}

export interface IdsValidatorContribution {
  id: string;
  name: string;
  handler: string;
}

/**
 * A flow graph (`@ifc-lite/flow` `FlowDocument`) the extension ships.
 * `packages/extensions` does not depend on `@ifc-lite/flow`, so the
 * contribution here is structural only — `path` names the `*.flow.json`
 * file inside the bundle; the host (which does depend on `@ifc-lite/flow`)
 * reads, parses, and wiring-validates it, and bounds its declared
 * capabilities against the extension's grants.
 */
export interface FlowGraphContribution {
  id: string;
  name: string;
  description?: string;
  path: string;
}

export type StatusBarSlot = 'statusBar.left' | 'statusBar.right';

export interface StatusBarContribution {
  id: string;
  slot: StatusBarSlot;
  text: string;
  command?: string;
  when?: string;
  order?: number;
}

export interface ManifestTest {
  name: string;
  command: string;
  fixture: string;
  args?: Record<string, unknown>;
  expect: ManifestTestExpect;
}

export interface ManifestTestExpect {
  mimeType?: string;
  minBytes?: number;
  maxBytes?: number;
  regex?: string;
  jsonShape?: Record<string, unknown>;
}

// ============================================================================
// Bundle layout
// ============================================================================

/** An in-memory representation of an extension on disk or unpacked from .iflx. */
export interface Bundle {
  manifest: ExtensionManifest;
  /** Map from relative path → file contents. */
  files: Map<string, BundleFile>;
  /** Optional source descriptor (for diagnostics). */
  source?: BundleSource;
}

export interface BundleFile {
  /** Path relative to the bundle root, forward-slash normalised. */
  path: string;
  /** Raw file bytes. */
  bytes: Uint8Array;
  /** Best-effort decoded text. Undefined for binary files. */
  text?: string;
}

export interface BundleSource {
  kind: 'directory' | 'iflx' | 'memory';
  /** Best-effort origin description — directory path, URL, etc. */
  origin?: string;
}

// ============================================================================
// Slot registry
// ============================================================================

/** A contribution registered by an extension into a named slot. */
export interface SlotContribution<T = unknown> {
  /** Extension id that contributed this. */
  extensionId: string;
  /** Slot identifier (e.g. `toolbar.right`, `commandPalette`). */
  slot: string;
  /** Original contribution payload from the manifest. */
  payload: T;
}

export type SlotListener<T = unknown> = (
  contributions: SlotContribution<T>[],
) => void;
