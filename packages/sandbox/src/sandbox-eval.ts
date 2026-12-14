/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Script evaluation, handle cleanup, and host-work draining helpers for `Sandbox`.
 */

import type { QuickJSContext, QuickJSHandle, QuickJSRuntime } from 'quickjs-emscripten';
import { DEFAULT_LIMITS, type ScriptResult } from './types.js';
import type { buildBridge } from './bridge.js';
import { DISPOSED_MESSAGE, ScriptError } from './sandbox-errors.js';

/**
 * Live mutable runtime state shared between `Sandbox` lifecycle methods
 * (`init`, `dispose`) and `executeSandboxEval` across `await` suspension points.
 */
export interface SandboxEvalState {
  runtime: QuickJSRuntime | null;
  vm: QuickJSContext | null;
  bridge: ReturnType<typeof buildBridge> | null;
  /**
   * The eval-result handle of the run currently in flight, if any (#2305).
   *
   * Before host promises existed, the only suspension point in `runEval` was
   * the transpile, which happens *before* `evalCode` — so no run could ever be
   * torn down while holding a live eval-result handle. Waiting for host work
   * opens exactly that window, and a `dispose()` landing in it (a React
   * cleanup, `useSandbox.reset()`, an extension unload — the ordinary ways it
   * happens) would leave the handle alive. A handle created through the context
   * is an unmanaged lifetime that `vm.dispose()` does NOT free, so the orphan
   * keeps a JSObject on the runtime's GC list and `JS_FreeRuntime` then trips
   * `assert(list_empty(&rt->gc_obj_list))` — the #1922 abort, which costs the
   * whole WASM module (it is retired and rebuilt, not merely this sandbox).
   *
   * `dispose()` frees it before the vm and runtime; `runEval`'s `finally`
   * clears the field and frees it on the ordinary path. `safeDispose` ignores
   * an already-dead handle, so whichever arrives second is a no-op. Runs are
   * serialized through `evalQueue`, so at most one is ever in flight.
   */
  pendingEvalHandle: QuickJSHandle | null;
  /** Mutable start time — updated by eval(), read by interrupt handler */
  evalStartTime: number;
  /**
   * Set by the interrupt handler when it actually cuts execution short.
   * Cleared at the start of every eval(). QuickJS reports an interrupted
   * *main body* as an eval error, but an interrupted *promise job* is
   * swallowed by executePendingJobs(), so this flag is the only signal that
   * the drained jobs hit the CPU deadline.
   */
  interrupted: boolean;
  /**
   * Set by dispose(). Distinguishes "never initialized" from "torn down" so a
   * use-after-dispose reports as such instead of advising `init()`, which
   * would not help — a disposed sandbox is not reusable.
   */
  isDisposed: boolean;
}

/**
 * Disposing a QuickJS handle must never crash the run. If the realm became
 * invalid mid-eval, `.dispose()` throws "Lifetime not alive" — surface that
 * (house rule: no silent catch) so the real error, or value, still gets
 * through instead of being masked by a teardown failure.
 *
 * An already-dead handle returns early rather than warning: `dispose()` and the
 * `finally` in `runEval` can both reach the same eval-result handle now that a
 * run can be torn down mid-flight, and the second one arriving is the intended
 * outcome, not a fault worth reporting.
 */
export function safeDispose(handle: { dispose(): void; alive?: boolean } | undefined): void {
  if (!handle) return;
  if (handle.alive === false) return;
  try {
    handle.dispose();
  } catch (err) {
    console.warn('[ifc-lite/sandbox] QuickJS handle could not be disposed', err);
  }
}

/**
 * Run the host and guest job queues alternately until the host has nothing
 * left in flight (#2305).
 *
 * Bounded by the same `timeoutMs` the CPU interrupt uses, measured from the
 * run's start: the interrupt handler only fires while *guest* code executes,
 * so a host promise that never settles is invisible to it and would hang the
 * run. A timeout here sets `interrupted`, which the caller already reports as
 * a timed-out run.
 *
 * Each host settle enqueues the script's `.then` callbacks as QuickJS jobs,
 * and those callbacks may start further host work — hence the loop rather
 * than a single pass.
 */
async function settleSandboxHostWork(
  state: SandboxEvalState,
  timeoutMs: number = DEFAULT_LIMITS.timeoutMs,
): Promise<void> {
  const hostWork = state.bridge?.hostWork;
  if (!hostWork) return;
  while (hostWork.size > 0) {
    if (state.isDisposed || !state.runtime) return;
    const remainingMs = timeoutMs - (Date.now() - state.evalStartTime);
    if (remainingMs <= 0 || !(await hostWork.settle(remainingMs))) {
      state.interrupted = true;
      // This run is done waiting; the next one must not inherit the wait.
      hostWork.abandonInFlight();
      return;
    }
    if (state.isDisposed || !state.runtime) return;
    safeDispose(state.runtime.executePendingJobs());
  }
}

/** Execute one serialized script evaluation against `state`. */
export async function executeSandboxEval(
  state: SandboxEvalState,
  code: string,
  options: { filename?: string; typescript?: boolean } | undefined,
  timeoutMs: number = DEFAULT_LIMITS.timeoutMs,
): Promise<ScriptResult> {
  if (state.isDisposed) {
    throw new Error(DISPOSED_MESSAGE);
  }
  const bridge = state.bridge;
  if (!state.vm || !bridge) {
    throw new Error('Sandbox not initialized. Call init() first.');
  }

  // Reset the per-run output buffers and their budgets.
  bridge.resetLogs();

  // Transpile TypeScript — always strip types for safety.
  // The transpiler is a no-op for plain JavaScript, and the heuristic
  // looksLikeTypeScript missed patterns like Record<string, number>.
  let jsCode = code;
  if (options?.typescript !== false) {
    const { transpileTypeScript } = await import('./transpile.js');
    jsCode = await transpileTypeScript(code);
  }

  // Re-check after the await, not only before it. The transpile is this
  // method's only suspension point, and a `dispose()` landing there — a
  // React cleanup firing while a run is in flight is the ordinary way it
  // happens — nulls `this.vm` before the dereference below, which surfaced
  // as `TypeError: Cannot read properties of null (reading 'evalCode')`.
  // Rejecting with the same message as the pre-await guard keeps the
  // contract the `disposed` getter documents: a disposed sandbox always
  // says so. Queued runs behind this one hit the pre-await guard and settle
  // the same way, so nothing is left pending.
  if (state.isDisposed) {
    throw new Error(DISPOSED_MESSAGE);
  }
  if (!state.vm) {
    throw new Error('Sandbox not initialized. Call init() first.');
  }

  state.interrupted = false;
  state.evalStartTime = Date.now();

  const result = state.vm.evalCode(jsCode, options?.filename ?? 'script.js');

  // The eval-result handle is freed in a `finally` covering every exit —
  // including an unexpected throw from job draining. A handle created
  // through the context is an unmanaged lifetime that `vm.dispose()` does
  // NOT free, so leaking one keeps a JSObject on the runtime's GC list and
  // makes `runtime.dispose()` abort the whole WASM module (#1905).
  const resultHandle = result.error ?? result.value;
  // Published before the first `await` below, so a `dispose()` landing in the
  // host-work drain can free it (#1922 class — see `pendingEvalHandle`).
  state.pendingEvalHandle = resultHandle;
  try {
    // Drain the QuickJS job queue. Promise callbacks and `async`
    // function bodies are scheduled as jobs — without this, an entry
    // wrapped as `async function run()` returns a pending promise and
    // its body never executes (the tool "succeeds" in 1ms doing
    // nothing). executePendingJobs runs them to completion.
    //
    // Its result is disposable and must be freed on both branches: the
    // failure branch owns a live error handle. Read it before disposing —
    // discarding it swallowed whatever stopped the queue. Note this does
    // NOT cover a throw inside an `async` body or a rejected promise:
    // QuickJS captures those in the promise, and executePendingJobs()
    // documents that it does not report them (handled after the interrupt
    // check below). Draining reports through the result rather than as a
    // host exception, so it still cannot abort the handling below.
    // The drain result is disposed but NOT inspected. Its `error` branch was
    // written and then removed: it is unreachable from script — ~20 constructs
    // across three attempts failed to produce it — and unpinnable, so it was
    // dead code asserting a capability the package does not have. Disposal
    // still matters: a leaked handle keeps a JSObject on the runtime's GC list
    // and makes runtime.dispose() abort the whole module (#1905).
    if (state.runtime) {
      safeDispose(state.runtime.executePendingJobs());
    }

    // A bridge method that returns a host Promise settles on the *host's*
    // microtask queue, which QuickJS knows nothing about, so the drain above
    // cannot advance it. Alternate the two queues until the host has no work
    // left: without this a script that awaits `bim.clash.run(...)` would read
    // a still-pending promise, and a host rejection would surface as an
    // unhandled rejection rather than as a script error (#2305).
    await settleSandboxHostWork(state, timeoutMs);

    // Re-checked after the drain for the same reason as after the transpile:
    // it is a suspension point, and a `dispose()` landing in it nulls
    // `this.vm` before the dereferences below.
    if (state.isDisposed || !state.vm) {
      throw new Error(DISPOSED_MESSAGE);
    }

    const decoder = bridge.decoder;
    const describeError = (handle: QuickJSHandle): string => {
      try {
        return decoder.describeError(handle);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };

    const elapsedMs = () => Date.now() - state.evalStartTime;
    if (state.interrupted) {
      throw new ScriptError('interrupted', bridge.logs, elapsedMs());
    }
    if (result.error) {
      const message = describeError(result.error);
      throw new ScriptError(state.interrupted ? 'interrupted' : message, bridge.logs, elapsedMs());
    }

    // Job draining cannot surface rejections captured in the returned promise.
    // Keep the execution deadline armed while error messages, getters and
    // toJSON hooks run in the decoder.
    let value: unknown;
    try {
      value = decoder.decodeResult(result.value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ScriptError(state.interrupted ? 'interrupted' : message, bridge.logs, elapsedMs());
    }

    if (state.interrupted) {
      throw new ScriptError('interrupted', bridge.logs, elapsedMs());
    }
    const surfaces = bridge.takeSurfaces();
    return { value, logs: [...bridge.logs], durationMs: elapsedMs(), ...(surfaces && { surfaces }) };
  } finally {
    // Disarm the deadline before teardown so it cannot affect later runs.
    state.evalStartTime = 0;
    bridge.takeSurfaces();
    // Cleared before the free so a `dispose()` racing this `finally` cannot
    // reach a handle this run is already releasing.
    state.pendingEvalHandle = null;
    safeDispose(resultHandle);
  }
}
