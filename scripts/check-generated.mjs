#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Run every generated-file freshness gate locally, in one command, and
 * report ALL failures instead of stopping at the first.
 *
 * Why this exists: `check-api-surface.mjs` and `generate-bim-globals.mjs
 * --check` run inside the `node-tests` CI job BEFORE `pnpm test`, so a stale
 * generated file fails the job immediately and the whole test suite never
 * runs. The PR looks fine locally, then fails in CI minutes later with zero
 * test signal. Running the same gates before pushing catches it for free.
 *
 * The list below was derived from every STEP of the eleven jobs
 * .github/workflows/test.yml had then (`changes`, `build`, `typecheck`, `lint`,
 * `node-tests`, `viewer-e2e`, `rust-tests`, `geometry-census`, `plato-check`,
 * `docs-checks`, `test`), not a chosen subset of jobs; narrower versions
 * missed gates (#2632, #2631, #2664). Gates 10 and 11 came later; the other
 * jobs test.yml has gained since have not been audited. `changes` contributes
 * nothing: its steps are a checkout, a paths-filter and a shell probe that
 * writes a job output, none of which compare a committed artifact against
 * its source.
 * (numbered in the order this script runs them, which is how the inline
 * comments below refer to them)
 *   1. pnpm install --frozen-lockfile (build/typecheck/lint/node-tests/
 *      viewer-e2e/plato-check/docs-checks — first real step of each)
 *   2. check:bim-globals         (node-tests, before `pnpm test`)
 *   3. (retired: the server attr-index and relationship-slot tables are no longer
 *      generated; core's EXPRESS registry answers them, C6-4)
 *   4. generate-docs-sections.mjs --check (node-tests, before `pnpm test`;
 *      also docs-checks — the docs-only-PR twin of the same command)
 *   5. check-unused-locals.mjs   (lint job, via `pnpm lint`)
 *   6. check:api-surface         (node-tests, before `pnpm test`)
 *   7. cargo metadata --locked   (rust-tests job, before Clippy/`cargo test`)
 *   8. plato clash-math freshness (plato-check job)          -- INFO only, see below
 *   9. committed wasm .d.ts vs Rust source (build job)        -- INFO only, see below
 *   10. generate-coverage-ledger.mjs --check (node-tests, alongside gate 4; #4207)
 *   11. generate-structural-coverage-ledger.mjs --check (node-guards, after the coverage ledger step)
 *
 * Steps deliberately NOT treated as a generated-artifact gate here, and why:
 *   - `pnpm fixtures:check` (build job) compares downloaded test-fixture
 *     checksums against tests/models/manifest.json. Not derived from repo
 *     source — there's nothing in this repo to regenerate it from — and it
 *     needs the ~1GB fixture set on disk. Wrong shape for a pre-push script.
 *   - `check-changesets.mjs`, `check-lint-ran.mjs`, `check-test-wiring.mjs`,
 *     `check-package-readmes.mjs` (docs/), `check-doc-samples.mjs` (docs/):
 *     structural/policy checks (a script ran, a file exists, a changeset
 *     names a real package) — nothing generated, nothing to regenerate.
 *   - `check-source-text-assertions.mjs` and `check-wasm-disposal.mjs`
 *     (node-guards): ratchets against an allowlist, but the allowlist is
 *     hand-maintained (no `--update` / generator) — a violation means "don't
 *     add that pattern", not "stale file, regenerate it". No fix command to
 *     offer, so out of scope for this script.
 *   - `check-unbounded-frame-wait.mjs` (node-tests): scans for an absent
 *     pattern, no baseline file at all.
 *   - `pnpm --filter=@ifc-lite/viewer check:templates` (node-tests):
 *     typechecks against bim-globals.d.ts (gate 2's output) but doesn't
 *     itself compare a generated artifact — covered transitively by gate 2.
 *   - `check-server-bin-targets.mjs` and its regression harness
 *     (`check-server-bin-targets.test.mjs`, `lib/server-bin-targets-parse.test.mjs`,
 *     node-tests): cross-checks three hand-maintained lists (platform.ts,
 *     package.json, server-binaries.yml) against each other for parity —
 *     nothing is regenerated from source into a committed artifact, so
 *     there is nothing to diff.
 *   - `scripts/lib/unused-locals-classify.test.mjs` (node-tests, added by the
 *     sibling #2634 follow-up branch): a unit test of gate 5's own parsing
 *     logic, not a gate over generated content.
 *   - `scripts/typecheck-tests.test.mjs` (node-tests): likewise a unit test —
 *     it pins the `extends` path typecheck-tests.mjs writes, which gate 5
 *     depends on, but it compares nothing committed.
 *   - `pnpm typecheck` (typecheck job) = `turbo typecheck` plus
 *     `typecheck-tests.mjs --audit`. The audit GENERATES the tsconfig program
 *     it checks, on the fly, from the test files it finds on disk — nothing is
 *     committed for it to go stale against. It's a coverage gate ("every test
 *     file is a root file of some program"), not a freshness gate.
 *   - The `build` job's `pnpm build` / `pnpm fixtures` / prebuilt-WASM fetch,
 *     the `viewer-e2e` job in full, node-tests' `pnpm test`,
 *     `pnpm test:integration` and `pnpm test:wasm-contract`, and the final
 *     `test` aggregator job: no generated-artifact comparison in any of them.
 *   - The geometry-census job's `Census` step (`cargo test -p
 *     ifc-lite-geometry --features triangulation-alt --test
 *     triangulation_invariance`): checks a live sweep against a checked-in
 *     golden (tests/manifests/watertightness_census.tsv), which is the same
 *     shape as (8)/(9) below in spirit, but its own job comment documents
 *     re-blessing as a manual "run, download the uploaded artifact, replace
 *     the golden" workflow — no `--check`-style command this script could
 *     invoke — and the sweep itself costs ~20 minutes over the ~1.4GB
 *     fixture corpus, the same cost class that keeps (8) and (9) opt-in.
 *     Left out rather than added half-wired.
 *   - The `changes` job's paths-filter and prebuilt-WASM-eligibility probe:
 *     they route the workflow, they don't compare a committed artifact
 *     against the source it came from.
 *   - The `test` aggregator job's single "Gate on dependencies" step: it
 *     reads the other jobs' results, runs nothing of its own.
 *   - The other jobs' setup/plumbing steps (checkout, pnpm/Node/Rust/.NET
 *     setup, cargo + fixture caches, `rustup show`, artifact upload/download):
 *     no artifact comparison in any of them.
 *
 * (1)-(7) each need only a lockfile resolve (frozen-lockfile), a single-package `turbo build`
 * (bim-globals -> @ifc-lite/sandbox), an already-built
 * `dist/` across all published packages (api-surface, unused-locals), or nothing at all
 * (docs-sections, cargo metadata), and run in well under two minutes total, so they run
 * unconditionally here — (7) is SKIPPED rather than run when `cargo` isn't on PATH, since a
 * frontend-only contributor's machine may not have the Rust toolchain installed at all, and an
 * absent binary is not evidence of a stale lockfile. (2)-(4) are likewise SKIPPED on a tree with
 * no node_modules (see `nodeModulesInstalled` in lib/generated-gate-runner.mjs). (1) deliberately
 * has no such precondition — it is exactly the gate that still works, and still matters, on an
 * uninstalled tree.
 *
 * (8) and (9) are deliberately NOT run by default:
 *   - Plato clones `plato` + `ara3d-sdk` at pinned SHAs and does a `dotnet
 *     build` of Plato.CLI (needs the .NET 9 SDK) on first run. Minutes, plus
 *     a toolchain most contributors don't have installed.
 *   - The wasm gate needs a full wasm32 Rust rebuild (`bash
 *     scripts/build-wasm.sh`), which is minutes even warm and needs the Rust
 *     + wasm-pack toolchain.
 *   A check that slow would not get run before every push, which defeats the
 *   point (see the CLAUDE.md guidance this script was written against). So
 *   both print a reminder with the exact command instead of running it; pass
 *   `--full` to actually run them (only if the required toolchain is on
 *   PATH — otherwise this prints what's missing rather than pretending to
 *   pass).
 *
 * The api-surface gate reads BUILT `dist/*.d.ts` files. This script does NOT
 * run `pnpm build` first (that's the slow part — minutes, for the whole
 * workspace) — it uses whatever `dist/` is already on disk. If no package has
 * been built yet, that gate is SKIPPED with an explicit message rather than
 * failing (an unbuilt tree isn't "stale", it's just unbuilt). If `dist/` IS
 * present but older than the source that produced it, this can pass locally
 * and still fail in CI (CI always builds fresh) — that's a known, stated
 * limitation, not a silent gap. Pass `--build` to force a fresh `pnpm build`
 * first and close that gap when you want certainty.
 *
 * Usage:
 *   pnpm check:generated          # fast gates only (~seconds, if dist/ exists)
 *   pnpm check:generated --build  # + `pnpm build` first, so api-surface is certain
 *   pnpm check:generated --full   # + actually run plato/wasm gates (needs their toolchains)
 *
 * @unwired-by-design a pre-push aggregator of gates CI already runs.
 * Every gate in the list above is a CI step in its own right (that is how
 * the list is derived), so this exists to move those failures earlier, not
 * to add coverage: in CI it would re-run them and report nothing new.
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allDistBuilt, createGateRunner, hr, nodeModulesInstalled, printSummary, which } from './lib/generated-gate-runner.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_FIRST = process.argv.includes('--build');
const FULL = process.argv.includes('--full');
const ONLY_GATE = process.env.IFC_LITE_GENERATED_GATE;

const { results, run, record, runGate } = createGateRunner(ROOT, ONLY_GATE);

hr();
console.log('ifc-lite: checking every generated-file freshness gate');
hr();

if (BUILD_FIRST) {
  console.log('--build: running `pnpm build` first (this is the slow part)…');
  try {
    run('pnpm', ['build']);
    console.log('✅ pnpm build succeeded');
  } catch (e) {
    console.log('❌ pnpm build failed — cannot evaluate check:api-surface / check-unused-locals reliably.');
    console.log((e.stdout || e.stderr || e.message).toString().trim().replace(/^/gm, '   '));
  }
}

// 1. pnpm-lock.yaml is in sync with every workspace package.json: the JS
// twin of gate 7, and the first real step of every job the header lists for
// it and of many jobs added since, so a package.json edited without
// regenerating the lockfile turns them all red before a single test runs.
// It costs ~0.2s to catch here.
//
// `--lockfile-only` makes this a pure verification: pnpm resolves and
// compares, and never touches node_modules. Combined with `--frozen-lockfile`
// it also cannot rewrite pnpm-lock.yaml — frozen-lockfile errors out before
// any write on drift, and on a clean tree there is nothing to write. Verified
// both ways against a `git status` that stayed empty.
runGate(
  'pnpm-lock.yaml freshness',
  'pnpm',
  ['install', '--frozen-lockfile', '--lockfile-only'],
  'pnpm install   (then commit pnpm-lock.yaml; `pnpm install --lockfile-only` if you want the lockfile without touching node_modules)',
);

// 2-4 shell out through `pnpm run`, so they need the workspace installed —
// without it they report a missing `turbo` as a stale generated file.
if (!nodeModulesInstalled(ROOT)) {
  record(
    'check:bim-globals / docs:check-generated',
    'skip',
    'No root node_modules — these gates run through `pnpm run`, which cannot resolve\n' +
      '`turbo` or the generators on an uninstalled tree. This is a SKIP, not a pass:\n' +
      'nothing was compared, so nothing is known about whether these files are stale.',
    'pnpm install   (then re-run this script)',
  );
} else {
  // 2. Sandbox ambient types (bim-globals.d.ts) — single-package build, fast.
  runGate(
    'check:bim-globals',
    'pnpm',
    ['run', 'check:bim-globals'],
    'pnpm generate:bim-globals   (then commit apps/viewer/src/lib/scripts/templates/bim-globals.d.ts)',
  );

  // 4. Generated doc sections (docs/api/typescript.md package index,
  // docs/guide/cli.md, docs/guide/performance.md, apps/landing/src/content/bench-rows.html) — no
  // build needed, reads package.json/source directly. Fast (well under a
  // second). This is the gate PR #2632 actually hit: a new package's row was
  // missing from the package-index region.
  runGate(
    'docs:check-generated',
    'pnpm',
    ['run', 'docs:check-generated'],
    'pnpm docs:generate   (then commit the regenerated doc file(s))',
  );
}

// 5. Unused-locals baseline (scripts/unused-locals-baseline.json) — a
// package added but never `pnpm lint:baseline`-d silently has no ratchet at
// all (this is the OTHER gate PR #2632 hit). Like api-surface, this
// type-checks every package against its siblings' BUILT dist/ types, so it
// shares the same "needs dist/" precondition.
if (!BUILD_FIRST && !allDistBuilt(ROOT)) {
  record(
    'check-unused-locals',
    'skip',
    'No packages/*/dist found — nothing built yet, so this gate has nothing to\n' +
      'type-check siblings against. This is a SKIP, not a pass.',
    'pnpm build && node scripts/check-unused-locals.mjs   (or re-run this script with --build)',
  );
} else {
  runGate(
    'check-unused-locals',
    'node',
    ['scripts/check-unused-locals.mjs'],
    'pnpm lint:baseline   (then commit scripts/unused-locals-baseline.json)',
  );
  if (!BUILD_FIRST) {
    console.log(
      '   note: ran against whatever dist/ was already on disk (no rebuild) — same\n' +
        '   caveat as check:api-surface above. Re-run with --build for a from-scratch answer.',
    );
  }
}

// 6. API surface — needs the FULL workspace dist/, which this script does
// not build by default (see header comment).
if (!BUILD_FIRST && !allDistBuilt(ROOT)) {
  record(
    'check:api-surface',
    'skip',
    'No packages/*/dist found — nothing built yet, so this gate has nothing to read.\n' +
      'This is a SKIP, not a pass: it proves nothing about whether the snapshot is stale.',
    'pnpm build && pnpm check:api-surface   (or re-run this script with --build)',
  );
} else {
  runGate(
    'check:api-surface',
    'pnpm',
    ['run', 'check:api-surface'],
    'pnpm api-surface:update   (then commit scripts/api-surface.json, and run `pnpm changeset` if the surface change is intentional)',
  );
  if (!BUILD_FIRST) {
    console.log(
      '   note: ran against whatever dist/ was already on disk (no rebuild). If you have\n' +
        '   uncommitted source changes since your last build, this can pass here and still\n' +
        '   fail in CI. Re-run with --build for a from-scratch answer.',
    );
  }
}

// 7. Cargo.lock is in sync with the manifests (rust-tests job). Cheap
// (resolve only, no compile), and it fails BEFORE Clippy or `cargo test` run.
// Skipped, not failed, when `cargo` is not on PATH (see the header); CI's
// rust-tests job only runs when the `rust` path filter fires anyway.
if (which('cargo')) {
  runGate(
    'cargo metadata --locked',
    'cargo',
    ['metadata', '--locked', '--format-version', '1'],
    'cargo update -p <the crate whose Cargo.toml you edited> --workspace   (or, if a release bumped every manifest, re-run scripts/sync-versions.js) — then commit Cargo.lock',
    // `cargo metadata` prints the FULL resolved dependency graph as JSON on
    // stdout — ~1.9 MB in this workspace as of writing, and only growing —
    // and execFileSync's default 1MB maxBuffer throws ENOBUFS on that
    // before cargo even gets to report a real lock-file mismatch. The
    // 64MB below is headroom, not a measurement. The CI step avoids this by piping
    // to /dev/null; this script needs the buffer instead, since it wants
    // the text back on failure.
    { maxBuffer: 64 * 1024 * 1024 },
  );
} else {
  record(
    'cargo metadata --locked',
    'skip',
    'cargo is not on PATH — nothing to run this gate against. CI\'s rust-tests\n' +
      'job runs it unconditionally whenever rust/**, Cargo.toml, or Cargo.lock changed.',
    'Install the Rust toolchain (see rust-toolchain.toml), or re-run this script once it is on PATH.',
  );
}

// 8. Plato clash-math freshness — INFO by default; needs .NET SDK + network.
if (FULL) {
  if (which('dotnet')) {
    runGate(
      'generate-plato-clash --check',
      'node',
      ['scripts/generate-plato-clash.mjs', '--check'],
      'node scripts/generate-plato-clash.mjs   (then commit rust/clash/src/generated/plato.rs and packages/clash/src/math/generated/plato.g.ts)',
    );
  } else {
    record(
      'generate-plato-clash --check',
      'fail',
      '--full was passed but `dotnet` is not on PATH — the .NET 9 SDK is required to run this gate.',
      'Install the .NET 9 SDK, or drop --full to skip this gate (see tools/plato/README.md).',
    );
  }
} else {
  record(
    'generate-plato-clash --check',
    'info',
    'Not run by default — needs the .NET 9 SDK and clones `plato` + `ara3d-sdk` at pinned SHAs on\n' +
      'first run (minutes, network). Only relevant if you touched tools/plato/**,\n' +
      'rust/clash/src/generated/**, or packages/clash/src/math/generated/**.',
    'node scripts/generate-plato-clash.mjs --check   (or re-run this script with --full)',
  );
}

// 9. Committed wasm .d.ts vs Rust source — INFO by default; needs a wasm rebuild.
if (FULL) {
  if (which('wasm-pack') && which('cargo')) {
    hr();
    console.log('Running wasm gate: bash scripts/build-wasm.sh && git diff --quiet -- packages/wasm/pkg/ifc-lite.d.ts');
    try {
      run('bash', ['scripts/build-wasm.sh']);
      try {
        run('git', ['diff', '--quiet', '--', 'packages/wasm/pkg/ifc-lite.d.ts']);
        record('wasm .d.ts freshness', 'pass', null, null);
      } catch {
        const diff = run('git', ['diff', '--', 'packages/wasm/pkg/ifc-lite.d.ts']);
        record(
          'wasm .d.ts freshness',
          'fail',
          diff,
          'Rebuild committed the drift above — `git add packages/wasm/pkg/ifc-lite.d.ts` and commit it.',
        );
      }
    } catch (e) {
      record(
        'wasm .d.ts freshness',
        'fail',
        (e.stdout || e.stderr || e.message).toString(),
        'bash scripts/build-wasm.sh failed — see output above.',
      );
    }
  } else {
    record(
      'wasm .d.ts freshness',
      'fail',
      '--full was passed but `cargo`/`wasm-pack` are not both on PATH.',
      'Install the Rust + wasm-pack toolchain (see .github/actions/setup-wasm-build), or drop --full.',
    );
  }
} else {
  record(
    'wasm .d.ts freshness',
    'info',
    'Not run by default — needs a full wasm32 Rust rebuild (minutes even warm) and the\n' +
      'Rust + wasm-pack toolchain. Only relevant if you touched rust/wasm-bindings/** or\n' +
      'anything it re-exports.',
    'bash scripts/build-wasm.sh && git diff --quiet -- packages/wasm/pkg/ifc-lite.d.ts   (or re-run this script with --full)',
  );
}

// 10. Coverage ledger (#4207): stale output regenerates; missing/zero source data must be fixed.
runGate('check:coverage-ledger', 'node', ['scripts/generate-coverage-ledger.mjs', '--check'],
  'if the output says "is stale": node scripts/generate-coverage-ledger.mjs   (then commit docs/architecture/coverage-ledger.md); ' +
    'if it names a missing source file or an extractor that found ZERO entries, fix that file/extractor first — regenerating cannot');

// 11. Structural coverage ledger: rendered from the newest tests/structural-coverage/baseline summary.
runGate('check:structural-coverage-ledger', 'node', ['scripts/generate-structural-coverage-ledger.mjs', '--check'],
  'if the output says "is stale": node scripts/generate-structural-coverage-ledger.mjs   (then commit docs/architecture/structural-coverage-ledger.md); ' +
    'if it says "does not match the derived catalogue": verify the catalogue change, then re-score and re-baseline deliberately; ' +
    'if it says "stored totals or applicability disagree": re-score to recompute totals and applicability, then re-baseline; ' +
    'if it says "was scored offline": fetch the missing corpus fixtures and re-score without --offline, then re-baseline; ' +
    'if it says "no r<N>.json summary", "ledger: missing", "is not JSON", "is not an" (ifclite-structural-coverage/1 summary) or "has no rows": restore the file with git checkout, or re-score and re-baseline; ' +
    'to re-score: node tests/structural-coverage/score.mjs; to re-baseline after reviewing every changed cell: cp tests/structural-coverage/.out/summary.json tests/structural-coverage/baseline/r<N>.json, ' +
    'point the ratchet step in .github/workflows/test.yml at r<N>.json, ' +
    'then node scripts/generate-structural-coverage-ledger.mjs and commit the new baseline, workflow and ledger');
if (printSummary(results, FULL)) process.exit(1);
