#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: every ```typescript / ```ts snippet in the docs typechecks
 * against the real workspace API. Docs used to drift silently — a
 * renamed export or changed signature would only surface when a reader
 * copy-pasted a broken snippet.
 *
 * How it works:
 *   1. Extract every fenced ts/typescript block from a fixed list of
 *      docs (README + guides + tutorials + every published package's
 *      README).
 *   2. Write each block to a temp dir as its own module.
 *   3. Typecheck them all with the workspace TypeScript, resolving
 *      `@ifc-lite/*` to each package's `src/` via tsconfig `paths` so no
 *      build is required.
 *
 * The snippets do not have to be runnable — free variables like `store`
 * or `canvas` come from a shared ambient globals.d.ts with REAL types —
 * but every API name and signature they use is checked for real.
 *
 * Opt-out (use sparingly, prefer fixing the snippet):
 *   - a fence with an info string attribute, e.g. ```ts title="app.ts"
 *   - an HTML comment `<!-- docs-check: skip -->` on the line directly
 *     above the opening fence
 *
 * WHAT THIS GATE PROVES, AND HOW (#3200):
 *   The compiler's result used to be read for its TEXT only - neither
 *   `res.error` nor `res.status` was looked at - so "tsc never ran" and "tsc
 *   ran and said nothing we recognise" both came out as a clean run. Deleting
 *   `node_modules/.bin/tsc` entirely, with a deliberately broken snippet in
 *   README.md, printed:
 *
 *     ✅ Doc code samples typecheck clean (262 snippets across 41 docs, 5 skipped).
 *     EXIT=0
 *
 *   The printed count could not expose it, because it counted snippets WRITTEN
 *   to the temp dir, not snippets checked.
 *
 *   The exit STATUS alone cannot be the fix. Measured against a healthy tree,
 *   real tsc exits 2 on this program and always will: it reports ~540
 *   diagnostics inside imported package SOURCES, which this harness ignores on
 *   purpose (see the comment on `snippetRe`). Failing on a non-zero status
 *   would fail every run. So the evidence is positive rather than negative -
 *   `--listFiles` makes tsc name every file it actually put in the program,
 *   and every snippet must appear there. That count, not the write count, is
 *   what the success line reports. A compiler that could not be spawned, was
 *   killed, or bailed out before building a program (TS5083 "cannot read
 *   file", TS18003 "no inputs were found") reaches zero confirmed snippets and
 *   is loud.
 *
 * Run via `pnpm docs:check-samples`.
 */

import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  statSync,
  rmSync,
} from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { extractBlocks } from './doc-samples-fences.mjs';
import { judgeTscRun } from './doc-samples-verdict.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const GLOBALS_SRC = join(HERE, 'doc-samples-globals.d.ts');
const EXTERNALS_SRC = join(HERE, 'doc-samples-externals.d.ts');

/**
 * Lower bound on how many published-package READMEs must reach the typecheck.
 * The sibling of check-package-readmes.mjs's CHECKED_FLOOR, set to the same
 * 25 against the same measured 43, and here for the same reason: every way
 * this walk can go blind - a wrong ROOT, a restructured `packages/`, a read
 * that stops resolving - collapses the count towards zero rather than to 24,
 * and a gate that quietly stopped covering package READMEs is exactly the
 * #3846 defect coming back.
 */
const PACKAGE_README_FLOOR = 25;

function fail(message) {
  console.error(`\n❌ ${message}\n`);
  process.exit(1);
}

/**
 * Does this path exist? Refuses when the answer is UNKNOWABLE.
 *
 * Same body and same reason as check-package-readmes.mjs's: `existsSync`
 * answers false for EACCES and ENOTDIR too, and "absent" here means "skip
 * this package", which is how one leaves the audit without leaving a trace.
 * Not the shared scripts/lib/ helper, for the reason that gate documents -
 * both gates are copied into synthetic trees by their harnesses, so neither
 * may import outside node builtins and its own scripts/docs/ siblings (this
 * gate's are doc-samples-fences.mjs and doc-samples-verdict.mjs, which the
 * harness copies with it).
 */
function existsOrFail(path, what) {
  try {
    statSync(path);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    fail(
      `cannot read ${what} ${path} (${err.code || err.message}). ` +
        'Refusing to treat an unreadable path as an absent one - that is how a ' +
        'package drops out of this audit without anyone noticing.',
    );
  }
}

/**
 * Every published package under `packages/`, as `{ dir, pkg }`.
 *
 * "Published" is decided exactly as check-package-readmes.mjs decides it -
 * a non-dotfile directory carrying a readable package.json whose `private`
 * is not `true` - so the set of READMEs that gate REQUIRES to exist is the
 * set this gate TYPECHECKS. check-doc-samples.test.mjs drives both rules
 * over the real packages/ layout and asserts the two sets are equal.
 *
 * Deliberately NOT filtered on `pkg.name`: the sibling does not filter on it,
 * and a nameless manifest that silently left this set would be a package
 * whose README stopped being checked. buildPaths() drops it instead, where
 * the name is what is actually needed.
 */
function publishedPackages() {
  const packagesDir = join(ROOT, 'packages');
  const out = [];
  for (const dir of readdirSync(packagesDir).sort()) {
    // As check-package-readmes.mjs: `packages/*` never matches a leading dot,
    // and statting `.DS_Store/package.json` raises the ENOTDIR that
    // existsOrFail refuses by design.
    if (dir.startsWith('.')) continue;
    const pkgJson = join(packagesDir, dir, 'package.json');
    if (!existsOrFail(pkgJson, 'package manifest')) continue;
    const pkg = JSON.parse(readFileSync(pkgJson, 'utf-8'));
    if (pkg.private === true) continue;
    out.push({ dir, pkg });
  }
  return out;
}

/**
 * Docs whose ts/typescript snippets are typechecked: the root README, the
 * guides and tutorials, and every published package's README.
 *
 * The package READMEs were missing here until #3846, which is how
 * packages/cache/README.md shipped a quickstart with two TS2345 errors
 * (#3759). A package README is an npm landing page, so it is checked
 * exactly like a guide.
 */
function targetDocs() {
  const files = ['README.md'];
  for (const dir of ['guide', 'tutorials']) {
    const abs = join(ROOT, 'docs', dir);
    for (const f of readdirSync(abs).sort()) {
      if (f.endsWith('.md')) files.push(join('docs', dir, f));
    }
  }
  let packageReadmes = 0;
  for (const { dir } of publishedPackages()) {
    const rel = join('packages', dir, 'README.md');
    // A missing README is check-package-readmes.mjs's verdict; this gate would only crash on it.
    if (!existsOrFail(join(ROOT, rel), 'package README')) continue;
    files.push(rel);
    packageReadmes += 1;
  }
  if (packageReadmes < PACKAGE_README_FLOOR) {
    fail(
      `only ${packageReadmes} published-package README(s) reached the doc-samples ` +
        `typecheck under ${join(ROOT, 'packages')}, expected at least ` +
        `${PACKAGE_README_FLOOR}. Refusing a vacuous pass: this gate found almost ` +
        'no package READMEs to check, which is a failure of discovery, not a clean ' +
        'tree, and leaving them unchecked is the #3846 defect. If packages/ ' +
        'genuinely shrank this far, lower PACKAGE_README_FLOOR in this file - ' +
        'deliberately, in a reviewable diff.',
    );
  }
  return files;
}

/** Resolve published packages and the viewer host entry to source. */
function buildPaths() {
  const paths = { '@/bootstrap': ['apps/viewer/src/bootstrap.tsx'] };
  const packagesDir = join(ROOT, 'packages');
  for (const { dir, pkg } of publishedPackages()) {
    // A manifest with no `name` is not in the published set's business, but it
    // is in this map's: the name IS the key here (#3846 review).
    if (!pkg.name) continue;
    // @ifc-lite/wasm ships committed .d.ts (no src/); retained.d.ts sits beside pkg/.
    if (pkg.name === '@ifc-lite/wasm') {
      paths['@ifc-lite/wasm'] = ['packages/wasm/pkg/ifc-lite.d.ts'];
      paths['@ifc-lite/wasm/retained'] = ['packages/wasm/retained.d.ts'];
      paths['@ifc-lite/wasm/*'] = ['packages/wasm/pkg/*'];
      continue;
    }
    const entry = join(packagesDir, dir, 'src', 'index.ts');
    if (!existsSync(entry)) continue;
    paths[pkg.name] = [`packages/${dir}/src/index.ts`];
    // Subpath exports whose source file differs from the subpath name
    // (e.g. "@ifc-lite/clash/bcf" -> src/bcf-bridge.ts) need explicit
    // entries derived from the package's `exports` map; the trailing
    // wildcard below only covers same-named src files.
    const exportsMap =
      pkg.exports &&
      typeof pkg.exports === 'object' &&
      Object.keys(pkg.exports).every((k) => k.startsWith('.'))
        ? pkg.exports
        : {};
    for (const [key, target] of Object.entries(exportsMap)) {
      if (key === '.' || key.includes('*')) continue;
      let t = target;
      while (t && typeof t === 'object') {
        t = t.types ?? t.import ?? t.default;
      }
      if (typeof t !== 'string') continue;
      const rel = t
        .replace(/^\.\//, '')
        .replace(/^dist\//, 'src/')
        .replace(/\.d\.ts$/, '.ts')
        .replace(/\.js$/, '.ts');
      if (!existsSync(join(packagesDir, dir, rel))) continue;
      paths[`${pkg.name}/${key.slice(2)}`] = [`packages/${dir}/${rel}`];
    }
    paths[`${pkg.name}/*`] = [`packages/${dir}/src/*`];
  }
  return paths;
}

const argv = process.argv.slice(2);
const KEEP = argv.includes('--keep');

const allBlocks = targetDocs().flatMap((rel) =>
  extractBlocks(readFileSync(join(ROOT, rel), 'utf-8'), rel),
);
const checked = allBlocks.filter((b) => !b.skipped);
const skippedCount = allBlocks.length - checked.length;

if (checked.length === 0) {
  console.error('❌ No ts/typescript snippets found to check.');
  process.exit(1);
}

const tmp = mkdtempSync(join(tmpdir(), 'ifc-doc-samples-'));
try {
  // Shared ambient declarations are copied into the program root.
  // - globals: real-typed conventional free vars (a module: has `export {}`)
  // - externals: `declare module` stubs for third-party imports (a script:
  //   ambient module declarations only register from a non-module file)
  writeFileSync(join(tmp, 'doc-samples-globals.d.ts'), readFileSync(GLOBALS_SRC, 'utf-8'));
  writeFileSync(join(tmp, 'doc-samples-externals.d.ts'), readFileSync(EXTERNALS_SRC, 'utf-8'));

  const byTmpName = new Map();
  const fileNames = ['doc-samples-globals.d.ts', 'doc-samples-externals.d.ts'];
  checked.forEach((block, idx) => {
    const name = `snippet-${String(idx).padStart(3, '0')}.ts`;
    // Append `export {}` so every snippet is a module: isolated scope (no
    // cross-snippet redeclare collisions) and top-level await allowed.
    writeFileSync(join(tmp, name), `${block.code}\nexport {};\n`);
    byTmpName.set(name, block);
    fileNames.push(name);
  });

  const tsconfig = {
    compilerOptions: {
      target: 'ES2022',
      jsx: 'preserve',
      module: 'ESNext',
      moduleResolution: 'bundler',
      lib: ['ES2022', 'DOM', 'DOM.Iterable', 'ESNext.Disposable'],
      strict: false,
      noUnusedLocals: false,
      noUnusedParameters: false,
      skipLibCheck: true,
      resolveJsonModule: true,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
      forceConsistentCasingInFileNames: true,
      noEmit: true,
      ignoreDeprecations: '6.0',
      baseUrl: ROOT,
      paths: buildPaths(),
      types: [],
    },
    files: fileNames.map((n) => join(tmp, n)),
  };
  writeFileSync(join(tmp, 'tsconfig.json'), `${JSON.stringify(tsconfig, null, 2)}\n`);

  const tsc = join(ROOT, 'node_modules', '.bin', 'tsc');
  // `--listFiles` is what turns this from "tsc said nothing" into "tsc named
  // the files it compiled". See the header: it is the only signal here that
  // separates a clean check from a compiler that never got started.
  const res = spawnSync(
    tsc,
    ['--noEmit', '--listFiles', '-p', join(tmp, 'tsconfig.json'), '--pretty', 'false'],
    {
      cwd: ROOT,
      encoding: 'utf-8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  const confirmed = judgeTscRun({ res, tsc, tmp, byTmpName, checkedCount: checked.length });

  console.log(
    `✅ Doc code samples typecheck clean (${confirmed.size} snippet${confirmed.size === 1 ? '' : 's'} compiled across ${targetDocs().length} docs, ${skippedCount} skipped).`,
  );
} finally {
  if (!KEEP) rmSync(tmp, { recursive: true, force: true });
  else console.error(`(kept temp dir: ${tmp})`);
}
