/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cross-package workspace `dist/` synchronization for the revert oracle (#15067).
 *
 * After `revert()`, rebuilds affected workspace packages (reverted leaves and
 * intermediates on dependency paths) whose built output directories (`dist/`)
 * are depended on by cross-package test plans, backing up and restoring
 * original outputs and untracked `*.tsbuildinfo` files byte-for-byte via
 * `onRestore`. If a build fails, that package's original `dist/` is restored
 * right away so unaffected witnesses can still observe other reverted code,
 * while green passes that depended on stale output are never trusted.
 */

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { boundedSpawnSync } from './bounded-process.mjs';
import { LOAD_FAILURE } from './revert-oracle-runner-output.mjs';
import {
  extractPatchPaths,
  planRevertedWorkspaceDeps,
  snapshotWorkspaceGraph,
} from './revert-oracle-workspace-graph.mjs';

export { extractPatchPaths, snapshotWorkspaceGraph };

function isGitTrackedPath(root, relPath) {
  const res = spawnSync(process.env.IFC_LITE_ORACLE_GIT_BIN ?? 'git', ['ls-files', '--', relPath], {
    cwd: root,
    encoding: 'utf8',
  });
  return res.error != null || res.status !== 0 || res.stdout.trim() !== '';
}

function untrackedTsBuildInfoFiles(root, pkg) {
  try {
    return readdirSync(pkg.dir)
      .filter((name) => name.endsWith('.tsbuildinfo'))
      .filter((name) => !isGitTrackedPath(root, posix.join(pkg.relDir, name)));
  } catch {
    // swallow-ok: unreadable package dir yields no tsbuildinfo files
    return [];
  }
}

function isMissingCommand(bin, res) {
  if (res.error?.code === 'ENOENT') return true;
  if (res.status === 0 || res.status == null) return false;
  const err = `${res.stderr ?? ''}`;
  return err.includes(`spawn ${bin} ENOENT`)
    || err.includes(`spawnSync ${bin} ENOENT`)
    || (res.status === 127 && /\bENOENT\b/.test(err));
}

function runPackageBuild(pkg, timeoutMs) {
  const env = { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' };
  const preferred = process.env.IFC_LITE_ORACLE_PKG_MANAGER;
  const candidates = preferred ? [preferred] : ['pnpm', 'npm'];
  let last = null;
  for (const bin of candidates) {
    const res = boundedSpawnSync(bin, ['run', 'build'], {
      cwd: pkg.dir,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: timeoutMs,
      env,
    });
    if (isMissingCommand(bin, res)) {
      last = res;
      continue;
    }
    return { bin, ...res };
  }
  return {
    bin: candidates.join('/'),
    ...(last ?? { status: null, signal: null, stdout: '', stderr: '' }),
    error: Object.assign(new Error(`package manager not found (tried ${candidates.join(', ')})`), { code: 'ENOENT' }),
  };
}

function restoreEntries(entries) {
  let ok = true;
  for (const entry of [...entries].reverse()) {
    if (entry.restored) continue;
    try {
      rmSync(entry.targetPath, { recursive: true, force: true });
      if (entry.existed) cpSync(entry.backupPath, entry.targetPath, { recursive: true });
      entry.restored = true;
    } catch (err) {
      ok = false;
      console.error(`[revert-oracle] failed to restore built output ${entry.relTarget}: ${err?.message ?? err}`);
    }
  }
  return ok;
}

/**
 * Rebuild affected workspace packages after `revert()`. Returns per-plan
 * maps of build failures and unassessable stale dependencies so `measure()`
 * can keep valid witnesses (B2) while refusing to trust stale green passes.
 */
export function syncRevertedWorkspaceDist({ root, plans, revertedPaths, preSnapshot = null, baselineByPlan = null, timeoutMs, onRestore, log = console.log }) {
  const empty = { unassessableGaps: new Map(), buildFailures: new Map(), staleDirs: new Map(), rebuiltPackages: [] };
  if (!Array.isArray(plans) || plans.length === 0 || !Array.isArray(revertedPaths) || revertedPaths.length === 0) {
    return empty;
  }

  const { root: realRootPath, ordered, planDeps, transitiveDeps, rootIncompleteGaps } = planRevertedWorkspaceDeps({
    root,
    plans,
    revertedPaths,
    preSnapshot,
    baselineByPlan,
  });
  if (ordered.length === 0 && rootIncompleteGaps.size === 0) return empty;

  const backupRoot = mkdtempSync(join(tmpdir(), 'revert-oracle-dist-'));
  const backups = [];
  const createdTsBuildInfo = [];
  let restoreResult = null;

  function restoreBackups() {
    if (restoreResult !== null) return restoreResult;
    let cleanupOk = true;
    for (const extraPath of createdTsBuildInfo) {
      try {
        rmSync(extraPath, { force: true });
      } catch (err) {
        cleanupOk = false;
        console.error(`[revert-oracle] failed to remove temporary ${extraPath}: ${err?.message ?? err}`);
      }
    }
    const ok = restoreEntries(backups) && cleanupOk;
    restoreResult = ok;
    if (ok) {
      rmSync(backupRoot, { recursive: true, force: true });
    } else {
      console.error(`[revert-oracle] original built outputs preserved at: ${backupRoot}`);
    }
    return ok;
  }
  if (typeof onRestore === 'function') onRestore(restoreBackups);

  const outcomes = new Map();
  const rebuiltPackages = [];
  for (const pkg of ordered) {
    const upstreamIssue = (transitiveDeps.get(pkg.name) ?? pkg.workspaceDeps)
      .map((depName) => outcomes.get(depName))
      .find((o) => o && o.status !== 'rebuilt');
    if (upstreamIssue) {
      outcomes.set(pkg.name, {
        status: upstreamIssue.status,
        reason: `upstream workspace dependency ${upstreamIssue.pkgName} could not be rebuilt (${upstreamIssue.reason})`,
        pkgName: pkg.name,
        tail: upstreamIssue.tail,
      });
      continue;
    }

    if (!existsSync(join(pkg.dir, 'package.json'))) {
      const reason = `${pkg.relDir}/package.json does not exist after revert`;
      log(`  [dist] cannot rebuild ${pkg.name} (${pkg.relDir}): ${reason}`);
      outcomes.set(pkg.name, { status: 'build-failed', reason, pkgName: pkg.name });
      continue;
    }

    const trackedOut = pkg.outDirs.find((outDir) => isGitTrackedPath(realRootPath, posix.join(pkg.relDir, outDir)));
    if (trackedOut) {
      const reason = `${pkg.relDir}/${trackedOut} contains git-tracked files; refusing to rebuild in place`;
      log(`  [dist] cannot rebuild ${pkg.name} (${pkg.relDir}): ${reason}`);
      outcomes.set(pkg.name, { status: 'unassessable', reason, pkgName: pkg.name });
      continue;
    }
    if (!pkg.hasBuildScript) {
      const reason = `no scripts.build in ${pkg.relDir}/package.json`;
      log(`  [dist] cannot rebuild ${pkg.name} (${pkg.relDir}): ${reason}`);
      outcomes.set(pkg.name, { status: 'unassessable', reason, pkgName: pkg.name });
      continue;
    }

    const pkgBackups = [];
    for (const outDir of pkg.outDirs) {
      const targetPath = join(pkg.dir, outDir);
      const relTarget = posix.join(pkg.relDir, outDir);
      const backupPath = join(backupRoot, `${backups.length}-${outDir}`);
      const existed = existsSync(targetPath);
      if (existed) cpSync(targetPath, backupPath, { recursive: true });
      const entry = { targetPath, relTarget, backupPath, existed, restored: false };
      backups.push(entry);
      pkgBackups.push(entry);
      rmSync(targetPath, { recursive: true, force: true });
    }
    const existingBuildInfos = new Set(untrackedTsBuildInfoFiles(realRootPath, pkg));
    for (const fileName of existingBuildInfos) {
      const targetPath = join(pkg.dir, fileName);
      const relTarget = posix.join(pkg.relDir, fileName);
      const backupPath = join(backupRoot, `${backups.length}-${fileName}`);
      cpSync(targetPath, backupPath);
      const entry = { targetPath, relTarget, backupPath, existed: true, restored: false };
      backups.push(entry);
      pkgBackups.push(entry);
      rmSync(targetPath, { force: true });
    }

    const started = Date.now();
    const built = runPackageBuild(pkg, timeoutMs);
    const durationMs = Date.now() - started;

    // Record any newly emitted untracked *.tsbuildinfo so restore cleans them up.
    for (const fileName of untrackedTsBuildInfoFiles(realRootPath, pkg)) {
      if (!existingBuildInfos.has(fileName)) createdTsBuildInfo.push(join(pkg.dir, fileName));
    }

    if (built.error?.code === 'ENOENT') {
      restoreEntries(pkgBackups);
      const reason = `package manager (${built.bin}) unavailable to rebuild ${pkg.relDir}`;
      log(`  [dist] cannot rebuild ${pkg.name} (${pkg.relDir}): ${reason}`);
      outcomes.set(pkg.name, { status: 'unassessable', reason, pkgName: pkg.name });
      continue;
    }
    if (built.error || built.signal || built.status !== 0) {
      restoreEntries(pkgBackups);
      const tail = `${built.stdout ?? ''}\n${built.stderr ?? ''}`.trim().split('\n').slice(-15).join('\n');
      const detail = built.error?.code === 'ETIMEDOUT'
        ? `timed out after ${timeoutMs}ms`
        : built.error?.message ?? `exit ${built.status ?? built.signal}`;
      const reason = `${built.bin} run build failed in ${pkg.relDir} (${detail})`;
      log(`  [dist] rebuild FAILED for ${pkg.name} (${pkg.relDir}): ${detail} (${durationMs}ms)`);
      outcomes.set(pkg.name, { status: 'build-failed', reason, pkgName: pkg.name, tail });
      continue;
    }
    const produced = pkg.builtEntries.some((entry) => existsSync(join(pkg.dir, entry)));
    if (!produced) {
      restoreEntries(pkgBackups);
      const reason = `${built.bin} run build exited 0 in ${pkg.relDir} without producing ${pkg.builtEntries[0]}`;
      log(`  [dist] cannot verify rebuild of ${pkg.name} (${pkg.relDir}): ${reason}`);
      outcomes.set(pkg.name, { status: 'unassessable', reason, pkgName: pkg.name });
      continue;
    }
    log(`  [dist] rebuilt ${pkg.name} (${pkg.relDir}) against reverted source (${durationMs}ms)`);
    rebuiltPackages.push(pkg.relDir);
    outcomes.set(pkg.name, { status: 'rebuilt', pkgName: pkg.name });
  }

  if (backups.length === 0 && createdTsBuildInfo.length === 0) restoreBackups();

  const unassessableGaps = new Map();
  const buildFailures = new Map();
  const staleDirs = new Map();
  const safeReal = (p) => (existsSync(p) ? realpathSync(p) : resolve(p));
  const addStaleDirs = (plan, pkgs) => {
    const dirs = new Set(staleDirs.get(plan) ?? []);
    for (const d of pkgs) {
      dirs.add(safeReal(d.dir));
      for (const outDir of d.outDirs) dirs.add(safeReal(join(d.dir, outDir)));
    }
    staleDirs.set(plan, [...dirs]);
  };

  for (const [plan, deps] of planDeps.entries()) {
    const staleForPlan = deps.filter((d) => outcomes.get(d.name)?.status !== 'rebuilt');
    if (staleForPlan.length > 0) addStaleDirs(plan, staleForPlan);
    const failedDep = deps.find((d) => outcomes.get(d.name)?.status === 'build-failed');
    if (failedDep) {
      const info = outcomes.get(failedDep.name);
      buildFailures.set(plan, {
        kind: LOAD_FAILURE,
        passed: null,
        failed: null,
        total: null,
        evidence: [`rebuilding reverted workspace dependency ${failedDep.name} (${failedDep.relDir}) failed: ${info.reason}`],
        rawExitCode: null,
        signal: null,
        toolchain: null,
        executionFiles: [],
        attributed: false,
        durationMs: 0,
        tail: info.tail ?? info.reason,
      });
      continue;
    }
    const unassessableDeps = deps.filter((d) => outcomes.get(d.name)?.status === 'unassessable');
    if (unassessableDeps.length > 0) {
      const summary = unassessableDeps
        .map((d) => `${d.name} (${d.relDir}: ${outcomes.get(d.name).reason})`)
        .join('; ');
      unassessableGaps.set(plan, {
        file: plan.file,
        reason: `cross-package test ${plan.file} loads stale built output from reverted workspace package(s) ${summary}; cannot judge without a matching rebuild`,
      });
    }
  }

  for (const [plan, info] of rootIncompleteGaps.entries()) {
    addStaleDirs(plan, info.unrebuiltAffected);
    if (!buildFailures.has(plan) && !unassessableGaps.has(plan)) {
      const pkgs = info.unrebuiltAffected.map((d) => d.name).join(', ');
      unassessableGaps.set(plan, {
        file: plan.file,
        reason: `root test ${plan.file} dependency discovery is incomplete (${info.reasons.join('; ')}); cannot prove it is unaffected by reverted workspace package(s) ${pkgs}`,
      });
    }
  }

  return { unassessableGaps, buildFailures, staleDirs, rebuiltPackages };
}
