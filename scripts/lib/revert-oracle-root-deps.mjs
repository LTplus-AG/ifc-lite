/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Root-level test dependency discovery for cross-package `dist/`
 * synchronization (#15067).
 *
 * Root tests (e.g. `scripts/*.test.mjs`) have no package manifest of their own.
 * We combine runtime baseline `executionFiles` (when available from `node-test`)
 * with transitive static local-import traversal so workspace `dist/` loaded
 * through local helpers is rebuilt, and flag incomplete discovery instead of
 * silently trusting a stale green pass (`UNOBSERVED`).
 */

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const LOCAL_IMPORT_EXTS = ['.mjs', '.js', '.cjs', '.mts', '.ts', '.tsx', '.jsx'];
const TS_SWAP_EXTS = { '.js': ['.ts', '.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] };

const toPosix = (p) => p.replaceAll('\\', '/');
const safeReal = (p) => (existsSync(p) ? realpathSync(p) : resolve(p));

function isFile(p) {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    // swallow-ok: inaccessible path treated as non-file
    return false;
  }
}

function packageForPath(realPath, workspace) {
  let best = null;
  for (const pkg of workspace.byName.values()) {
    if (realPath === pkg.dir || realPath.startsWith(pkg.dir + sep)) {
      if (!best || pkg.dir.length > best.dir.length) best = pkg;
    }
  }
  return best;
}

function resolveLocalImport(fromFile, spec, rootReal) {
  const cleanSpec = spec.replace(/[?#].*$/, '');
  const base = resolve(dirname(fromFile), cleanSpec);
  const candidates = [base];
  for (const ext of LOCAL_IMPORT_EXTS) candidates.push(base + ext);
  for (const [fromExt, toExts] of Object.entries(TS_SWAP_EXTS)) {
    if (base.endsWith(fromExt)) {
      const stem = base.slice(0, -fromExt.length);
      for (const toExt of toExts) candidates.push(stem + toExt);
    }
  }
  for (const ext of LOCAL_IMPORT_EXTS) candidates.push(join(base, `index${ext}`));
  for (const cand of candidates) {
    if (!isFile(cand)) continue;
    const real = safeReal(cand);
    if (real === rootReal || real.startsWith(rootReal + sep)) return real;
  }
  return null;
}

function maskCommentsAndStrings(text) {
  const strings = [];
  const masked = text.replace(
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match, str) => {
      if (!str) return ' ';
      if (str[0] === '`' && str.includes('${')) return '__TPL__';
      const idx = strings.length;
      strings.push(str.slice(1, -1));
      return `__STR_${idx}__`;
    },
  );
  return { masked, strings };
}

/**
 * Discover workspace packages referenced by a root-level test plan through
 * runtime baseline `executionFiles` and recursive local relative imports.
 */
export function discoverRootPlanPackages(plan, workspace, baseline) {
  const hits = new Set();
  const incompleteReasons = [];
  const hasRuntimeCoverage = plan.runner?.family === 'node-test'
    && baseline?.kind === 'pass'
    && Array.isArray(baseline.executionFiles)
    && baseline.executionFiles.length > 0;
  const queue = [];
  const visited = new Set();
  const enqueue = (filePath) => {
    const real = safeReal(filePath);
    if (visited.has(real)) return;
    visited.add(real);
    queue.push(real);
  };

  if (hasRuntimeCoverage) {
    for (const execFile of baseline.executionFiles) {
      const realExec = safeReal(execFile);
      const pkg = packageForPath(realExec, workspace);
      if (pkg) {
        hits.add(pkg.name);
      } else if (
        (realExec === workspace.root || realExec.startsWith(workspace.root + sep))
        && !realExec.includes(`${sep}node_modules${sep}`)
      ) {
        enqueue(realExec);
      }
    }
  }

  const entryFiles = plan.relFiles?.length ? plan.relFiles : [plan.file];
  for (const rel of entryFiles) enqueue(resolve(plan.dir, rel));

  const allPkgs = [...workspace.byName.values()];
  while (queue.length > 0) {
    const full = queue.shift();
    const relDisplay = toPosix(relative(workspace.root, full));
    let text;
    try {
      text = readFileSync(full, 'utf8');
    } catch {
      // swallow-ok: unreadable root test/helper recorded as incomplete discovery
      incompleteReasons.push(`cannot read ${relDisplay}`);
      continue;
    }
    const { masked, strings } = maskCommentsAndStrings(text);
    for (const pkg of allPkgs) {
      const mentionsName = strings.some((s) => s === pkg.name || s.startsWith(`${pkg.name}/`));
      const mentionsDist = pkg.outDirs.some((outDir) => text.includes(`${pkg.relDir}/${outDir}/`));
      if (mentionsName || mentionsDist) hits.add(pkg.name);
    }

    const specifiers = new Set();
    for (const m of masked.matchAll(/(?:^|[;{}\s])(?:import|export)\s+(?:type\s+)?(?:[\w\s{},*$]*?\s+from\s+)?__STR_(\d+)__/gm)) {
      specifiers.add(strings[Number(m[1])]);
    }
    for (const m of masked.matchAll(/(?<!\bfunction\s+)(?:^|[^\w$.])(?:import|require)\s*\(\s*__STR_(\d+)__\s*[,)]/g)) {
      specifiers.add(strings[Number(m[1])]);
    }
    for (const spec of specifiers) {
      if (!spec.startsWith('./') && !spec.startsWith('../') && spec !== '.' && spec !== '..') continue;
      const resolved = resolveLocalImport(full, spec, workspace.root);
      if (!resolved) {
        incompleteReasons.push(`unresolved local import ${spec} in ${relDisplay}`);
        continue;
      }
      const pkg = packageForPath(resolved, workspace);
      if (pkg) hits.add(pkg.name);
      else if (!resolved.includes(`${sep}node_modules${sep}`)) enqueue(resolved);
    }

    const hasDynamic = /(?<!\bfunction\s+)(?:^|[^\w$.])(?:import|require)\s*\(\s*(?!__STR_\d+__\s*[,)])/.test(masked)
      || /(?<!\bfunction\s+)(?:^|[^\w$.])createRequire\s*\(/.test(masked);
    if (hasDynamic) incompleteReasons.push(`dynamic import in ${relDisplay}`);
  }
  return { hits, incompleteReasons };
}
