/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridge Schema — declarative definitions for sandbox bridge methods.
 *
 * Instead of hand-writing QuickJS handle marshaling for each SDK method,
 * we define a schema (method name, arg types, SDK call, return type).
 * A generic builder creates the QuickJS functions from the schema.
 *
 * Benefits:
 * - Adding a new SDK method = adding one schema entry (no boilerplate)
 * - Impossible to forget handle disposal (generic builder handles it)
 * - Consistent arg validation and error handling
 */

import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { BimContext } from '@ifc-lite/sdk';
import type { Capability } from '@ifc-lite/extensions';
import type { SandboxPermissions } from './types.js';
import type { ArgType, DecodeValue } from './bridge-unmarshal.js';

import { HostWorkQueue, isThenable } from './bridge-async.js';
import { marshalValue } from './bridge-marshal.js';
import { unmarshalArgs } from './bridge-unmarshal.js';
import { creatorRegistry } from './creator-registry.js';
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
import type { FetchTransport } from './network-request.js';
import type { SemanticRuleRunner } from './semantic-rules.js';
/** How to marshal the return value back to QuickJS */
type ReturnType =
  | 'void'       // No return value
  | 'string'     // Return as vm.newString()
  | 'value'      // Return as marshalValue() (generic)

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

// ============================================================================
// Schema Definitions
// ============================================================================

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
  // `buildSchemaNamespaces` below rebuilds this entry per sandbox with the
  // graph's ACTUAL `network.fetch:<host>` grants; never used for runtime
  // permission decisions as-is.
  buildNetworkNamespace([]),

  // ── bim.semantic ───────────────────────────────────────────
  // Placeholder for static schema/typegen consumers; rebuilt per sandbox with
  // actual `semantic.evaluate` grants and host runner in `buildSchemaNamespaces`.
  buildSemanticNamespace([]),
];

// ============================================================================
// Generic Builder
// ============================================================================

/**
 * Build all schema-defined namespaces on the `bim` handle.
 * Skips namespaces whose permission is disabled.
 *
 * `networkGrants` builds `bim.network`'s schema fresh per sandbox (unlike
 * every other namespace, which is a static entry in `NAMESPACE_SCHEMAS`):
 * the allow-list it closes over is the actual `network.fetch:<host>`
 * grants for the running graph, not something a static table can hold.
 * Passing none is the same as passing an empty grant list — every host is
 * refused, which matches the `network` permission defaulting to `false`.
 */
export function buildSchemaNamespaces(
  vm: QuickJSContext,
  bimHandle: QuickJSHandle,
  sdk: BimContext,
  permissions: Required<SandboxPermissions>,
  context: BridgeCallContext,
  hostWork: HostWorkQueue,
  networkGrants: readonly Capability[] = [],
  networkTransport?: FetchTransport,
  semanticGrants: readonly Capability[] = [],
  semanticRunner?: SemanticRuleRunner,
): void {
  // Replace typegen placeholders with namespaces scoped to this sandbox's real grants.
  const { decode } = hostWork.getValueDecoder(vm);
  const realNetwork = buildNetworkNamespace(networkGrants, networkTransport);
  const realSemantic = buildSemanticNamespace(semanticGrants, semanticRunner);
  const schemas = NAMESPACE_SCHEMAS.map((s) =>
    s.name === 'network' ? realNetwork : s.name === 'semantic' ? realSemantic : s,
  );
  for (const schema of schemas) {
    if (!permissions[schema.permission]) continue;
    buildNamespace(vm, bimHandle, sdk, schema, context, hostWork, decode);
  }
}

function buildNamespace(
  vm: QuickJSContext,
  bimHandle: QuickJSHandle,
  sdk: BimContext,
  schema: NamespaceSchema,
  context: BridgeCallContext,
  hostWork: HostWorkQueue,
  decode: DecodeValue,
): void {
  // try/finally, not a bare sequence: a throw anywhere in the registration
  // loop would otherwise orphan `nsHandle` (and the in-flight `fn`), and an
  // orphaned handle makes the runtime's own dispose() abort the WASM module
  // — see disposeOrphan() below for the full mechanism (#1905).
  const nsHandle = vm.newObject();
  try {
    for (const method of schema.methods) {
      const fn = vm.newFunction(method.name, (...handles: QuickJSHandle[]) => {
        // Host-side errors (capability denials, SDK exceptions, type
        // errors) MUST be re-thrown as a plain `Error` with a string
        // message. Throwing a custom Error subclass — or any non-plain
        // object — across the QuickJS native-callback boundary leaves
        // the realm in a corrupt state: a subsequent handle access
        // throws "Lifetime not alive". Normalising to a plain Error
        // here keeps the failure a clean, catchable script exception.
        const label = `bim.${schema.name}.${method.name}`;
        try {
          const nativeArgs = unmarshalArgs(vm, handles, method.args, decode, context.jsonBridgeArguments);
          // `hostWork.signal` is read here, per call, rather than captured when
          // the namespace is built: the queue swaps in a fresh controller after
          // a run gives up waiting, so a cached signal would hand every later
          // run on this sandbox one that is already aborted.
          const result = method.call(sdk, nativeArgs, { ...context, hostSignal: hostWork.signal });
          // An async method's failure is a *rejection*, never a throw, so the
          // catch below can never see it. Marshalling the promise as a value
          // was worse than useless: `marshalValue` found no own properties on
          // it and handed the script `{}`, so the call reported a clean pass
          // carrying nothing while the rejection escaped as an unhandled host
          // error and killed the page's run (#2305). Hand the realm a real
          // promise instead — see bridge-async.ts.
          if (isThenable(result)) {
            // The resolved value goes through `marshalReturn` with this
            // method's declared `returns`, exactly as the synchronous path
            // does. Marshalling it with `marshalValue` instead would have made
            // an async method's conversion silently diverge from its own
            // schema: a `returns: 'string'` method would hand a number back as
            // a number rather than the `vm.null` the contract promises.
            return hostWork.adopt(vm, result, label, (ctx, value) =>
              marshalReturn(ctx, value, method.returns) ?? ctx.undefined,
            );
          }
          return marshalReturn(vm, result, method.returns);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          // Many `call:` implementations already name themselves in the message
          // they throw (`bim.clash.run: elements must be an array…`), so an
          // unconditional prefix rendered them as
          // "bim.clash.run: bim.clash.run: …". Prefix only what is not already
          // attributed.
          throw new Error(msg.startsWith(`${label}:`) ? msg : `${label}: ${msg}`);
        }
      });
      try {
        vm.setProp(nsHandle, method.name, fn);
      } finally {
        fn.dispose();
      }
    }

    vm.setProp(bimHandle, schema.name, nsHandle);
  } finally {
    nsHandle.dispose();
  }
}

export function disposeSchemaNamespaceSession(context: BridgeCallContext): void {
  creatorRegistry.removeSession(context.sandboxSessionId);
}

/** Marshal a native JS value back to a QuickJS handle */
function marshalReturn(vm: QuickJSContext, value: unknown, type: ReturnType): QuickJSHandle | undefined {
  switch (type) {
    case 'void':
      return undefined;
    case 'string':
      return typeof value === 'string' ? vm.newString(value) : vm.null;
    case 'value':
      return marshalValue(vm, value);
  }
}

export { marshalValue };
