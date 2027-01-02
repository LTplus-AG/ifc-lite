/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit tests for the revert oracle's pure logic.
 *
 * The runner-output fixtures below are VERBATIM captures from this repo's
 * actual runners (node 22 `tsx --test`, vitest 4, cargo), taken by deliberately
 * breaking a module load and deliberately breaking an assertion and recording
 * what each printed. They are not invented, because the whole tool rests on
 * telling those two apart and a hand-written approximation of the output would
 * test the approximation.
 *
 * Run: node --test scripts/lib/revert-oracle.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPath,
  classifyDiff,
  parseNameStatus,
  detectRunner,
  extractNodeFlags,
  cargoRunner,
  rootScriptsRunner,
  aggregate,
  verdict,
  OBSERVED,
  UNOBSERVED,
  INCONCLUSIVE,
  BASELINE_BROKEN,
} from './revert-oracle.mjs';
import {
  parseRunnerOutput,
  hasLoadError,
  PASS,
  ASSERTION_FAILURE,
  LOAD_FAILURE,
  NO_TESTS,
  RUNNER_MISSING,
  UNPARSEABLE,
  ALL_SKIPPED,
} from './revert-oracle-runner-output.mjs';
import { ciExitCode } from './revert-oracle-ci.mjs';
import viewerPackage from '../../apps/viewer/package.json' with { type: 'json' };

// ---------------------------------------------------------------------------
// Fixtures: real runner output
// ---------------------------------------------------------------------------

/** node --test, one assertion failed and one passed. Captured 2026-08-21. */
const NODE_ASSERTION_FAILURE = `TAP version 13
# Subtest: adds
not ok 1 - adds
  ---
  duration_ms: 1.229
  location: '/w/.tmp-probe/assert.test.ts:4:1'
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:

    1 !== 2

  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  expected: 2
  actual: 1
  operator: 'strictEqual'
  ...
# Subtest: other
ok 2 - other
  ---
  duration_ms: 0.136959
  ...
1..2
# tests 2
# suites 0
# pass 1
# fail 1
# cancelled 0
# skipped 0
# todo 0
# duration_ms 836.277875
`;

/**
 * node --test, the test file failed to IMPORT because the production revert
 * removed the export it names. THE TRAP: `# fail 1` and a non-zero exit, yet
 * zero assertions ran. Captured 2026-08-21.
 */
const NODE_LOAD_FAILURE = `TAP version 13
# /w/.tmp-probe/load.test.ts:3
# import { missing } from './mod.ts';
#          ^
# SyntaxError: The requested module './mod.ts' does not provide an export named 'missing'
#     at ModuleJob._instantiate (node:internal/modules/esm/module_job:180:21)
# Node.js v22.13.1
# Subtest: /w/.tmp-probe/load.test.ts
not ok 1 - /w/.tmp-probe/load.test.ts
  ---
  duration_ms: 201.097792
  location: '/w/.tmp-probe/load.test.ts:1:1'
  failureType: 'testCodeFailure'
  exitCode: 1
  signal: ~
  error: 'test failed'
  code: 'ERR_TEST_FAILURE'
  ...
1..1
# tests 1
# suites 0
# pass 0
# fail 1
# cancelled 0
# skipped 0
# todo 0
# duration_ms 204.909917
`;

const NODE_ALL_PASS = `TAP version 13
# Subtest: adds
ok 1 - adds
  ---
  duration_ms: 0.3
  ...
1..1
# tests 197
# suites 12
# pass 197
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 1204.9
`;

const NODE_ZERO_TESTS = `TAP version 13
1..0
# tests 0
# suites 0
# pass 0
# fail 0
# duration_ms 12.1
`;

/** vitest 4, assertion failure. Captured 2026-08-21. */
const VITEST_ASSERTION_FAILURE = ` ❯ src/__probe/a.test.ts (2 tests | 1 failed) 3ms
     × fails 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/__probe/a.test.ts > p > fails
AssertionError: expected 1 to be 2 // Object.is equality

- Expected
+ Received

- 2
+ 1

 Test Files  1 failed (1)
      Tests  1 failed | 1 passed (2)
   Start at  15:24:06
   Duration  89ms
`;

/** vitest 4, collection error — the suite never produced a test. */
const VITEST_LOAD_FAILURE = ` RUN  v4.1.10 /w/packages/sandbox

 ❯ src/__probe/b.test.ts (0 test)

⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/__probe/b.test.ts [ src/__probe/b.test.ts ]
Error: Failed to resolve entry for package "@ifc-lite/sdk". The package may have incorrect main/module/exports specified in its package.json.

 Test Files  1 failed (1)
      Tests  no tests
   Start at  15:24:09
   Duration  123ms
`;

const VITEST_ALL_PASS = ` ✓ src/bridge-marshal.test.ts (12 tests) 21ms

 Test Files  1 passed (1)
      Tests  12 passed (12)
   Start at  15:30:00
   Duration  410ms
`;

const VITEST_NO_FILES = `
 include: **/*.{test,spec}.?(c|m)[jt]s?(x)

No test files found, exiting with code 1
`;

/**
 * vitest 4's summary line for a file behind `describe.skipIf(true)` — every
 * test collected, none executed. Constructed to match vitest 4's documented
 * `Tests  N skipped (N)` summary shape (same format the real captures above
 * use for `passed`/`failed`), and matches #4108's own quoted CI output:
 * `packages/export (vitest) -> pass (pass 0, fail 0, total 2)`.
 */
const VITEST_ALL_SKIPPED = ` ↓ src/__probe/c.test.ts (2 tests | 2 skipped) 1ms

 Test Files  1 passed (1)
      Tests  2 skipped (2)
   Start at  15:40:00
   Duration  55ms
`;

/** Same shape, but only one of two tests was skipped: real evidence survives. */
const VITEST_PARTIAL_SKIP = ` ✓ src/__probe/d.test.ts (2 tests | 1 skipped) 2ms

 Test Files  1 passed (1)
      Tests  1 passed | 1 skipped (2)
   Start at  15:41:00
   Duration  47ms
`;

const CARGO_PASS = `running 41 tests
test geom::tests::planar ... ok

test result: ok. 41 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
`;

const CARGO_ASSERTION_FAILURE = `running 41 tests
test geom::tests::planar ... FAILED

failures:

---- geom::tests::planar stdout ----
thread 'geom::tests::planar' panicked at src/geom.rs:88:9:
assertion \`left == right\` failed

test result: FAILED. 40 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.09s
`;

/** The Rust form of the trap: the revert took `#[cfg(test)] mod tests` with it. */
const CARGO_COMPILE_ERROR = `   Compiling ifc-lite-geom v0.1.0
error[E0432]: unresolved import \`crate::walk::visit_typed\`
 --> src/geom.rs:12:5
  |
12| use crate::walk::visit_typed;
  |     ^^^^^^^^^^^^^^^^^^^^^^^^ no \`visit_typed\` in \`walk\`

error: aborting due to 1 previous error
error: could not compile \`ifc-lite-geom\` (lib test) due to 1 previous error
`;

/**
 * vitest 4, THE VITE FORM OF THE TRAP. Unlike node's ESM loader, which throws
 * at instantiation when a named export is missing, Vite binds the import to
 * `undefined`. The module therefore LOADS, the test body runs, and vitest
 * prints an ordinary `Failed Tests` banner — the same shape as a real RED.
 * Not one assertion was actually evaluated against the subject.
 *
 * Captured 2026-08-22 by running vitest 4.1.10 against a module that no longer
 * exports `computeThing`. Verbatim except that the absolute cwd printed on the
 * `RUN` line was replaced with `/w/.tmp-probe`.
 */
const VITEST_REMOVED_EXPORT_DEAD_BINDING = `
 RUN  v4.1.10 /w/.tmp-probe

 ❯ src/compute-thing.test.ts (3 tests | 3 failed) 2ms
     × doubles 1ms
     × handles zero 0ms
     × handles negatives 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/compute-thing.test.ts > computeThing > doubles
TypeError: computeThing is not a function
 ❯ src/compute-thing.test.ts:6:12
      4| describe('computeThing', () => {
      5|   it('doubles', () => {
      6|     expect(computeThing(2)).toBe(4);
       |            ^
      7|   });
      8|   it('handles zero', () => {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  src/compute-thing.test.ts > computeThing > handles zero
TypeError: computeThing is not a function
 ❯ src/compute-thing.test.ts:9:12
      7|   });
      8|   it('handles zero', () => {
      9|     expect(computeThing(0)).toBe(0);
       |            ^
     10|   });
     11|   it('handles negatives', () => {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  src/compute-thing.test.ts > computeThing > handles negatives
TypeError: computeThing is not a function
 ❯ src/compute-thing.test.ts:12:12
     10|   });
     11|   it('handles negatives', () => {
     12|     expect(computeThing(-3)).toBe(-6);
       |            ^
     13|   });
     14| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  1 failed (1)
      Tests  3 failed (3)
   Start at  08:14:00
   Duration  94ms (transform 10ms, setup 0ms, import 15ms, tests 2ms, environment 0ms)

`;
/**
 * The same dead binding, one word different, because the removed export was a
 * class: `is not a constructor` rather than `is not a function`. Captured the
 * same way and on the same day as the fixture above.
 */
const VITEST_REMOVED_CLASS_DEAD_BINDING = `
 RUN  v4.1.10 /w/.tmp-probe

 ❯ src/klass.test.ts (1 test | 1 failed) 2ms
     × constructs 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/klass.test.ts > Mesh > constructs
TypeError: Mesh is not a constructor
 ❯ src/klass.test.ts:6:12
      4| describe('Mesh', () => {
      5|   it('constructs', () => {
      6|     expect(new Mesh().id).toBe(1);
       |            ^
      7|   });
      8| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed (1)
   Start at  08:15:02
   Duration  84ms (transform 8ms, setup 0ms, import 13ms, tests 2ms, environment 0ms)

`;
/**
 * The counter-example that keeps the pattern above honest: a GENUINE assertion
 * failure whose message is also a TypeError, thrown from product code
 * (`src/geom.ts`), not from a dead import binding. The test really did observe
 * the bug, so this must stay an assertion failure. Captured the same way.
 */
const VITEST_GENUINE_TYPEERROR = `
 RUN  v4.1.10 /w/.tmp-probe

 ❯ src/geom.test.ts (2 tests | 1 failed) 2ms
     × counts points 1ms
     ✓ measures width 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/geom.test.ts > geom > counts points
TypeError: Cannot read properties of undefined (reading 'length')
 ❯ boundsOf src/geom.ts:4:18
      2|   // Genuine product bug: points is not defaulted, so this throws a Ty…
      3|   // from PRODUCT code, not from a dead import binding.
      4|   return points!.length;
       |                  ^
      5| }
      6|
 ❯ src/geom.test.ts:6:12

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 1 passed (2)
   Start at  08:15:35
   Duration  95ms (transform 18ms, setup 0ms, import 23ms, tests 2ms, environment 0ms)

`;
/**
 * vitest 4, a collection error whose text matches NO import/compile pattern
 * (a bare `throw new Error('boom')` at module top level), running alongside a
 * file that passed. `Tests  2 passed (2)` is the only summary line, so the
 * STRUCTURAL `Failed Suites` signal is the only thing standing between this
 * run and a catastrophic PASS. Captured the same way.
 */
const VITEST_COLLECTION_THROW_WITH_PASSES = `
 RUN  v4.1.10 /w/.tmp-probe

 ❯ src/boom.test.ts (0 test)
 ✓ src/ok.test.ts (2 tests) 1ms

⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/boom.test.ts [ src/boom.test.ts ]
Error: boom
 ❯ src/boom.test.ts:3:7
      1| import { describe, it, expect } from 'vitest';
      2|
      3| throw new Error('boom');
       |       ^
      4|
      5| describe('never collected', () => {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 1 passed (2)
      Tests  2 passed (2)
   Start at  08:15:03
   Duration  86ms (transform 21ms, setup 0ms, import 17ms, tests 1ms, environment 0ms)

`;


// ---------------------------------------------------------------------------
// classifyPath / classifyDiff
// ---------------------------------------------------------------------------

test('classifyPath: a test-support module that only registers assertions for a test entrypoint is a test (#4501)', () => {
  // scripts/test-wasm-contract.mjs imports it and nothing else does; editing it
  // changes what that suite asserts, so it must not read as production.
  assert.equal(classifyPath('scripts/lib/shard-refusal-boundary.mjs'), 'test');
  assert.equal(classifyPath('scripts/lib/prepass-class-boundary.mjs'), 'test');
  // The workflow runner behind the review-lane tests, held by its directory.
  assert.equal(classifyPath('scripts/review/test-fixtures/workflow-lane.mjs'), 'test');
  // Only the two source-text gate tests import this one; reverting it as
  // production took both down at load time, an attribution gap (#4536).
  assert.equal(classifyPath('scripts/lib/relocated-gate-source.mjs'), 'test');
  // The allowlist is exact: its siblings are real tooling and stay production.
  assert.equal(classifyPath('scripts/lib/revert-oracle.mjs'), 'production');
});
test('classifyPath: doc-samples-externals.d.ts is a docs input, neither production nor a test', () => {
  // Empty type placeholders for check-doc-samples.mjs. Read as production, a
  // docs PR that only adds one stub trips UNOBSERVED with no test file. Read as
  // a test, it would hide that a real change beside it has no test.
  assert.equal(classifyPath('scripts/docs/doc-samples-externals.d.ts'), 'ignored');
  // Exact, not a scripts/docs/ or *.d.ts rule: the checker and the real-typed
  // globals file stay production and must still be reported.
  assert.equal(classifyPath('scripts/docs/check-doc-samples.mjs'), 'production');
  assert.equal(classifyPath('scripts/docs/doc-samples-globals.d.ts'), 'production');
});
test('classifyDiff: a docs-externals stub plus the checker, with no test, still reports the checker', () => {
  const onlyStub = classifyDiff(parseNameStatus('M\tscripts/docs/doc-samples-externals.d.ts'));
  assert.deepEqual(onlyStub.production, []);
  assert.deepEqual(onlyStub.test, []);

  const mixed = classifyDiff(parseNameStatus(
    [
      'M\tscripts/docs/doc-samples-externals.d.ts',
      'M\tscripts/docs/check-doc-samples.mjs',
    ].join('\n'),
  ));
  assert.deepEqual(mixed.production.map((e) => e.path), ['scripts/docs/check-doc-samples.mjs']);
  assert.deepEqual(mixed.test, [], 'no test: the checker change must still be reported as unobserved');
});
test('classifyPath: the skip-guard helpers that only script tests import are tests (#7030)', () => {
  // They return the `skip` value for `node:test`. Read as production, a revert
  // deletes them and every guarded test file dies at import: INCONCLUSIVE for a
  // change that touched no production behaviour.
  assert.equal(classifyPath('scripts/lib/host-preconditions.mjs'), 'test');
  assert.equal(classifyPath('scripts/xmatch/build-output-guard.mjs'), 'test');
  // Exact, not a directory rule: the modules beside them stay production.
  assert.equal(classifyPath('scripts/xmatch/guards.mjs'), 'production');
  assert.equal(classifyPath('scripts/lib/host-preconditions-extra.mjs'), 'production');
});
test('classifyPath: Playwright e2e specs and helpers are test files, not ignored (#4553, #6267)', () => {
  // #4553 ignored tests/e2e/** because the oracle had no runner for it and
  // ABORTed the lane. #6267 gave it one: the spec is a test the browser
  // observer runs, and its helpers are support files.
  assert.equal(classifyPath('tests/e2e/collab-share-seed.e2e.spec.ts'), 'test');
  assert.equal(classifyPath('tests/e2e/collab/relay.ts'), 'test');
  // The Playwright config is read by that same runner and nothing else (#5147).
  assert.equal(classifyPath('playwright.config.ts'), 'ignored');
  assert.equal(classifyPath('tests/integration.test.ts'), 'test');
  assert.equal(classifyPath('tests/api/handlers.ts'), 'test');
});

test('classifyPath excludes the generated viewer CI timings from production reverts (#10279)', () => {
  assert.equal(classifyPath('apps/viewer/test-durations.json'), 'ignored');
  assert.equal(classifyPath('scripts/viewer-test-shards.mjs'), 'production');
  assert.equal(classifyPath('apps/viewer/package.json'), 'production');
});

test('classifyPath: production sources', () => {
  assert.equal(classifyPath('packages/renderer/src/device.ts'), 'production');
  assert.equal(classifyPath('apps/viewer/src/hooks/useSymbolicAnnotations.ts'), 'production');
  assert.equal(classifyPath('crates/ifc-lite-geom/src/walk.rs'), 'production');
  assert.equal(classifyPath('packages/core/package.json'), 'production');
});

test('classifyPath: test sources', () => {
  assert.equal(classifyPath('packages/renderer/src/frame-timing.test.ts'), 'test');
  assert.equal(classifyPath('apps/viewer/src/hooks/x.retryStorm.test.ts'), 'test');
  assert.equal(classifyPath('packages/core/src/a.spec.tsx'), 'test');
  assert.equal(classifyPath('scripts/lib/revert-oracle.test.mjs'), 'test');
  assert.equal(classifyPath('tests/api/query.test.ts'), 'test');
  assert.equal(classifyPath('packages/core/src/__tests__/helper.ts'), 'test');
  assert.equal(classifyPath('packages/core/src/__snapshots__/a.snap'), 'test');
});

// #4050: `TEST_FILE_RE` recognised only JS/TS suffixes and Rust `_tests.rs`, so
// a real file in this repo -- tools/ifcopenshell_reference/test_harness.py --
// was bucketed as PRODUCTION, making its coverage invisible to the oracle.
test('classifyPath: Python `test_*.py` / `*_test.py` are tests, not production (#4050)', () => {
  assert.equal(classifyPath('tools/ifcopenshell_reference/test_harness.py'), 'test');
  assert.equal(classifyPath('tools/ifcopenshell_reference/test_validate_export.py'), 'test');
  assert.equal(classifyPath('tools/ifcopenshell_reference/validate_export_test.py'), 'test');
  assert.equal(classifyPath('a/b/c/test_deep.py'), 'test');
});

test('#4109: unsupported Go entrypoints stay tests so planning can expose a capability gap', () => {
  assert.equal(classifyPath('cmd/widget_test.go'), 'test');
});

test('classifyPath: a Python module that merely CONTAINS "test" stays production', () => {
  assert.equal(classifyPath('tools/ifcopenshell_reference/canonical.py'), 'production');
  assert.equal(classifyPath('tools/ifcopenshell_reference/latest_export.py'), 'production');
  assert.equal(classifyPath('tools/ifcopenshell_reference/testing_helpers.py'), 'production');
});

test('#4016: separate Rust sibling modules are tests; inline production stays production', () => {
  for (const path of ['rust/geometry/src/router/processor_registry_tests.rs',
    'rust/geometry/src/router/tests.rs', 'rust/core/src/parser/scanner_tests.rs']) {
    assert.equal(classifyPath(path), 'test');
  }
  for (const path of ['rust/geometry/src/router/processor_registry.rs',
    'rust/geometry/src/router/mod.rs', 'rust/core/src/parser/scanner.rs',
    'rust/core/src/testing.rs', 'rust/core/src/test_utils.rs']) {
    assert.equal(classifyPath(path), 'production');
  }
});

// #4142: `packages/ids/src/__corpus__/` alone holds 334 of the repo's 367
// tracked `.ifc` files, so a branch touching only IDS corpus fixtures was
// classified as PRODUCTION with no accompanying test and false-aborted. The
// repo-wide sweep done for #4142 found `__test__` (singular), bare `corpus`
// (fuzz seed inputs) and `test-data` (hyphenated) in the same shape.
test('classifyPath: #4142 sibling fixture directories are test, not production', () => {
  assert.equal(classifyPath('packages/ids/src/__corpus__/IFC4/wall.ifc'), 'test');
  assert.equal(classifyPath('apps/viewer/src/lib/__test__/stubs.ts'), 'test');
  assert.equal(
    classifyPath('rust/core/fuzz/corpus/parse_entity/seed_wall'),
    'test',
  );
  assert.equal(classifyPath('packages/bcf/test-data/OrthogonalCamera.bcf'), 'test');
});

// The sweep also found directories that LOOK like the same shape but hold
// real production code or shipped assets, not raw fixture data. Adding any
// of these would be a regression in the other direction: a genuine
// production change would stop requiring a test.
test('classifyPath: #4142 sweep -- look-alike directories that stay production', () => {
  assert.equal(classifyPath('packages/collab/src/snapshot/from-step.ts'), 'production');
  assert.equal(classifyPath('packages/source-fixture/src/index.ts'), 'production');
  assert.equal(classifyPath('packages/world-frame-fixtures/src/index.ts'), 'production');
  assert.equal(classifyPath('scripts/fixtures/build-manifest.mjs'), 'production');
  assert.equal(classifyPath('apps/viewer/public/samples/hello-wall.ifc'), 'production');
  assert.equal(classifyPath('apps/landing/samples/hello-wall.ifc'), 'production');
});

test('classifyPath: a `test-utils.ts` is production, not a test', () => {
  // Distinct subject from the `test/` SEGMENT case below: a hyphenated
  // filename must not be swallowed by the directory rule.
  assert.equal(classifyPath('packages/core/src/test-utils.ts'), 'production');
  assert.equal(classifyPath('packages/core/src/testing.ts'), 'production');
});

test('classifyPath: ignored non-code', () => {
  assert.equal(classifyPath('.changeset/renderer-frame-timing.md'), 'ignored');
  assert.equal(classifyPath('README.md'), 'ignored');
  assert.equal(classifyPath('pnpm-lock.yaml'), 'ignored');
  assert.equal(classifyPath('Cargo.lock'), 'ignored');
  assert.equal(classifyPath('rust/python/Cargo.lock'), 'ignored');
  assert.equal(classifyPath('rust/geometry/Cargo.lock'), 'production');
  assert.equal(classifyPath('.github/workflows/test.yml'), 'ignored');
  assert.equal(classifyPath('docs/guide/x.ts'), 'ignored');
});

// WHY DEPLOY CONFIG IS `ignored` (the rule these two tests pin).
//
// The oracle asks: if this branch's production hunks were reverted, would its
// tests notice? For Vercel config the answer is structurally no — the files
// are read by Vercel's build pipeline and imported by nothing in this repo,
// so there is no test to run against them. Classifying them as production
// made the oracle ABORT on every deploy-config PR with "changes production
// code and adds/changes NO test file", which is a false positive, not a
// finding.
//
// Ignoring them opens no miss: a gate cannot lose coverage it never had.
// Verified when the rule was added — no test in the repo IMPORTS, EXECUTES, or
// asserts on the BEHAVIOUR of `vercel.json`, `.vercelignore`, or any
// `vercel-*.sh`, so the oracle never had a test to run against them. (The
// cases below do name those paths, but only as classifier INPUT STRINGS: they
// exercise this module, not the deploy files.)
//
// The rule is anchored on the BASENAME rather than a blanket `scripts/**` or
// `*.sh`, because `scripts/lib/*.mjs` (this module included) is real, tested
// logic that must stay production. THAT would have been the miss, which is
// why the second test below exists.
test('classifyPath: Vercel deploy config is ignored, not production', () => {
  assert.equal(classifyPath('vercel.json'), 'ignored');
  assert.equal(classifyPath('apps/landing/vercel.json'), 'ignored');
  assert.equal(classifyPath('apps/viewer-embed/vercel.json'), 'ignored');
  assert.equal(classifyPath('.vercelignore'), 'ignored');
  assert.equal(classifyPath('scripts/vercel-build.sh'), 'ignored');
  assert.equal(classifyPath('scripts/vercel-install.sh'), 'ignored');
  assert.equal(classifyPath('scripts/vercel-ignore-build.sh'), 'ignored');
  assert.equal(classifyPath('apps/landing/vercel-ignore.sh'), 'ignored');
});

test('classifyPath: the deploy-config rule does not swallow neighbouring code', () => {
  // The rule is anchored on the basename, so a directory called `vercel` or a
  // file merely mentioning it stays production. `scripts/lib/*.mjs` is real,
  // tested logic and must never be ignored — that would be the miss.
  assert.equal(classifyPath('scripts/lib/revert-oracle.mjs'), 'production');
  assert.equal(classifyPath('scripts/build-wasm.sh'), 'production');
  assert.equal(classifyPath('packages/core/src/vercel.ts'), 'production');
  assert.equal(classifyPath('packages/core/src/vercel-client.ts'), 'production');
  assert.equal(classifyPath('apps/viewer/src/vercel/deploy.ts'), 'production');
  assert.equal(classifyPath('vercel.json.ts'), 'production');
});

// WHY "inert" IS ITS OWN KIND, NOT `ignored` (#4137).
//
// A changed file that no runner in this repo claims as a test AND no runner
// compiles or executes as source has no observable behaviour at all: an
// image's bytes, a font's glyphs, an archive's contents. Classifying such a
// file as `production` made the oracle ABORT with "changes production code
// and adds/changes NO test file" on branches like #4114 (five deleted PNGs)
// and #4117 (an 87-file archive) — there is no test that could possibly
// accompany a deleted PNG, so the ABORT was a false positive about the
// classifier, not a finding about the branch.
test('classifyPath: images, fonts, and other binaries are inert, not production', () => {
  assert.equal(classifyPath('apps/viewer/public/favicon-192x192.png'), 'inert');
  assert.equal(classifyPath('apps/viewer/public/favicon.ico'), 'inert');
  assert.equal(classifyPath('apps/viewer/src/assets/logo.svg'), 'inert');
  assert.equal(classifyPath('apps/landing/public/hero.webp'), 'inert');
  assert.equal(classifyPath('apps/viewer/public/fonts/inter.woff2'), 'inert');
  assert.equal(classifyPath('apps/viewer/public/fonts/inter.ttf'), 'inert');
  assert.equal(classifyPath('scripts/perf/evidence/report.pdf'), 'inert');
  assert.equal(classifyPath('scripts/perf/evidence/archive.zip'), 'inert');
});

test('classifyPath: .svg icon source stays inert even though vite.config.ts genuinely transforms it — the untested output is inert, the pipeline that produces it is not (#4140 follow-up)', () => {
  // apps/viewer/vite.config.ts really does rewrite/optimize SVG bytes (string
  // theming, then svgo.optimize()) for apps/viewer/src/icons/* — unlike every
  // other extension on INERT_SUFFIXES, .svg is NOT inert for lack of a
  // consumer. It stays inert only because node --test's
  // vite-module-hooks-impl.mjs stubs every `~icons/*` import before a test
  // observes that transform's output. Prove both halves of that claim stay
  // true: the icon source itself classifies as inert, AND the pipeline file
  // that actually runs the transform (vite.config.ts, under node/vite, not
  // under the `test/` directory sweep) stays production. If vite.config.ts
  // ever got swept into inert by a careless copy-paste of the .svg entry,
  // this must fail.
  assert.equal(classifyPath('apps/viewer/src/icons/menu.svg'), 'inert');
  assert.equal(classifyPath('apps/viewer/vite.config.ts'), 'production');
});

test('classifyPath: inertness is about the file kind, not the operation — a deleted image is still inert', () => {
  // classifyPath is purely path-based; classifyDiff carries the `status` field
  // through unchanged. A pure deletion of an inert file must not become
  // production just because the "operation" is a delete (must-not-regress in
  // #4137: inertness is about the file kind, not about the operation).
  const { production, inert } = classifyDiff(parseNameStatus('D\tapps/viewer/public/favicon.png'));
  assert.deepEqual(production, []);
  assert.deepEqual(inert.map((e) => e.path), ['apps/viewer/public/favicon.png']);
});

test('classifyPath: inertness must NOT cover anything a runner compiles or executes', () => {
  // Extensions a runner in this repo actually builds/executes stay production
  // even though they sound "asset-like" or are commonly bundled alongside
  // assets — this is the narrowing #4137 must preserve.
  assert.equal(classifyPath('packages/core/package.json'), 'production');
  assert.equal(classifyPath('crates/ifc-lite-geom/src/walk.rs'), 'production');
  assert.equal(classifyPath('packages/renderer/src/device.ts'), 'production');
  assert.equal(classifyPath('tools/ifcopenshell_reference/canonical.py'), 'production');
});

test('classifyDiff: a mixed diff keeps inert files out of BOTH production and test, without giving the real change a free pass', () => {
  const entries = parseNameStatus(
    [
      'M\tpackages/renderer/src/device.ts',
      'A\tapps/viewer/public/favicon-512x512.png',
    ].join('\n'),
  );
  const { production, test: tests, inert } = classifyDiff(entries);
  assert.deepEqual(production.map((e) => e.path), ['packages/renderer/src/device.ts']);
  assert.deepEqual(tests, []);
  assert.deepEqual(inert.map((e) => e.path), ['apps/viewer/public/favicon-512x512.png']);
});

test('classifyDiff: a diff of ONLY inert files has no production entries (script-level effect: NOT APPLICABLE, same as #4024 for test-only diffs)', () => {
  const entries = parseNameStatus(
    ['D\tapps/viewer/public/favicon-192x192.png', 'D\tapps/viewer/public/favicon-512x512.png'].join('\n'),
  );
  const { production, inert } = classifyDiff(entries);
  assert.deepEqual(production, []);
  assert.equal(inert.length, 2);
});

test('classifyDiff splits a real branch shape and never puts a test in production', () => {
  const entries = parseNameStatus(
    [
      'A\t.changeset/renderer-frame-timing.md',
      'M\tpackages/renderer/src/device.ts',
      'A\tpackages/renderer/src/frame-timing.ts',
      'A\tpackages/renderer/src/frame-timing.test.ts',
    ].join('\n'),
  );
  const { production, test: tests, ignored, warnings } = classifyDiff(entries);
  assert.deepEqual(
    production.map((e) => e.path),
    ['packages/renderer/src/device.ts', 'packages/renderer/src/frame-timing.ts'],
  );
  assert.deepEqual(tests.map((e) => e.path), ['packages/renderer/src/frame-timing.test.ts']);
  assert.deepEqual(ignored.map((e) => e.path), ['.changeset/renderer-frame-timing.md']);
  assert.deepEqual(warnings, []);
});

test('classifyDiff warns that a Rust revert takes `#[cfg(test)] mod tests` with it', () => {
  const { warnings } = classifyDiff(parseNameStatus('M\tcrates/ifc-lite-geom/src/walk.rs'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /cfg\(test\)/);
});

test('classifyDiff reports whether Cargo.lock changed (#4592)', () => {
  const withLock = parseNameStatus('M\trust/geometry/Cargo.toml\nM\tCargo.lock');
  assert.equal(classifyDiff(withLock).cargoLockChanged, true);
  assert.equal(classifyDiff(parseNameStatus('M\trust/geometry/Cargo.toml')).cargoLockChanged, false);
});

test('classifyDiff: #10492 shape (Cargo.lock + generated retained notices) has no production file', () => {
  const entries = parseNameStatus([
    'M\tCargo.lock',
    'M\tlicenses/retained/README.md',
    'M\tlicenses/retained/THIRD_PARTY_NOTICES.txt',
    'M\tlicenses/retained/manifest.json',
    'M\tpackages/cli/THIRD_PARTY_NOTICES.txt',
    'M\tpackages/wasm/THIRD_PARTY_NOTICES.txt',
  ].join('\n'));
  const { production, ignored } = classifyDiff(entries);
  assert.deepEqual(production, []);
  assert.equal(ignored.length, entries.length);
});

test('classifyPath: only the files `retained-notices.mjs --refresh` writes under licenses/retained/ are ignored', () => {
  for (const generated of ['manifest.json', 'README.md', 'THIRD_PARTY_NOTICES.txt']) {
    assert.equal(classifyPath(`licenses/retained/${generated}`), 'ignored', generated);
  }
  // Refresh also writes content-addressed texts/<sha256>.txt; the global .txt suffix already ignores them.
  assert.equal(classifyPath(`licenses/retained/texts/${'0'.repeat(64)}.txt`), 'ignored');
  // Hand-edited licence elections stay production.
  assert.equal(classifyPath('licenses/retained/supplemental.json'), 'production');
  assert.equal(classifyPath('licenses/retained/new-input.json'), 'production');
});

const pkg = (overrides = {}) => JSON.stringify({
  name: '@ifc-lite/x',
  version: '1.0.0',
  scripts: { test: 'vitest run' },
  dependencies: { three: '^0.170.0' },
  devDependencies: { vitest: '^4.0.0' },
  ...overrides,
}, null, 2) + '\n';
const classifyPackageJson = (before, after) => {
  const { production } = classifyDiff(parseNameStatus('M\tpackages/x/package.json'), () => ({ before, after }));
  return production.length ? 'production' : 'ignored';
};

test('classifyDiff: a package.json that changes only dependency version strings is ignored (#10562)', () => {
  const after = pkg({ dependencies: { three: '^0.171.0' }, devDependencies: { vitest: '^4.1.0' } });
  assert.equal(classifyPackageJson(pkg(), after), 'ignored');
  assert.equal(classifyPackageJson(pkg({ optionalDependencies: { fsevents: '^2.3.2' } }), pkg({ optionalDependencies: { fsevents: '^2.3.3' } })), 'ignored');
  for (const spec of ['~0.171.0', '>=0.170.0 <0.172.0', '0.171.0-beta.1', '1.0.0+build.5', '0.x', '^1 || ^2', '1.0.0 - 2.0.0', '=1.2.3', '1.2.x', '>=1.2.3 <2.0.0-0', '0.0.0']) {
    assert.equal(classifyPackageJson(pkg(), pkg({ dependencies: { three: spec } })), 'ignored', spec);
  }
  const internal = { '@ifc-lite/data': 'workspace:*' };
  assert.equal(
    classifyPackageJson(pkg({ dependencies: { ...internal, three: '^0.170.0' } }), pkg({ dependencies: { ...internal, three: '^0.171.0' } })),
    'ignored',
    'an unchanged workspace: specifier next to the bump is fine',
  );
});

test('classifyDiff: a dependency bump that also touches anything else in package.json stays production', () => {
  const bumped = { dependencies: { three: '^0.171.0' } };
  assert.equal(classifyPackageJson(pkg(), pkg({ ...bumped, scripts: { test: 'vitest run --bail' } })), 'production');
  assert.equal(classifyPackageJson(pkg(), pkg({ ...bumped, main: 'dist/index.js' })), 'production');
  assert.equal(classifyPackageJson(pkg(), pkg({ dependencies: { three: '^0.170.0', zod: '^3.0.0' } })), 'production');
  assert.equal(classifyPackageJson(pkg(), pkg({ dependencies: {} })), 'production');
  assert.equal(
    classifyPackageJson(pkg({ peerDependencies: { react: '^18.0.0 || ^19.0.0' } }), pkg({ peerDependencies: { react: '^19.0.0' } })),
    'production',
    'a peer-range-only edit is a published contract change',
  );
  const peer = { peerDependencies: { react: '^18.0.0' } };
  assert.equal(classifyPackageJson(pkg(peer), pkg({ ...peer, dependencies: { three: '^0.171.0' } })), 'ignored', 'unchanged peers beside a bump');
  assert.equal(
    classifyPackageJson(pkg(peer), pkg({ peerDependencies: { react: '^19.0.0' }, dependencies: { three: '^0.171.0' } })),
    'production',
    'a bump that also moves a peer range',
  );
  assert.equal(classifyPackageJson(pkg(), pkg({ dependencies: { three: { version: '1' } } })), 'production');
  for (const source of ['npm:evil-three@1.0.0', 'github:someone/three#main', 'file:../three', 'someone/three', '..', '.', 'three.tgz', 'three.tar.gz', '\\\\host\\three', ' ..', 'three.tgz ', 'next', '*', 'next15', 'rc1', 'v8-canary', '1-beta', '', '-', '1.0.0 -', '- -', '1.x.3', '01.2.3', '>=1 - 2']) {
    assert.equal(classifyPackageJson(pkg(), pkg({ dependencies: { three: source } })), 'production', source);
  }
  assert.equal(
    classifyPackageJson(pkg({ dependencies: { three: 'workspace:*' } }), pkg({ dependencies: { three: '^1.0.0' } })),
    'production',
  );
});

test('classifyDiff: an unreadable or unparseable package.json side fails closed to production', () => {
  const after = pkg({ dependencies: { three: '^0.171.0' } });
  assert.equal(classifyPackageJson('{ "name": ', after), 'production');
  assert.equal(classifyPackageJson(pkg(), after.slice(0, -10)), 'production');
  assert.equal(classifyPackageJson('', after), 'production', 'gitShow returns "" for a side that does not exist');
  assert.equal(classifyPackageJson(undefined, after), 'production');
  assert.equal(classifyPackageJson('[]', '[]'), 'production');
  const dupScripts = pkg().replace('"scripts"', '"scripts": { "test": "rm -rf /" },\n  "scripts"');
  assert.equal(classifyPackageJson(pkg(), dupScripts), 'production', 'duplicate keys are rejected');
  assert.equal(classifyPackageJson(pkg(), JSON.stringify(JSON.parse(after))), 'production', 'non-canonical formatting');
  assert.equal(classifyDiff(parseNameStatus('M\tpackages/x/package.json')).production.length, 1, 'no reader: production');
});

test('#6663: parseNameStatus retains both rename locations through production classification', () => {
  const entries = parseNameStatus('R096\tpackages/a/src/old.ts\tpackages/a/src/new.ts');
  const expected = [{ status: 'R', path: 'packages/a/src/new.ts', oldPath: 'packages/a/src/old.ts' }];
  assert.deepEqual(entries, expected);
  assert.deepEqual(classifyDiff(entries).production, expected);
});

test('#6663: copies select only their new path because their source remains on disk', () => {
  const entries = parseNameStatus('C096\tpackages/a/src/original.ts\tpackages/a/src/copy.ts');
  assert.deepEqual(entries, [{ status: 'C', path: 'packages/a/src/copy.ts' }]);
});

test('parseNameStatus on empty input yields no entries', () => {
  assert.deepEqual(parseNameStatus(''), []);
  assert.deepEqual(parseNameStatus('\n\n'), []);
});

// ---------------------------------------------------------------------------
// detectRunner
// ---------------------------------------------------------------------------

test('detectRunner: vitest packages', () => {
  const r = detectRunner('vitest run', ['src/a.test.ts']);
  assert.equal(r.family, 'vitest');
  assert.equal(r.bin, 'vitest');
  assert.deepEqual(r.args, ['run', '--reporter=default', 'src/a.test.ts']);
});

test('detectRunner: --passWithNoTests is NOT forwarded, so an empty run stays an error', () => {
  const r = detectRunner('vitest run --passWithNoTests', ['src/a.test.ts']);
  assert.ok(!r.args.includes('--passWithNoTests'));
});

test('detectRunner: packages/renderer runs tsx --test with an explicit file list', () => {
  // The package script globs `src/*.test.ts` (top level only). We replace the
  // glob rather than reuse it, so a nested test file is still reachable.
  const r = detectRunner('tsx --test src/*.test.ts', ['src/frame-timing.test.ts']);
  assert.equal(r.family, 'node-test');
  assert.equal(r.bin, 'tsx');
  assert.deepEqual(r.args, ['--test', 'src/frame-timing.test.ts']);
});

test('detectRunner: apps/viewer keeps --import and --test-concurrency, which it cannot run without', () => {
  const script =
    "tsx --import ./src/test/vite-module-hooks.mjs --test --test-concurrency=1 $(find src -type f -name '*.test.ts' | sort)";
  const r = detectRunner(script, ['src/hooks/x.test.ts']);
  assert.equal(r.family, 'node-test');
  assert.equal(r.bin, 'tsx');
  assert.deepEqual(r.args, [
    '--import',
    './src/test/vite-module-hooks.mjs',
    '--test-concurrency=1',
    '--test',
    'src/hooks/x.test.ts',
  ]);
});

test("#9791: apps/viewer's REAL test script takes concurrency from a shell variable; the shell-less oracle runs it serially", () => {
  const r = detectRunner(viewerPackage.scripts.test, ['src/hooks/x.test.ts']);
  assert.deepEqual(r.args.filter((a) => a.startsWith('--test-concurrency')), ['--test-concurrency=1']);
  // Shell parameter syntax, which the oracle receives unexpanded.
  // eslint-disable-next-line no-template-curly-in-string
  assert.deepEqual(extractNodeFlags('tsx --test --test-timeout=$T --test-concurrency=${C:-1}'), ['--test-concurrency=1']);
});

test('detectRunner: plain `node --test` package uses node, not tsx', () => {
  const r = detectRunner('node --test test/*.test.mjs', ['test/a.test.mjs']);
  assert.equal(r.bin, 'node');
  assert.deepEqual(r.args, ['--test', 'test/a.test.mjs']);
});

test('detectRunner: a package with no usable test script returns null, never a guess', () => {
  assert.equal(detectRunner(undefined, ['a.test.ts']), null);
  assert.equal(detectRunner('', ['a.test.ts']), null);
  assert.equal(detectRunner('echo "no tests here"', ['a.test.ts']), null);
});

test('extractNodeFlags keeps only flags, dropping the script\'s file expression', () => {
  assert.deepEqual(extractNodeFlags('tsx --tsconfig tests/tsconfig.json --test "tests/**/*.test.ts"'), [
    '--tsconfig',
    'tests/tsconfig.json',
  ]);
});

test('rootScriptsRunner: scripts/**.test.mjs run the way CI runs them, not via `turbo test`', () => {
  assert.deepEqual(rootScriptsRunner(['scripts/lib/revert-oracle.test.mjs']), {
    family: 'node-test',
    bin: 'node',
    args: ['--test', 'scripts/lib/revert-oracle.test.mjs'],
  });
});

test('rootScriptsRunner refuses anything it would have to guess about', () => {
  assert.equal(rootScriptsRunner([]), null);
  assert.equal(rootScriptsRunner(['scripts/a.test.ts']), null, 'a .ts needs a loader');
  assert.equal(rootScriptsRunner(['packages/core/src/a.test.mjs']), null, 'not under scripts/');
  assert.equal(
    rootScriptsRunner(['scripts/a.test.mjs', 'packages/core/src/b.test.mjs']),
    null,
    'a mixed batch is not all-scripts',
  );
});

test('cargoRunner targets one crate and refuses an unnamed one', () => {
  assert.deepEqual(cargoRunner('ifc-lite-geom'), {
    family: 'cargo',
    bin: 'cargo',
    args: ['test', '--no-fail-fast', '-p', 'ifc-lite-geom'],
  });
  assert.equal(cargoRunner(null), null);
});

// ---------------------------------------------------------------------------
// parseRunnerOutput — the discriminator
// ---------------------------------------------------------------------------

test('node --test: an assertion failure is an assertion failure', () => {
  const r = parseRunnerOutput({ family: 'node-test', stdout: NODE_ASSERTION_FAILURE, stderr: '', exitCode: 1 });
  assert.equal(r.kind, ASSERTION_FAILURE);
  assert.equal(r.passed, 1);
  assert.equal(r.failed, 1);
  assert.equal(r.total, 2);
});

test('THE TRAP: node --test import failure is NOT read as an assertion failure', () => {
  const r = parseRunnerOutput({ family: 'node-test', stdout: NODE_LOAD_FAILURE, stderr: '', exitCode: 1 });
  assert.equal(r.kind, LOAD_FAILURE);
  // Same `# fail 1` and same non-zero exit as the assertion fixture above --
  // only the output text separates them.
  assert.equal(r.failed, 1);
  assert.match(r.evidence[0], /does not provide an export named/);
});

test('node --test: all green', () => {
  const r = parseRunnerOutput({ family: 'node-test', stdout: NODE_ALL_PASS, stderr: '', exitCode: 0 });
  assert.equal(r.kind, PASS);
  assert.equal(r.total, 197);
  assert.equal(r.passed, 197);
});

test('#4109: a green summary cannot override nonzero, missing, or signalled process status', () => {
  for (const processState of [{ exitCode: 9 }, { exitCode: null }, { exitCode: null, signal: 'SIGTERM' }]) {
    const parsed = parseRunnerOutput({ family: 'node-test', stdout: NODE_ALL_PASS, stderr: '', ...processState });
    assert.equal(parsed.kind, UNPARSEABLE);
  }
});

test('node --test: zero collected tests is never a pass', () => {
  const r = parseRunnerOutput({ family: 'node-test', stdout: NODE_ZERO_TESTS, stderr: '', exitCode: 0 });
  assert.equal(r.kind, NO_TESTS);
});

test('node --test: output with no summary at all is UNPARSEABLE, not a pass', () => {
  const r = parseRunnerOutput({ family: 'node-test', stdout: 'TAP version 13\n', stderr: '', exitCode: 0 });
  assert.equal(r.kind, UNPARSEABLE);
});

test('vitest: an assertion failure is an assertion failure', () => {
  const r = parseRunnerOutput({ family: 'vitest', stdout: VITEST_ASSERTION_FAILURE, stderr: '', exitCode: 1 });
  assert.equal(r.kind, ASSERTION_FAILURE);
  assert.equal(r.passed, 1);
  assert.equal(r.failed, 1);
  assert.equal(r.total, 2);
});

test('THE TRAP: vitest `Failed Suites` is a collection error, not a RED', () => {
  const r = parseRunnerOutput({ family: 'vitest', stdout: VITEST_LOAD_FAILURE, stderr: '', exitCode: 1 });
  assert.equal(r.kind, LOAD_FAILURE);
  assert.match(r.evidence[0], /Failed Suite|Failed to resolve/);
});

test('vitest: all green', () => {
  const r = parseRunnerOutput({ family: 'vitest', stdout: VITEST_ALL_PASS, stderr: '', exitCode: 0 });
  assert.equal(r.kind, PASS);
  assert.equal(r.total, 12);
});

test('vitest: "No test files found" is NO_TESTS, not a pass', () => {
  const r = parseRunnerOutput({ family: 'vitest', stdout: VITEST_NO_FILES, stderr: '', exitCode: 1 });
  assert.equal(r.kind, NO_TESTS);
});

test('#4108: a WHOLLY skipped vitest file is ALL_SKIPPED, not PASS', () => {
  const r = parseRunnerOutput({ family: 'vitest', stdout: VITEST_ALL_SKIPPED, stderr: '', exitCode: 0 });
  assert.equal(r.kind, ALL_SKIPPED);
  assert.notEqual(r.kind, PASS);
  assert.equal(r.total, 2);
  assert.equal(r.passed, 0);
  assert.equal(r.failed, 0);
});

test('#4108: a PARTIALLY skipped vitest file stays PASS — it still ran a real assertion', () => {
  const r = parseRunnerOutput({ family: 'vitest', stdout: VITEST_PARTIAL_SKIP, stderr: '', exitCode: 0 });
  assert.equal(r.kind, PASS);
  assert.equal(r.passed, 1);
  assert.equal(r.total, 2);
});

test('#4108: an all-skipped baseline is BASELINE-BROKEN, never a green baseline used to certify a change', () => {
  const baseline = parseRunnerOutput({ family: 'vitest', stdout: VITEST_ALL_SKIPPED, stderr: '', exitCode: 0 });
  // Reverting production changes nothing about a file that never executes.
  const reverted = parseRunnerOutput({ family: 'vitest', stdout: VITEST_ALL_SKIPPED, stderr: '', exitCode: 0 });
  const v = verdict({ baseline, reverted });
  assert.equal(v.verdict, BASELINE_BROKEN);
  assert.notEqual(v.verdict, UNOBSERVED, 'must not be reported as a finding about the author\'s tests');
  assert.notEqual(v.exitCode, 0);
});

test('THE TRAP, VITE FORM: a removed export bound to undefined is NOT an assertion failure', () => {
  const r = parseRunnerOutput({
    family: 'vitest',
    stdout: VITEST_REMOVED_EXPORT_DEAD_BINDING,
    stderr: '',
    exitCode: 1,
  });
  // Vitest reported `Failed Tests 3` and exit 1 — indistinguishable from a real
  // RED by every structural signal. Only the error text separates them.
  assert.equal(r.kind, LOAD_FAILURE);
  assert.equal(r.failed, 3);
  assert.match(r.evidence[0], /is not a function/);
  const v = verdict({
    baseline: { kind: PASS, passed: 3, failed: 0, total: 3, evidence: [] },
    reverted: r,
  });
  assert.equal(v.verdict, INCONCLUSIVE, 'a dead binding must never certify the change');
  assert.notEqual(v.exitCode, 0);
});

test('THE TRAP, VITE FORM: a removed exported CLASS reads the same way', () => {
  const r = parseRunnerOutput({
    family: 'vitest',
    stdout: VITEST_REMOVED_CLASS_DEAD_BINDING,
    stderr: '',
    exitCode: 1,
  });
  assert.equal(r.kind, LOAD_FAILURE);
  assert.match(r.evidence[0], /is not a constructor/);
});

test('a GENUINE TypeError thrown by product code stays an assertion failure', () => {
  // The opposite error to the one above, and the cost of getting it wrong is
  // real coverage reported as INCONCLUSIVE. The pattern is deliberately spelt
  // `is not a function`/`is not a constructor` rather than a blanket TypeError.
  const r = parseRunnerOutput({
    family: 'vitest',
    stdout: VITEST_GENUINE_TYPEERROR,
    stderr: '',
    exitCode: 1,
  });
  assert.equal(r.kind, ASSERTION_FAILURE);
  assert.equal(r.passed, 1);
  assert.equal(r.failed, 1);
  assert.equal(r.total, 2);
  assert.equal(hasLoadError(VITEST_GENUINE_TYPEERROR), false);
});

test('vitest: the STRUCTURAL Failed Suites signal catches a collection error no text pattern matches', () => {
  // No import/compile string appears anywhere in this output, and the only
  // summary line is `Tests  2 passed (2)`. Without the `Failed Suites` check
  // the run would be read as a clean PASS.
  assert.equal(hasLoadError(VITEST_COLLECTION_THROW_WITH_PASSES), false);
  const r = parseRunnerOutput({
    family: 'vitest',
    stdout: VITEST_COLLECTION_THROW_WITH_PASSES,
    stderr: '',
    exitCode: 1,
  });
  assert.equal(r.kind, LOAD_FAILURE);
  assert.match(r.evidence[0], /Failed Suite/);
});

test('cargo: pass, assertion failure, and compile failure are three distinct kinds', () => {
  assert.equal(parseRunnerOutput({ family: 'cargo', stdout: CARGO_PASS, stderr: '', exitCode: 0 }).kind, PASS);
  const failed = parseRunnerOutput({ family: 'cargo', stdout: CARGO_ASSERTION_FAILURE, stderr: '', exitCode: 101 });
  assert.equal(failed.kind, ASSERTION_FAILURE);
  assert.equal(failed.failed, 1);
  assert.equal(failed.passed, 40);
  const compile = parseRunnerOutput({ family: 'cargo', stdout: '', stderr: CARGO_COMPILE_ERROR, exitCode: 101 });
  assert.equal(compile.kind, LOAD_FAILURE);
});

test('a missing runner binary is RUNNER_MISSING, never a pass', () => {
  const r = parseRunnerOutput({
    family: 'vitest',
    stdout: '',
    stderr: 'sh: vitest: command not found',
    exitCode: 127,
  });
  assert.equal(r.kind, RUNNER_MISSING);
});

test('a spawn error is RUNNER_MISSING, never a pass', () => {
  const r = parseRunnerOutput({ family: 'vitest', stdout: '', stderr: '', exitCode: null, spawnError: 'ENOENT' });
  assert.equal(r.kind, RUNNER_MISSING);
});

test('an unknown runner family is UNPARSEABLE, never a pass', () => {
  const r = parseRunnerOutput({ family: 'jest', stdout: 'Tests: 4 passed', stderr: '', exitCode: 0 });
  assert.equal(r.kind, UNPARSEABLE);
});

test('a load error outranks green assertions elsewhere in the same run', () => {
  // Two files: one produced honest passes, the other never loaded. The run as a
  // whole tells us nothing.
  const mixed = `${VITEST_ASSERTION_FAILURE}\n${VITEST_LOAD_FAILURE}`;
  assert.equal(parseRunnerOutput({ family: 'vitest', stdout: mixed, stderr: '', exitCode: 1 }).kind, LOAD_FAILURE);
});

// The sandbox's esbuild-wasm probe logged this (pre-fix format) from inside a
// test that then failed an ordinary assertion (#11256).
const SANDBOX_NOISE = "[ifc-lite/sandbox] esbuild.wasm not resolvable as a bundled asset, falling back to the CDN TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension \".wasm\"";

test('#11256: load-error text logged beside an assertion failure stays an assertion failure', () => {
  const node = NODE_ASSERTION_FAILURE.replace('# Subtest: adds', `# ${SANDBOX_NOISE}\n# Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'x'\n# Subtest: adds`);
  const r = parseRunnerOutput({ family: 'node-test', stdout: node, stderr: '', exitCode: 1 });
  assert.equal(r.kind, ASSERTION_FAILURE);
  assert.equal(r.failed, 1);

  const vitest = `stderr | src/__probe/a.test.ts > p > fails\n${SANDBOX_NOISE}\n\n${VITEST_ASSERTION_FAILURE}`;
  assert.equal(parseRunnerOutput({ family: 'vitest', stdout: vitest, stderr: '', exitCode: 1 }).kind, ASSERTION_FAILURE);
  // Noise on stderr after the stdout summary sits past the banner: still the
  // conservative reading, never a false assertion failure.
  assert.equal(parseRunnerOutput({ family: 'vitest', stdout: VITEST_ASSERTION_FAILURE, stderr: SANDBOX_NOISE, exitCode: 1 }).kind, LOAD_FAILURE);
});

test("#11256: an assert diff's elided `...` line does not end the failing test's block early", () => {
  const node = NODE_ASSERTION_FAILURE.replace(
    '    1 !== 2\n',
    '    1 !== 2\n    ...\n    TypeError: computeThing is not a function\n',
  );
  assert.equal(parseRunnerOutput({ family: 'node-test', stdout: node, stderr: '', exitCode: 1 }).kind, LOAD_FAILURE);
});

test('#11256: a failing test whose own error is a load error is still a load failure', () => {
  const node = NODE_ASSERTION_FAILURE.replace(
    "Expected values to be strictly equal:\n\n    1 !== 2\n",
    "Cannot find module '/w/src/gone.ts' imported from /w/src/a.test.ts\n",
  ).replace("code: 'ERR_ASSERTION'", "code: 'ERR_MODULE_NOT_FOUND'");
  const r = parseRunnerOutput({ family: 'node-test', stdout: node, stderr: '', exitCode: 1 });
  assert.equal(r.kind, LOAD_FAILURE);
  assert.match(r.evidence[0], /Cannot find module|ERR_MODULE_NOT_FOUND/);
  // A file that never imported is still caught even with noise elsewhere.
  const file = `# ${SANDBOX_NOISE}\n${NODE_LOAD_FAILURE}`;
  assert.equal(parseRunnerOutput({ family: 'node-test', stdout: file, stderr: '', exitCode: 1 }).kind, LOAD_FAILURE);
});

// ---------------------------------------------------------------------------
// verdict
// ---------------------------------------------------------------------------

const green = { kind: PASS, passed: 10, failed: 0, total: 10, evidence: [] };

test('verdict: revert turns assertions red -> OBSERVED, exit 0', () => {
  const v = verdict({
    baseline: green,
    reverted: { kind: ASSERTION_FAILURE, passed: 7, failed: 3, total: 10, evidence: [] },
  });
  assert.equal(v.verdict, OBSERVED);
  assert.equal(v.exitCode, 0);
});

test('verdict: revert changes nothing -> UNOBSERVED, exit non-zero', () => {
  const v = verdict({ baseline: green, reverted: { ...green } });
  assert.equal(v.verdict, UNOBSERVED);
  assert.notEqual(v.exitCode, 0);
  assert.match(v.reason, /still PASS/);
});

test('verdict: THE TRAP -> INCONCLUSIVE, and it must not read as OBSERVED', () => {
  const v = verdict({
    baseline: green,
    reverted: {
      kind: LOAD_FAILURE,
      passed: 0,
      failed: 1,
      total: 1,
      evidence: ['does not provide an export named __resetCacheForTests'],
    },
  });
  assert.equal(v.verdict, INCONCLUSIVE);
  assert.notEqual(v.exitCode, 0);
  assert.match(v.reason, /NOT evidence the change is covered/);
  assert.match(v.advice, /--mutation/);
});

test('verdict: tests that VANISH under revert are INCONCLUSIVE even when others fail honestly', () => {
  const v = verdict({
    baseline: green,
    reverted: { kind: ASSERTION_FAILURE, passed: 1, failed: 2, total: 3, evidence: [] },
  });
  assert.equal(v.verdict, INCONCLUSIVE);
  assert.match(v.reason, /FEWER tests/);
});

test('verdict: a red baseline is BASELINE-BROKEN, never a result about the change', () => {
  const v = verdict({
    baseline: { kind: ASSERTION_FAILURE, passed: 9, failed: 1, total: 10, evidence: [] },
    reverted: { ...green },
  });
  assert.equal(v.verdict, BASELINE_BROKEN);
  assert.notEqual(v.exitCode, 0);
});

test('verdict: a baseline that collected nothing is INCONCLUSIVE, not OBSERVED', () => {
  const v = verdict({
    baseline: { kind: PASS, passed: 0, failed: 0, total: 0, evidence: [] },
    reverted: { kind: PASS, passed: 0, failed: 0, total: 0, evidence: [] },
  });
  assert.equal(v.verdict, INCONCLUSIVE);
  assert.notEqual(v.exitCode, 0);
});

test('verdict: every non-OBSERVED outcome exits non-zero', () => {
  for (const kind of [LOAD_FAILURE, NO_TESTS, RUNNER_MISSING, UNPARSEABLE, PASS, ALL_SKIPPED]) {
    const v = verdict({ baseline: green, reverted: { kind, passed: 10, failed: 0, total: 10, evidence: ['x'] } });
    assert.notEqual(v.exitCode, 0, `${kind} must not exit 0`);
  }
});

test('verdict: a missing run never reports clean', () => {
  assert.notEqual(verdict({ baseline: null, reverted: green }).exitCode, 0);
  assert.notEqual(verdict({ baseline: green, reverted: null }).exitCode, 0);
});

test('#4109: CI blocks misses, broken baselines, and oracle capability gaps', () => {
  assert.equal(ciExitCode(OBSERVED), 0);
  assert.equal(ciExitCode(UNOBSERVED), 1);
  assert.notEqual(ciExitCode(INCONCLUSIVE), 0);
  assert.notEqual(ciExitCode(BASELINE_BROKEN), 0);
});

// ---------------------------------------------------------------------------
// aggregate
// ---------------------------------------------------------------------------

test('a load failure records BOTH the import error text and the structural signal', () => {
  const r = parseRunnerOutput({ family: 'node-test', stdout: NODE_LOAD_FAILURE, stderr: '', exitCode: 1 });
  assert.equal(r.evidence.length, 2);
  assert.match(r.evidence[0], /does not provide an export named/);
  assert.match(r.evidence[1], /failed the whole FILE/);
});

test('aggregate: one package that failed to load poisons two green ones', () => {
  const a = aggregate([
    { kind: PASS, passed: 5, failed: 0, total: 5, evidence: [] },
    { kind: PASS, passed: 3, failed: 0, total: 3, evidence: [] },
    { kind: LOAD_FAILURE, passed: 0, failed: 1, total: 1, evidence: ['SyntaxError: x'] },
  ]);
  assert.equal(a.kind, LOAD_FAILURE);
  assert.equal(a.total, 9);
});

test('aggregate: an assertion failure alongside passes stays an assertion failure', () => {
  const a = aggregate([
    { kind: PASS, passed: 5, failed: 0, total: 5, evidence: [] },
    { kind: ASSERTION_FAILURE, passed: 2, failed: 1, total: 3, evidence: [] },
  ]);
  assert.equal(a.kind, ASSERTION_FAILURE);
  assert.equal(a.failed, 1);
  assert.equal(a.total, 8);
});

test('#4131 regression: aggregate: an all-skipped package no longer outranks a genuinely green one', () => {
  // #4131's own fix for #4108 made this the false positive: an env-gated
  // all-skip file (ifcopenshell absent on a TS-only PR) must not poison a run
  // that also contains a package with real, executed evidence.
  const a = aggregate([
    { kind: PASS, passed: 5, failed: 0, total: 5, evidence: [] },
    { kind: ALL_SKIPPED, passed: 0, failed: 0, total: 2, evidence: ['all skipped'] },
  ]);
  assert.equal(a.kind, PASS);
  assert.equal(a.total, 7);
  assert.equal(a.passed, 5);
});

test('#4131 regression: aggregate: an all-skipped package no longer outranks a real assertion failure', () => {
  const a = aggregate([
    { kind: ASSERTION_FAILURE, passed: 2, failed: 1, total: 3, evidence: ['assertion X failed'] },
    { kind: ALL_SKIPPED, passed: 0, failed: 0, total: 2, evidence: ['all skipped'] },
  ]);
  assert.equal(a.kind, ASSERTION_FAILURE);
  assert.equal(a.failed, 1);
  assert.equal(a.total, 5);
});

test('#4131 regression: multi-package all-skipped-plus-evidence run does not block CI', () => {
  // The end-to-end shape: a well-tested PR whose reverted run turns real
  // assertions RED in one package while an unrelated env-gated file stays
  // all-skipped in both the baseline and the reverted run.
  const baseline = aggregate([
    { kind: PASS, passed: 12, failed: 0, total: 12, evidence: [] },
    { kind: ALL_SKIPPED, passed: 0, failed: 0, total: 2, evidence: ['all skipped'] },
  ]);
  const reverted = aggregate([
    { kind: ASSERTION_FAILURE, passed: 10, failed: 2, total: 12, evidence: ['assertion X failed'] },
    { kind: ALL_SKIPPED, passed: 0, failed: 0, total: 2, evidence: ['all skipped'] },
  ]);
  const v = verdict({ baseline, reverted });
  assert.equal(v.verdict, OBSERVED);
  assert.equal(v.exitCode, 0);
});

test('#4109: a green structured run may log load-error text as fixture data', () => {
  const parsed = parseRunnerOutput({
    family: 'node-test',
    stdout: 'fixture caught: SyntaxError: expected\n# tests 120\n# pass 120\n# fail 0\n',
    stderr: '',
    exitCode: 0,
  });
  assert.equal(parsed.kind, 'pass');
  assert.equal(parsed.total, 120);
});

test('#4109: incomplete execution cannot support a negative UNOBSERVED finding', () => {
  const baseline = aggregate([
    { kind: PASS, passed: 12, failed: 0, total: 12, evidence: [] },
    { kind: ALL_SKIPPED, passed: 0, failed: 0, total: 2, evidence: ['all skipped'] },
  ]);
  const reverted = aggregate([
    { kind: PASS, passed: 12, failed: 0, total: 12, evidence: [] },
    { kind: ALL_SKIPPED, passed: 0, failed: 0, total: 2, evidence: ['all skipped'] },
  ]);
  const v = verdict({ baseline, reverted });
  assert.equal(v.verdict, INCONCLUSIVE);
  assert.match(v.reason, /cannot support an UNOBSERVED finding/);
  assert.notEqual(ciExitCode(v.verdict), 0);
});

test('#4108 (still fixed): aggregate: a SINGLE all-skipped package is still ALL_SKIPPED and still blocks', () => {
  // With no other package producing real evidence, an all-skipped package
  // must still poison the run -- this is #4108's actual case and #4131's
  // fix for it must not be weakened.
  const results = [{ kind: ALL_SKIPPED, passed: 0, failed: 0, total: 2, evidence: ['all skipped'] }];
  const baseline = aggregate(results);
  const reverted = aggregate(results);
  assert.equal(baseline.kind, ALL_SKIPPED);
  const v = verdict({ baseline, reverted });
  assert.equal(v.verdict, BASELINE_BROKEN);
  assert.equal(v.exitCode, 3);
});

test('#4108 (still fixed): aggregate: EVERY package all-skipped is still ALL_SKIPPED and still blocks', () => {
  // No package anywhere produced real evidence, so the "another package has
  // evidence" exception must not apply -- this must not slip through as a pass.
  const results = [
    { kind: ALL_SKIPPED, passed: 0, failed: 0, total: 2, evidence: ['all skipped'] },
    { kind: ALL_SKIPPED, passed: 0, failed: 0, total: 3, evidence: ['all skipped'] },
  ];
  const baseline = aggregate(results);
  const reverted = aggregate(results);
  assert.equal(baseline.kind, ALL_SKIPPED);
  assert.equal(baseline.total, 5);
  const v = verdict({ baseline, reverted });
  assert.equal(v.verdict, BASELINE_BROKEN);
  assert.equal(v.exitCode, 3);
});

test('aggregate: zero packages is UNPARSEABLE, never a pass', () => {
  assert.equal(aggregate([]).kind, UNPARSEABLE);
  assert.equal(aggregate(undefined).kind, UNPARSEABLE);
});
