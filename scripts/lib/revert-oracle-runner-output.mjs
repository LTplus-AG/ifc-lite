/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runner output parsing for the revert oracle: turns one runner's stdout and
 * stderr into an outcome kind with counts and evidence. The header of
 * ./revert-oracle.mjs explains why exit codes are not enough. That module
 * judges baseline against reverted.
 * Pure functions over strings, tested in revert-oracle.test.mjs.
 */

import { parsePython, PYTEST_MISSING_PATTERN } from './revert-oracle-python.mjs';
import { ALL_SKIPPED, classifyExecuted } from './revert-oracle-all-skipped.mjs';
import { processResultGap } from './revert-oracle-process-result.mjs';
import { loadErrorScope } from './revert-oracle-load-error-scope.mjs';
import { failedTestNames } from './revert-oracle-failed-tests.mjs';

export const PASS = 'pass';
export const ASSERTION_FAILURE = 'assertion-failure';
export const LOAD_FAILURE = 'load-failure';
export const NO_TESTS = 'no-tests';
export const RUNNER_MISSING = 'runner-missing';
export const UNPARSEABLE = 'unparseable';
export { ALL_SKIPPED };

/**
 * Errors that mean the module never loaded, so no assertion was ever evaluated.
 * Match raw runner output; SyntaxError must start a diagnostic (optionally TAP
 * prefixed), since caught application JSON errors may accompany real assertions.
 */
const LOAD_ERROR_PATTERNS = [
  /does not provide an export named/,
  /^(?:\s*#\s*)?\s*SyntaxError:/m,
  /ERR_MODULE_NOT_FOUND/,
  /Cannot find module/,
  /Cannot find package/,
  /Failed to resolve (?:entry for package|import|module)/,
  /Failed to load url/,
  /ERR_UNKNOWN_FILE_EXTENSION/,
  /ERR_REQUIRE_ESM/,
  /ERR_UNSUPPORTED_DIR_IMPORT/,
  /Transform failed with \d+ error/,
  /\bTSError\b/,
  /error TS\d{4}:/,
  // Deliberately broad: a ReferenceError is far more often a dead import than a
  // real assertion, and biasing it to INCONCLUSIVE costs a human glance, while
  // biasing it to OBSERVED is the false reassurance this tool exists to stop.
  /ReferenceError: .* is not defined/,
  // Vite's dead-binding form of the export-removal trap, and the one that hurts
  // most because it does NOT look like a load error. Node's ESM loader throws at
  // instantiation when a named export is missing; Vite instead binds the import
  // to `undefined`, so the module "loads", the test body runs, and the runner
  // prints an ordinary `Failed Tests` banner. Nothing was tested, yet without
  // this pattern the oracle reads it as "the tests caught the revert".
  //   TypeError: computeThing is not a function   (removed exported function)
  //   TypeError: Mesh is not a constructor        (removed exported class)
  // The cost is a genuine `X is not a function` thrown by product code being
  // downgraded to INCONCLUSIVE. That is the loud, self-correcting direction; a
  // false OBSERVED is the silent one this whole tool exists to prevent.
  // NOTE, and it is the known hole: this covers only the CALLABLE half. A
  // removed export that is read (`CONFIG.limit` -> "Cannot read properties of
  // undefined") or compared directly (`expect(LIMIT).toBe(5)` -> "expected
  // undefined to be 5") still reads as an assertion failure and yields a false
  // OBSERVED. See limitation 7 in check-test-revert-oracle.mjs.
  /TypeError: .* is not a (?:function|constructor)/,
  /The requested module/,
  /Missing "\.\/[^"]*" specifier in/,
  /\[vite\]: Rollup failed to resolve/,
];

/** Runner binary itself absent — never a clean result. */
const RUNNER_MISSING_PATTERNS = [
  /command not found/i,
  /ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL/,
  /Command "\w[\w-]*" not found/i,
  /No such file or directory.*\.bin/,
  /error: no such command/,
  PYTEST_MISSING_PATTERN,
];

export function hasLoadError(text) {
  return LOAD_ERROR_PATTERNS.some((re) => re.test(text));
}

function firstMatch(text, patterns) {
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) return m[0];
  }
  return null;
}

/**
 * @param {{family: string, stdout: string, stderr: string, exitCode: number|null, spawnError?: string}} run
 * @returns {{kind: string, passed: number|null, failed: number|null, total: number|null, evidence: string[]}}
 */
export function parseRunnerOutput(run) {
  const { family } = run;
  const text = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  const evidence = [];

  if (run.spawnError) {
    return { kind: RUNNER_MISSING, passed: null, failed: null, total: null, evidence: [run.spawnError] };
  }
  const missing = firstMatch(text, RUNNER_MISSING_PATTERNS);
  if (missing) {
    return { kind: RUNNER_MISSING, passed: null, failed: null, total: null, evidence: [missing] };
  }

  const parsed =
    family === 'vitest' ? parseVitest(text)
    : family === 'node-test' ? parseNodeTest(text)
    : family === 'cargo' ? parseCargo(text)
    : family === 'python' ? parsePython(text)
    : null;

  if (!parsed) {
    return { kind: UNPARSEABLE, passed: null, failed: null, total: null, evidence: [`unknown runner family: ${family}`] };
  }

  const earlyProcessGap = processResultGap(parsed, run);
  if (earlyProcessGap && (run.signal || run.exitCode === null)) return earlyProcessGap;

  // Load/collection evidence outranks assertion output; green processes may
  // contain error-shaped fixture text without becoming failures (#4109, #11256).
  const textualHit = run.exitCode === 0 && parsed.total > 0 ? null : firstMatch(loadErrorScope(family, text, parsed), LOAD_ERROR_PATTERNS);
  for (const hit of [textualHit, parsed.loadEvidence]) if (hit) evidence.push(hit);
  if (evidence.length > 0) {
    return { kind: LOAD_FAILURE, passed: parsed.passed, failed: parsed.failed, total: parsed.total, evidence };
  }

  const processGap = processResultGap(parsed, run);
  if (processGap) return processGap;

  if (parsed.kind) return { ...parsed, evidence: parsed.evidence ?? [] };

  if (parsed.total === 0) {
    return { kind: NO_TESTS, passed: 0, failed: 0, total: 0, evidence: ['runner collected zero tests'] };
  }
  if (parsed.total === null) {
    return { kind: UNPARSEABLE, passed: null, failed: null, total: null, evidence: ['no test summary found in runner output'] };
  }
  const executed = classifyExecuted(parsed);
  return executed.kind === ASSERTION_FAILURE ? { ...executed, failedTests: failedTestNames(family, text) } : executed;
}

function parseVitest(text) {
  if (/No test files found/.test(text)) {
    return { kind: NO_TESTS, passed: 0, failed: 0, total: 0, evidence: ['vitest: No test files found'] };
  }
  // `⎯ Failed Suites N ⎯` is vitest's banner for collection-time failures —
  // the file never produced a test. `Failed Tests` is the assertion banner.
  const failedSuites = /Failed Suites\s+(\d+)/.exec(text);
  const loadEvidence = failedSuites ? `vitest reported ${failedSuites[1]} Failed Suite(s) (collection error, no assertion ran)` : null;

  const m = /^\s*Tests\s+(.+)$/m.exec(text);
  if (!m) {
    // `Test Files 1 failed (1)` with no `Tests` line at all == everything died
    // during collection.
    if (/Test Files\s+\d+ failed/.test(text)) {
      return { passed: 0, failed: null, total: null, loadEvidence: loadEvidence ?? 'vitest: test files failed with no Tests summary' };
    }
    return { passed: null, failed: null, total: null, loadEvidence };
  }
  const summary = m[1];
  if (/no tests/.test(summary)) {
    return { passed: 0, failed: 0, total: 0, loadEvidence: loadEvidence ?? 'vitest: "Tests  no tests"' };
  }
  const passed = num(/(\d+)\s+passed/.exec(summary));
  const failed = num(/(\d+)\s+failed/.exec(summary));
  const totalM = /\((\d+)\)\s*$/.exec(summary);
  const total = totalM ? Number(totalM[1]) : (passed ?? 0) + (failed ?? 0);
  return { passed: passed ?? 0, failed: failed ?? 0, total, loadEvidence };
}

function parseNodeTest(text) {
  const total = num(/^#\s*tests\s+(\d+)\s*$/m.exec(text));
  const pass = num(/^#\s*pass\s+(\d+)\s*$/m.exec(text));
  const fail = num(/^#\s*fail\s+(\d+)\s*$/m.exec(text));
  if (total === null) return { passed: pass, failed: fail, total: null, loadEvidence: null };

  // A file that fails to LOAD is reported by node --test as a top-level
  // `not ok N - <absolute path of the test file>` carrying `error: 'test failed'`
  // and an `exitCode:` field — never a test NAME. A file whose assertions fail
  // reports the failing test names instead. This is the discriminator that
  // exit code cannot give us.
  let loadEvidence = null;
  const notOk = /^not ok \d+ - (.+)$/gm;
  let m;
  while ((m = notOk.exec(text)) !== null) {
    const desc = m[1].trim();
    if (/\.(test|spec)\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(desc)) {
      loadEvidence = `node --test failed the whole FILE, not a test: "not ok - ${desc}" (the file never produced a subtest)`;
      break;
    }
  }
  return { passed: pass ?? 0, failed: fail ?? 0, total, loadEvidence };
}

function parseCargo(text) {
  if (/error(\[E\d+\])?:/.test(text) && /could not compile|aborting due to|unresolved import|cannot find/.test(text)) {
    const hit = /^error(\[E\d+\])?: .*$/m.exec(text);
    return { passed: null, failed: null, total: null, loadEvidence: `cargo compile error: ${hit ? hit[0] : 'build failed'}` };
  }
  const results = [...text.matchAll(/test result: (\w+)\. (\d+) passed; (\d+) failed;/g)];
  if (results.length === 0) return { passed: null, failed: null, total: null, loadEvidence: null };
  let passed = 0;
  let failed = 0;
  for (const r of results) {
    passed += Number(r[2]);
    failed += Number(r[3]);
  }
  const identities = [...text.matchAll(/^test (.+?) \.\.\. (?:ok|FAILED|ignored)\r?$/gm)].map((match) => match[1]);
  return { passed, failed, total: passed + failed, identities, loadEvidence: null };
}

function num(m) {
  return m ? Number(m[1]) : null;
}
