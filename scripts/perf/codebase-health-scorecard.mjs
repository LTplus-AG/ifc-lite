#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Read-only full-codebase health & maintainability scorecard.
 *
 * Collects live measurements and committed ratchet baselines across:
 *   - Module-size ratchets (TypeScript/Node & Rust)
 *   - Rust function-length ratchet
 *   - TypeScript escape hatches (`as-any`, `ts-ignore`, `any-type`, `as-unknown-as`, catches)
 *   - Lint & React ratchets (`viewer-use-effect`, `exhaustive-deps`, `jsx-a11y`, `set-state-in-effect`)
 *   - UI style drift (`native-control`, `palette-class`, `arbitrary-value`, `hex-literal`, `bw-class`)
 *   - Unused locals baseline (and optional live check)
 *   - Safety & contract allowlists (`positional_read`, `float-sort`, `source-text-assertion`,
 *     `raw-entity-enumeration`, `federation-id-math`, `single-load-path`, `store-import-cycle`)
 *   - Knip dead files/exports/types/dependencies
 *   - TypeScript workspace package dependency graph (cycles & fan-in/fan-out)
 *   - Rust production `.unwrap()` / `.expect()` hotspots outside `#[cfg(test)]`
 *
 * Usage:
 *   node scripts/perf/codebase-health-scorecard.mjs
 *   node scripts/perf/codebase-health-scorecard.mjs --json
 *   node scripts/perf/codebase-health-scorecard.mjs --skip-knip
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scanTree as scanEscapeHatches } from '../lib/ts-escape-hatches.mjs';
import { scanTree as scanUiDrift } from '../lib/ui-drift.mjs';
import { countLines, isExempt, LIMIT, parseAllowlist } from '../lib/module-size-ratchet.mjs';
import {
  parseAllowlist as parseFloatSortAllowlist,
  runCheck as runFloatSortCheck,
} from '../check-float-sort-comparators.mjs';
import {
  analyzeWorkspaceGraph,
  runKnipSummary,
  runOxlintAndEffects,
  scanRustProduction,
} from './codebase-health-analyzers.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TS_SEARCH_DIRS = ['packages', 'apps', 'scripts'];
const TS_SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'pkg',
  'build',
  'coverage',
  '.turbo',
  '.next',
  'target',
  '.git',
]);
const TS_SOURCE_RE = /\.(ts|tsx|mts|cts|mjs|cjs)$/;

function gitHead(root) {
  try {
    return execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
  } catch {
    // swallow-ok: scorecard works outside a git checkout too
    return 'unknown';
  }
}

function readJson(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

function readDataLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

function parseCountedRows(path) {
  const rows = [];
  for (const line of readDataLines(path)) {
    const m = /^(\d+)\s+(\S+)(?:\s+(.+))?$/.exec(line);
    if (m) rows.push({ count: Number(m[1]), path: m[2], key: m[3] ?? null });
  }
  return rows;
}

function walkTs(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (TS_SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    const isDir = entry.isDirectory() || (entry.isSymbolicLink() && statSync(full).isDirectory());
    if (isDir) walkTs(full, out);
    else if (TS_SOURCE_RE.test(entry.name)) out.push(full);
  }
}

function measureTsModuleSize(root) {
  const allowPath = join(root, 'scripts/module-size-allowlist.txt');
  const allowlist = parseAllowlist(readFileSync(allowPath, 'utf8'), allowPath);
  const paths = [];
  for (const dir of TS_SEARCH_DIRS) walkTs(join(root, dir), paths);
  const liveOver = [];
  let measuredFiles = 0;
  for (const abs of paths) {
    const rel = relative(root, abs).split('\\').join('/');
    if (isExempt(rel)) continue;
    measuredFiles += 1;
    const lines = countLines(readFileSync(abs, 'utf8'));
    if (lines > LIMIT) liveOver.push({ path: rel, lines });
  }
  liveOver.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
  const allowRows = [...allowlist.entries()].map(([path, budget]) => ({ path, budget }));
  return {
    measuredFiles,
    allowlistFiles: allowRows.length,
    allowlistLines: allowRows.reduce((s, r) => s + r.budget, 0),
    liveOver400Files: liveOver.length,
    liveOver400Lines: liveOver.reduce((s, r) => s + r.lines, 0),
    topOffenders: liveOver.slice(0, 20),
  };
}

function measureRustAllowlists(root) {
  const modRows = parseCountedRows(join(root, 'rust/processing/tests/module_size_allowlist.txt'));
  const fnRows = parseCountedRows(join(root, 'rust/processing/tests/function_length_allowlist.txt'));
  const posRows = parseCountedRows(join(root, 'rust/processing/tests/positional_read_allowlist.txt'));
  fnRows.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  posRows.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  return {
    moduleSizeAllowlist: {
      files: modRows.length,
      lines: modRows.reduce((s, r) => s + r.count, 0),
    },
    functionLengthAllowlist: {
      functions: fnRows.length,
      lines: fnRows.reduce((s, r) => s + r.count, 0),
      topFunctions: fnRows.slice(0, 15).map((r) => ({ path: r.path, fn: r.key, lines: r.count })),
    },
    positionalReadAllowlist: {
      files: posRows.length,
      reads: posRows.reduce((s, r) => s + r.count, 0),
      topFiles: posRows.slice(0, 15).map((r) => ({ path: r.path, reads: r.count })),
    },
  };
}

function sumCountedAllowlist(path) {
  const rows = parseCountedRows(path);
  return { files: rows.length, sites: rows.reduce((s, r) => s + r.count, 0) };
}

function collectScorecard(root, { skipKnip }) {
  const tsMod = measureTsModuleSize(root);
  const rustAllow = measureRustAllowlists(root);
  const rustProd = scanRustProduction(root);

  const escapeLive = scanEscapeHatches(root);
  const escapeBaseline = readJson(join(root, 'scripts/ts-escape-hatch-baseline.json'))?.totals ?? {};
  const escapeTopByCategory = {};
  for (const cat of ['any-type', 'as-unknown-as', 'catch-swallow', 'promise-swallow']) {
    escapeTopByCategory[cat] = Object.entries(escapeLive.files)
      .map(([path, info]) => ({ path, count: info.counts[cat] }))
      .filter((r) => r.count > 0)
      .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
      .slice(0, 10);
  }

  const uiDriftLive = scanUiDrift(root);
  const uiDriftBaseline = readJson(join(root, 'scripts/ui-drift-baseline.json'))?.totals ?? {};
  const uiDriftGrand = Object.values(uiDriftLive.totals).reduce((a, b) => a + b, 0);
  const uiDriftTopFiles = Object.entries(uiDriftLive.files)
    .map(([path, counts]) => ({
      path,
      total: Object.values(counts).reduce((a, b) => a + b, 0),
      ...counts,
    }))
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total || a.path.localeCompare(b.path))
    .slice(0, 15);

  const lintAndEffects = runOxlintAndEffects(root);
  const unusedLocalsBaseline = readJson(join(root, 'scripts/unused-locals-baseline.json')) ?? {};
  const unusedEntries = Object.entries(unusedLocalsBaseline).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );

  const floatSortAllow = parseFloatSortAllowlist(
    readFileSync(join(root, 'scripts/float-sort-comparator-allowlist.txt'), 'utf8'),
  );
  const floatSortCheck = runFloatSortCheck(root, { allowlist: floatSortAllow });

  const tsSourceTextRows = readDataLines(join(root, 'scripts/source-text-assertion-allowlist.txt'));
  const rustSourceTextRows = readDataLines(
    join(root, 'scripts/rust-source-text-assertion-allowlist.txt'),
  );
  const rawEnumRows = readDataLines(join(root, 'scripts/raw-entity-enumeration-reviewed-files.txt'));
  const storeCycleRows = readDataLines(join(root, 'scripts/store-import-cycle-allowlist.txt'));

  return {
    meta: {
      commit: gitHead(root),
      generatedAt: new Date().toISOString(),
    },
    moduleSize: {
      ts: tsMod,
      rust: {
        measuredFiles: rustProd.measuredFiles,
        allowlistFiles: rustAllow.moduleSizeAllowlist.files,
        allowlistLines: rustAllow.moduleSizeAllowlist.lines,
        liveOver400Files: rustProd.liveOver400.files,
        liveOver400Lines: rustProd.liveOver400.lines,
        topOffenders: rustProd.liveOver400.top,
      },
    },
    rustFunctionLength: rustAllow.functionLengthAllowlist,
    tsEscapeHatches: {
      live: escapeLive.totals,
      liveTotal:
        escapeLive.totals['any-type'] +
        escapeLive.totals['as-unknown-as'] +
        escapeLive.totals['catch-swallow'] +
        escapeLive.totals['promise-swallow'],
      baseline: escapeBaseline,
      topByCategory: escapeTopByCategory,
    },
    lintAndReact: {
      lintedFiles: lintAndEffects.lintedFiles,
      viewerUseEffect: {
        ...lintAndEffects.viewerUseEffect,
        baseline:
          readJson(join(root, 'scripts/viewer-use-effect-baseline.json'))?.['apps/viewer/src'] ??
          null,
      },
      exhaustiveDeps: lintAndEffects.exhaustiveDeps,
      jsxA11y: lintAndEffects.jsxA11y,
      setStateInEffect: lintAndEffects.setStateInEffect,
    },
    uiDrift: {
      live: uiDriftLive.totals,
      grandTotal: uiDriftGrand,
      baseline: uiDriftBaseline,
      topFiles: uiDriftTopFiles,
    },
    unusedLocals: {
      packagesMeasured: unusedEntries.length,
      packagesNonZero: unusedEntries.filter(([, n]) => n > 0).length,
      total: unusedEntries.reduce((s, [, n]) => s + n, 0),
      topPackages: unusedEntries
        .filter(([, n]) => n > 0)
        .slice(0, 15)
        .map(([pkg, count]) => ({ pkg, count })),
    },
    safetyAndContracts: {
      positionalRead: rustAllow.positionalReadAllowlist,
      floatSortComparator: {
        allowlistFiles: floatSortAllow.size,
        allowlistSites: [...floatSortAllow.values()].reduce((a, b) => a + b, 0),
        violations: floatSortCheck.violations.length,
        stale: floatSortCheck.stale.length,
      },
      sourceTextAssertions: {
        tsAllowlistFiles: tsSourceTextRows.length,
        rustAllowlistFiles: rustSourceTextRows.length,
      },
      rawEntityEnumerationReviewedFiles: rawEnumRows.length,
      federationIdMath: sumCountedAllowlist(
        join(root, 'scripts/federation-id-math-reviewed-files.txt'),
      ),
      singleLoadPath: sumCountedAllowlist(
        join(root, 'scripts/single-load-path-reviewed-files.txt'),
      ),
      storeImportCycleAllowlist: storeCycleRows.length,
      rustPanicHotspots: rustProd.panicHotspots,
    },
    workspaceGraph: analyzeWorkspaceGraph(root),
    knip: skipKnip ? { skipped: true } : runKnipSummary(root),
  };
}

function printHumanSummary(s) {
  console.log(`Codebase Health Scorecard @ ${s.meta.commit}`);
  console.log('='.repeat(60));
  console.log(
    `TS Module-Size (>400L):     ${s.moduleSize.ts.liveOver400Files} live files / ${s.moduleSize.ts.liveOver400Lines} lines` +
      ` (allowlist: ${s.moduleSize.ts.allowlistFiles} files / ${s.moduleSize.ts.allowlistLines} lines)`,
  );
  console.log(
    `Rust Module-Size (>400L):   ${s.moduleSize.rust.liveOver400Files} live files / ${s.moduleSize.rust.liveOver400Lines} lines` +
      ` (allowlist: ${s.moduleSize.rust.allowlistFiles} files / ${s.moduleSize.rust.allowlistLines} lines)`,
  );
  console.log(
    `Rust Function-Length (>=150): ${s.rustFunctionLength.functions} functions / ${s.rustFunctionLength.lines} lines`,
  );
  const eh = s.tsEscapeHatches.live;
  console.log(
    `TS Escape Hatches:          ${s.tsEscapeHatches.liveTotal} total` +
      ` (any=${eh['any-type']}, as-unknown-as=${eh['as-unknown-as']}, catch=${eh['catch-swallow']}, promise=${eh['promise-swallow']}, banned=${eh['as-any'] + eh['ts-ignore']})`,
  );
  console.log(
    `Viewer useEffect:           ${s.lintAndReact.viewerUseEffect.total} calls across ${s.lintAndReact.viewerUseEffect.files} files`,
  );
  console.log(
    `exhaustive-deps:            ${s.lintAndReact.exhaustiveDeps.warnings} warnings across ${s.lintAndReact.exhaustiveDeps.files} files`,
  );
  console.log(
    `jsx-a11y:                   ${s.lintAndReact.jsxA11y.warnings} warnings across ${s.lintAndReact.jsxA11y.files} files`,
  );
  console.log(
    `set-state-in-effect:        ${s.lintAndReact.setStateInEffect.warnings} warnings across ${s.lintAndReact.setStateInEffect.files} files`,
  );
  const ud = s.uiDrift.live;
  console.log(
    `UI Drift:                   ${s.uiDrift.grandTotal} total` +
      ` (native=${ud['native-control']}, palette=${ud['palette-class']}, arb=${ud['arbitrary-value']}, hex=${ud['hex-literal']}, bw=${ud['bw-class']})`,
  );
  console.log(
    `Unused Locals (baseline):   ${s.unusedLocals.total} across ${s.unusedLocals.packagesNonZero}/${s.unusedLocals.packagesMeasured} packages`,
  );
  const sc = s.safetyAndContracts;
  console.log(
    `Positional Reads (Rust):    ${sc.positionalRead.reads} reads across ${sc.positionalRead.files} files`,
  );
  console.log(
    `Float-Sort Allowlist:       ${sc.floatSortComparator.allowlistFiles} files / ${sc.floatSortComparator.allowlistSites} sites`,
  );
  console.log(
    `Source-Text Assertions:     ${sc.sourceTextAssertions.tsAllowlistFiles} TS files, ${sc.sourceTextAssertions.rustAllowlistFiles} Rust files`,
  );
  console.log(
    `Reviewed Inventories:       raw-enum=${sc.rawEntityEnumerationReviewedFiles} files, federation-id=${sc.federationIdMath.sites} sites/${sc.federationIdMath.files} files, single-load=${sc.singleLoadPath.sites} sites/${sc.singleLoadPath.files} files`,
  );
  console.log(
    `Rust prod unwrap/expect:    ${sc.rustPanicHotspots.total} total (unwrap=${sc.rustPanicHotspots.unwrap}, expect=${sc.rustPanicHotspots.expect})`,
  );
  const wg = s.workspaceGraph;
  console.log(
    `TS Workspace Graph:         ${wg.packageCount} packages, ${wg.appCount} apps, ${wg.runtimeEdges} runtime edges, ${wg.runtimeCycles.length} runtime cycles (${wg.devIncludedCycles.length} incl devDeps)`,
  );
  if (s.knip.skipped) {
    console.log('Knip Dead Code:             skipped (--skip-knip)');
  } else if (s.knip.error) {
    console.log(`Knip Dead Code:             ERROR: ${s.knip.error}`);
  } else {
    const k = s.knip.counts;
    console.log(
      `Knip Dead Code:             ${s.knip.totalIssues} total` +
        ` (files=${k.files}, exports=${k.exports}, types=${k.types}, deps=${k.dependencies}, devDeps=${k.devDependencies}, dupes=${k.duplicates}, unlisted=${k.unlisted})`,
    );
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      root: { type: 'string', default: REPO_ROOT },
      json: { type: 'boolean', default: false },
      'skip-knip': { type: 'boolean', default: false },
    },
  });
  const scorecard = collectScorecard(resolve(values.root), { skipKnip: values['skip-knip'] });
  if (values.json) {
    console.log(JSON.stringify(scorecard, null, 2));
  } else {
    printHumanSummary(scorecard);
  }
}

main();
