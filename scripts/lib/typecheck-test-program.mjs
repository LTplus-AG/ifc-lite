/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One package's test typecheck program, for `scripts/typecheck-tests.mjs`:
 * find the package's test files, write `<pkg>/tsconfig.tests.json` naming
 * them, and run tsc on it. The script's header explains why the program has
 * to be generated (`files`, not `include`) and what the modes are.
 */

import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { TS7_CHECKER_ARGS, ts7Env, ts7Executable } from '../tsc7.mjs';

const execFileAsync = promisify(execFile);
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let cachedTs7Path = null;
/** The CLI's file name, as its usage text and the audit's messages print it. */
export const SCRIPT_NAME = 'typecheck-tests.mjs';
export const TEST_FILE_RE = /\.test\.(ts|tsx|mts|cts)$/;
// `target` is Rust's build directory (apps/server is a crate). Nothing under
// it matches TEST_FILE_RE, so skipping it fixes no false positive — it stops
// the walk descending through a whole Rust build tree on every local run. CI
// checkouts are clean, so this is a local-speed change only. Safe to skip
// unconditionally: `.gitignore` carries a repo-wide `target/`, so no directory
// of that name can hold a tracked test file.
const SKIP_DIRS = new Set(['node_modules', 'dist', 'pkg', '.git', '.turbo', 'target']);
export const GENERATED_CONFIG = 'tsconfig.tests.json';

/** Absolute paths of the test files on disk under `dir`, in directory order. */
export function findTestFiles(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // A directory that is MISSING and one that cannot be READ are different
    // events, and neither of them is "this package has no test files". The
    // previous `catch { return out; }` collapsed both into an empty result,
    // which is how `--audit` could report a clean tree it never opened.
    throw new Error(
      err?.code === 'ENOENT'
        ? `${dir} does not exist — refusing to treat a missing directory as one containing no test files`
        : `${dir} could not be read (${err?.code ?? err?.message}) — refusing to treat an unreadable directory as one containing no test files`,
      { cause: err },
    );
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findTestFiles(full, out);
    else if (TEST_FILE_RE.test(entry.name)) out.push(full);
  }
  return out;
}

/** tsconfig files allow `//` line comments; JSON.parse does not. */
function readTsconfig(file) {
  const raw = readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '');
  return JSON.parse(raw);
}

export const toPosix = (p) => p.split(path.sep).join('/');

/**
 * A tsconfig `extends` value pointing at `target`, relative to `fromDir`, that
 * tsc will always resolve as a PATH rather than as a node module.
 *
 * tsc treats an `extends` string as a relative path only when it starts with
 * `./` or `../`; anything else goes through node module resolution. A plain
 * `path.relative()` produces a bare `tsconfig.tests.base.json` whenever the two
 * are siblings — which happens for every generated program written at the repo
 * root — and tsc then fails to find it (TS6053) and quietly drops everything it
 * carried, `noEmit` included.
 *
 * Exported for its unit test (typecheck-tests.test.mjs) rather than for any
 * other caller: the bug it fixes is invisible in normal use — the generated
 * config still parses, tsc still runs, it just silently stops honouring
 * `noEmit` — so a test is the only thing that keeps it fixed.
 */
export function relativeExtends(fromDir, target) {
  const rel = toPosix(path.relative(fromDir, target));
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/**
 * Write `<pkgDir>/tsconfig.tests.json` and return `{ config, testCount }`
 * (the written path and how many test files it names), or null when the
 * package has no test files.
 *
 * Shared with check-unused-locals.mjs, which needs the same test program or it
 * measures a tree with the tests cut out of it. One generator, so the two
 * cannot drift into disagreeing about what a package's test program contains.
 */
export function writeTestProgram(pkgDir) {
  const tests = findTestFiles(pkgDir).sort();
  if (tests.length === 0) return null;

  const own = readTsconfig(path.join(pkgDir, 'tsconfig.json'));
  const pkgJson = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const deps = { ...pkgJson.dependencies, ...pkgJson.devDependencies };

  // A package that pins `types` (e.g. `["@webgpu/types"]`) drops the ambient
  // declarations its tests need. Widen — never narrow — for the test program:
  // `node` for the builtins tests reach for, and vitest's globals for the
  // packages whose vitest config runs with `globals: true`. Both are dev-only;
  // the emit program keeps its own narrower `types`.
  const types = new Set(own.compilerOptions?.types ?? []);
  types.add('node');
  if (deps.vitest) types.add('vitest/globals');

  const config = {
    '//': 'GENERATED by scripts/typecheck-tests.mjs — do not edit, do not commit. See tsconfig.tests.base.json.',
    extends: [
      './tsconfig.json',
      // `./`-prefixed, ALWAYS. A tsconfig `extends` value without a leading
      // `./` or `../` is resolved as a NODE MODULE, not as a relative path.
      // path.relative() returns a bare `tsconfig.tests.base.json` whenever
      // pkgDir is the repo root itself — so the base config was silently not
      // found (`tsc --showConfig` reports TS6053), and with it the `noEmit`
      // it carries. Controlled: an otherwise identical program with a bare
      // extends emitted `a.js`; with `./` it emitted nothing. That is how the
      // repo-root run in the #2664 review left 9,609 untracked build outputs
      // scattered through the source tree.
      relativeExtends(pkgDir, path.join(REPO_ROOT, 'tsconfig.tests.base.json')),
    ],
    compilerOptions: { types: [...types] },
    files: tests.map((f) => `./${toPosix(path.relative(pkgDir, f))}`),
  };

  const target = path.join(pkgDir, GENERATED_CONFIG);
  writeFileSync(target, `${JSON.stringify(config, null, 2)}\n`);
  return { config: target, testCount: tests.length };
}

export async function tsc(args) {
  try {
    cachedTs7Path ??= ts7Executable();
    const { stdout } = await execFileAsync(cachedTs7Path, [...TS7_CHECKER_ARGS, ...args], {
      cwd: REPO_ROOT,
      maxBuffer: 256 * 1024 * 1024,
      env: ts7Env(),
    });
    return { ok: true, output: stdout };
  } catch (err) {
    return { ok: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}` || err.message };
  }
}
