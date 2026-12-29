/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Adapter — `RuntimeSandboxFactory` backed by `@ifc-lite/sandbox`.
 *
 * The viewer's production sandbox is the QuickJS-WASM runtime that the
 * existing `@ifc-lite/sandbox` package already wraps. This module
 * adapts that surface into the runtime contract defined by
 * `@ifc-lite/extensions`:
 *
 *   - `RuntimeSandboxHandle.setGlobal(name, value)` is implemented by
 *     wrapping the value as a JSON literal and pre-defining it on the
 *     QuickJS realm before each `run`.
 *   - `RuntimeSandboxHandle.run(source)` evaluates the wrapped source
 *     via `Sandbox.eval`, maps the returned log entries into the
 *     runtime's `RuntimeLogEntry` shape.
 *   - `RuntimeSandboxHandle.dispose()` calls `Sandbox.dispose()`.
 *
 * The factory accepts a `BimContext` at construction; that SDK is
 * passed to every Sandbox created. The capability layer (in
 * `@ifc-lite/extensions/host`) enforces granular access; the sandbox's
 * coarse permission flags act as the outer ring.
 */

import {
  assertMethodCall,
  checkMethodCall,
  CapabilityDeniedError,
  type Capability,
  type RuntimeRunOptions,
  type RuntimeRunResult,
  type RuntimeSandboxCreateOptions,
  type RuntimeSandboxFactory,
  type RuntimeSandboxHandle,
} from '@ifc-lite/extensions';
import { createSandbox, type Sandbox, type SemanticRuleRunner } from '@ifc-lite/sandbox';
import type { BimContext } from '@ifc-lite/sdk';
import { showExportWarnings } from '@/sdk/adapters/export-warnings-notice';
import { prepareSandboxStepExport } from '@/sdk/sdk-step-writer';
import { describeSandboxAbort, SANDBOX_MODULE_RETIRED_MESSAGE } from '../../lib/sandboxAbort.js';

const lazyDefaultSemanticRuleRunner: SemanticRuleRunner = async (request, signal) => {
  const { defaultSemanticRuleRunner } = await import('@/lib/extensions/semantic-worker-client');
  return defaultSemanticRuleRunner(request, signal);
};

export interface SandboxFactoryOptions {
  sdk: BimContext;
  /** Optional host runner override for `bim.semantic.evaluate` (defaults to the disposable worker client). */
  semanticRunner?: SemanticRuleRunner;
}

export function createBimSandboxFactory(opts: SandboxFactoryOptions): RuntimeSandboxFactory {
  return {
    async create(createOpts: RuntimeSandboxCreateOptions): Promise<RuntimeSandboxHandle> {
      // Wrap the SDK with a per-method capability gate using the
      // create-time grants. The outer-ring permission flags already
      // gate at namespace level (model/viewer/etc.); this Proxy is
      // the inner ring that flags fine-grained denials like
      // "granted viewer.colorize but called viewer.fly".
      const gatedSdk = createOpts.grants
        ? wrapWithCapabilityGate(opts.sdk, createOpts.grants, createOpts.extensionId)
        : opts.sdk;
      // Extension scripts call export.ifc synchronously inside QuickJS.
      const canExportIfc = createOpts.permissions?.export !== false && (
        !createOpts.grants || checkMethodCall('export', 'ifc', createOpts.grants).ok
      );
      if (canExportIfc) await prepareSandboxStepExport();
      const sandbox = await createSandbox(gatedSdk, {
        permissions: createOpts.permissions,
        limits: createOpts.limits,
        network: {
          grants: createOpts.grants ?? [],
          // Even a grant for the viewer's own origin carries no session credentials.
          transport: (url, init) => fetch(url, { ...init, credentials: 'omit' }),
        },
        semantic: {
          grants: createOpts.grants ?? [],
          runner: opts.semanticRunner ?? lazyDefaultSemanticRuleRunner,
        },
        onExportWarnings: showExportWarnings,
      });
      return new BimSandboxHandle(sandbox);
    },
  };
}

/**
 * Wrap the BimContext so each object-namespace method runs
 * `assertMethodCall(namespace, method, grants)` before forwarding.
 *
 * Implemented as a Proxy on the SDK ROOT — not by enumerating
 * `Object.keys(sdk)`. The BimContext is a class instance: its
 * namespaces and top-level methods (`query`, `entity`, `viewer`, …)
 * live on the prototype, so `Object.keys` returns none of them and a
 * key-enumerated copy comes out empty — every `bim.*` call then fails
 * with "<x> is not a function". The root Proxy resolves members via
 * the prototype chain, so nothing is dropped.
 *
 * Top-level functions (e.g. `sdk.query()`, `sdk.entity()`)
 * retain their native receiver — the coarse permission ring already gates whole
 * namespaces; this inner ring only wraps object-namespace methods
 * (`sdk.viewer.colorize`, etc.).
 */
function wrapWithCapabilityGate(
  sdk: BimContext,
  grants: readonly Capability[],
  extensionId: string,
): BimContext {
  const nsCache = new Map<string, unknown>();
  return new Proxy<BimContext>(sdk, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof prop !== 'string') return value;
      // #7172 SDK factories must not read private namespaces through this proxy.
      // Cache bound methods, preserving identity and the SDK's native receiver.
      if (typeof value === 'function') {
        if (!nsCache.has(prop)) nsCache.set(prop, value.bind(target));
        return nsCache.get(prop);
      }
      // Only public object namespaces get the per-method capability gate.
      if (value === null || typeof value !== 'object') return value;
      let wrapped = nsCache.get(prop);
      if (!wrapped) {
        wrapped = new Proxy(value, {
          get(nsTarget, method) {
            const m: unknown = Reflect.get(nsTarget, method, nsTarget);
            if (typeof m !== 'function' || typeof method !== 'string') return m;
            return function gated(this: unknown, ...args: unknown[]) {
              try {
                assertMethodCall(prop, method, grants);
              } catch (err) {
                if (err instanceof CapabilityDeniedError) {
                  console.warn(`[ext:${extensionId}] denied ${prop}.${method}: ${err.message}`);
                }
                throw err;
              }
              return (m as (...a: unknown[]) => unknown).apply(nsTarget, args);
            };
          },
        });
        nsCache.set(prop, wrapped);
      }
      return wrapped;
    },
  });
}

/** Exported for tests — production callers only reach it via `create()`. */
export class BimSandboxHandle implements RuntimeSandboxHandle {
  /**
   * Globals pre-defined for the next `run`, keyed by name so re-setting
   * a global REPLACES its assignment instead of appending a duplicate.
   * (A plain accumulating string grew the wrapped source ~54 chars on
   * every run as `__ifclite_ctx__` was re-set.)
   */
  private globals = new Map<string, string>();
  private disposed = false;

  constructor(private sandbox: Pick<Sandbox, 'eval' | 'dispose' | 'moduleRetired'>) {}

  setGlobal(name: string, value: unknown): void {
    if (this.disposed) throw new Error('Sandbox disposed.');
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
      throw new Error(`Invalid global name: ${name}`);
    }
    // Special-case `__ifclite_ctx__` — the runtime calls
    // `setGlobal('__ifclite_ctx__', { bim: <host SDK> })` for every
    // activate / command-run. The host SDK is the wrapped BimContext
    // (cyclic Proxies for the inner-ring capability gate) so JSON
    // serialisation crashes. The bridge has already installed `bim`
    // inside the QuickJS realm — synthesize ctx from that instead.
    if (name === '__ifclite_ctx__') {
      // Invocation arguments are captured in the command's own source wrapper,
      // never staged on this shared activation across awaits (#8947).
      this.globals.set(name, 'globalThis.__ifclite_ctx__ = { bim: globalThis.bim };');
      return;
    }
    // Other globals (test args, synthetic-spec data) are JSON-safe;
    // serialise so the value crosses the realm boundary intact.
    let serialised: string;
    try {
      serialised = JSON.stringify(value ?? null);
    } catch (err) {
      throw new Error(
        `setGlobal("${name}"): value is not JSON-serialisable (${err instanceof Error ? err.message : err}).`,
      );
    }
    this.globals.set(name, `globalThis.${name} = ${serialised};`);
  }

  async run(source: string, _opts?: RuntimeRunOptions): Promise<RuntimeRunResult> {
    if (this.disposed) throw new Error('Sandbox disposed.');

    // This handle is long-lived, so unlike the viewer's per-run sandbox it can
    // outlive a #1922 teardown abort raised by some *other* sandbox on the
    // same WASM module. It would still run scripts, but its own teardown could
    // no longer report a failure — emscripten's ABORT latch is per module and
    // has already fired — so it would leak silently on dispose. Drop it and
    // let the runtime reactivate; the replacement is built on a fresh module,
    // which is why this says "run again" rather than "reload".
    if (this.sandbox.moduleRetired) {
      this.disposed = true;
      try {
        this.sandbox.dispose();
      } catch (err) {
        console.warn('[sandbox-factory] teardown of a retired-module sandbox failed', err);
      }
      throw new Error(SANDBOX_MODULE_RETIRED_MESSAGE);
    }

    const prelude = [...this.globals.values()].join('\n');
    const wrapped = prelude ? `${prelude}\n${source}` : source;
    let result;
    try {
      result = await this.sandbox.eval(wrapped, { typescript: false });
    } catch (err) {
      // A SandboxAbortError here means this attempt hit the #1922 teardown
      // abort. The sandbox is gone with it, so mark this handle disposed and
      // say what happened instead of the generic passthrough below; the next
      // activation gets a sandbox on a fresh module.
      const abortMessage = describeSandboxAbort(err);
      if (abortMessage) {
        this.disposed = true;
        throw new Error(abortMessage);
      }

      // QuickJS throws "Lifetime not alive" (QuickJSUseAfterFree) when
      // a handle is touched after its underlying realm was disposed —
      // typically because a prior run / flavor switch tore down this
      // sandbox while the host still held the activation record. Mark
      // ourselves disposed so the runtime knows to reactivate on the
      // next call, and surface a clear retry-friendly message.
      const msg = err instanceof Error ? err.message : String(err);
      if (/Lifetime not alive|QuickJSUseAfterFree/i.test(msg)) {
        this.disposed = true;
        try { this.sandbox.dispose(); } catch (disposeError) { console.warn('[sandbox-factory] dead sandbox teardown failed', disposeError); }
        throw new Error(
          'Sandbox was torn down between activate and run. Click Run again — the runtime will reactivate.',
        );
      }
      throw err;
    }
    return {
      value: result.value,
      logs: result.logs.map((log) => ({
        level: log.level === 'log' ? 'log' : log.level,
        message: log.args.map(stringifyArg).join(' '),
        timestamp: log.timestamp,
      })),
      durationMs: result.durationMs,
    };
  }

  /** True iff the sandbox has been torn down (host-disposed or auto-disposed on a Lifetime crash). */
  get isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sandbox.dispose();
  }
}

function stringifyArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  try {
    return JSON.stringify(arg);
  } catch (err) {
    // JSON.stringify throws on cycles / BigInt — fall back to String()
    // but log so we can spot pathological logging in dev.
    console.warn('[sandbox-factory] non-stringifiable log arg:', err);
    return String(arg);
  }
}
