/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bundle test runner.
 *
 * Drives the `manifest.tests` array against an activated bundle.
 * For each declared test:
 *
 *   1. Resolve the named command handler from `entry.commands`.
 *   2. Wrap the entry source via `wrapEntrySource`.
 *   3. Inject the test args as a global the wrapped function picks up
 *      (`__ifclite_test_args__`).
 *   4. Run inside the sandbox owned by the supplied `ExtensionRuntime`.
 *   5. Apply `expect` matchers (mimeType / byte range / regex /
 *      jsonShape) to the return value.
 *
 * The runner is host-agnostic: callers plug in an activated
 * `ExtensionRuntime` and a `Bundle`. CLI + viewer both go through
 * this path so behaviour stays identical across surfaces.
 *
 * Spec: docs/architecture/ai-customization/04-ai-authoring.md §7.
 */

import type {
  Bundle,
  Capability,
  ManifestTest,
} from '../types.js';
import type { ActivationRecord, ExtensionRuntime } from '../host/runtime.js';
import { wrapEntrySource } from '../host/source-wrap.js';
import { applyExpectations } from './expectations.js';
import { defaultRegexEvaluator, type RegexEvaluator } from './regex-evaluator.js';

// The `expect.regex` evaluator contract (#4482) lives in regex-evaluator.ts;
// re-exported here so existing `./runner.js` importers keep working.
export { defaultRegexEvaluator, type RegexEvalResult, type RegexEvaluator } from './regex-evaluator.js';

export interface TestRunResult {
  name: string;
  passed: boolean;
  durationMs: number;
  /** Reason the test failed, or undefined on pass. */
  error?: string;
  /** Sandbox logs captured during the run. */
  logs?: { level: string; message: string }[];
}

export interface TestRunSummary {
  results: TestRunResult[];
  passed: number;
  failed: number;
  totalDurationMs: number;
}

export interface RunBundleTestsOptions {
  runtime: ExtensionRuntime;
  bundle: Bundle;
  grants: readonly Capability[];
  /**
   * Stop on first failure. Default false — running all tests gives
   * the user a fuller picture.
   */
  bail?: boolean;
  /**
   * Resolve the named fixture into a ctx the wrapped entry sees as
   * `__ifclite_ctx__`. Called once per test. If omitted the runner
   * falls back to an empty `{ bim: {} }` stub so library tests can
   * exercise the runner without spinning up a real IfcDataStore.
   *
   * Hosts wire this to whichever fixture loader they ship — the CLI
   * may stream a tests/models/<name>.ifc off disk; the viewer may
   * resolve it from an in-memory fixture map shipped with the app.
   */
  loadFixture?: (name: string) => Promise<unknown>;
  /**
   * Evaluate an `expect.regex` matcher. Defaults to `defaultRegexEvaluator`
   * (synchronous, in-process `new RegExp(...).test(...)`), which is
   * identical to the runner's behaviour before this option existed. A
   * host that can run the check somewhere isolated (a Worker with a
   * timeout, for instance) supplies its own evaluator here — see the
   * module doc on `RegexEvaluator`.
   */
  evaluateRegex?: RegexEvaluator;
}

const DECODER = new TextDecoder();

/**
 * Preamble inlined into the wrapper IIFE when the fixture is a
 * synthetic spec. We can't ship a bim object with methods via
 * `setGlobal` because production sandbox factories JSON-serialise
 * the value (functions don't cross realms). The runner sets the
 * spec data via `setGlobal('__ifclite_synthetic_spec__', spec)` —
 * plain arrays + primitives that survive the round-trip — and the
 * preamble runs INSIDE the wrapped IIFE to construct a `bim` object
 * with sandbox-realm methods that the user code can call.
 */
const SYNTHETIC_PREAMBLE = `
var __synth_spec = globalThis.__ifclite_synthetic_spec__ || { entities: [], schema: 'IFC4' };
var __synth_entities = __synth_spec.entities || [];
globalThis.__ifclite_ctx__ = {
  bim: {
    schema: __synth_spec.schema || 'IFC4',
    isSynthetic: true,
    entities: __synth_entities,
    query: {
      byType: function (t) {
        var out = [];
        for (var i = 0; i < __synth_entities.length; i++) {
          if (__synth_entities[i].type === t) out.push(__synth_entities[i]);
        }
        return out;
      },
      count: function (t) {
        if (!t) return __synth_entities.length;
        var n = 0;
        for (var i = 0; i < __synth_entities.length; i++) {
          if (__synth_entities[i].type === t) n++;
        }
        return n;
      },
    },
  },
};`;

/**
 * Run every test declared in `bundle.manifest.tests` against the
 * supplied runtime + bundle. Bundles with no tests return a summary
 * with zero results — callers can treat that as "manifest opted out
 * of automated coverage" rather than a failure.
 */
export async function runBundleTests(
  opts: RunBundleTestsOptions,
): Promise<TestRunSummary> {
  const tests = opts.bundle.manifest.tests ?? [];
  const results: TestRunResult[] = [];
  const overallStart = performance.now();

  for (const test of tests) {
    const startedAt = performance.now();
    try {
      const record = await opts.runtime.activate(opts.bundle.manifest.id, opts.grants, opts.bundle);
      const result = await runSingleTest(
        record,
        opts.bundle,
        test,
        opts.loadFixture,
        opts.evaluateRegex ?? defaultRegexEvaluator,
      );
      results.push({
        name: test.name,
        passed: result.passed,
        durationMs: performance.now() - startedAt,
        error: result.error,
        logs: result.logs,
      });
      if (!result.passed && opts.bail) break;
    } catch (err) {
      results.push({
        name: test.name,
        passed: false,
        durationMs: performance.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      });
      if (opts.bail) break;
    }
  }

  return {
    results,
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed).length,
    totalDurationMs: performance.now() - overallStart,
  };
}

interface SingleResult {
  passed: boolean;
  error?: string;
  logs?: { level: string; message: string }[];
}

async function runSingleTest(
  record: ActivationRecord,
  bundle: Bundle,
  test: ManifestTest,
  loadFixture: ((name: string) => Promise<unknown>) | undefined,
  evaluateRegex: RegexEvaluator,
): Promise<SingleResult> {
  const entry = bundle.manifest.entry.commands?.[test.command];
  const declared = bundle.manifest.contributes?.commands?.some((c) => c.id === test.command);
  if (!entry || !declared) {
    return { passed: false, error: `Command "${test.command}" not declared / no entry mapping.` };
  }
  const file = bundle.files.get(entry);
  if (!file) {
    return { passed: false, error: `Entry "${entry}" missing from bundle files.` };
  }
  const source = file.text ?? DECODER.decode(file.bytes);

  let bim: unknown = {};
  let syntheticSpec: { schema?: string; entities?: unknown[] } | undefined;
  if (loadFixture) {
    try {
      const loaded = await loadFixture(test.fixture);
      if (
        loaded
        && typeof loaded === 'object'
        && (loaded as { isSynthetic?: boolean }).isSynthetic === true
      ) {
        // Synthetic fixture — ship spec data into the sandbox; the
        // preamble reconstructs the bim object with sandbox-realm
        // methods (production factories JSON-serialise globals, so a
        // function-bearing object can't cross the boundary).
        syntheticSpec = {
          schema: (loaded as { schema?: string }).schema,
          entities: (loaded as { entities?: unknown[] }).entities ?? [],
        };
      } else {
        bim = loaded;
      }
    } catch (err) {
      return {
        passed: false,
        error: `Fixture "${test.fixture}" failed to load: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // Wrap with the synthetic preamble when needed so the in-sandbox
  // bim object lives in the same realm as the user code.
  const wrapped = wrapEntrySource(source, {
    entryFnName: 'run',
    filename: entry,
    preamble: syntheticSpec ? SYNTHETIC_PREAMBLE : undefined,
  });
  if (!wrapped.ok) {
    return {
      passed: false,
      error: `Entry did not wrap: ${wrapped.errors[0]?.message ?? 'unknown error'}`,
    };
  }

  try {
    if (syntheticSpec) {
      await record.sandbox.setGlobal('__ifclite_synthetic_spec__', syntheticSpec);
    } else {
      // The wrapper reads `globalThis.__ifclite_ctx__.bim`. Tests
      // without a fixture loader get a minimal stub so the property
      // access in the wrapper doesn't throw.
      await record.sandbox.setGlobal('__ifclite_ctx__', { bim });
    }
    await record.sandbox.setGlobal('__ifclite_test_args__', test.args ?? {});
  } catch (err) {
    return {
      passed: false,
      error: `Failed to inject test args: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const runResult = await record.sandbox.run(wrapped.value, { filename: entry });
  const value = await Promise.resolve(runResult.value);
  const matcher = await applyExpectations(value, test.expect, evaluateRegex);
  return {
    passed: matcher.passed,
    error: matcher.error,
    logs: runResult.logs.map((l) => ({ level: l.level, message: l.message })),
  };
}
