/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Declarative schema definitions for sandbox bridge namespaces.
 *
 * Kept separate from `bridge-runtime.ts` and `bridge-marshal.ts` so eager
 * schema/typegen consumers and `bridge-runtime.ts` form an acyclic DAG
 * without pulling QuickJS marshaling/unmarshaling onto the viewer startup path.
 */

import type { BimContext } from '@ifc-lite/sdk';
import type { SandboxPermissions } from './types.js';
import type { ArgType } from './bridge-unmarshal.js';

import { buildModelNamespace } from './bridge-model.js';
import { buildQueryNamespace } from './bridge-query.js';
import { buildViewerNamespace } from './bridge-viewer.js';
import { buildMutateNamespace } from './bridge-mutate.js';
import { buildStoreNamespace } from './bridge-store.js';
import { buildCreateMethods } from './bridge-create.js';
import { buildFilesNamespace } from './bridge-files.js';
import { buildExportNamespace } from './bridge-export.js';
import { buildScheduleNamespace } from './bridge-schedule.js';
import { buildStructuralNamespace } from './bridge-structural.js';
import { buildIdsNamespace } from './bridge-ids.js';
import { buildClashNamespace } from './bridge-clash.js';
import { buildCostNamespace } from './bridge-cost.js';
import { buildUiNamespace, type AppendUiSurface } from './bridge-ui.js';
import { buildNetworkNamespace } from './bridge-network.js';
import { buildSemanticNamespace } from './bridge-semantic.js';

/** How to marshal the return value back to QuickJS */
type ReturnType =
  | 'void'               // No return value
  | 'string'             // Return as vm.newString()
  | 'stringOrUint8Array' // Return as vm.newString() or genuine QuickJS Uint8Array
  | 'value'              // Return as marshalValue() (generic)

export type LlmTaskIntent =
  | 'create'
  | 'inspect'
  | 'modify'
  | 'visualize'
  | 'repair'
  | 'export';

export type MethodPlacementKind =
  | 'storey-relative'
  | 'world'
  | 'wall-local'
  | 'explicit-placement'
  | 'element-target';

export interface MethodSemanticContract {
  /** High-level tasks where this method is especially relevant */
  taskTags?: LlmTaskIntent[];
  /** Expected placement frame for geometry methods */
  placement?: MethodPlacementKind;
  /** Required keys inside the params object */
  requiredKeys?: string[];
  /** Alternative required key groups, where any one group is valid */
  anyOfKeys?: string[][];
  /** Numeric keys that should be positive when provided as literals */
  positiveKeys?: string[];
  /** Point-array arity checks for literal vectors */
  pointArity?: Record<string, number>;
  /** Axis keys that must not collapse to the same point */
  axisPair?: [string, string];
  /** Keys that should never be used with this helper */
  forbiddenKeys?: Array<{ key: string; message: string }>;
  /** Shared custom validator hook name for prompt/preflight/hints */
  customValidationId?: 'slab-shape' | 'roof-shape' | 'generic-element' | 'axis-element';
  /** Guidance for when to choose this helper */
  useWhen?: string;
  /** Warnings or repair hints attached to the contract */
  cautions?: string[];
  /** Whether repairs should inspect the loaded model first */
  inspectFirst?: boolean;
}

export interface MethodSchema {
  /** Method name exposed in QuickJS (e.g., 'colorize') */
  name: string;
  /** Human-readable description for editor completions */
  doc: string;
  /** Argument types, in order */
  args: ArgType[];
  /** Parameter names for generated TypeScript declarations (optional) */
  paramNames?: string[];
  /** Override TypeScript parameter types (indexed by position, undefined = use default) */
  tsParamTypes?: (string | undefined)[];
  /** TypeScript return type for generated declarations (default: inferred from returns) */
  tsReturn?: string;
  /** Execute the SDK call and return a native JS value */
  call: (sdk: BimContext, args: unknown[], context: BridgeCallContext) => unknown;
  /** How to marshal the return value */
  returns: ReturnType;
  /** Shared semantic contract for prompts, validation, and repair hints */
  llmSemantics?: MethodSemanticContract;
}

export interface NamespaceSchema {
  /** Namespace name on the `bim` object (e.g., 'viewer') */
  name: string;
  /** Human-readable description for editor completions */
  doc: string;
  ambientDeclarations?: string[];
  /** Permission key — if false, this namespace is skipped */
  permission: keyof SandboxPermissions;
  methods: MethodSchema[];
}

export interface BridgeCallContext {
  sandboxSessionId: string;
  appendUiSurface?: AppendUiSurface;
  jsonBridgeArguments?: boolean;
  /** Adds a warning to the script's own log, within its budget: a warning of the host is no use to it in the host's console. */
  logWarning?: (message: string) => void;
  /** The host's `SandboxConfig.onExportWarnings`. */
  onExportWarnings?: (warnings: readonly string[]) => void;
  /**
   * Cancellation for host work this call starts (#2419), aborted when the run
   * stops waiting (`timeoutMs`) and when the sandbox is disposed. An async
   * `call:` that can take real time must forward it so its work stops with the run.
   *
   * Optional because the bridge supplies it, not the caller: `buildBridge` gets
   * the session-scoped half and `buildNamespace` adds the signal per call, so a
   * `call:` invoked directly by a unit test can pass a context without one.
   */
  hostSignal?: AbortSignal;
}

export const NAMESPACE_SCHEMAS: NamespaceSchema[] = [
  // ── bim.model ──────────────────────────────────────────────
  buildModelNamespace(),

  // ── bim.query ─────────────────────────────────────────────
  buildQueryNamespace(),

  // ── bim.viewer ─────────────────────────────────────────────
  buildViewerNamespace(),

  // ── bim.mutate ─────────────────────────────────────────────
  buildMutateNamespace(),

  // ── bim.store ──────────────────────────────────────────────
  buildStoreNamespace(),

  // ── bim.lens ───────────────────────────────────────────────
  {
    name: 'lens',
    doc: 'Lens visualization',
    permission: 'lens',
    methods: [
      {
        name: 'presets',
        doc: 'Get built-in lens presets',
        args: [],
        tsReturn: 'unknown[]',
        call: (sdk) => sdk.lens.presets(),
        returns: 'value',
      },
    ],
  },

  // ── bim.create ─────────────────────────────────────────────
  //
  // Auto-discovered from IfcCreator.prototype at module load.
  // Adding a new public method to IfcCreator automatically exposes it
  // in the sandbox — no manual bridge wiring needed.
  //
  {
    name: 'create',
    doc: 'IFC creation from scratch',
    permission: 'export',  // reuses export permission — creation produces files
    methods: buildCreateMethods(),
  },

  // ── bim.files ──────────────────────────────────────────────
  buildFilesNamespace(),

  // ── bim.schedule ───────────────────────────────────────────
  buildScheduleNamespace(),

  // ── bim.structural ─────────────────────────────────────────
  buildStructuralNamespace(),

  // ── bim.cost ───────────────────────────────────────────────
  buildCostNamespace(),

  buildClashNamespace(),
  buildIdsNamespace(),
  // ── bim.export ─────────────────────────────────────────────
  buildExportNamespace(),
  buildUiNamespace(),

  // ── bim.network ────────────────────────────────────────────
  // The empty grant list here is a placeholder for typegen/introspection
  // consumers of this static table (`scripts/generate-bim-globals.mjs`,
  // `bridge-schema.test.ts`) — it carries no real host allow-list.
  // `buildSchemaNamespaces` in `bridge-runtime.ts` rebuilds this entry per
  // sandbox with the graph's ACTUAL `network.fetch:<host>` grants; never used
  // for runtime permission decisions as-is.
  buildNetworkNamespace([]),

  // ── bim.semantic ───────────────────────────────────────────
  // Placeholder for static schema/typegen consumers; rebuilt per sandbox with
  // actual `semantic.evaluate` grants and host runner in `buildSchemaNamespaces`.
  buildSemanticNamespace([]),
];
