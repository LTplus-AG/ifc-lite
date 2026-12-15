/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Error types and lifecycle messages shared by `Sandbox` (`sandbox.ts`) and
 * `executeSandboxEval` (`sandbox-eval.ts`).
 */

import type { LogEntry } from './types.js';

/**
 * Reported by every entry point that a disposed sandbox refuses: `init()` and
 * both of `runEval`'s disposal checks. One constant so the three cannot drift
 * apart — callers and tests match on this text.
 */
export const DISPOSED_MESSAGE = 'Sandbox disposed. Create a new sandbox to run more scripts.';

/**
 * Thrown by `Sandbox.dispose()` when upstream QuickJS aborts while freeing the
 * runtime (#1922).
 *
 * A failure raised inside a *drained promise job* — the reported case is an
 * out-of-memory in the post-`await` body of an `async function run()` — leaves
 * objects orphaned on `rt->gc_obj_list` with leaked refcounts. `JS_FreeRuntime`
 * asserts that list is empty, so teardown comes back as
 * `Aborted(Assertion failed: list_empty(&rt->gc_obj_list))` — long after the
 * `eval()` that caused it resolved normally, with a message that says nothing
 * about which script did it or what to do next.
 *
 * This class does not fix that; it names it. The following were each measured
 * against the issue's reproducer in a **fresh process per trial** — the
 * isolation matters, because emscripten latches `ABORT` per module instance
 * and every trial after the first on one module reports a false clean:
 *
 * - forcing a QuickJS collection before teardown, by allocating 256 through
 *   1,000,000 object literals in the realm: still aborts. The orphaned objects
 *   have leaked refcounts, so the collector cannot reach them.
 * - the same with the memory limit lifted first, and with large retained-then-
 *   dropped allocations to push past the collector's threshold: still aborts.
 * - draining the job queue repeatedly, creating and freeing a second context,
 *   and skipping `context.dispose()`: all still abort.
 *
 * quickjs-emscripten 0.32 exposes no GC entry point, so *preventing* the abort
 * has no in-repo lever. Surviving it does: the aborted module is retired and
 * the next sandbox is built on a fresh instance, so this error means "the
 * script that just ran is over", not "scripting is over until a page reload"
 * (see quickjs-module.ts).
 */
export class SandboxAbortError extends Error {
  constructor(public readonly cause: unknown) {
    super(
      'QuickJS aborted while freeing the sandbox runtime. This is upstream ' +
        'quickjs-emscripten behaviour after an out-of-memory or interrupt inside a ' +
        'drained promise job (ifc-lite#1922); this sandbox is gone and its WASM ' +
        'module has been retired, so the next sandbox will be created on a fresh ' +
        'one. Original error: ' +
        (cause instanceof Error ? cause.message : String(cause)),
    );
    this.name = 'SandboxAbortError';
  }
}

/** Error thrown when a sandboxed script fails */
export class ScriptError extends Error {
  /**
   * Console output captured before the failure.
   *
   * Copied from the caller's array: `eval()` reuses one log buffer and clears
   * it in place on every run, so storing that array by reference emptied a
   * caught error's diagnostics the moment the next script started (#2092).
   */
  public readonly logs: LogEntry[];

  constructor(
    message: string,
    logs: LogEntry[],
    public readonly durationMs: number,
  ) {
    super(message);
    this.name = 'ScriptError';
    this.logs = [...logs];
  }
}
