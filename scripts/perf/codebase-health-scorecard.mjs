#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Read-only full-codebase health & maintainability scorecard.
 *
 * Separates live measurements from worktree ratchet budgets/allowlists explicitly
 * (tagging each `.budget.source` as `committed-*` only when its exact bytes match
 * `meta.commit`, else `worktree-*`) so uncollected slack is never misreported as
 * live debt, and records revision cleanliness plus skipped measurements.
 *
 * Usage:
 *   node scripts/perf/codebase-health-scorecard.mjs
 *   node scripts/perf/codebase-health-scorecard.mjs --json
 *   node scripts/perf/codebase-health-scorecard.mjs --skip-knip
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scanTree as scanEscapeHatches } from '../lib/ts-escape-hatches.mjs';
import { scanTree as scanUiDrift, sum } from '../lib/ui-drift.mjs';
import { countLines, isExempt, LIMIT, parseAllowlist } from '../lib/module-size-ratchet.mjs';
import { parseAllowlist as parseFloatSortAllowlist, runCheck as runFloatSortCheck } from '../check-float-sort-comparators.mjs';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { analyzeWorkspaceGraph, runKnipSummary, runOxlintAndEffects, scanRustProduction } from './codebase-health-analyzers.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TS_SEARCH_DIRS = ['packages', 'apps', 'scripts'];
const TS_SKIP_DIRS = new Set(['node_modules', 'dist', 'pkg', 'build', 'coverage', '.turbo', '.next', 'target', '.git']);
const TS_SOURCE_RE = /\.(ts|tsx|mts|cts|mjs|cjs)$/;

/** Label an allowlist/baseline source as `committed-*` only when its exact bytes match the captured git commit. */
export function allowlistSourceLabel(worktreeText, commitText, suffix) {
  return commitText !== null && commitText === worktreeText ? `committed-${suffix}` : `worktree-${suffix}`;
}

function readCommitFile(root, fullCommit, relPath) {
  try {
    return execFileSync('git', ['show', `${fullCommit}:${relPath}`], { cwd: root, encoding: 'utf8' });
  } catch {
    // swallow-ok: untracked or newly added allowlist has no blob at HEAD
    return null;
  }
}

function gitMeta(root) {
  try {
    const fullCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const status = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], { cwd: root, encoding: 'utf8' });
    return { commit: fullCommit.slice(0, 10), fullCommit, dirty: status.length > 0 };
  } catch (err) {
    throw new Error(`codebase-health-scorecard requires a Git checkout (${root}): ${err instanceof Error ? err.message : String(err)}`);
  }
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Strict `<budget> <path> <key>` parser mirroring `function_length_ratchet.rs` (preserves `#2` keys). */
export function parseFunctionLengthAllowlist(text, label = 'function_length_allowlist.txt') {
  const seen = new Set();
  const rows = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length !== 3) throw new Error(`${label}: malformed row: ${JSON.stringify(line)}`);
    if (!/^\d+$/.test(parts[0])) throw new Error(`${label}: bad budget in: ${JSON.stringify(line)}`);
    const budget = Number(parts[0]);
    if (!Number.isSafeInteger(budget) || budget <= 0) {
      throw new Error(`${label}: bad budget in: ${JSON.stringify(line)}`);
    }
    const id = `${parts[1]}\0${parts[2]}`;
    if (seen.has(id)) throw new Error(`${label}: duplicate row for ${parts[1]} ${parts[2]}`);
    seen.add(id);
    rows.push({ lines: budget, path: parts[1], fn: parts[2] });
  }
  return rows;
}

/** Strict `<count> <path>` parser mirroring `positional_read_ratchet.rs`. */
export function parsePositionalAllowlist(text, label = 'positional_read_allowlist.txt') {
  const seen = new Set();
  const rows = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length !== 2) throw new Error(`${label}: malformed row: ${JSON.stringify(line)}`);
    if (!/^\d+$/.test(parts[0])) throw new Error(`${label}: bad count in: ${JSON.stringify(line)}`);
    const count = Number(parts[0]);
    if (!Number.isSafeInteger(count) || count <= 0) {
      throw new Error(`${label}: bad count in: ${JSON.stringify(line)}`);
    }
    if (seen.has(parts[1])) throw new Error(`${label}: duplicate row for ${parts[1]}`);
    seen.add(parts[1]);
    rows.push({ reads: count, path: parts[1] });
  }
  return rows;
}

export function parseCommentedCountedRows(path) {
  const rows = [];
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = /^(\d+)\s+(\S+)$/.exec(line);
    if (!m) throw new Error(`${path}: malformed counted row: ${JSON.stringify(line)}`);
    rows.push({ count: Number(m[1]), path: m[2] });
  }
  return rows;
}

export function readDataLines(path) {
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

const cmpAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function safeIsDir(p) { try { return statSync(p).isDirectory(); } catch { return false; } }

function walkTs(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (TS_SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    const isDir = entry.isDirectory() || (entry.isSymbolicLink() && safeIsDir(full));
    if (isDir) walkTs(full, out);
    else if (TS_SOURCE_RE.test(entry.name)) out.push(full);
  }
}

function measureTsModuleSize(root, fullCommit) {
  const allowRel = 'scripts/module-size-allowlist.txt';
  const allowPath = join(root, allowRel);
  const allowText = readFileSync(allowPath, 'utf8');
  const allowlist = parseAllowlist(allowText, allowPath);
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
  liveOver.sort((a, b) => b.lines - a.lines || cmpAscii(a.path, b.path));
  const allowRows = [...allowlist.entries()].map(([path, budget]) => ({ path, budget }));
  return {
    measuredFiles,
    budget: {
      source: allowlistSourceLabel(allowText, readCommitFile(root, fullCommit, allowRel), 'allowlist-budget'),
      files: allowRows.length,
      lines: allowRows.reduce((s, r) => s + r.budget, 0),
    },
    live: { files: liveOver.length, lines: liveOver.reduce((s, r) => s + r.lines, 0), topOffenders: liveOver.slice(0, 20) },
  };
}

function measureRustAllowlists(root, fullCommit) {
  const modRel = 'rust/processing/tests/module_size_allowlist.txt';
  const modPath = join(root, modRel);
  const modText = readFileSync(modPath, 'utf8');
  const modMap = parseAllowlist(modText, modPath);
  const fnRel = 'rust/processing/tests/function_length_allowlist.txt';
  const posRel = 'rust/processing/tests/positional_read_allowlist.txt';
  const fnText = readFileSync(join(root, fnRel), 'utf8');
  const posText = readFileSync(join(root, posRel), 'utf8');
  const fnRows = parseFunctionLengthAllowlist(fnText);
  const posRows = parsePositionalAllowlist(posText);
  fnRows.sort((a, b) => b.lines - a.lines || cmpAscii(a.path, b.path) || cmpAscii(a.fn, b.fn));
  posRows.sort((a, b) => b.reads - a.reads || cmpAscii(a.path, b.path));
  return {
    moduleSizeBudget: {
      source: allowlistSourceLabel(modText, readCommitFile(root, fullCommit, modRel), 'allowlist-budget'),
      files: modMap.size,
      lines: [...modMap.values()].reduce((a, b) => a + b, 0),
    },
    functionLengthBudget: {
      source: allowlistSourceLabel(fnText, readCommitFile(root, fullCommit, fnRel), 'allowlist-budget'),
      functions: fnRows.length,
      lines: fnRows.reduce((s, r) => s + r.lines, 0),
      topBudgetRows: fnRows.slice(0, 15),
    },
    positionalReadBudget: {
      source: allowlistSourceLabel(posText, readCommitFile(root, fullCommit, posRel), 'allowlist-exact-gate'),
      files: posRows.length,
      reads: posRows.reduce((s, r) => s + r.reads, 0),
      topFiles: posRows.slice(0, 15),
    },
  };
}

function sumCountedAllowlist(path) {
  const rows = parseCommentedCountedRows(path);
  return { files: rows.length, sites: rows.reduce((s, r) => s + r.count, 0) };
}

export function collectScorecard(root, { skipKnip = false } = {}) {
  const { commit, fullCommit, dirty } = gitMeta(root);
  const skipped = ['unusedLocals.live (run `node scripts/check-unused-locals.mjs` for live tsc count)', 'rustFunctionLength.live (run cargo function_length_ratchet print_current_offenders)'];
  if (skipKnip) skipped.push('knip (--skip-knip)');

  const tsMod = measureTsModuleSize(root, fullCommit);
  const rustAllow = measureRustAllowlists(root, fullCommit);
  const rustProd = scanRustProduction(root);

  const escapeLive = scanEscapeHatches(root);
  const escapeBaseline = readJson(join(root, 'scripts/ts-escape-hatch-baseline.json')).totals;
  if (!escapeBaseline || typeof escapeBaseline !== 'object') throw new Error('scripts/ts-escape-hatch-baseline.json: missing totals');
  const escapeTopByCategory = {};
  for (const cat of ['any-type', 'as-unknown-as', 'catch-swallow', 'promise-swallow']) {
    escapeTopByCategory[cat] = Object.entries(escapeLive.files)
      .map(([path, info]) => ({ path, count: info.counts[cat] }))
      .filter((r) => r.count > 0)
      .sort((a, b) => b.count - a.count || cmpAscii(a.path, b.path))
      .slice(0, 10);
  }

  const uiDriftBaseline = readJson(join(root, 'scripts/ui-drift-baseline.json')).totals;
  if (!uiDriftBaseline || typeof uiDriftBaseline !== 'object') throw new Error('scripts/ui-drift-baseline.json: missing totals');
  const uiDrift = uiDriftSummary(scanUiDrift(root), uiDriftBaseline);

  const lintAndEffects = runOxlintAndEffects(root);
  const unusedRel = 'scripts/unused-locals-baseline.json';
  const unusedPath = join(root, unusedRel);
  const unusedRaw = readFileSync(unusedPath, 'utf8');
  const unusedLocalsBaseline = JSON.parse(unusedRaw);
  const unusedEntries = Object.entries(unusedLocalsBaseline).sort((a, b) => b[1] - a[1] || cmpAscii(a[0], b[0]));

  const floatSortAllow = parseFloatSortAllowlist(
    readFileSync(join(root, 'scripts/float-sort-comparator-allowlist.txt'), 'utf8'),
  );
  const floatSortCheck = runFloatSortCheck(root, { allowlist: floatSortAllow });

  return {
    meta: { commit, dirty, nodeVersion: process.version, skipped },
    moduleSize: {
      ts: tsMod,
      rust: {
        measuredFiles: rustProd.measuredFiles,
        budget: rustAllow.moduleSizeBudget,
        live: {
          files: rustProd.liveOver400.files,
          lines: rustProd.liveOver400.lines,
          topOffenders: rustProd.liveOver400.top,
        },
      },
    },
    rustFunctionLength: { budget: rustAllow.functionLengthBudget, live: null },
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
        baseline: readJson(join(root, 'scripts/viewer-use-effect-baseline.json'))['apps/viewer/src'],
      },
      exhaustiveDeps: lintAndEffects.exhaustiveDeps,
      jsxA11y: lintAndEffects.jsxA11y,
      setStateInEffect: lintAndEffects.setStateInEffect,
    },
    uiDrift,
    unusedLocals: {
      budget: {
        source: allowlistSourceLabel(unusedRaw, readCommitFile(root, fullCommit, unusedRel), 'baseline-json'),
        packagesMeasured: unusedEntries.length,
        packagesNonZero: unusedEntries.filter(([, n]) => n > 0).length,
        total: unusedEntries.reduce((s, [, n]) => s + n, 0),
        topPackages: unusedEntries.filter(([, n]) => n > 0).slice(0, 15).map(([pkg, count]) => ({ pkg, count })),
      },
      live: null,
    },
    safetyAndContracts: {
      positionalRead: { budget: rustAllow.positionalReadBudget },
      floatSortComparator: {
        allowlistFiles: floatSortAllow.size,
        allowlistSites: [...floatSortAllow.values()].reduce((a, b) => a + b, 0),
        violations: floatSortCheck.violations.length,
        stale: floatSortCheck.stale.length,
        errors: floatSortCheck.errors.length,
      },
      sourceTextAssertions: {
        tsAllowlistFiles: readDataLines(join(root, 'scripts/source-text-assertion-allowlist.txt')).length,
        rustAllowlistFiles: readDataLines(join(root, 'scripts/rust-source-text-assertion-allowlist.txt')).length,
      },
      rawEntityEnumerationReviewedFiles: readDataLines(
        join(root, 'scripts/raw-entity-enumeration-reviewed-files.txt'),
      ).length,
      federationIdMath: sumCountedAllowlist(join(root, 'scripts/federation-id-math-reviewed-files.txt')),
      singleLoadPath: sumCountedAllowlist(join(root, 'scripts/single-load-path-reviewed-files.txt')),
      storeImportCycleAllowlist: readDataLines(join(root, 'scripts/store-import-cycle-allowlist.txt')).length,
      rustPanicHotspots: rustProd.panicHotspots,
    },
    workspaceGraph: analyzeWorkspaceGraph(root),
    knip: skipKnip ? { skipped: true } : runKnipSummary(root),
  };
}

/**
 * The scorecard's UI drift section from a `scanTree` result: counted drift is
 * the score; #13381's preserved sites ride beside it, never in `grandTotal`.
 */
export function uiDriftSummary(scan, baseline) {
  const topFiles = Object.entries(scan.files)
    .map(([path, counts]) => ({ path, total: sum(counts), ...counts }))
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total || cmpAscii(a.path, b.path))
    .slice(0, 15);
  return {
    live: scan.totals, grandTotal: sum(scan.totals), baseline, topFiles,
    preserved: { totals: scan.preserved.totals, total: sum(scan.preserved.totals) },
  };
}

/** One summary line; names raw = preserved + counted so a reclassification never reads as progress. */
export function formatUiDriftLine(uiDrift) {
  const ud = uiDrift.live;
  return `UI Drift (live):              ${uiDrift.grandTotal} total` +
    ` (native=${ud['native-control']}, palette=${ud['palette-class']}, arb=${ud['arbitrary-value']}, hex=${ud['hex-literal']}, bw=${ud['bw-class']})` +
    `; raw ${uiDrift.grandTotal + uiDrift.preserved.total} = ${uiDrift.preserved.total} preserved + ${uiDrift.grandTotal} counted`;
}

export function formatDirtyFlag(dirty) {
  if (dirty === null || dirty === undefined) return ' [git status unknown]';
  return dirty ? ' [DIRTY WORKTREE]' : ' [clean]';
}

function printHumanSummary(s) {
  console.log(`Codebase Health Scorecard @ ${s.meta.commit}${formatDirtyFlag(s.meta.dirty)}`);
  console.log('='.repeat(64));
  console.log(
    `TS Module-Size (>400L):       live ${s.moduleSize.ts.live.files} files / ${s.moduleSize.ts.live.lines} lines` +
      ` (budget: ${s.moduleSize.ts.budget.files} / ${s.moduleSize.ts.budget.lines})`,
  );
  console.log(
    `Rust Module-Size (>400L):     live ${s.moduleSize.rust.live.files} files / ${s.moduleSize.rust.live.lines} lines` +
      ` (budget: ${s.moduleSize.rust.budget.files} / ${s.moduleSize.rust.budget.lines})`,
  );
  console.log(
    `Rust Function-Length (>=150): budget ${s.rustFunctionLength.budget.functions} fns / ${s.rustFunctionLength.budget.lines} lines (live: cargo ratchet)`,
  );
  const eh = s.tsEscapeHatches.live;
  console.log(
    `TS Escape Hatches (live):     ${s.tsEscapeHatches.liveTotal} total` +
      ` (any=${eh['any-type']}, as-unknown-as=${eh['as-unknown-as']}, catch=${eh['catch-swallow']}, promise=${eh['promise-swallow']}, banned=${eh['as-any'] + eh['ts-ignore']})`,
  );
  console.log(
    `Viewer useEffect (live):      ${s.lintAndReact.viewerUseEffect.total} calls / ${s.lintAndReact.viewerUseEffect.files} files (budget ${s.lintAndReact.viewerUseEffect.baseline})`,
  );
  console.log(
    `exhaustive-deps (live):       ${s.lintAndReact.exhaustiveDeps.warnings} warnings / ${s.lintAndReact.exhaustiveDeps.files} files`,
  );
  console.log(`jsx-a11y (live):              ${s.lintAndReact.jsxA11y.warnings} warnings / ${s.lintAndReact.jsxA11y.files} files`);
  console.log(`set-state-in-effect (live):   ${s.lintAndReact.setStateInEffect.warnings} warnings`);
  console.log(formatUiDriftLine(s.uiDrift));
  console.log(
    `Unused Locals (budget JSON):  ${s.unusedLocals.budget.total} across ${s.unusedLocals.budget.packagesNonZero}/${s.unusedLocals.budget.packagesMeasured} packages`,
  );
  const sc = s.safetyAndContracts;
  console.log(`Positional Reads (exact):     ${sc.positionalRead.budget.reads} reads / ${sc.positionalRead.budget.files} files`);
  console.log(`Float-Sort Allowlist:         ${sc.floatSortComparator.allowlistFiles} files / ${sc.floatSortComparator.allowlistSites} sites`);
  console.log(`Source-Text Assertions:       ${sc.sourceTextAssertions.tsAllowlistFiles} TS, ${sc.sourceTextAssertions.rustAllowlistFiles} Rust`);
  console.log(
    `Rust prod unwrap/expect:      ${sc.rustPanicHotspots.total} (unwrap=${sc.rustPanicHotspots.unwrap}, expect=${sc.rustPanicHotspots.expect}, cfg(any(test,..))=${sc.rustPanicHotspots.ambiguousCfgAnyTestAttrs})`,
  );
  const wg = s.workspaceGraph;
  console.log(
    `TS Manifest Graph (pkgs+apps): ${wg.packageCount} pkgs, ${wg.appCount} apps, ${wg.runtimeEdges} edges, ${wg.runtimeCycles.length} cycles (excludes examples)`,
  );
  if (s.knip.skipped) console.log('Knip Dead Code:               skipped (--skip-knip)');
  else {
    const k = s.knip.counts;
    console.log(
      `Knip Dead Code (live):        ${s.knip.totalIssues} total` +
        ` (files=${k.files}, exports=${k.exports}, nsExports=${k.nsExports}, types=${k.types}, nsTypes=${k.nsTypes}, deps=${k.dependencies}, devDeps=${k.devDependencies}, dupes=${k.duplicates})`,
    );
  }
}

if (isMainEntry(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      root: { type: 'string', default: REPO_ROOT },
      json: { type: 'boolean', default: false },
      'skip-knip': { type: 'boolean', default: false },
    },
  });
  const scorecard = collectScorecard(resolve(values.root), { skipKnip: values['skip-knip'] });
  if (values.json) console.log(JSON.stringify(scorecard, null, 2));
  else printHumanSummary(scorecard);
}
