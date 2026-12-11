/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deep structural analyzers backing `scripts/perf/codebase-health-scorecard.mjs`:
 *  - Rust production `.unwrap()` / `.expect()` census outside `#[cfg(test)]`
 *  - TS workspace dependency graph (Tarjan SCC cycles, fan-in/fan-out)
 *  - Version-validated Knip dead-code summary (all issue categories)
 *  - Live oxlint (`jsx-a11y`, `exhaustive-deps`, `set-state-in-effect`) + AST `useEffect` count
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { TARGETS } from '../check-lint-ran.mjs';
import { stripComments } from '../check-float-sort-comparators.mjs';
import { countLines } from '../lib/module-size-ratchet.mjs';

/** Mirrors `rust/processing/tests/common/source_walk.rs` skip directories. */
const RUST_SKIP_DIRS = new Set(['target', 'node_modules', '.git', 'dist', 'build']);
const VIEWER_NOT_PROD_RE =
  /\.d\.ts$|\.(test|spec)\.tsx?$|(^|\/)(test|__tests?__|__fixtures__)\//;

/** Mirrors `rust/processing/tests/common/source_walk.rs::is_exempt`. */
export function isRustExempt(rel) {
  const base = basename(rel);
  return ['/generated/', '/tests/', '/examples/', '/benches/', '/fuzz/'].some((s) => rel.includes(s))
    || base === 'tests.rs' || base.endsWith('_tests.rs') || base.endsWith('_test.rs');
}

function walkFiles(dir, predicate, skipDirs, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name) || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    const isDir = entry.isDirectory() || (entry.isSymbolicLink() && safeIsDir(full));
    if (isDir) walkFiles(full, predicate, skipDirs, out);
    else if (predicate(entry.name, full)) out.push(full);
  }
}

function isTestCfgAttr(body) {
  const s = body.trim();
  if (s === 'test') return true;
  const m = /^cfg\s*\(([\s\S]*)\)$/.exec(s);
  if (!m) return false;
  const inner = m[1].trim();
  if (inner === 'test') return true;
  const allM = /^all\s*\(([\s\S]*)\)$/.exec(inner);
  if (!allM) return false;
  let d = 0;
  for (let start = 0, i = 0; i <= allM[1].length; i += 1) {
    const ch = allM[1][i];
    if (ch === '(') d += 1;
    else if (ch === ')') d -= 1;
    else if ((i === allM[1].length || ch === ',') && d === 0) {
      if (allM[1].slice(start, i).trim() === 'test') return true;
      start = i + 1;
    }
  }
  return false;
}

/** Blank test-only Rust code (`#![cfg(test)]`, `#[cfg(test)]`, `#[cfg(all(test, ...))]`, `#[test]`). */
export function stripRustCfgTest(rawCode) {
  const strippedCode = stripComments(rawCode);
  const chars = strippedCode.split('');
  const attrStartRe = /#\s*(!?)\s*\[/g;
  for (let m; (m = attrStartRe.exec(strippedCode)) !== null; ) {
    let close = m.index + m[0].length - 1;
    for (let d = 0; close < chars.length; close += 1) {
      if (chars[close] === '[') d += 1;
      else if (chars[close] === ']' && --d === 0) break;
    }
    if (close >= chars.length) break;
    if (!isTestCfgAttr(strippedCode.slice(m.index + m[0].length, close))) continue;
    if (m[1] === '!') {
      let depth = 0;
      for (let j = 0; j < m.index; j += 1) depth += chars[j] === '{' ? 1 : chars[j] === '}' ? -1 : 0;
      if (depth <= 0) return strippedCode.replace(/[^\n]/g, ' ');
      let j = m.index;
      for (let d = 0; j < chars.length; j += 1) {
        if (chars[j] === '{') d += 1;
        else if (chars[j] === '}' && --d < 0) break;
        if (chars[j] !== '\n') chars[j] = ' ';
      }
      attrStartRe.lastIndex = Math.max(attrStartRe.lastIndex, j);
      continue;
    }
    let i = close + 1;
    while (i < chars.length) {
      while (i < chars.length && /\s/.test(chars[i])) i += 1;
      if (chars[i] === '#' && chars[i + 1] === '[') {
        for (let d = 0; i < chars.length; i += 1) {
          if (chars[i] === '[') d += 1;
          else if (chars[i] === ']' && --d === 0) { i += 1; break; }
        }
      } else break;
    }
    let brace = 0, paren = 0, bracket = 0, sawBrace = false;
    while (i < chars.length) {
      const ch = chars[i];
      if (ch === '{') { brace += 1; sawBrace = true; }
      else if (ch === '}') {
        if (brace === 0) break;
        if (--brace === 0 && sawBrace) { chars[i++] = ' '; break; }
      } else if (ch === '(') paren += 1;
      else if (ch === ')') paren = Math.max(0, paren - 1);
      else if (ch === '[') bracket += 1;
      else if (ch === ']') bracket = Math.max(0, bracket - 1);
      else if ((ch === ';' || ch === ',') && !sawBrace && paren === 0 && bracket === 0) {
        chars[i++] = ' '; break;
      }
      if (ch !== '\n') chars[i] = ' ';
      i += 1;
    }
    attrStartRe.lastIndex = Math.max(attrStartRe.lastIndex, i);
  }
  return chars.join('');
}

function safeIsDir(p) { try { return statSync(p).isDirectory(); } catch { return false; } }
const cmpAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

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
  let ambiguousCfgTestAttrs = 0;
  const byCrate = new Map();
  const fileUnwraps = [];
  const overLimitTop = [];

  for (const abs of paths) {
    const rel = relative(root, abs).split(sep).join('/');
    if (isRustExempt(rel)) continue;
    measuredFiles += 1;
    const raw = readFileSync(abs, 'utf8');
    const lines = countLines(raw);
    if (lines > 400) {
      overLimitFiles += 1;
      overLimitLines += lines;
      overLimitTop.push({ path: rel, lines });
    }
    const stripped = stripComments(raw);
    ambiguousCfgTestAttrs += (stripped.match(/#\s*\[\s*cfg\s*\(\s*any\s*\([^)]*\btest\b/g) ?? []).length;
    const prodCode = stripRustCfgTest(stripped);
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

  overLimitTop.sort((a, b) => b.lines - a.lines || cmpAscii(a.path, b.path));
  fileUnwraps.sort((a, b) => b.total - a.total || cmpAscii(a.path, b.path));
  return {
    measuredFiles,
    liveOver400: { files: overLimitFiles, lines: overLimitLines, top: overLimitTop.slice(0, 15) },
    panicHotspots: {
      unwrap: unwrapTotal, expect: expectTotal, total: unwrapTotal + expectTotal,
      ambiguousCfgAnyTestAttrs: ambiguousCfgTestAttrs,
      byCrate: [...byCrate.entries()].map(([crate, c]) => ({ crate, ...c }))
        .sort((a, b) => b.total - a.total || cmpAscii(a.crate, b.crate)),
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

/** Manifest-level Tarjan SCC + fan-in/fan-out across workspace TS packages & apps. */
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
    scope: 'package-manifests-only',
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

export function runOxlintAndEffects(root) {
  const config = join(root, '.oxlintrc.json');
  const dirs = TARGETS.map(({ dir }) => join(root, dir));
  const run = spawnSync('pnpm', ['exec', 'oxlint', '--config', config, '--format', 'json', ...dirs], {
    cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: process.platform === 'win32',
  });
  if (run.error || run.signal) throw new Error(`oxlint failed: ${run.error?.message ?? run.signal}`);
  const report = parseOxlintReport(run.stdout);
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
        const key = typeof f === 'string' ? f : (f?.file ?? f?.path ?? f?.name ?? item.file);
        if (key) unusedFiles.add(key);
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

export function runKnipSummary(root) {
  const run = spawnSync('pnpm', ['exec', 'knip', '--reporter', 'json'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32',
  });
  if (run.error || run.signal) throw new Error(`knip failed: ${run.error?.message ?? run.signal}`);
  return parseKnipReport(run.stdout);
}
