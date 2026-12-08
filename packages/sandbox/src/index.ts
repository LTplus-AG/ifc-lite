/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/sandbox — QuickJS-in-WASM sandboxed script execution
 *
 * Runs user scripts in a secure, isolated environment with only the
 * `bim.*` API exposed. No DOM, no global `fetch`. Outbound HTTP is
 * available only through `bim.network.fetch`, gated by the `network`
 * permission (off by default) plus an exact-host grant list re-checked
 * on every call — see `network-request.ts` and `bridge-network.ts`.
 *
 * @example
 * ```ts
 * import { createSandbox } from '@ifc-lite/sandbox';
 * import { createBimContext } from '@ifc-lite/sdk';
 *
 * const bim = createBimContext({ backend: myBackend });
 * const sandbox = await createSandbox(bim, {
 *   permissions: { mutate: true },
 *   limits: { timeoutMs: 10_000 },
 * });
 *
 * const result = await sandbox.eval(`
 *   const walls = bim.query.byType('IfcWall');
 *   console.log('Found', walls.length, 'walls');
 *   walls.length;
 * `);
 *
 * console.log(result.value);  // number of walls
 * console.log(result.logs);   // captured console.log output
 *
 * sandbox.dispose();
 * ```
 */

export {
  Sandbox,
  ScriptError,
  SandboxAbortError,
  createSandbox,
  isSandboxRuntimeAborted,
} from './sandbox.js';
export { buildBridge } from './bridge.js';
export { NAMESPACE_SCHEMAS } from './bridge-namespaces.js';
export { marshalValue } from './bridge-marshal.js';
export type {
  NamespaceSchema,
  MethodSchema,
  MethodSemanticContract,
  MethodPlacementKind,
  LlmTaskIntent,
} from './bridge-namespaces.js';
export { transpileTypeScript } from './transpile.js';
// Only the GATED entry point is public. The mechanical primitive under it
// (`executeUngatedRequest`, which has no allow-list) is package-private: it is
// exported from `network-request.ts` only for that module's own local-server
// tests, and neither this entry nor the package `exports` map exposes it. A
// published function that skips the grant check is an invitation to call it. Tests and hosts that need a different transport pass one to
// `coreNetworkRequest` — the grant check still runs first.
export {
  coreNetworkRequest,
  isHostGranted,
  NetworkDeniedError,
} from './network-request.js';
export type {
  FetchTransport,
  NetworkMethod,
  NetworkRequestInit,
  NetworkResponse,
} from './network-request.js';
export {
  hasSemanticEvaluateGrant,
  validateSemanticRuleRequest,
  SemanticDeniedError,
  SEMANTIC_RULE_DEFAULTS,
  SEMANTIC_RULE_CEILINGS,
} from './semantic-rules.js';
export type {
  SemanticRdfFormat,
  SemanticRdfInput,
  SemanticRuleOperation,
  SemanticSelectQuery,
  SemanticRuleLimits,
  SemanticRuleRequest,
  SemanticRuleStepResult,
  SemanticShaclFinding,
  SemanticTerm,
  SemanticQueryResult,
  SemanticRuleMetrics,
  SemanticRuleResult,
  SemanticRuleRunner,
} from './semantic-rules.js';

export type {
  SandboxConfig,
  SandboxPermissions,
  SandboxLimits,
  ScriptResult,
  LogEntry,
  SandboxConsoleLevel,
} from './types.js';

export {
  DEFAULT_PERMISSIONS,
  DEFAULT_LIMITS,
  SANDBOX_CONSOLE_LEVELS,
} from './types.js';
