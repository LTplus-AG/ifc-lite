#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Run the viewer's own post-build checks on the folder layout Vercel builds.
 *
 * On a Skew-Protected deployment the viewer's chunks go to
 * `dist/assets/<deploymentId>/`, everywhere else to `dist/assets/`
 * (`lib/deployment-assets-dir.mjs`). The checks at the tail of the viewer's
 * `build` script run in both places, so one that reads only `dist/assets/`
 * is green in CI and stops the production build (#15143).
 *
 *   node scripts/check-viewer-vercel-layout.mjs [--dist <built viewer dist>]
 *
 * It copies a built dist, moves the chunks, and runs every command that follows
 * `vite build` in apps/viewer/package.json. The list is read from there, so a
 * check added later is covered without an edit here. It rebuilds nothing: it
 * tests the checks, not what Vite emits with the deployment id set.
 */

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deploymentAssetsDir } from './lib/deployment-assets-dir.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERCEL_ENV = { VERCEL_DEPLOYMENT_ID: 'dpl_LayoutCheck', VERCEL_SKEW_PROTECTION_ENABLED: '1' };

/** The scripts a viewer `build` command runs after `vite build`, as written there. */
export function postBuildChecks(build) {
  const steps = build.split('&&').map((step) => step.trim());
  const vite = steps.indexOf('vite build');
  if (vite === -1) throw new Error('the viewer build script has no `vite build` step, so its post-build checks cannot be told apart');
  const checks = steps.slice(vite + 1).map((step) => {
    const script = /^node (\S+\.mjs)$/.exec(step)?.[1];
    // Dropping a step this cannot run would hide it from the layout check.
    if (!script) throw new Error(`cannot run \`${step}\` on another dist; keep viewer post-build steps in the form \`node <script>.mjs\``);
    return script;
  });
  if (checks.length === 0) throw new Error('the viewer build script runs no checks after `vite build`');
  return checks;
}

/** Move a dist's chunks into the per-deployment folder and point its text files at them. */
export function toVercelLayout(dist) {
  const assets = join(dist, 'assets');
  if (!existsSync(assets)) throw new Error(`no viewer build at ${dist} (build it: pnpm --filter @ifc-lite/viewer build)`);
  const target = deploymentAssetsDir(VERCEL_ENV.VERCEL_DEPLOYMENT_ID, VERCEL_ENV.VERCEL_SKEW_PROTECTION_ENABLED);
  const names = readdirSync(assets);
  const moved = new Set(names);
  mkdirSync(join(dist, target));
  for (const name of names) renameSync(join(assets, name), join(dist, target, name));
  const repoint = (file) => {
    const before = readFileSync(file, 'utf8');
    const after = before.replace(/\bassets\/([\w.-]+)/g, (match, name) => (moved.has(name) ? `${target}/${name}` : match));
    if (after !== before) writeFileSync(file, after);
  };
  repoint(join(dist, 'index.html'));
  for (const name of names) if (/\.(?:m?js|css)$/.test(name)) repoint(join(dist, target, name));
}

/** Run every post-build check on a Vercel-shaped copy of `dist`; returns the ones that failed. */
export function checkVercelLayout({ dist, root = ROOT }) {
  const viewer = join(root, 'apps', 'viewer');
  const checks = postBuildChecks(JSON.parse(readFileSync(join(viewer, 'package.json'), 'utf8')).scripts.build);
  const work = mkdtempSync(join(tmpdir(), 'viewer-vercel-layout-'));
  try {
    const copy = join(work, 'apps', 'viewer', 'dist');
    cpSync(dist, copy, { recursive: true });
    toVercelLayout(copy);
    const failed = [];
    for (const check of checks) {
      const script = resolve(viewer, check);
      // The viewer's checks take the dist; the repo-level __tla gate takes a repo root.
      const args = /[\\/]check-tla-chunk-await\.mjs$/.test(script) ? ['--root', work] : [copy];
      const { status } = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', env: { ...process.env, ...VERCEL_ENV } });
      if (status !== 0) failed.push(check);
    }
    return { checks, failed };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMainEntry(import.meta.url)) {
  const at = process.argv.indexOf('--dist');
  const dist = at === -1 ? join(ROOT, 'apps', 'viewer', 'dist') : resolve(process.argv[at + 1] ?? '');
  try {
    const { checks, failed } = checkVercelLayout({ dist });
    if (failed.length > 0) {
      throw new Error(`These viewer build checks fail on Vercel's asset layout and would stop the deployment: ${failed.join(', ')}. `
        + 'Vercel writes the chunks to assets/<deploymentId>/, not assets/: find files through index.html or a recursive search.');
    }
    console.log(`viewer build checks: all ${checks.length} pass on Vercel's asset layout`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
