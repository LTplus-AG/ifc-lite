/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Host-promise delivery for bridge methods (#2305).
 *
 * A schema method whose `call` returns a Promise — `bim.clash.run` and
 * `bim.clash.matrix` are the ones that do — could not be delivered to the
 * script at all before this module existed. `marshalValue` walked the Promise
 * as an ordinary object, found no own enumerable properties, and handed the
 * script `{}`; the real work carried on unobserved on the host and, when it
 * failed, rejected with nobody listening. That is what #2305 is: a script
 * passing a `ClashElement` without its `tag` made the engine throw
 * `Cannot read properties of undefined (reading 'toUpperCase')` as an
 * *unhandled host rejection*, uncaught, killing the page's script run — while
 * the sandbox's own `try/catch` around `method.call` saw nothing, because a
 * throw inside an `async` function is a rejected promise, not a throw.
 *
 * The fix is to make the host promise a real promise inside the realm:
 * `vm.newPromise()` hands the script something it can `await`, and the host
 * settles it. Rejections then travel the sandbox's existing error channel —
 * the same `bim.<ns>.<method>: <message>` text the synchronous path throws,
 * catchable by the script and surfaced as a `ScriptError` when it is not
 * caught (`Sandbox.runEval` already renders a rejected result promise that
 * way). No second channel is introduced.
 *
 * QuickJS knows nothing about the host's microtask queue, so a deferred that
 * has been settled only propagates to the script's `.then` callbacks once
 * `executePendingJobs()` runs again. `HostWorkQueue` is what lets
 * `Sandbox.runEval` wait for the host side and re-drain the guest side, and
 * what lets `dispose()` free any deferred that never settled — an unfreed
 * resolver handle is exactly the orphan that makes `runtime.dispose()` abort
 * the whole WASM module (#1905).
 *
 * The queue also owns the *cancellation* of that work (#2419). Bounding the
 * wait is not the same as bounding the work: a `bim.clash.run` that outlived
 * its run's deadline kept intersecting geometry to completion in the
 * background, for a result discarded the moment it arrived. The signal below
 * is handed to every bridge call and aborted when the run stops waiting or the
 * sandbox is torn down.
 */

import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle } from 'quickjs-emscripten';
import { createValueDecoder } from './bridge-unmarshal.js';
import { createUint8ArrayMarshaler, type Uint8ArrayMarshaler } from './bridge-marshal.js';

/**
 * Convert a resolved host value into a realm handle, applying the calling
 * method's declared `ReturnType`. Injected rather than imported to keep this
 * module free of a cycle back to bridge-schema.
 */
type MarshalValue = (vm: QuickJSContext, value: unknown) => QuickJSHandle;

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * The host promises created by one sandbox's bridge, and the QuickJS deferreds
 * they settle.
 *
 * Scoped to the sandbox rather than to a run because the bridge is built once
 * per sandbox; `settle()` is what bounds a single run, and it only ever waits
 * on what is in flight at the moment it is called.
 */
export class HostWorkQueue {
  private decoder?: ReturnType<typeof createValueDecoder>;
  private uint8ArrayMarshaler?: Uint8ArrayMarshaler;

  getValueDecoder(vm: QuickJSContext, maxDepth?: number): ReturnType<typeof createValueDecoder> {
    return this.decoder ??= createValueDecoder(vm, maxDepth);
  }

  getUint8ArrayMarshaler(vm: QuickJSContext): Uint8ArrayMarshaler {
    return this.uint8ArrayMarshaler ??= createUint8ArrayMarshaler(vm);
  }

  private readonly inFlight = new Set<Promise<void>>();
  private readonly deferreds = new Set<QuickJSDeferredPromise>();
  /**
   * Woken by `dispose()` so a `settle()` already parked on a stalled host
   * promise returns at once instead of sitting out the rest of the run's
   * timeout. Without it, tearing a sandbox down mid-stall left the pending
   * `eval()` hanging for its full budget after `dispose()` had returned.
   */
  private readonly disposeWaiters = new Set<() => void>();
  private isDisposed = false;
  /**
   * Cancellation for the host work started through this queue.
   *
   * Un-awaiting a host promise is not the same as stopping it: a `bim.clash.run`
   * over a large model that outlives its run's deadline kept meshing and
   * intersecting to completion on the user's machine, with the result thrown
   * away on arrival. Correct, but it is sustained CPU nobody is waiting for.
   * Bridge methods pass this signal down to the SDK (see `bridge-clash.ts`), so
   * `abandonInFlight()` and `dispose()` really do end the work.
   *
   * Replaced rather than reused after a timeout: the queue is sandbox-scoped
   * and the extension host runs many evals against one sandbox, so a later run
   * must not be handed a signal that is already aborted.
   */
  private controller = new AbortController();

  /** How many host promises have not settled yet. */
  get size(): number {
    return this.inFlight.size;
  }

  /**
   * The cancellation signal for host work started *now*.
   *
   * Read per call, never cached: after a timeout this is a fresh signal, and a
   * call made after `dispose()` correctly gets an already-aborted one.
   */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /**
   * Wait for everything currently in flight, or for `timeoutMs` to elapse.
   *
   * Returns `false` on timeout, which the caller reports as the run's own CPU
   * deadline. Without a deadline a host promise that never settles would hang
   * the run forever: the QuickJS interrupt handler only fires while *guest*
   * code is executing, and no guest code runs while the host is awaited.
   */
  async settle(timeoutMs: number): Promise<boolean> {
    if (this.isDisposed) return false;
    const waiting = [...this.inFlight];
    if (waiting.length === 0) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expiry = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
    });
    let wake: (() => void) | undefined;
    const disposed = new Promise<false>((resolve) => {
      wake = () => resolve(false);
      this.disposeWaiters.add(wake);
    });
    try {
      return await Promise.race([Promise.all(waiting).then(() => true), expiry, disposed]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (wake !== undefined) this.disposeWaiters.delete(wake);
    }
  }

  /**
   * Stop counting the current in-flight promises against future runs.
   *
   * The queue is scoped to the sandbox, not to a run, because the bridge is
   * built once — but a run that gave up waiting must not make the *next* run
   * wait for the same stalled promise all over again. Left unhandled, one
   * never-settling host call made every later `eval()` on that sandbox burn
   * its whole budget and fail with `interrupted`: harmless for the viewer's
   * script editor, which builds a fresh sandbox per execution, but fatal for
   * the extension host, which keeps one sandbox alive across many runs.
   *
   * The deferreds stay registered. A late settle still delivers into the realm
   * (or is absorbed once the realm is gone), and `dispose()` still frees them,
   * so abandoning the wait leaks nothing.
   *
   * Cancels before it abandons: work the run has stopped waiting for is work
   * nobody will ever read, and a clash run over a large model would otherwise
   * carry on burning CPU long after the script that asked for it was gone.
   */
  abandonInFlight(): void {
    // A dispose landing while a run is parked in `settle()` wakes that wait,
    // and `settleHostWork` then calls this on its way out. There is no next run
    // to protect on a disposed queue, and installing a live controller on one
    // would undo the disposal's own abort.
    if (this.isDisposed) {
      this.inFlight.clear();
      return;
    }
    this.cancel('the script run stopped waiting for this call');
    // The next run on this sandbox starts from a signal that is not aborted.
    this.controller = new AbortController();
    this.inFlight.clear();
  }

  /**
   * Abort the current signal with a described reason.
   *
   * Idempotent by construction — `AbortController.abort()` on an already
   * aborted controller is a no-op, so a dispose following a timeout, or two
   * disposes, cancel once and keep the first reason.
   */
  private cancel(reason: string): void {
    this.controller.abort(new DOMException(reason, 'AbortError'));
  }

  /**
   * Free every deferred that never settled.
   *
   * Called from the bridge's own `dispose()`, which `Sandbox.dispose()` runs
   * *before* `vm.dispose()` and `runtime.dispose()`. A deferred's resolve and
   * reject functions are unmanaged lifetimes: leaving one alive keeps a
   * JSObject on the runtime's GC list and makes `JS_FreeRuntime` abort the
   * WASM module for the rest of the document (#1905).
   */
  dispose(): void {
    this.isDisposed = true;
    // Before the deferreds are freed, so host work that honours the signal
    // stops at its next checkpoint instead of running on against a dead realm.
    // No controller replaces this one: a call made after disposal must see an
    // aborted signal.
    this.cancel('the sandbox was disposed');
    for (const wake of this.disposeWaiters) wake();
    this.disposeWaiters.clear();
    for (const deferred of this.deferreds) {
      if (deferred.alive) deferred.dispose();
    }
    this.deferreds.clear();
    this.inFlight.clear();
    this.decoder?.dispose();
    this.decoder = undefined;
    this.uint8ArrayMarshaler?.dispose();
    this.uint8ArrayMarshaler = undefined;
  }

  private track(work: Promise<void>): void {
    const entry = work.then(
      () => { this.inFlight.delete(entry); },
      () => { this.inFlight.delete(entry); },
    );
    this.inFlight.add(entry);
  }

  private release(deferred: QuickJSDeferredPromise): void {
    this.deferreds.delete(deferred);
    if (deferred.alive) deferred.dispose();
  }

  /**
   * Hand `promise` to the realm as a real promise and return its handle.
   *
   * `label` is the `bim.<namespace>.<method>` prefix the synchronous path uses,
   * so a rejection reads identically whichever side of the boundary it came
   * from.
   */
  adopt(
    vm: QuickJSContext,
    promise: PromiseLike<unknown>,
    label: string,
    marshalValue: MarshalValue,
  ): QuickJSHandle {
    const deferred = vm.newPromise();
    this.deferreds.add(deferred);
    this.track(
      Promise.resolve(promise)
        .then(
          (value) => { settleResolved(vm, deferred, value, label, marshalValue); },
          (err) => { settleRejected(vm, deferred, err, label); },
        )
        .catch((err: unknown) => {
          // Reaching here means settling itself failed — a dead realm, or a
          // value that could not be marshalled after the rejection path had
          // already run. Reported rather than swallowed (house rule), and
          // absorbed rather than rethrown: rethrowing would recreate the
          // unhandled host rejection this module exists to remove.
          console.warn(`[ifc-lite/sandbox] ${label}: host result could not be delivered into the sandbox`, err);
          // A guest promise left unsettled is indistinguishable from the bug
          // this module removes, so settle it even when describing why failed.
          forceReject(vm, deferred, label);
        })
        .finally(() => { this.release(deferred); }),
    );
    return deferred.handle;
  }
}

function settleResolved(
  vm: QuickJSContext,
  deferred: QuickJSDeferredPromise,
  value: unknown,
  label: string,
  marshalValue: MarshalValue,
): void {
  if (!deferred.alive || !vm.alive) return;
  let handle: QuickJSHandle;
  try {
    handle = marshalValue(vm, value);
  } catch (err) {
    // A result that cannot cross the boundary (a cyclic graph past the depth
    // guard, a throwing getter) is a failure of this call, not of the sandbox:
    // report it to the script on the same channel as any other failure.
    settleRejected(vm, deferred, err, label);
    return;
  }
  try {
    deferred.resolve(handle);
  } finally {
    // `resolve` copies into the realm; the handle is ours to free.
    handle.dispose();
  }
}

/** Message used when the rejection value itself cannot be described. */
const UNDESCRIBABLE_REJECTION = 'the call failed with a value that could not be described';

/**
 * Render a rejection value as text without ever throwing.
 *
 * Reading `.message` can run a getter, and `String(value)` can run `toString`
 * or `Symbol.toPrimitive` — either can throw, and a throw here would skip
 * `deferred.reject` and strand the guest promise unsettled forever, which is
 * the same never-delivered failure this module exists to remove.
 */
function describeRejection(err: unknown, label: string): string {
  try {
    const raw = err instanceof Error ? err.message : String(err);
    const message = typeof raw === 'string' && raw.length > 0 ? raw : UNDESCRIBABLE_REJECTION;
    // Prefix only what is not already attributed, matching the synchronous
    // path: an SDK error that names the method must not read `bim.x.y: bim.x.y: …`.
    return message.startsWith(`${label}:`) ? message : `${label}: ${message}`;
  } catch (formatErr) {
    console.warn(`[ifc-lite/sandbox] ${label}: rejection value could not be described`, formatErr);
    return `${label}: ${UNDESCRIBABLE_REJECTION}`;
  }
}

function settleRejected(
  vm: QuickJSContext,
  deferred: QuickJSDeferredPromise,
  err: unknown,
  label: string,
): void {
  if (!deferred.alive || !vm.alive) return;
  const handle = vm.newError(describeRejection(err, label));
  try {
    deferred.reject(handle);
  } finally {
    handle.dispose();
  }
}

/**
 * Last resort for a deferred that is still unsettled after settling failed.
 *
 * `deferred.alive` is true only while its resolve/reject functions are still
 * held — settling disposes them — so reaching here with a live deferred means
 * the script is holding a promise that will never settle unless this rejects it.
 */
function forceReject(vm: QuickJSContext, deferred: QuickJSDeferredPromise, label: string): void {
  if (!deferred.alive || !vm.alive) return;
  try {
    const handle = vm.newError(`${label}: ${UNDESCRIBABLE_REJECTION}`);
    try {
      deferred.reject(handle);
    } finally {
      handle.dispose();
    }
  } catch (err) {
    console.warn(`[ifc-lite/sandbox] ${label}: guest promise could not be settled`, err);
  }
}
