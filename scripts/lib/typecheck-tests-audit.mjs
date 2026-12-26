/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The repo-wide coverage gate behind `node scripts/typecheck-tests.mjs --audit`:
 * prove every test file under the workspace parents is a root file of some
 * typecheck program, and that every package carrying tests runs one. Also the
 * workspace package walk `--all` uses.
 *
 * ANTI-VACUITY (#3194, #3200). `--audit` used to print
 * `TOTAL 0 / 0` followed by `every test file on disk is in a typecheck
 * program.` and exit 0 when it found no packages at all — a scan of nothing
 * reported as a clean scan. Reproduced by running a copy of the script from
 * an otherwise-empty tree, and again from a tree where `packages/` and `apps/`
 * exist but are empty. Four guards now stand between an empty input set and
 * that success line: neither package parent existing is a failure, no package
 * carrying tests is a failure, and — against the real repo, where a collapse
 * would otherwise be invisible — fewer than `AUDITED_PACKAGES_FLOOR` packages
 * or `TEST_FILES_FLOOR` test files is a failure. A directory the walk cannot
 * read is loud too, and distinguished from one that is missing: they call for
 * different fixes, and neither of them means "this package has no tests".
 *
 * SCAN SCOPE, stated so nobody mistakes the OK for a whole-repo claim: the
 * audit walks every parent `pnpm-workspace.yaml` declares — `packages/*`,
 * `apps/*` and `examples/*`. Test files under `tests/` are NOT in
 * any typecheck program today (`tests/tsconfig.json` extends the root config,
 * whose `exclude` carries `**\/*.test.ts`, and `tsx --test` transpiles without
 * checking) — the very #2457 gap the script exists to close, one directory
 * over, and tracked in #3200. The success line names its scope rather than
 * claiming every test file on disk.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import {
  findTestFiles,
  REPO_ROOT,
  SCRIPT_NAME,
  TEST_FILE_RE,
  toPosix,
  tsc,
  writeTestProgram,
} from './typecheck-test-program.mjs';

/**
 * Package parents the audit walks. Not the whole repo — see SCAN SCOPE above.
 *
 * All three of the parents `pnpm-workspace.yaml` declares. `examples` was
 * missing until the #3201 review, and that gap was the same shape as the
 * skipped-directory bug fixed below, one level further out and strictly worse:
 * an unwatched PARENT is never a skipped DIRECTORY, so the "look inside every
 * skipped directory" check could not reach it either. `examples/*` members are
 * real TypeScript workspace packages with their own tsconfigs, so a test at
 * `examples/collab-demo/src/foo.test.ts` escaped in silence. Adding the parent
 * changed no count on a healthy tree — `find examples -name '*.test.*'` returns
 * 0 today, so the audit still reports 1,434 files across 46 packages — which is
 * exactly why only a regression test keeps it closed (typecheck-tests.test.mjs).
 */
const PACKAGE_PARENTS = ['packages', 'apps', 'examples'];

/** `packages/`; `packages/ and apps/`; `packages/, apps/ and examples/`. */
function parentList(names) {
  const parts = names.map((p) => `${p}/`);
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * Lower bound on how many workspace packages must actually reach the audit.
 * Measured on a healthy tree: 46 packages carry test files, all of them under
 * `packages/` and `apps/` — no `examples/*` member has one today. Set to 30 — about a third of headroom, enough that ordinary
 * churn (a package split, a few merged or retired) never forces an edit here,
 * while the failure this guards against still trips: it is the WHOLESALE
 * blindings this floor is sized for — a wrong scan root, a `readdirSync` that
 * returns nothing, a package.json read that stops finding files — and each of
 * those collapses the count to zero or near it, not to 29.
 *
 * It is deliberately not the guard for a PARTIAL drop, and the skipped-directory
 * check supplies the counter-example: a package that loses its `tsconfig.json` stops
 * being audited and the count falls by one. That case is caught earlier and by
 * name — if the package carries test files the skipped-directory check in
 * `audit()` fails the run before these counts are consulted, and if it carries
 * none, no coverage was lost by dropping it.
 */
const AUDITED_PACKAGES_FLOOR = 30;

/**
 * Lower bound on how many test files the walk must find. A second floor,
 * because the audit has two independent ways to go blind and each leaves the
 * other's number looking healthy: the package enumeration can collapse, or the
 * package walk can succeed while `findTestFiles` stops recognising test files
 * (a change to TEST_FILE_RE, a new extension). Measured on a healthy tree:
 * 1,434 test files. Set to 900.
 */
const TEST_FILES_FLOOR = 900;

/**
 * @param {string[]} [seenParents] filled with the package parents that exist,
 *   so a caller can tell "no packages here" from "nowhere to look for them".
 */
export function workspaceDirs(seenParents = [], scanRoot = REPO_ROOT, skipped = []) {
  const dirs = [];
  for (const group of PACKAGE_PARENTS) {
    const base = path.join(scanRoot, group);
    if (!existsSync(base)) continue;
    seenParents.push(group);
    for (const name of readdirSync(base).sort()) {
      const dir = path.join(base, name);
      if (!statSync(dir).isDirectory()) continue;
      const missing = [];
      if (!existsSync(path.join(dir, 'tsconfig.json'))) missing.push('tsconfig.json');
      if (!existsSync(path.join(dir, 'package.json'))) missing.push('package.json');
      // A directory without both files cannot be audited — there is no program
      // to resolve and no `typecheck` script to check. But "cannot be audited"
      // is not "has no tests": the caller has to look inside before the run
      // may claim it covered this parent. See the `skipped` loop in audit().
      if (missing.length > 0) {
        skipped.push({ dir, missing });
        continue;
      }
      dirs.push(dir);
    }
  }
  return dirs;
}

/**
 * Does this audit run have enough input to mean anything? Returns the refusal
 * message, or null when the run is worth trusting.
 *
 * Pure and exported so `typecheck-tests.test.mjs` can drive every branch in
 * isolation. That is NOT sufficient on its own: testing this function only
 * through direct calls leaves nothing asserting that `audit()` still calls it,
 * and all four call sites could be deleted with the suite green (#3201
 * review). `audit()` therefore takes an injectable `scanRoot` and injectable
 * floors — the `opts.candidateFloor ?? CANDIDATE_FLOOR` seam that
 * `check-refwalk-guards.mjs` uses — so the same tests drive the refusals END TO
 * END through `audit()` against a synthetic tree. The CLI exposes no override,
 * so the gate itself always runs the real root and the real floors.
 *
 * `packagesWithTests` / `testFiles` are null on the structural pass, which
 * runs before any tsc invocation; the quantitative floors need counts that
 * only exist after the walk.
 *
 * @param {{seenParents: string[], packagesWithTests: number|null, testFiles: number|null}} counts
 * @returns {string|null}
 */
export function auditVacuity({
  seenParents,
  packagesWithTests,
  testFiles,
  scanRoot = REPO_ROOT,
  packagesFloor = AUDITED_PACKAGES_FLOOR,
  testFilesFloor = TEST_FILES_FLOOR,
}) {
  if (seenParents.length === 0) {
    return (
      `none of ${parentList(PACKAGE_PARENTS)} exists under ${scanRoot}. ` +
      `Refusing a vacuous pass: this audit exists to prove workspace test files reach a typecheck ` +
      `program, and it found nowhere to look for them.`
    );
  }
  if (packagesWithTests === null || testFiles === null) return null;
  if (packagesWithTests === 0) {
    return (
      `${parentList(seenParents)} contain no package with a test file. ` +
      `Refusing a vacuous pass: an audit that found zero test files has proved nothing about ` +
      `typecheck coverage.`
    );
  }
  if (packagesWithTests < packagesFloor) {
    return (
      `only ${packagesWithTests} package(s) carried test files, floor is ${packagesFloor}. ` +
      `Refusing a vacuous pass: this repo has about 46, so a count this low means the package walk ` +
      `stopped working, not that the packages went away. If packages were genuinely removed, lower ` +
      `AUDITED_PACKAGES_FLOOR in the same commit.`
    );
  }
  if (testFiles < testFilesFloor) {
    return (
      `only ${testFiles} test file(s) found, floor is ${testFilesFloor}. ` +
      `Refusing a vacuous pass: this repo has about 1,434, so a count this low means the test-file ` +
      `walk or TEST_FILE_RE stopped matching, not that the tests went away. If tests were genuinely ` +
      `removed, lower TEST_FILES_FLOOR in the same commit.`
    );
  }
  return null;
}

/**
 * Repo-wide mode: prove every test file under the workspace parents is a
 * root file of some typecheck program, and that every package carrying tests
 * actually runs one. This is the part that fails when a test file stops being
 * checked — without it the arrangement rots the next time a package is added.
 */
export async function audit({
  scanRoot = REPO_ROOT,
  packagesFloor = AUDITED_PACKAGES_FLOOR,
  testFilesFloor = TEST_FILES_FLOOR,
  concurrency = Math.min(availableParallelism(), 8),
  runTsc = tsc,
} = {}) {
  const rows = [];
  const problems = [];
  const seenParents = [];
  const skipped = [];
  const dirs = workspaceDirs(seenParents, scanRoot, skipped);
  const floors = { scanRoot, packagesFloor, testFilesFloor };

  // Anti-vacuity, structural. Checked before any tsc runs, because with an
  // empty input set everything below it succeeds by having nothing to do.
  const vacuous = auditVacuity({ seenParents, packagesWithTests: null, testFiles: null, ...floors });
  if (vacuous) {
    console.error(`\ntypecheck-tests: ${vacuous}`);
    return 1;
  }

  // #3201 review: the success line said "all N test file(s) ... under
  // packages/ and apps/ are in a typecheck program", but workspaceDirs skips
  // any directory missing tsconfig.json or package.json, and those files were
  // never counted. A package added without a tsconfig.json therefore had its
  // tests escape silently — the exact #2457 rot this gate exists to stop, one
  // level up. Look inside every skipped directory before claiming the parent.
  for (const { dir, missing } of skipped) {
    const rel = toPosix(path.relative(scanRoot, dir));
    const stray = findTestFiles(dir);
    if (stray.length === 0) continue;
    problems.push(
      `${rel}: ${stray.length} test file(s) on disk but no ${missing.join(' and no ')}, ` +
        `so this audit cannot resolve a typecheck program for it and skipped it entirely. ` +
        `Add the missing file(s), or move the tests into a package that has them. ` +
        // Both reds are correct and precise, but they arrive one CI run apart:
        // adding the tsconfig.json this asks for promotes the directory into
        // the walk below, which then fails it for having no "typecheck"
        // script. Name both here so the fix is one round trip, not two.
        `A directory promoted this way also needs a "typecheck" script — under packages/ that must be ` +
        `"node ../../scripts/${SCRIPT_NAME}" — or the next run fails on that instead.`,
    );
  }

  const audited = [];
  for (const dir of dirs) {
    const rel = toPosix(path.relative(scanRoot, dir));
    const onDisk = findTestFiles(dir).sort();
    if (onDisk.length === 0) continue;
    audited.push({ dir, rel, onDisk });
  }

  const slotResults = new Array(audited.length);
  const workers = Math.max(1, Math.min(concurrency, audited.length || 1));
  let next = 0;
  const worker = async () => {
    while (next < audited.length) {
      const index = next++;
      const { dir, rel, onDisk } = audited[index];
      const pkgProblems = [];

      const pkgJson = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const typecheckScript = pkgJson.scripts?.typecheck;
      if (!typecheckScript) {
        pkgProblems.push(
          `${rel}: ${onDisk.length} test file(s) on disk but no "typecheck" script, so turbo never checks them. ` +
            `Add "typecheck": "node ../../scripts/typecheck-tests.mjs".`,
        );
      } else if (rel.startsWith('packages/') && !typecheckScript.includes(SCRIPT_NAME)) {
        // Existence is not enough. Below, this audit validates a program it
        // GENERATES ITSELF from the same enumeration — so a package whose script
        // is `echo ok`, or a bare `tsc --noEmit` against the emit config that
        // excludes tests, passes both `turbo typecheck` and this gate while its
        // tests go unchecked. That is the exact rot this audit exists to stop,
        // reproduced one level up, so the script's CONTENT has to be asserted.
        pkgProblems.push(
          `${rel}: "typecheck" is ${JSON.stringify(typecheckScript)}, which does not run ${SCRIPT_NAME}. ` +
            `turbo would report it green while this package's ${onDisk.length} test file(s) go unchecked. ` +
            `Use "typecheck": "node ../../scripts/${SCRIPT_NAME}".`,
        );
      }

      // Which project is supposed to cover this package's tests? Packages use
      // the generated test program; apps and examples typecheck their own
      // tsconfig. That is right for examples/*: unlike packages/*, their
      // tsconfigs are standalone (no `extends` of the root config), so they
      // never inherit the `**/*.test.ts` exclude that makes the generated
      // program necessary — `"include": ["src"]` already reaches their tests.
      const generated = rel.startsWith('packages/') ? writeTestProgram(dir) : null;
      const project = generated?.config ?? path.join(dir, 'tsconfig.json');

      const { output } = await runTsc(['-p', project, '--showConfig']);
      let rootFiles = [];
      try {
        rootFiles = (JSON.parse(output).files ?? []).map((f) => path.resolve(dir, f));
      } catch {
        pkgProblems.push(`${rel}: could not read the resolved config for ${toPosix(path.relative(scanRoot, project))}: ${output.trim().split('\n')[0]}`);
      }
      const covered = new Set(rootFiles.filter((f) => TEST_FILE_RE.test(f)));
      const missing = onDisk.filter((f) => !covered.has(f));
      for (const f of missing) {
        pkgProblems.push(`${toPosix(path.relative(scanRoot, f))} is in no typecheck program`);
      }
      slotResults[index] = {
        row: { pkg: rel, inProgram: onDisk.length - missing.length, onDisk: onDisk.length },
        problems: pkgProblems,
      };
    }
  };
  if (audited.length > 0) await Promise.all(Array.from({ length: workers }, worker));
  for (const { row, problems: pkgProblems } of slotResults) {
    rows.push(row);
    problems.push(...pkgProblems);
  }

  // No rows means nothing was measured, so there is no table to print and
  // `Math.max()` over an empty list would be -Infinity. Refuse here rather
  // than fall through to a success line describing a run that looked at
  // nothing.
  if (rows.length === 0) {
    console.error(
      `\ntypecheck-tests: ${auditVacuity({ seenParents, packagesWithTests: 0, testFiles: 0, ...floors })}`,
    );
    return 1;
  }

  const width = Math.max(...rows.map((r) => r.pkg.length));
  for (const row of rows) {
    const flag = row.inProgram === row.onDisk ? ' ' : '!';
    console.log(`${flag} ${row.pkg.padEnd(width)}  ${String(row.inProgram).padStart(4)} / ${String(row.onDisk).padStart(4)}`);
  }
  const totalIn = rows.reduce((s, r) => s + r.inProgram, 0);
  const totalOn = rows.reduce((s, r) => s + r.onDisk, 0);
  console.log(`  ${'TOTAL'.padEnd(width)}  ${String(totalIn).padStart(4)} / ${String(totalOn).padStart(4)}`);

  if (problems.length > 0) {
    console.error('\ntypecheck-tests: test sources outside every typecheck program (#2457):');
    for (const p of problems) console.error(`  - ${p}`);
    return 1;
  }

  // Anti-vacuity, quantitative. After the offenders check: a run that found a
  // real problem should say so rather than argue about how much it measured.
  const undersized = auditVacuity({
    seenParents,
    packagesWithTests: rows.length,
    testFiles: totalOn,
    ...floors,
  });
  if (undersized) {
    console.error(`\ntypecheck-tests: ${undersized}`);
    return 1;
  }

  console.log(
    `\ntypecheck-tests: all ${totalOn} test file(s) across ${rows.length} package(s) under ` +
      `${parentList(PACKAGE_PARENTS)} are in a typecheck program.`,
  );
  return 0;
}
