/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReleaseBaseline } from './release-stable.mjs';
import { pendingChangesets } from './lib/pending-changesets.mjs';

function run(cwd, command, ...args) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function stale(reason) {
  console.warn('::warning title=Version Packages refresh::' + reason.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A'));
  return true;
}

const BASELINE_REMEDIES = {
  'main-input': 'Fix the invalid workspace package.json or Cargo.toml manifest on main, then refresh the Version Packages PR.',
  target: 'Fix the Version Packages PR manifests and regenerate with valid, unused, advancing stable versions.',
  predecessor: 'Finish or reconcile the predecessor release on main (or complete first-publication bootstrap) without retrying a superseded release; a successful push-triggered Release run rechecks automatically.',
  registry: 'Restore npm/crates.io registry access and re-run Version Packages PR freshness on main without rewriting the branch.',
};

// Both workflows evaluate the same pair using main's checker, never PR code.
async function assess(root, head, judge = false) {
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) return stale('Invalid version PR head');
  const main = run(root, 'git', 'rev-parse', 'HEAD');
  run(root, 'git', 'fetch', '--no-tags', 'origin', head);
  const base = run(root, 'git', 'merge-base', main, head);
  const inputs = run(root, 'git', 'diff', '--name-only', base, main, '--',
    '.changeset/', 'package.json', '**/package.json', '**/CHANGELOG.md', 'pnpm-workspace.yaml',
    'pnpm-lock.yaml', 'Cargo.toml', '**/Cargo.toml', 'Cargo.lock', '**/Cargo.lock',
    'scripts/sync-versions.js', 'scripts/lib/rust-*', 'rust-major-offset.json');
  if (inputs) return stale('Version inputs changed since the branch point: ' + inputs);
  const scratch = mkdtempSync(join(tmpdir(), 'version-pr-'));
  try {
    run(root, 'git', 'worktree', 'add', '--detach', scratch, main);
    try {
      run(scratch, 'git', '-c', 'user.name=ci', '-c', 'user.email=ci@invalid',
        'merge', '--squash', '--no-commit', head);
      // Run main's checker against the squash. Never execute code from the PR.
      const checker = fileURLToPath(new URL('./check-release-late-changesets.mjs', import.meta.url));
      run(scratch, process.execPath, checker, '--context', 'merge', '--base', main);
      // A tree with no version bump also passes the checker, even with pending files.
      if (pendingChangesets(scratch).length) return stale('Unconsumed changesets in the squash');
      // Only admission needs published parents. Never rewrite a fresh
      // version branch just because its predecessor is still publishing.
      if (judge) {
        try {
          await checkReleaseBaseline(root, scratch);
        } catch (error) {
          process.exitCode = 3;
          const message = error?.message ?? String(error);
          const remedy = BASELINE_REMEDIES[error?.baselineClass] ?? BASELINE_REMEDIES.registry;
          return stale(`Release baseline unavailable: ${message}. Remedy: ${remedy}`);
        }
      }
      return false;
    } finally {
      run(root, 'git', 'worktree', 'remove', '--force', scratch);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function refreshNeeded() {
  const root = process.cwd();
  if (process.argv[2] === '--judge') return assess(root, process.argv[3], true);
  if (!pendingChangesets(root).length) return false;
  const repo = process.env.GITHUB_REPOSITORY;
  const owner = repo.split('/')[0];
  const pulls = JSON.parse(run(root, 'gh', 'api',
    `repos/${repo}/pulls?state=open&base=main&head=${owner}:changeset-release/main`));
  if (Array.isArray(pulls) && pulls.length === 0) return true;
  if (!Array.isArray(pulls) || pulls.length !== 1) return stale('Expected one open version PR, got ' + pulls?.length);
  return assess(root, pulls[0].head?.sha);
}

let needed;
try {
  needed = await refreshNeeded();
} catch (error) {
  needed = stale([error.message, error.stderr, error.stdout].filter(Boolean).join('\n'));
}
if (process.argv[2] === '--judge') {
  process.exitCode ??= needed ? 1 : 0;
} else {
  console.log('Version Packages PR refresh needed:', needed);
  appendFileSync(process.env.GITHUB_OUTPUT, `needed=${needed}\n`);
}
