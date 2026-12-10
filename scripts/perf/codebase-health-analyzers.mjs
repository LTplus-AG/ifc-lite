/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deep structural analyzers backing `scripts/perf/codebase-health-scorecard.mjs`:
 *  - Rust production `.unwrap()` / `.expect()` census outside `#[cfg(test)]`
 *  - TS workspace dependency graph (Tarjan SCC cycles, fan-in/fan-out)
 *  - Knip dead-code summary (files, exports, types, deps, devDeps, duplicates)
 *  - Live oxlint (`jsx-a11y`, `exhaustive-deps`, `set-state-in-effect`) + AST `useEffect` count
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { TARGETS } from '../check-lint-ran.mjs';
import { stripComments } from '../check-float-sort-comparators.mjs';
import { countLines } from '../lib/module-size-ratchet.mjs';

const RUST_SKIP_DIRS = new Set(['target', 'node_modules', '.git', 'pkg']);
const RUST_EXEMPT_RE =
  /(^|\/)(tests|examples|benches|fuzz|generated)\/|(^|\/)(tests|[^/]*_tests)\.rs$/;
const VIEWER_NOT_PROD_RE =
  /\.d\.ts$|\.(test|spec)\.tsx?$|(^|\/)(test|__tests?__|__fixtures__)\//;

function walkFiles(dir, predicate, skipDirs, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name) || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    const isDir = entry.isDirectory() || (entry.isSymbolicLink() && statSync(full).isDirectory());
    if (isDir) walkFiles(full, predicate, skipDirs, out);
    else if (predicate(entry.name, full)) out.push(full);
  }
}

/** Blank out `#[cfg(test)]` and `#[test]` items so production panic counts exclude inline unit tests. */
export function stripRustCfgTest(strippedCode) {
  const chars = [...strippedCode];
  const attrRe = /#\s*\[\s*(?:cfg\s*\(\s*test\s*\)|test)\s*\]/g;
  let match;
  while ((match = attrRe.exec(strippedCode)) !== null) {
    let i = match.index + match[0].length;
    while (i < chars.length) {
      while (i < chars.length && /\s/.test(chars[i])) i += 1;
      if (chars[i] === '#' && chars[i + 1] === '[') {
        for (let d = 0; i < chars.length; i += 1) {
          if (chars[i] === '[') d += 1;
          else if (chars[i] === ']' && --d === 0) {
            i += 1;
            break;
          }
        }
      } else break;
    }
    let braceDepth = 0;
    let sawBrace = false;
    while (i < chars.length) {
      const ch = chars[i];
      if (ch === '{') {
        braceDepth += 1;
        sawBrace = true;
      } else if (ch === '}') {
        braceDepth -= 1;
        if (sawBrace && braceDepth === 0) {
          chars[i++] = ' ';
          break;
        }
      } else if (ch === ';' && !sawBrace) {
        chars[i++] = ' ';
        break;
      }
      if (ch !== '\n') chars[i] = ' ';
      i += 1;
    }
    attrRe.lastIndex = Math.max(attrRe.lastIndex, i);
  }
  return chars.join('');
}

function rustCrateKey(relPath) {
  const parts = relPath.split('/');
  return parts.length >= 2 && (parts[0] === 'rust' || parts[0] === 'apps')
    ? `${parts[0]}/${parts[1]}`
    : parts[0] || 'other';
}

export function scanRustProduction(root) {
  const paths = [];
  for (const top of ['rust', 'apps']) {
    const abs = join(root, top);
    if (existsSync(abs)) walkFiles(abs, (name) => name.endsWith('.rs'), RUST_SKIP_DIRS, paths);
  }
  let measuredFiles = 0;
  let overLimitFiles = 0;
  let overLimitLines = 0;
  let unwrapTotal = 0;
  let expectTotal = 0;
  const byCrate = new Map();
  const fileUnwraps = [];
  const overLimitTop = [];

  for (const abs of paths) {
    const rel = relative(root, abs).split(sep).join('/');
    if (RUST_EXEMPT_RE.test(rel)) continue;
    measuredFiles += 1;
    const raw = readFileSync(abs, 'utf8');
    const lines = countLines(raw);
    if (lines > 400) {
      overLimitFiles += 1;
      overLimitLines += lines;
      overLimitTop.push({ path: rel, lines });
    }
    const prodCode = stripRustCfgTest(stripComments(raw));
    const unwraps = (prodCode.match(/\.\s*unwrap\s*\(/g) ?? []).length;
    const expects = (prodCode.match(/\.\s*expect\s*\(/g) ?? []).length;
    unwrapTotal += unwraps;
    expectTotal += expects;
    if (unwraps + expects > 0) {
      const crate = rustCrateKey(rel);
      const cur = byCrate.get(crate) ?? { unwrap: 0, expect: 0, total: 0 };
      cur.unwrap += unwraps;
      cur.expect += expects;
      cur.total += unwraps + expects;
      byCrate.set(crate, cur);
      fileUnwraps.push({ path: rel, unwrap: unwraps, expect: expects, total: unwraps + expects });
    }
  }

  overLimitTop.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
  fileUnwraps.sort((a, b) => b.total - a.total || a.path.localeCompare(b.path));
  return {
    measuredFiles,
    liveOver400: { files: overLimitFiles, lines: overLimitLines, top: overLimitTop.slice(0, 15) },
    panicHotspots: {
      unwrap: unwrapTotal,
      expect: expectTotal,
      total: unwrapTotal + expectTotal,
      byCrate: [...byCrate.entries()]
        .map(([crate, counts]) => ({ crate, ...counts }))
        .sort((a, b) => b.total - a.total || a.crate.localeCompare(b.crate)),
      topFiles: fileUnwraps.slice(0, 20),
    },
  };
}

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

/** Tarjan SCC + fan-in/fan-out across workspace TS packages & apps. */
export function analyzeWorkspaceGraph(root) {
  const nodes = new Map();
  for (const group of ['packages', 'apps']) {
    const dir = join(root, group);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = join(dir, entry.name, 'package.json');
      if (!existsSync(manifest)) continue;
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (!pkg.name) continue;
      nodes.set(pkg.name, {
        name: pkg.name,
        path: `${group}/${entry.name}`,
        kind: group === 'apps' ? 'app' : 'package',
        runtimeDeps: Object.keys({
          ...(pkg.dependencies ?? {}),
          ...(pkg.peerDependencies ?? {}),
          ...(pkg.optionalDependencies ?? {}),
        }),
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
    name,
    path: nodes.get(name).path,
    outDegree: runtimeAdj.get(name).length,
    inDegree: inDegree.get(name) ?? 0,
  }));
  return {
    packageCount: [...nodes.values()].filter((n) => n.kind === 'package').length,
    appCount: [...nodes.values()].filter((n) => n.kind === 'app').length,
    runtimeEdges: [...runtimeAdj.values()].reduce((s, arr) => s + arr.length, 0),
    runtimeCycles: findGraphCycles(runtimeAdj),
    devIncludedCycles: findGraphCycles(allAdj),
    topFanOut: [...degreeRows]
      .sort((a, b) => b.outDegree - a.outDegree || a.name.localeCompare(b.name))
      .slice(0, 12),
    topFanIn: [...degreeRows]
      .sort((a, b) => b.inDegree - a.inDegree || a.name.localeCompare(b.name))
      .slice(0, 12),
  };
}

export function runOxlintAndEffects(root) {
  const config = join(root, '.oxlintrc.json');
  const dirs = TARGETS.map(({ dir }) => join(root, dir));
  const run = spawnSync(
    'pnpm',
    ['exec', 'oxlint', '--config', config, '--format', 'json', ...dirs],
    { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  );
  if (run.error) throw new Error(`oxlint failed: ${run.error.message}`);
  const start = run.stdout.indexOf('{');
  const report = JSON.parse(start >= 0 ? run.stdout.slice(start) : run.stdout);

  const buckets = { 'jsx-a11y': {}, 'exhaustive-deps': {}, 'set-state-in-effect': {} };
  for (const d of report.diagnostics ?? []) {
    if (typeof d.code !== 'string') continue;
    const rel = relative(root, resolve(root, d.filename)).split('\\').join('/');
    if (d.code.startsWith('jsx-a11y(')) buckets['jsx-a11y'][rel] = (buckets['jsx-a11y'][rel] ?? 0) + 1;
    else if (d.code === 'react-hooks(exhaustive-deps)')
      buckets['exhaustive-deps'][rel] = (buckets['exhaustive-deps'][rel] ?? 0) + 1;
    else if (d.code === 'react(set-state-in-effect)')
      buckets['set-state-in-effect'][rel] = (buckets['set-state-in-effect'][rel] ?? 0) + 1;
  }

  const summarize = (map) => {
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return {
      warnings: entries.reduce((s, [, n]) => s + n, 0),
      files: entries.length,
      topFiles: entries.slice(0, 10).map(([path, count]) => ({ path, count })),
    };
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
    const sf = ts.createSourceFile(
      abs,
      text,
      ts.ScriptTarget.Latest,
      false,
      rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    let count = 0;
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const c = node.expression;
        const name = ts.isIdentifier(c)
          ? c.text
          : ts.isPropertyAccessExpression(c)
            ? c.name.text
            : '';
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
  useEffectByFile.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));

  return {
    lintedFiles: report.number_of_files ?? 0,
    jsxA11y: summarize(buckets['jsx-a11y']),
    exhaustiveDeps: summarize(buckets['exhaustive-deps']),
    setStateInEffect: summarize(buckets['set-state-in-effect']),
    viewerUseEffect: { total: useEffectTotal, files: useEffectByFile.length, topFiles: useEffectByFile.slice(0, 15) },
  };
}

export function runKnipSummary(root) {
  const run = spawnSync('pnpm', ['exec', 'knip', '--reporter', 'json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error) throw new Error(`knip failed: ${run.error.message}`);
  const start = run.stdout.indexOf('{');
  if (start < 0) return { error: (run.stderr || run.stdout || 'no JSON output').slice(0, 500) };
  const report = JSON.parse(run.stdout.slice(start));
  const counts = {
    files: Array.isArray(report.files) ? report.files.length : 0,
    dependencies: 0,
    devDependencies: 0,
    unlisted: 0,
    exports: 0,
    types: 0,
    enumMembers: 0,
    duplicates: 0,
    unresolved: 0,
  };
  const issuesByFile = [];
  for (const item of report.issues ?? []) {
    const fileUnused = Array.isArray(item.files) ? item.files.length : 0;
    if (!Array.isArray(report.files)) counts.files += fileUnused;
    for (const k of ['dependencies', 'devDependencies', 'unlisted', 'exports', 'types', 'enumMembers', 'duplicates', 'unresolved']) {
      counts[k] += Array.isArray(item[k]) ? item[k].length : 0;
    }
    const n =
      fileUnused +
      (item.dependencies?.length ?? 0) +
      (item.devDependencies?.length ?? 0) +
      (item.exports?.length ?? 0) +
      (item.types?.length ?? 0) +
      (item.duplicates?.length ?? 0);
    if (n > 0) issuesByFile.push({ file: item.file, count: n });
  }
  issuesByFile.sort((a, b) => b.count - a.count || a.file.localeCompare(b.file));
  return {
    counts,
    totalIssues: Object.values(counts).reduce((a, b) => a + b, 0),
    topFiles: issuesByFile.slice(0, 15),
  };
}
