#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * REVERT ORACLE — a pre-push check that asks whether a branch's tests actually
 * observe the branch's production change.
 *
 * WHY. Across a session of ~35 reviewed branches every gate was green on the
 * defective ones too: api-surface, unused-locals, changesets, clippy, ratchet.
 * More gates of that shape would not have helped. The one technique that
 * separated real coverage from decoration was mechanical: revert ONLY the
 * production hunk and check that the tests go red. Doing that by hand found,
 * among others, a renderer `device.ts` change (a `requiredFeatures` request
 * plus a new public method) that could be deleted entirely while the suite
 * stayed at 1027 pass, and a guard whose every test stubbed the very module
 * being guarded.
 *
 * WHAT IT DOES.
 *   1. Split `git diff <base>...<head>` into production / test / ignored files.
 *   2. Run the branch's own added-or-changed tests. They must be green
 *      (a red baseline proves nothing about the revert).
 *   3. Reverse-apply the production hunks only.
 *   4. Run the same tests again.
 *   5. Restore by FORWARD-applying the identical patch and prove the tree is
 *      byte-identical.
 *
 * VERDICTS.
 *   OBSERVED      assertions went red -> the change is covered. Exit 0.
 *   UNOBSERVED    everything still passes -> THE FINDING. Exit 1.
 *   BASELINE-BROKEN  a changed test fails BEFORE the revert, even if another
 *                 changed file is a valid witness. Exit 3.
 *   INCONCLUSIVE  the reverted tests never ran (REVERT-BROKE-BUILD: never loaded). Exit 3.
 *
 * THE INCONCLUSIVE CASE IS THE POINT. A blunt revert usually also deletes
 * test-only exports (`__resetCacheForTests`), so the test file dies at import
 * with `SyntaxError: does not provide an export named ...`. Exit code is
 * non-zero and the runner reports a failure — and NOT ONE ASSERTION RAN. A
 * naive version of this tool scores that as "red, therefore covered" and hands
 * back exactly the false reassurance it was written to prevent. So the verdict
 * is taken from the runner's OUTPUT, never from its exit code, and anything
 * that smells of a load failure is reported as INCONCLUSIVE with a
 * recommendation to supply a surgical `--mutation` patch instead.
 *
 * VITEST HIDES THAT CASE. Node's ESM loader throws when a named export is
 * missing; Vite instead binds the import to `undefined`, so the module loads,
 * the test body runs, and vitest prints an ordinary `Failed Tests` banner
 * carrying `TypeError: <name> is not a function`. Structurally it is
 * indistinguishable from a real RED, so that text is read as a load failure
 * too — see `LOAD_ERROR_PATTERNS` in `lib/revert-oracle-runner-output.mjs`.
 *
 * CI runs it only in a throwaway, read-only checkout with a hard timeout. An
 * capability gaps, UNOBSERVED, and broken baselines all block, through
 * distinguishable result channels.
 *
 * USAGE
 *   node scripts/check-test-revert-oracle.mjs [options]
 *
 *   --base <ref>        default: upstream/main
 *   --head <ref>        default: HEAD (must equal the checked-out commit)
 *   --only <pathspec>   restrict the production revert to these paths
 *                       (repeatable; this is how you interrogate ONE file of a
 *                       branch that adds many)
 *   --mutation <file>   use this patch instead of the derived one. Written in
 *                       the same orientation as `git diff base...head`; it is
 *                       reverse-applied. Use it for sub-expression findings and
 *                       to escape an INCONCLUSIVE. Repeat for independent cases;
 *                       following --test flags belong to that mutation.
 *   --timeout-ms <n>    hard per-runner timeout (default 600000)
 *   --verify-restored   rerun witnesses green after restoring the mutation
 *   --test <path>       select explicit witnesses, even unchanged (repeatable)
 *   --root <dir>        repository to operate on (default: this script's repo).
 *                       Lets you point a version of the oracle you trust at a
 *                       checkout that predates it.
 *   --json              emit a machine-readable result alongside the report
 *   --ci                block UNOBSERVED, broken baselines and capability gaps
 */

import { runMutationBatch } from './lib/revert-oracle-batch.mjs';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { cargoLockPatchPaths } from './lib/revert-oracle-cargo-lock.mjs';
import { parseRevertOracleArgs } from './lib/revert-oracle-args.mjs';
import { aggregate, OBSERVED, UNOBSERVED } from './lib/revert-oracle.mjs';
import { measure } from './lib/revert-oracle-measure.mjs';
import { ciExitCode } from './lib/revert-oracle-ci.mjs';
import {
  ORACLE_CHANNEL,
  PULL_REQUEST_CHANNEL,
  EXIT_OBSERVED,
  EXIT_UNOBSERVED,
  EXIT_NOTHING_CHECKED,
  EXIT_INCONCLUSIVE,
  EXIT_RESTORE_FAILED,
} from './lib/revert-oracle-result.mjs';
import { realRoot } from './lib/revert-oracle-run-plan.mjs';
import { printHumanReport } from './lib/revert-oracle-human-report.mjs';
import { buildExecutionLedger, ledgerVerdict } from './lib/revert-oracle-ledger.mjs';
import { createOracleSession } from './lib/revert-oracle-session.mjs';
import { selectRevert } from './lib/revert-oracle-select.mjs';
import { extractPatchPaths } from './lib/revert-oracle-workspace-dist.mjs';

const SELF_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rootFlag = process.argv.indexOf('--root');
const ROOT = realRoot(rootFlag === -1 ? SELF_ROOT : resolve(process.argv[rootFlag + 1] ?? SELF_ROOT));

const session = createOracleSession({ root: ROOT, json: process.argv.includes('--json') });
session.installProcessHandlers();
const { emitResult, die, gitOrDie, restore } = session;

// Main

const opts = parseRevertOracleArgs(
  process.argv.slice(2),
  (message) => die(EXIT_NOTHING_CHECKED, message),
);
const batchExit = !opts.help && runMutationBatch(process.argv.slice(2), fileURLToPath(import.meta.url));
if (batchExit !== null && batchExit !== false) process.exit(batchExit);
if (opts.help) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
  emitResult(ORACLE_CHANNEL, 'HELP', 0, 'help requested');
  process.exit(0);
}

console.log('[revert-oracle] does this branch\'s test actually observe this branch\'s change?');
console.log(`  repo:  ${ROOT}`);
console.log(`  base:  ${opts.base}`);
console.log(`  head:  ${opts.head}`);

const selected = selectRevert({ root: ROOT, opts, session });
const { headSha, mergeBase, entries, cargoLockChanged, prodPaths, testPaths, browserSpecs, observer, gaps, support } = selected;
let { plans } = selected;

// --- build the revert patch -------------------------------------------------

const tmp = mkdtempSync(join(tmpdir(), 'revert-oracle-'));
const patchPath = join(tmp, 'production.patch');
let patchText;
let restorationPaths = [];
if (opts.mutation) {
  patchText = readFileSync(resolve(opts.mutation), 'utf8');
  console.log(`  mutation: ${opts.mutation} (${patchText.split('\n').length} lines, reverse-applied)`);
} else {
  restorationPaths = cargoLockPatchPaths(cargoLockChanged, prodPaths, entries.map((entry) => entry.path));
  patchText = gitOrDie(['diff', '--binary', mergeBase, headSha, '--', ...restorationPaths]);
}
session.armPatch(patchPath, { head: headSha, paths: restorationPaths });
if (patchText.trim() === '') {
  rmSync(tmp, { recursive: true, force: true });
  die(EXIT_NOTHING_CHECKED, 'the production patch is empty; nothing would be reverted.');
}
writeFileSync(patchPath, patchText);

// --- run ---------------------------------------------------------------------

let exitCode = EXIT_INCONCLUSIVE;
let result = null;

try {
  const revertedPaths = [...new Set([...prodPaths, ...extractPatchPaths(patchText)])];
  const measured = measure({
    plans, timeoutMs: opts.timeoutMs, verifyRestored: opts.verifyRestored,
    root: ROOT,
    revertedPaths,
    onRestore: (fn) => session.onRestore(fn),
    revert: () => session.revert(prodPaths),
    restore: () => restore('before the browser baseline') || die(EXIT_RESTORE_FAILED, 'could not restore production before the browser baseline.'),
    assertClean: () => gitOrDie(['status', '--porcelain']).trim() === '' || die(EXIT_RESTORE_FAILED, 'the browser baseline build left the working tree dirty.', [], { verdict: 'RESTORE-FAILED' }),
  });
  plans = measured.plans;
  const { baselineResults, revertedResults } = measured;
  const baseline = aggregate(baselineResults);
  const revertedAgg = aggregate(revertedResults);

  const ledger = buildExecutionLedger({ plans, gaps: [...gaps, ...(measured.extraGaps ?? [])], support, deferred: measured.deferred, baselineResults, revertedResults });
  result = ledgerVerdict(ledger);
  result.baseline = baseline;
  result.revertedRun = revertedAgg;
  result.ledger = ledger;
  result.prodPaths = prodPaths;
  result.testPaths = [...testPaths, ...browserSpecs];
  exitCode = opts.ci
    ? ciExitCode(result.verdict)
    : result.exitCode === 0 ? EXIT_OBSERVED : result.verdict === UNOBSERVED ? EXIT_UNOBSERVED : EXIT_INCONCLUSIVE;

  if (revertedAgg.kind !== 'pass' && revertedAgg.kind !== 'assertion-failure') {
    const worst = revertedResults.find((r) => r.kind === revertedAgg.kind);
    if (worst?.tail) {
      console.log('\n  --- last lines of the failing reverted run ---');
      for (const line of worst.tail.split('\n')) console.log(`  | ${line}`);
    }
  }
} finally {
  session.finish();
}

session.assertRestored();

// --- report -------------------------------------------------------------------

printHumanReport(result, observer, opts.only.length > 0);

rmSync(tmp, { recursive: true, force: true });
emitResult(
  result.verdict === OBSERVED || result.verdict === UNOBSERVED ? PULL_REQUEST_CHANNEL : ORACLE_CHANNEL,
  result.verdict,
  exitCode,
  result.reason,
  {
    observer,
    baseline: { kind: result.baseline.kind, passed: result.baseline.passed, total: result.baseline.total },
    reverted: { kind: result.revertedRun.kind, passed: result.revertedRun.passed, failed: result.revertedRun.failed, total: result.revertedRun.total, evidence: result.revertedRun.evidence },
    ledger: result.ledger,
  },
);
process.exit(exitCode);

/* ---------------------------------------------------------------------------
 * LIMITATIONS — read before trusting an OBSERVED
 * ---------------------------------------------------------------------------
 *
 * An OBSERVED means "some assertion in the branch's changed tests went red when
 * the production hunks were removed". That is strictly weaker than "the change
 * is well tested". Specifically:
 *
 * 1. COARSE GRANULARITY. The default reverts every production hunk at once, so
 *    OBSERVED can be earned by one line of a fifty-line change while the other
 *    forty-nine are unobserved. The `renderer-timing-pairing-guard` case is
 *    exactly this shape: whole-branch is OBSERVED, `--only <one file>` is
 *    UNOBSERVED. Use `--only`, and `--mutation` for sub-expression clauses (a
 *    `&& !(value instanceof DataView)` cannot be reverted at file granularity).
 *
 * 2. IT CANNOT SEE INTO A SUB-EXPRESSION AT ALL without `--mutation`. Every
 *    guard clause, every added `&&`, every widened tolerance that is part of a
 *    larger edited line is invisible to the automatic mode.
 *
 * 3. WRONG-REASON RED. An assertion may go red because the revert broke
 *    something incidental (a type default, an unrelated re-export) rather than
 *    because the test observes the behaviour. The tool reports the RED, not its
 *    cause. Read the failing assertion.
 *
 * 4. ONLY THE BRANCH'S OWN CHANGED TESTS RUN. A pre-existing test elsewhere may
 *    cover the change; the tool will still call it UNOBSERVED. That is the
 *    intended bias — the branch should carry its own witness — but it is not a
 *    claim that no test anywhere covers the code.
 *
 * 5. NON-DETERMINISM IS INVISIBLE. A test that passes because a race settled
 *    the convenient way will keep passing here. This tool detects "the test
 *    does not observe the change"; it does not detect "the test observes it
 *    only sometimes". Run it more than once on anything timing-shaped.
 *
 * 6. IT TRUSTS THE RUNNER'S OUTPUT FORMAT. `parseRunnerOutput` knows vitest,
 *    `node --test` TAP, and cargo as they print TODAY. A runner upgrade that
 *    changes the summary lines degrades results to UNPARSEABLE (safe) but a
 *    changed FAILURE banner could in principle turn a load failure into a
 *    reported OBSERVED. The synthetic fixtures in `revert-oracle.test.mjs` are
 *    verbatim captures for exactly this reason; refresh them on a major bump.
 *
 * 7. FALSE "OBSERVED" IS POSSIBLE, and vitest DOES produce the shape today.
 *    The shape is: the revert removes a named export, the runner binds the
 *    import to `undefined` instead of failing to link, and the resulting
 *    failure is reported as a NAMED test with no recognised load-error string.
 *    `node --test` (via tsx) is immune -- Node's ESM loader throws
 *    `SyntaxError: ... does not provide an export named X` at instantiation --
 *    and cargo is immune because Rust cannot compile a dead binding at all.
 *    Vitest is not: vite's SSR transform rewrites the import to a property
 *    read, so a removed export becomes `undefined` at use site. Measured, on
 *    vitest 4.1.11:
 *      - removed export CALLED as a function/class ->
 *        `TypeError: X is not a function` / `... is not a constructor`.
 *        Caught: that pattern is in LOAD_ERROR_PATTERNS.
 *      - removed export whose member is READ (`CONFIG.limit`) ->
 *        `TypeError: Cannot read properties of undefined (reading 'limit')`
 *        under a `Failed Tests` banner. NOT caught -> reads as
 *        `assertion-failure` -> false OBSERVED.
 *      - removed export compared DIRECTLY (`expect(LIMIT).toBe(5)`) ->
 *        an ordinary `expected undefined to be 5` AssertionError, textually
 *        indistinguishable from a genuine RED. No pattern can catch this one;
 *        closing it needs the removed export NAMES from the patch to be
 *        cross-checked against the failure text, which this tool does not do.
 *    So on a vitest package, an OBSERVED earned by a revert that deleted an
 *    export must be read by a human before it is trusted. The ReferenceError
 *    and `is not a function` patterns bias toward INCONCLUSIVE where they can,
 *    but the guarantee is a heuristic, not a proof.
 *
 * 8. RUST IS COARSER STILL. `#[cfg(test)] mod tests` lives inside the file
 *    being reverted, so the automatic mode on a Rust branch will usually report
 *    REVERT-BROKE-BUILD (compile error). That is correct, not a bug; use --mutation.
 *
 * 9. MISSING WORKSPACE BUILD. If a package needs a built dependency (`dist/`)
 *    that has never been built, the baseline run fails (`BASELINE-BROKEN`).
 *    When a built dependency DOES exist and its source is reverted for a
 *    cross-package test, the oracle rebuilds that dependency against the
 *    reverted source (and restores its original `dist/` afterward), or marks
 *    the cross-package test unassessable (`INCONCLUSIVE`) if it cannot be
 *    rebuilt (#15067).
 *
 * ---------------------------------------------------------------------------
 * CI POLICY
 * ---------------------------------------------------------------------------
 * `test.yml` supplies the five required bounds: its own throwaway checkout, a
 * hard timeout and workflow concurrency, blocking capability gaps, a full clone
 * with `--base origin/main`, and the maintainer-only `revert-oracle-exempt`
 * label for legitimate refactors. `--ci` implements that verdict policy.
 * --------------------------------------------------------------------------- */
