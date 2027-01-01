/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure read-only workspace graph discovery for cross-package `dist/`
 * synchronization in the revert oracle (#15067).
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { discoverRootPlanPackages } from './revert-oracle-root-deps.mjs';

const DEFAULT_PARENTS = ['packages', 'apps', 'examples'];
const SOURCE_TOP_DIRS = new Set(['.', '..', 'src', 'test', 'tests', 'node_modules']);

export const toPosix = (p) => p.replaceAll('\\', '/');
const safeReal = (p) => (existsSync(p) ? realpathSync(p) : resolve(p));

/** Parse repo-relative file paths touched by a unified git diff patch. */
export function extractPatchPaths(patchText) {
  const paths = new Set();
  if (typeof patchText !== 'string') return [];
  for (const line of patchText.split(/\r?\n/)) {
    const diffMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (diffMatch) {
      paths.add(toPosix(diffMatch[1]));
      paths.add(toPosix(diffMatch[2]));
      continue;
    }
    const hdrMatch = /^(?:---|\+\+\+) [ab]\/(.+)$/.exec(line);
    if (hdrMatch && hdrMatch[1] !== '/dev/null') {
      paths.add(toPosix(hdrMatch[1]));
    }
  }
  return [...paths];
}

function readWorkspaceParents(root) {
  const parents = new Set();
  const yamlPath = join(root, 'pnpm-workspace.yaml');
  if (existsSync(yamlPath)) {
    for (const line of readFileSync(yamlPath, 'utf8').split(/\r?\n/)) {
      const match = /^\s*-\s*['"]?([^'"#\s]+?)['"]?\s*(?:#.*)?$/.exec(line);
      if (!match) continue;
      const glob = match[1].replace(/\/+$/, '');
      if (glob.startsWith('!') || !glob.endsWith('/*')) continue;
      const parent = glob.slice(0, -2);
      if (parent && !parent.includes('*')) parents.add(parent);
    }
  }
  if (parents.size === 0) {
    const rootPkgPath = join(root, 'package.json');
    if (existsSync(rootPkgPath)) {
      try {
        const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
        const list = Array.isArray(rootPkg.workspaces)
          ? rootPkg.workspaces
          : Array.isArray(rootPkg.workspaces?.packages) ? rootPkg.workspaces.packages : [];
        for (const item of list) {
          if (typeof item !== 'string' || item.startsWith('!')) continue;
          const glob = item.replace(/\/+$/, '');
          if (glob.endsWith('/*') && !glob.slice(0, -2).includes('*')) parents.add(glob.slice(0, -2));
        }
      } catch {
        // swallow-ok: unreadable root package.json falls back to default workspace parents
      }
    }
  }
  return parents.size > 0 ? [...parents] : DEFAULT_PARENTS;
}

function collectExportTargets(value, out) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectExportTargets(item, out);
  else if (value && typeof value === 'object') for (const nested of Object.values(value)) collectExportTargets(nested, out);
}

function extractBuiltEntries(pkgJson) {
  const rawTargets = [];
  for (const field of ['main', 'module', 'types', 'typings']) {
    if (typeof pkgJson[field] === 'string') rawTargets.push(pkgJson[field]);
  }
  if (pkgJson.bin !== undefined) collectExportTargets(pkgJson.bin, rawTargets);
  if (pkgJson.exports !== undefined) collectExportTargets(pkgJson.exports, rawTargets);

  const builtEntries = [];
  const outDirs = new Set();
  for (const raw of rawTargets) {
    const clean = toPosix(raw).replace(/^\.\//, '');
    const slash = clean.indexOf('/');
    if (slash <= 0 || clean.includes('*')) continue;
    const topDir = clean.slice(0, slash);
    if (SOURCE_TOP_DIRS.has(topDir)) continue;
    builtEntries.push(clean);
    outDirs.add(topDir);
  }
  return { builtEntries: [...new Set(builtEntries)], candidateOutDirs: [...outDirs] };
}

function declaredDepNames(pkgJson) {
  const names = new Set();
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const map = pkgJson?.[section];
    if (!map || typeof map !== 'object') continue;
    for (const name of Object.keys(map)) names.add(name);
  }
  return names;
}

/** Snapshot workspace packages & manifests at a point in time (e.g. HEAD before revert). */
export function snapshotWorkspaceGraph(root) {
  const realRootPath = safeReal(root);
  const byName = new Map();
  const byDir = new Map();
  for (const parent of readWorkspaceParents(realRootPath)) {
    const parentDir = join(realRootPath, parent);
    if (!existsSync(parentDir)) continue;
    let entries;
    try {
      entries = readdirSync(parentDir, { withFileTypes: true });
    } catch {
      // swallow-ok: non-directory or unreadable parent skipped during workspace scan
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !entry.isDirectory()) continue;
      const pkgDir = safeReal(join(parentDir, entry.name));
      const pkgJsonPath = join(pkgDir, 'package.json');
      if (!existsSync(pkgJsonPath)) continue;
      let pkgJson;
      try {
        pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
      } catch {
        // swallow-ok: malformed manifest ignored for workspace dist graph
        continue;
      }
      if (typeof pkgJson?.name !== 'string' || !pkgJson.name) continue;
      const { builtEntries, candidateOutDirs } = extractBuiltEntries(pkgJson);
      const outDirs = candidateOutDirs.filter((dirName) => existsSync(join(pkgDir, dirName)));
      const pkg = {
        name: pkgJson.name,
        dir: pkgDir,
        relDir: toPosix(relative(realRootPath, pkgDir)),
        declaredDeps: declaredDepNames(pkgJson),
        builtEntries,
        outDirs,
        hasBuildScript: typeof pkgJson.scripts?.build === 'string' && pkgJson.scripts.build.trim().length > 0,
      };
      byName.set(pkg.name, pkg);
      byDir.set(pkg.dir, pkg);
    }
  }
  let rootDeclaredDeps = new Set();
  const rootManifest = join(realRootPath, 'package.json');
  if (existsSync(rootManifest)) {
    try {
      rootDeclaredDeps = declaredDepNames(JSON.parse(readFileSync(rootManifest, 'utf8')));
    } catch {
      // swallow-ok: malformed root package.json leaves rootDeclaredDeps empty
    }
  }
  return { byName, byDir, root: realRootPath, rootDeclaredDeps };
}

/** Merge pre-revert (HEAD) and post-revert snapshots so newly-added branch deps stay visible. */
function mergeWorkspaceSnapshots(preSnapshot, postSnapshot) {
  const byName = new Map();
  const byDir = new Map();
  const allNames = new Set([
    ...(preSnapshot?.byName.keys() ?? []),
    ...postSnapshot.byName.keys(),
  ]);
  for (const name of allNames) {
    const pre = preSnapshot?.byName.get(name);
    const post = postSnapshot.byName.get(name);
    const base = post ?? pre;
    const declaredDeps = new Set([...(pre?.declaredDeps ?? []), ...(post?.declaredDeps ?? [])]);
    const builtEntries = [...new Set([...(post?.builtEntries ?? []), ...(pre?.builtEntries ?? [])])];
    const outDirs = [...new Set([...(post?.outDirs ?? []), ...(pre?.outDirs ?? [])])]
      .filter((dirName) => existsSync(join(base.dir, dirName)));
    const pkg = {
      ...base,
      declaredDeps,
      builtEntries,
      outDirs,
      hasBuildScript: post ? post.hasBuildScript : pre.hasBuildScript,
    };
    byName.set(name, pkg);
    byDir.set(pkg.dir, pkg);
  }
  for (const pkg of byName.values()) {
    pkg.workspaceDeps = [...pkg.declaredDeps].filter((dep) => dep !== pkg.name && byName.has(dep));
  }
  const rootDeclaredDeps = new Set([
    ...(preSnapshot?.rootDeclaredDeps ?? []),
    ...postSnapshot.rootDeclaredDeps,
  ]);
  return { byName, byDir, root: postSnapshot.root, rootDeclaredDeps };
}

function transitiveWorkspaceDeps(startNames, byName, excludeName = null) {
  const visited = new Set();
  const stack = [...startNames];
  while (stack.length > 0) {
    const name = stack.pop();
    if (!name || name === excludeName || visited.has(name)) continue;
    const pkg = byName.get(name);
    if (!pkg) continue;
    visited.add(name);
    for (const dep of pkg.workspaceDeps) {
      if (!visited.has(dep) && dep !== excludeName) stack.push(dep);
    }
  }
  return visited;
}

/** Topological order using FULL transitive workspace edges (handles unreverted intermediates). */
function topologicalSortTransitive(neededNames, byName) {
  const sorted = [];
  const state = new Map();
  const allOrdered = [...byName.values()].sort((a, b) => a.relDir.localeCompare(b.relDir));

  function visit(pkg) {
    if (state.get(pkg.name)) return;
    state.set(pkg.name, 1);
    for (const depName of [...pkg.workspaceDeps].sort()) {
      const dep = byName.get(depName);
      if (dep) visit(dep);
    }
    state.set(pkg.name, 2);
    if (neededNames.has(pkg.name)) sorted.push(pkg);
  }
  for (const pkg of allOrdered) {
    if (neededNames.has(pkg.name)) visit(pkg);
  }
  return sorted;
}

/**
 * Determine which workspace packages (reverted leaves AND any intermediate
 * packages between a consumer plan and a reverted leaf) expose built outputs
 * that must be rebuilt after revert, ordered by full transitive dependencies.
 */
export function planRevertedWorkspaceDeps({ root, plans, revertedPaths, preSnapshot = null, baselineByPlan = null }) {
  const postSnapshot = snapshotWorkspaceGraph(root);
  const workspace = mergeWorkspaceSnapshots(preSnapshot, postSnapshot);
  const normalizedReverted = revertedPaths.map(toPosix);
  const empty = { root: workspace.root, ordered: [], planDeps: new Map(), transitiveDeps: new Map(), rootIncompleteGaps: new Map() };

  const revertedPkgs = new Set();
  for (const pkg of workspace.byName.values()) {
    const prefix = `${pkg.relDir}/`;
    const touchesSource = normalizedReverted.some((filePath) => {
      if (!filePath.startsWith(prefix)) return false;
      // The retained export points at a handwritten wrapper, so its generated
      // declaration is missing from outDirs. Revert it in place like pkg/ifc-lite.d.ts.
      if (filePath === 'packages/wasm/pkg-retained/ifc-lite.d.ts') return false;
      const inner = filePath.slice(prefix.length);
      return !pkg.outDirs.some((outDir) => inner === outDir || inner.startsWith(`${outDir}/`));
    });
    if (touchesSource) revertedPkgs.add(pkg.name);
  }
  if (revertedPkgs.size === 0) return empty;

  // Any package that IS reverted OR transitively depends on a reverted package
  // can carry stale compiled/bundled output in its built dir (B4).
  const affectedNames = new Set();
  for (const pkg of workspace.byName.values()) {
    if (pkg.outDirs.length === 0) continue;
    if (revertedPkgs.has(pkg.name)) {
      affectedNames.add(pkg.name);
      continue;
    }
    const deps = transitiveWorkspaceDeps(pkg.workspaceDeps, workspace.byName, pkg.name);
    if ([...deps].some((d) => revertedPkgs.has(d))) affectedNames.add(pkg.name);
  }
  if (affectedNames.size === 0) return empty;

  const planDeps = new Map();
  const rootIncompleteGaps = new Map();
  const neededNames = new Set();
  for (const plan of plans) {
    if (plan.crate || plan.runner?.family === 'python' || (plan.browser && plan.runner?.build)) continue;
    const planDir = safeReal(plan.dir);
    const owner = workspace.byDir.get(planDir);
    let directDeps;
    let incompleteReasons = [];
    if (owner) {
      directDeps = [...owner.workspaceDeps];
    } else {
      const discovered = discoverRootPlanPackages(plan, workspace, baselineByPlan?.get(plan));
      directDeps = [...workspace.rootDeclaredDeps, ...discovered.hits];
      incompleteReasons = discovered.incompleteReasons;
    }
    const closure = transitiveWorkspaceDeps(directDeps, workspace.byName, owner?.name ?? null);
    const stale = [...closure].filter((name) => affectedNames.has(name)).map((name) => workspace.byName.get(name));
    if (stale.length > 0) {
      planDeps.set(plan, stale);
      for (const pkg of stale) neededNames.add(pkg.name);
    }
    if (!owner && incompleteReasons.length > 0) {
      const unrebuiltAffected = [...affectedNames]
        .filter((name) => !closure.has(name))
        .map((name) => workspace.byName.get(name));
      if (unrebuiltAffected.length > 0) {
        rootIncompleteGaps.set(plan, { reasons: incompleteReasons, unrebuiltAffected });
      }
    }
  }
  if (neededNames.size === 0 && rootIncompleteGaps.size === 0) return empty;

  const ordered = topologicalSortTransitive(neededNames, workspace.byName);
  const transitiveDeps = new Map();
  for (const pkg of ordered) {
    transitiveDeps.set(pkg.name, [...transitiveWorkspaceDeps(pkg.workspaceDeps, workspace.byName, pkg.name)]);
  }
  return { root: workspace.root, ordered, planDeps, transitiveDeps, rootIncompleteGaps };
}
