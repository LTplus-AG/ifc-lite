/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript / workspace analyzers backing `scripts/perf/codebase-health-scorecard.mjs`:
 *  - TS workspace dependency graph across `packages/*` and `apps/*` (Tarjan SCC cycles, fan-in/fan-out)
 *  - Version-validated Knip dead-code summary (all issue categories)
 *  - Live oxlint (`jsx-a11y`, `exhaustive-deps`, `set-state-in-effect`) + AST `useEffect` count
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { TARGETS } from '../check-lint-ran.mjs';

const VIEWER_NOT_PROD_RE =
  /\.d\.ts$|\.(test|spec)\.tsx?$|(^|\/)(test|__tests?__|__fixtures__)\//;
const cmpAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function safeIsDir(p) { try { return statSync(p).isDirectory(); } catch { return false; } }

function findGraphCycles(adj) {
  let idx = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];
  function strongConnect(v) {
    indices.set(v, idx);
    lowlink.set(v, idx++);
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1 || (adj.get(v) ?? []).includes(v)) cycles.push(scc.sort());
    }
  }
  for (const v of [...adj.keys()].sort()) if (!indices.has(v)) strongConnect(v);
  return cycles;
}

/** Manifest-level Tarjan SCC + fan-in/fan-out across workspace `packages/*` & `apps/*` (excludes `examples/*`). */
export function analyzeWorkspaceGraph(root) {
  const includedRoots = ['packages', 'apps'];
  const excludedRoots = ['examples'];
  const nodes = new Map();
  for (const group of includedRoots) {
    const dir = join(root, group);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = join(dir, entry.name, 'package.json');
      if (!existsSync(manifest)) continue;
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (!pkg.name) continue;
      nodes.set(pkg.name, {
        name: pkg.name, path: `${group}/${entry.name}`, kind: group === 'apps' ? 'app' : 'package',
        runtimeDeps: Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }),
        devDeps: Object.keys(pkg.devDependencies ?? {}),
      });
    }
  }
  const runtimeAdj = new Map();
  const allAdj = new Map();
  const inDegree = new Map();
  for (const name of nodes.keys()) {
    runtimeAdj.set(name, []);
    allAdj.set(name, []);
    inDegree.set(name, 0);
  }
  for (const [name, info] of nodes) {
    const rt = [...new Set(info.runtimeDeps.filter((d) => nodes.has(d)))].sort();
    const all = [...new Set([...info.runtimeDeps, ...info.devDeps].filter((d) => nodes.has(d)))].sort();
    runtimeAdj.set(name, rt);
    allAdj.set(name, all);
    for (const dep of rt) inDegree.set(dep, (inDegree.get(dep) ?? 0) + 1);
  }
  const degreeRows = [...nodes.keys()].map((name) => ({
    name, path: nodes.get(name).path, outDegree: runtimeAdj.get(name).length, inDegree: inDegree.get(name) ?? 0,
  }));
  return {
    scope: 'packages-and-apps-manifests-only',
    includedRoots,
    excludedRoots,
    packageCount: [...nodes.values()].filter((n) => n.kind === 'package').length,
    appCount: [...nodes.values()].filter((n) => n.kind === 'app').length,
    runtimeEdges: [...runtimeAdj.values()].reduce((s, arr) => s + arr.length, 0),
    runtimeCycles: findGraphCycles(runtimeAdj),
    devIncludedCycles: findGraphCycles(allAdj),
    topFanOut: [...degreeRows].sort((a, b) => b.outDegree - a.outDegree || cmpAscii(a.name, b.name)).slice(0, 12),
    topFanIn: [...degreeRows].sort((a, b) => b.inDegree - a.inDegree || cmpAscii(a.name, b.name)).slice(0, 12),
  };
}

export function parseOxlintReport(rawStdout) {
  const start = rawStdout.indexOf('{');
  if (start < 0) throw new Error(`oxlint emitted no JSON object: ${rawStdout.slice(0, 300)}`);
  const report = JSON.parse(rawStdout.slice(start));
  if (!Array.isArray(report?.diagnostics) || !(report.number_of_files > 0)) {
    throw new Error('oxlint emitted incomplete JSON report');
  }
  return report;
}

/** Verify `.oxlintrc.json` and every `check-lint-ran.mjs` target exist before invoking oxlint. */
export function assertOxlintTargets(root) {
  const configPath = join(root, '.oxlintrc.json');
  if (!existsSync(configPath)) throw new Error(`oxlint config missing: ${configPath}`);
  const relDirs = TARGETS.map(({ dir }) => dir);
  const missing = relDirs.filter((dir) => !safeIsDir(join(root, dir)));
  if (missing.length > 0) throw new Error(`oxlint target(s) missing: ${missing.join(', ')}`);
  return relDirs;
}

export function parseOxlintRun(run) {
  if (run.error || run.signal) throw new Error(`oxlint failed: ${run.error?.message ?? run.signal}`);
  if (run.status !== 0 && run.status !== 1) {
    const detail = (run.stderr || '').trim().slice(0, 400);
    throw new Error(`oxlint exited with fatal status ${run.status}${detail ? `: ${detail}` : ''}`);
  }
  return parseOxlintReport(run.stdout);
}

export function runOxlintAndEffects(root) {
  const relDirs = assertOxlintTargets(root);
  // Use fixed relative paths with `cwd: root` so spaces in `root` do not split under Windows `shell: true`.
  const run = spawnSync('pnpm', ['exec', 'oxlint', '--config', '.oxlintrc.json', '--format', 'json', ...relDirs], {
    cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: process.platform === 'win32',
  });
  const report = parseOxlintRun(run);
  const buckets = { 'jsx-a11y': {}, 'exhaustive-deps': {}, 'set-state-in-effect': {} };
  for (const d of report.diagnostics) {
    if (typeof d.code !== 'string') continue;
    const rel = relative(root, resolve(root, d.filename)).split('\\').join('/');
    if (d.code.startsWith('jsx-a11y(')) buckets['jsx-a11y'][rel] = (buckets['jsx-a11y'][rel] ?? 0) + 1;
    else if (d.code === 'react-hooks(exhaustive-deps)')
      buckets['exhaustive-deps'][rel] = (buckets['exhaustive-deps'][rel] ?? 0) + 1;
    else if (d.code === 'react(set-state-in-effect)')
      buckets['set-state-in-effect'][rel] = (buckets['set-state-in-effect'][rel] ?? 0) + 1;
  }
  const summarize = (map) => {
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1] || cmpAscii(a[0], b[0]));
    return { warnings: entries.reduce((s, [, n]) => s + n, 0), files: entries.length, topFiles: entries.slice(0, 10).map(([path, count]) => ({ path, count })) };
  };

  const viewerDir = join(root, 'apps/viewer/src');
  let useEffectTotal = 0;
  const useEffectByFile = [];
  for (const entry of readdirSync(viewerDir, { recursive: true })) {
    const rel = String(entry).split('\\').join('/');
    if (!/\.tsx?$/.test(rel) || VIEWER_NOT_PROD_RE.test(rel)) continue;
    const abs = join(viewerDir, rel);
    const text = readFileSync(abs, 'utf8');
    if (!text.includes('useEffect')) continue;
    const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, false, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    let count = 0;
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const c = node.expression;
        const name = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : '';
        if (name === 'useEffect') count += 1;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (count > 0) {
      useEffectTotal += count;
      useEffectByFile.push({ path: `apps/viewer/src/${rel}`, count });
    }
  }
  useEffectByFile.sort((a, b) => b.count - a.count || cmpAscii(a.path, b.path));
  return {
    lintedFiles: report.number_of_files,
    jsxA11y: summarize(buckets['jsx-a11y']),
    exhaustiveDeps: summarize(buckets['exhaustive-deps']),
    setStateInEffect: summarize(buckets['set-state-in-effect']),
    viewerUseEffect: { total: useEffectTotal, files: useEffectByFile.length, topFiles: useEffectByFile.slice(0, 15) },
  };
}

const KNIP_ITEM_CATEGORIES = [
  'binaries', 'dependencies', 'devDependencies', 'optionalPeerDependencies', 'unlisted', 'unresolved', 'exports', 'nsExports',
  'types', 'nsTypes', 'enumMembers', 'classMembers', 'namespaceMembers', 'duplicates', 'subpaths', 'catalog', 'catalogReferences', 'cycles',
];
const KNIP_ITEM_CATEGORY_SET = new Set(KNIP_ITEM_CATEGORIES);

/** Validate and summarize Knip JSON reporter output (fail closed on schema mismatch). */
export function parseKnipReport(rawStdout) {
  const start = rawStdout.indexOf('{');
  if (start < 0) throw new Error(`knip emitted no JSON object: ${rawStdout.slice(0, 300)}`);
  const report = JSON.parse(rawStdout.slice(start));
  if (!report || typeof report !== 'object' || !Array.isArray(report.issues)) {
    throw new Error('knip JSON report missing required `issues` array (schema mismatch)');
  }
  if (report.files !== undefined && !Array.isArray(report.files)) {
    throw new Error('knip JSON report schema mismatch: expected array for `files`');
  }
  const unusedFiles = new Set(report.files ?? []);
  const counts = Object.fromEntries([['files', 0], ...KNIP_ITEM_CATEGORIES.map((k) => [k, 0])]);
  const issuesByFile = [];
  for (const item of report.issues) {
    if (!item || typeof item !== 'object') throw new Error('knip JSON report schema mismatch: non-object issue entry');
    if (item.files !== undefined && !Array.isArray(item.files)) throw new Error('knip JSON report schema mismatch: expected array for `issues[].files`');
    if (item.files) {
      for (const f of item.files) {
        const key = typeof f === 'string' ? f : (f && typeof f === 'object' ? (f.file ?? f.path ?? f.name) : null);
        if (typeof key !== 'string' || key.length === 0) {
          throw new Error('knip JSON report schema mismatch: invalid entry in `issues[].files`');
        }
        unusedFiles.add(key);
      }
    }
    let itemCount = item.files ? item.files.length : 0;
    for (const k of Object.keys(item)) {
      if (k === 'file' || k === 'files' || k === 'owners') continue;
      if (!KNIP_ITEM_CATEGORY_SET.has(k)) throw new Error(`knip JSON report schema mismatch: unknown issue category \`${k}\``);
      const val = item[k];
      if (val !== undefined && !Array.isArray(val)) throw new Error(`knip JSON report schema mismatch: expected array for \`${k}\``);
      const len = val ? val.length : 0;
      counts[k] = (counts[k] ?? 0) + len;
      itemCount += len;
    }
    if (itemCount > 0 && item.file) issuesByFile.push({ file: item.file, count: itemCount });
  }
  counts.files = unusedFiles.size;
  issuesByFile.sort((a, b) => b.count - a.count || cmpAscii(a.file, b.file));
  return { counts, totalIssues: Object.values(counts).reduce((a, b) => a + b, 0), topFiles: issuesByFile.slice(0, 15) };
}

/** Validate a `spawnSync` Knip execution: allow exit 0/1, reject fatal statuses (e.g. 2) with stderr. */
export function parseKnipRun(run) {
  if (run.error || run.signal) throw new Error(`knip failed: ${run.error?.message ?? run.signal}`);
  if (run.status !== 0 && run.status !== 1) {
    const detail = (run.stderr || '').trim().slice(0, 400);
    throw new Error(`knip exited with fatal status ${run.status}${detail ? `: ${detail}` : ''}`);
  }
  return parseKnipReport(run.stdout);
}

export function runKnipSummary(root) {
  const run = spawnSync('pnpm', ['exec', 'knip', '--reporter', 'json'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32',
  });
  return parseKnipRun(run);
}
