#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Type-checks the test sources that no emit program can see.
 *
 * The root `tsconfig.json` excludes `**\/*.test.ts` so tests never land in
 * `dist/`, every `packages/*` config inherits that through
 * `tsconfig.packages.json`, and `exclude` filters `include` — so a package's
 * `"include": ["src/**\/*"]` cannot bring its own tests back. The consequence
 * is silent: vitest and `tsx --test` transpile per file without checking
 * types, so an unchecked test still runs while everything it asserts at type
 * level (`expectTypeOf`, `@ts-expect-error`, a typed fixture) is unverified
 * (#2457).
 *
 * Rather than 40 near-identical `tsconfig.test.json` files, this script
 * derives one test program per package from the package's own tsconfig:
 *
 *   {
 *     "extends": ["./tsconfig.json", "../../tsconfig.tests.base.json"],
 *     "compilerOptions": { "types": [...] },
 *     "files": ["./src/foo.test.ts", ...]
 *   }
 *
 * `files` is the load-bearing part: unlike `include`, it is NOT filtered by
 * `exclude`, so the generated program is immune to the very trap it exists to
 * close. `tsconfig.tests.base.json` turns emit off. The result is written to
 * `<pkg>/tsconfig.tests.json`, which is gitignored — it is a pure function of
 * the package's tsconfig plus the test files on disk, so a package added
 * tomorrow is covered without touching this script.
 *
 * Usage:
 *   node ../../scripts/typecheck-tests.mjs     (cwd = a package; the per-package `typecheck` script)
 *   node scripts/typecheck-tests.mjs --all     (cwd = repo root; every package)
 *   node scripts/typecheck-tests.mjs --audit   (cwd = repo root; the repo-wide coverage gate)
 *
 * The no-argument form reads the CURRENT DIRECTORY as one package, so run bare
 * from the repo root it used to type-check the whole repository as a single
 * program (#3362). `repoRootRefusal` below refuses that; see it for what was
 * measured.
 *
 * `--audit` lives in lib/typecheck-tests-audit.mjs, whose header covers its
 * anti-vacuity guards and what it does and does not scan.
 */

import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { audit, workspaceDirs } from './lib/typecheck-tests-audit.mjs';
import { REPO_ROOT, SCRIPT_NAME, toPosix, tsc, writeTestProgram } from './lib/typecheck-test-program.mjs';

/** The three real ways to run this, printed by every refusal below. */
const USAGE_LINES = [
  `    cd <package> && node ../../scripts/${SCRIPT_NAME}   (that one package)`,
  `    node scripts/${SCRIPT_NAME} --all                   (every package)`,
  `    node scripts/${SCRIPT_NAME} --audit                 (repo-wide coverage gate)`,
];

/**
 * Are these the same directory?
 *
 * `path.resolve` is the whole answer on every path this is actually reached
 * through, so the realpath fallback runs zero syscalls in practice. It is kept
 * as defence for platforms this was not measured on: four invocations were
 * tried on macOS - cd through a symlink, the same with --preserve-symlinks,
 * invoking through the link from the real directory, and that with
 * --preserve-symlinks - and `resolve` matched in all four, because getcwd(3)
 * already returns the resolved path and Node's ESM loader realpaths the module
 * URL. Only the symlink test reaches the fallback today.
 */
function samePath(a, b) {
  if (path.resolve(a) === path.resolve(b)) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    // One of them cannot be resolved, so they are not provably the same path.
    // Reported by the caller that actually reads it, not swallowed here.
    return false;
  }
}

/**
 * Why the repo root is not a package: the message, or null when `pkgDir` is fine.
 *
 * `parseCliMode` already refuses the ARGUMENT form of this mistake — `node
 * scripts/typecheck-tests.mjs packages/clash` from the root used to ignore its
 * argument and fall through to the cwd branch. The CWD form was left open, and
 * it is the same substitution with the argument omitted: `node
 * scripts/typecheck-tests.mjs` run bare from the root takes zero arguments,
 * which `parseCliMode` accepts as `package` mode, and `checkOnePackage` then
 * reads the REPOSITORY as the package. Measured on this tree (#3362): it wrote
 * a 1,520-line /tsconfig.tests.json naming 1,505 test files and handed the lot
 * to one tsc invocation, printing nothing at all while it did so.
 *
 * #3363 added that path to .gitignore, which was right for diff noise and which
 * also removed the last visible symptom — an untracked file someone would
 * notice. A guard is what is left.
 *
 * Exported for its unit test: like `parseCliMode`, every wrong answer here is
 * invisible at the call site, because the script runs and reports on something
 * other than what was asked for.
 *
 * @param {string} pkgDir
 * @param {string} [repoRoot]
 * @returns {string | null}
 */
export function repoRootRefusal(pkgDir, repoRoot = REPO_ROOT) {
  if (!samePath(pkgDir, repoRoot)) return null;
  return [
    `${SCRIPT_NAME}: refusing to treat the repository root as a package.`,
    '',
    '  The no-argument mode checks the CURRENT DIRECTORY as one package, and',
    `  ${pkgDir} is the repo root. Running it there builds a single tsconfig`,
    '  program naming every test file in the repo and type-checks them all at',
    '  once, which is not what any caller has ever wanted (#2664, #3362).',
    '',
    '  You probably meant one of:',
    ...USAGE_LINES,
  ].join('\n');
}

/** Per-package mode: generate this package's test program and check it. */
async function checkOnePackage(pkgDir) {
  const refusal = repoRootRefusal(pkgDir);
  if (refusal) {
    console.error(refusal);
    return 2;
  }
  // Never empty: `path.relative` returns '' only for the repo root itself, and
  // the refusal above is the only way past this line.
  const name = path.relative(REPO_ROOT, pkgDir);
  const program = writeTestProgram(pkgDir);
  if (!program) {
    // A typecheck that checked nothing is a failure, not a pass (#4702).
    console.error(`typecheck-tests: ${name} FAILED: checked 0 test files. Add a test or drop this package's typecheck script.`);
    return 1;
  }
  const { ok, output } = await tsc(['-p', program.config]);
  if (output.trim()) console.log(output.trimEnd());
  if (!ok) {
    console.error(`typecheck-tests: ${name} FAILED (${program.testCount} test files)`);
    return 1;
  }
  console.log(`typecheck-tests: ${name} OK (${program.testCount} test files)`);
  return 0;
}

/** Every `packages/*` test program `--all` checks. */
const packageTestPrograms = () => workspaceDirs()
  .filter((d) => toPosix(path.relative(REPO_ROOT, d)).startsWith('packages/'))
  .flatMap((dir) => { const p = writeTestProgram(dir); return p ? [{ dir, config: p.config }] : []; });

/** Repo-wide mode used by `pnpm typecheck:tests`: check every package. */
async function checkAll() {
  const targets = packageTestPrograms();
  let failures = 0;
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const { dir, config } = targets[next++];
      const { ok, output } = await tsc(['-p', config]);
      const name = toPosix(path.relative(REPO_ROOT, dir));
      if (!ok) {
        failures += 1;
        console.log(output.trimEnd());
        console.log(`typecheck-tests: ${name} FAILED`);
      } else {
        console.log(`typecheck-tests: ${name} OK`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(os.cpus().length, 8) }, worker));
  return failures === 0 ? 0 : 1;
}

/**
 * Decide what one invocation asked for, from the arguments after the script
 * path (`process.argv.slice(2)`).
 *
 * This script accepts exactly three shapes and nothing else: no arguments
 * (the cwd-driven per-package mode, which is how the packages' own
 * `typecheck` scripts invoke it), `--all`, or `--audit`. Anything else is an
 * error rather than a mode, because the failure this guard exists to prevent
 * is a SILENT SUBSTITUTION, not a typo: `node scripts/typecheck-tests.mjs
 * packages/clash` from the repo root used to ignore its argument and fall
 * through to the cwd branch, building a 1,115-file program rooted at the repo
 * — and, because that program's `extends` was bare rather than `./`-prefixed
 * (fixed in lib/typecheck-test-program.mjs), running WITHOUT noEmit and
 * leaving 9,609 untracked .js/.d.ts/.map files across the source tree (#2664
 * review).
 *
 * The whole list is validated, not just the first argument. Checking argv[2]
 * alone left the identical substitution one step away: `--all packages/clash`
 * dropped the trailing argument and ran the repo-wide check, so a caller who
 * asked for one package silently got every package. `--all --audit` is
 * rejected for the same reason — they are two different runs, and picking one
 * would be a guess.
 *
 * Exported for its unit test (typecheck-tests.test.mjs): the accepted set is
 * only three items, but every wrong answer here is invisible at the call site
 * — the script runs, succeeds, and reports on something other than what was
 * asked for.
 *
 * @param {string[]} args
 * @returns {{mode: 'package'|'all'|'audit'} | {error: string}}
 */
export function parseCliMode(args) {
  if (args.length === 0) return { mode: 'package' };
  if (args.length === 1) {
    if (args[0] === '--audit') return { mode: 'audit' };
    if (args[0] === '--all') return { mode: 'all' };
    return { error: `unrecognised argument ${JSON.stringify(args[0])}` };
  }
  return { error: `expected at most one argument, got ${args.map((a) => JSON.stringify(a)).join(' ')}` };
}

// Only run the CLI when invoked as one: importing this must not typecheck the
// repo and call process.exit. isMainEntry, not a path compare: through a
// symlink the old compare was false and the run exited 0 having done nothing (#4702).
if (isMainEntry(import.meta.url)) {
  const parsed = parseCliMode(process.argv.slice(2));
  let exitCode;
  if ('error' in parsed) {
    // Say what was wrong instead of silently doing something else — see
    // parseCliMode above for why an ignored argument is the dangerous case.
    console.error(`${SCRIPT_NAME}: ${parsed.error}.`);
    console.error('');
    console.error('  This script takes no package argument. Usage:');
    for (const line of USAGE_LINES) console.error(line);
    exitCode = 2;
  } else if (parsed.mode === 'audit') exitCode = await audit();
  else if (parsed.mode === 'all') exitCode = await checkAll();
  else exitCode = await checkOnePackage(process.cwd());
  process.exit(exitCode);
}
