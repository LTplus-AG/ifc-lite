/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sandbox — QuickJS-in-WASM script execution environment.
 *
 * Architecture:
 * - One WASM module loaded per app lifetime (shared across sandboxes), retired
 *   and replaced if a teardown abort poisons it (see quickjs-module.ts, #1922)
 * - Each sandbox creates a fresh QuickJS context (cheap — a few KB)
 * - The `bim` API is built inside the context via bridge.ts
 * - Scripts run synchronously inside QuickJS
 * - Memory and CPU limits enforced per-context
 * - TypeScript is transpiled to JS before execution (type-stripping)
 */

import { type QuickJSWASMModule } from 'quickjs-emscripten';
import type { BimContext } from '@ifc-lite/sdk';
import type { SandboxConfig, ScriptResult } from './types.js';
import { DEFAULT_LIMITS, DEFAULT_PERMISSIONS } from './types.js';
import {
  acquireQuickJSModule,
  isQuickJSModuleRetired,
  markRuntimeAborted,
  retireQuickJSModule,
} from './quickjs-module.js';
import { DISPOSED_MESSAGE, SandboxAbortError, ScriptError } from './sandbox-errors.js';
import { executeSandboxEval, safeDispose, type SandboxEvalState } from './sandbox-eval.js';

/**
 * Re-exported from its own module so every existing import path keeps working;
 * see quickjs-module.ts for what it now means (it is a diagnostic, not a
 * "scripting is dead" flag — #1922 recovery replaces the poisoned module).
 */
export { isSandboxRuntimeAborted } from './quickjs-module.js';
export { SandboxAbortError, ScriptError };

let nextSandboxSessionId = 1;

function createSandboxSessionId(): string {
  const sessionId = nextSandboxSessionId;
  nextSandboxSessionId += 1;
  return `sandbox-${sessionId}`;
}

export class Sandbox {
  /**
   * The WASM module this sandbox's runtime was created on (#1922).
   *
   * Held so `dispose()` can retire exactly the module that aborted — the
   * cached one may already be a different instance by then — and so
   * `moduleRetired` can tell a host that this sandbox is running on a module
   * whose abort latch has fired. Cleared by `dispose()`: keeping it would pin
   * a retired module's heap for as long as the caller holds the sandbox.
   */
  private module: QuickJSWASMModule | null = null;
  private config: Required<Omit<SandboxConfig, 'onExportWarnings'>> & Pick<SandboxConfig, 'onExportWarnings'>;
  private readonly state: SandboxEvalState = {
    runtime: null,
    vm: null,
    bridge: null,
    pendingEvalHandle: null,
    evalStartTime: 0,
    interrupted: false,
    isDisposed: false,
  };
  private readonly sessionId = createSandboxSessionId();
  /**
   * Tail of the per-sandbox run queue (#2110).
   *
   * The bridge's capture state — the `logs` array, its byte total and the
   * `truncated` flag — is built once per sandbox and closed over by the
   * console functions, so it belongs to the sandbox, not to a run. `eval()`
   * resets it before every script. Two overlapping `eval()` calls therefore
   * shared one buffer: the second call's reset wiped output the first was
   * still accumulating, and each run's `ScriptResult.logs` could come back
   * short, empty, or carrying the other run's entries.
   *
   * Every `eval()` chains onto this promise, so a second call queues behind
   * the first instead of interleaving with it. Sequential callers — the
   * viewer, and every caller that awaits its result — see no change at all;
   * a concurrent caller trades overlap for correctness, which is the only
   * reading of the contract under which its results were ever meaningful.
   *
   * Rejections are absorbed here: a failed run must not poison the queue for
   * the runs behind it, and each caller still receives its own rejection from
   * the promise `eval()` returned to it.
   */
  private evalQueue: Promise<void> = Promise.resolve();

  /**
   * Whether `dispose()` has run. A disposed sandbox rejects every later
   * `eval()`; callers holding one across an async boundary (a React cleanup,
   * an extension unload) can check this instead of catching.
   */
  get disposed(): boolean {
    return this.state.isDisposed;
  }

  /**
   * Whether the WASM module backing this sandbox was retired after a teardown
   * abort (#1922).
   *
   * True means some sandbox on this module hit the upstream
   * `JS_FreeRuntime` assertion, so emscripten's module-wide `ABORT` latch has
   * fired: this sandbox still *runs* scripts, but its own teardown can no
   * longer report a failure, and it will silently leak whatever
   * `JS_FreeRuntime` does not reach. A long-lived host (the extension runtime)
   * should drop such a sandbox and create a new one — the replacement is built
   * on a fresh module, so no page reload is needed. Sandboxes created per run
   * (the viewer's script panel) never observe this: they are already gone.
   *
   * Always false after `dispose()`, which releases the module reference.
   */
  get moduleRetired(): boolean {
    return isQuickJSModuleRetired(this.module);
  }

  constructor(
    private sdk: BimContext,
    config: SandboxConfig = {},
  ) {
    this.config = {
      permissions: { ...DEFAULT_PERMISSIONS, ...config.permissions },
      limits: { ...DEFAULT_LIMITS, ...config.limits },
      jsonBridgeArguments: config.jsonBridgeArguments ?? false,
      network: config.network ?? { grants: [] },
      semantic: config.semantic ?? { grants: [] },
      onExportWarnings: config.onExportWarnings,
    };
  }

  /** Initialize the sandbox (loads WASM module if not cached) */
  async init(): Promise<void> {
    // Checked on both sides of the await, for the same reason `runEval` checks
    // both sides of the transpile: `await getModule()` is a suspension point,
    // and a dispose() landing in it would otherwise be invisible to the code
    // that resumes. Allocating a runtime, context and bridge on a sandbox that
    // already reads as disposed leaks all three — `dispose()` has already run
    // and nulled its fields, so nothing will ever free them and no caller is
    // holding anything that could. Both checks precede every allocation, so
    // the rejection leaves nothing behind.
    if (this.state.isDisposed) throw new Error(DISPOSED_MESSAGE);
    const [module, { buildBridge }] = await Promise.all([
      acquireQuickJSModule(),
      import('./bridge.js'),
    ]);
    if (this.state.isDisposed) throw new Error(DISPOSED_MESSAGE);
    // Set this.runtime before the try so dispose() can free it if any
    // subsequent step (newContext / buildBridge) throws — otherwise a failed
    // init() leaks the WASM runtime for the page/process lifetime, since the
    // caller never receives a handle to dispose.
    // Recorded alongside it, and for the same reason: a dispose() that has to
    // retire the module must know which instance this runtime came from.
    this.module = module;
    this.state.runtime = module.newRuntime();

    try {
      // Apply resource limits
      this.state.runtime.setMemoryLimit(this.config.limits.memoryBytes ?? DEFAULT_LIMITS.memoryBytes);
      this.state.runtime.setMaxStackSize(this.config.limits.maxStackBytes ?? DEFAULT_LIMITS.maxStackBytes);

      // CPU limit via interrupt handler — reads instance field set by eval()
      const timeoutMs = this.config.limits.timeoutMs ?? DEFAULT_LIMITS.timeoutMs;
      this.state.runtime.setInterruptHandler(() => {
        if (this.state.evalStartTime > 0 && Date.now() - this.state.evalStartTime > timeoutMs) {
          this.state.interrupted = true;
          return true; // Interrupt execution
        }
        return false;
      });

      this.state.vm = this.state.runtime.newContext();

      // Build the bim API inside the sandbox
      this.state.bridge = buildBridge(
        this.state.vm, this.sdk, this.config.permissions,
        { sandboxSessionId: this.sessionId, jsonBridgeArguments: this.config.jsonBridgeArguments, onExportWarnings: this.config.onExportWarnings },
        this.config.network.grants, this.config.network.transport, this.config.limits.maxDumpDepth,
        this.config.semantic.grants, this.config.semantic.runner,
      );
    } catch (err) {
      // dispose() is idempotent — it clears each field before freeing it, so
      // the bridge, vm and runtime are released in order and never twice.
      this.dispose();
      throw err;
    }
  }

  /**
   * Execute a script in the sandbox.
   *
   * Supports both JavaScript and TypeScript (TypeScript is type-stripped before execution).
   *
   * Runs are serialized per sandbox: calling `eval()` while another run is in
   * flight queues behind it rather than interleaving with it (#2110). One
   * sandbox owns one QuickJS realm and one log-capture buffer, so overlapping
   * runs could never have been independent.
   */
  eval(code: string, options?: { filename?: string; typescript?: boolean }): Promise<ScriptResult> {
    // The queue is advanced *synchronously* on call, so ordering follows call
    // order even when callers never await between calls. Doing it inside the
    // async body would let two callers both read the same tail and run
    // concurrently — the defect this exists to prevent.
    const run = this.evalQueue.then(() => this.runEval(code, options));
    this.evalQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** One script execution. Only ever called from the `evalQueue` chain. */
  private runEval(
    code: string,
    options?: { filename?: string; typescript?: boolean },
  ): Promise<ScriptResult> {
    const timeoutMs = this.config.limits.timeoutMs ?? DEFAULT_LIMITS.timeoutMs;
    return executeSandboxEval(this.state, code, options, timeoutMs);
  }

  /**
   * Dispose the sandbox and free WASM memory.
   *
   * Each field is cleared *before* the step that frees it, so a step that
   * throws is never retried. That matters for `runtime.dispose()`: an
   * out-of-memory or CPU-interrupt exception raised inside a drained promise
   * job leaves QuickJS holding objects with leaked refcounts, and upstream
   * `JS_FreeRuntime` then trips `assert(list_empty(&rt->gc_obj_list))` and
   * throws out of `dispose()` part-way through freeing the runtime (#1922).
   * Re-entering it — from a second `dispose()`, a React cleanup, or an
   * extension unload — would free those same structures twice.
   *
   * The failure is still reported: the throw propagates, so a caller that
   * cannot tolerate a broken teardown still sees it, and the leak-oracle
   * tests in dispose-leak.test.ts still fail on a retained handle.
   *
   * The steps run in sequence rather than through a `finally` chain. Freeing
   * the runtime after a throwing `vm.dispose()` would run `JS_FreeRuntime`
   * against a live context, which aborts the WASM module for the rest of the
   * document — a worse outcome than the ~17KB the skipped free costs, and it
   * would mask the original error.
   *
   * The abort itself is upstream and cannot be prevented from here (#1922) —
   * see `SandboxAbortError` for what was measured and what is done instead.
   * What *is* done here is to retire the aborted WASM module, so the next
   * sandbox is created on a fresh one instead of inheriting a poisoned heap
   * and a fired `ABORT` latch (see quickjs-module.ts).
   */
  dispose(): void {
    const bridge = this.state.bridge;
    const pendingEvalHandle = this.state.pendingEvalHandle;
    const vm = this.state.vm;
    const runtime = this.state.runtime;
    const module = this.module;
    this.state.bridge = null;
    this.state.pendingEvalHandle = null;
    this.state.vm = null;
    this.state.runtime = null;
    this.module = null;
    // Set before the frees, not after: if `runtime.dispose()` aborts, the
    // sandbox must already read as disposed, so a later eval() reports a dead
    // sandbox instead of running against half-freed structures.
    this.state.isDisposed = true;

    // The in-flight run's eval-result handle goes first: it is an unmanaged
    // lifetime, and leaving it alive is what makes `runtime.dispose()` abort
    // the module (#1922). The run itself observes the disposal and rejects.
    safeDispose(pendingEvalHandle ?? undefined);
    bridge?.dispose();
    vm?.dispose();
    if (!runtime) return;
    try {
      runtime.dispose();
    } catch (err) {
      // Retire before rethrowing. This module's emscripten `ABORT` latch has
      // fired, so from here on nothing running on it can report a teardown
      // failure — the next sandbox must be built somewhere else.
      retireQuickJSModule(module);
      markRuntimeAborted(err);
      throw new SandboxAbortError(err);
    }
  }

}

/**
 * Create and initialize a sandbox.
 *
 * Usage:
 *   const sandbox = await createSandbox(bim, { permissions: { mutate: true } })
 *   const result = await sandbox.eval('bim.query.byType("IfcWall")')
 *   sandbox.dispose()
 */
export async function createSandbox(
  sdk: BimContext,
  config?: SandboxConfig,
): Promise<Sandbox> {
  const sandbox = new Sandbox(sdk, config);
  await sandbox.init();
  return sandbox;
}
