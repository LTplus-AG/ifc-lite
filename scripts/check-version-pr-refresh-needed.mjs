/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pendingChangesets } from './lib/pending-changesets.mjs';

function run(cwd, command, ...args) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

// #14086: a main push alone is no reason to replace a queued PR head.
// The workflow checks out main by branch name, including on reruns.
function refreshNeeded() {
  const root = process.cwd();
  if (!pendingChangesets(root).length) return false;

  const repo = process.env.GITHUB_REPOSITORY;
  const owner = repo.split('/')[0];
  const pulls = JSON.parse(run(root, 'gh', 'api',
    `repos/${repo}/pulls?state=open&base=main&head=${owner}:changeset-release/main`));
  if (!Array.isArray(pulls) || pulls.length !== 1) return true;
  const head = pulls[0].head.sha;
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) return true;

  const main = run(root, 'git', 'rev-parse', 'HEAD');
  const scratch = mkdtempSync(join(tmpdir(), 'version-pr-'));
  try {
    run(root, 'git', 'worktree', 'add', '--detach', scratch, main);
    try {
      run(scratch, 'git', 'fetch', '--no-tags', 'origin', head);
      run(scratch, 'git', '-c', 'user.name=ci', '-c', 'user.email=ci@invalid',
        'merge', '--squash', '--no-commit', 'FETCH_HEAD');
      // Run main's checker against the squash. Never execute code from the PR.
      const checker = fileURLToPath(new URL('./check-release-late-changesets.mjs', import.meta.url));
      run(scratch, process.execPath, checker, '--context', 'merge', '--base', main);
      // A tree with no version bump also passes the checker, even with pending files.
      return pendingChangesets(scratch).length > 0;
    } finally {
      run(root, 'git', 'worktree', 'remove', '--force', scratch);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

let needed = true;
try {
  needed = refreshNeeded();
} catch (error) {
  // A conflict, late changeset or inconclusive probe must never suppress a refresh.
  console.warn('Cannot confirm a fresh Version Packages PR:', error.message.split('\n')[0]);
}
console.log('Version Packages PR refresh needed:', needed);
appendFileSync(process.env.GITHUB_OUTPUT, `needed=${needed}\n`);
