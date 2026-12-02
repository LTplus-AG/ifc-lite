/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Live check of the tree builder against the sandbox repository (build plan
 * D-3 "done when"). Skipped unless QB_SANDBOX_TOKEN is set; never runs in CI.
 *
 *   QB_SANDBOX_TOKEN="$(gh auth token)" pnpm --filter @ifc-lite/queue-bot exec vitest run test/github/sandbox-live.test.ts
 *
 * It creates three throwaway source branches on top of `main` (A and B touch
 * different files, C conflicts with A), builds a batch under a dev prefix,
 * then checks every recorded tree against a local `git merge-tree` replay of
 * the same squash sequence. All refs it creates are deleted afterwards. It
 * never calls the merge API.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GitHubClient } from '../../src/github/client.js';
import { buildBatch, deleteBranchRef, type BatchRecord } from '../../src/github/tree-builder.js';

const TOKEN = process.env.QB_SANDBOX_TOKEN;
const [OWNER, NAME] = (process.env.QB_SANDBOX_REPO ?? 'LTplus-AG/grok-queue-sandbox').split('/');
const PREFIX = process.env.QB_SANDBOX_PREFIX ?? 'qb-dev/';
const REPO = { owner: OWNER, repo: NAME };
const API = `/repos/${OWNER}/${NAME}`;

interface Commit {
  sha: string;
  tree: { sha: string };
}

async function makeBranch(client: GitHubClient, name: string, parent: Commit, files: Record<string, string>): Promise<string> {
  const tree = await client.post<{ sha: string }>(`${API}/git/trees`, {
    base_tree: parent.tree.sha,
    tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
  });
  const commit = await client.post<{ sha: string }>(`${API}/git/commits`, {
    message: `qb-dev fixture ${name}`,
    tree: tree.data.sha,
    parents: [parent.sha],
  });
  await client.post(`${API}/git/refs`, { ref: `refs/heads/${name}`, sha: commit.data.sha });
  return commit.data.sha;
}

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  return execFileSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Replays the batch locally: merge-tree onto the tip, commit-tree as a squash. */
function replay(dir: string, base: string, heads: string[]): Array<{ tree: string } | 'conflict'> {
  const out: Array<{ tree: string } | 'conflict'> = [];
  let tip = base;
  for (const head of heads) {
    let tree: string;
    try {
      tree = git(dir, ['merge-tree', '--write-tree', tip, head]).split('\n')[0];
    } catch (error) {
      // merge-tree exits 1 on a conflict (the expected outcome for C); anything else is a real failure.
      if ((error as { status?: number }).status !== 1) throw error;
      out.push('conflict');
      continue;
    }
    tip = git(dir, ['commit-tree', tree, '-p', tip, '-m', 'replay'], {
      GIT_AUTHOR_NAME: 'replay', GIT_AUTHOR_EMAIL: 'replay@invalid', GIT_COMMITTER_NAME: 'replay', GIT_COMMITTER_EMAIL: 'replay@invalid',
    });
    out.push({ tree });
  }
  return out;
}

describe.skipIf(!TOKEN)('tree builder against the sandbox (live)', () => {
  it('builds two squash commits whose trees equal a local git merge-tree replay, and reports the conflict', async () => {
    const client = new GitHubClient({ auth: { kind: 'token', token: TOKEN ?? '' }, requestBudget: 60 });
    const run = `${Date.now().toString(36)}`;
    const created: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), 'qb-live-'));
    let record: BatchRecord | undefined;
    try {
      const mainRef = await client.get<{ object: { sha: string } }>(`${API}/git/ref/heads/main`, { cache: false });
      const base = (await client.get<Commit>(`${API}/git/commits/${mainRef.data.object.sha}`)).data;

      const names = { a: `${PREFIX}src-a-${run}`, b: `${PREFIX}src-b-${run}`, c: `${PREFIX}src-c-${run}` };
      const headA = await makeBranch(client, names.a, base, { [`qb-dev/${run}/shared.txt`]: 'from A\n', [`qb-dev/${run}/a.txt`]: 'a\n' });
      created.push(names.a);
      const headB = await makeBranch(client, names.b, base, { [`qb-dev/${run}/b.txt`]: 'b\n' });
      created.push(names.b);
      const headC = await makeBranch(client, names.c, base, { [`qb-dev/${run}/shared.txt`]: 'from C\n' });
      created.push(names.c);

      // The sandbox protects queue/** and queue-build/**: both namespaces live under the writable prefix.
      const refPrefix = `${PREFIX}queue/`;
      const stagingPrefix = `${PREFIX}build/`;
      created.push(`${refPrefix}live-${run}`, `${stagingPrefix}live-${run}`); // deleted even if the build fails part-way
      const result = await buildBatch(client, {
        repo: REPO,
        batchId: `live-${run}`,
        baseSha: base.sha,
        refPrefix,
        stagingPrefix,
        entries: [
          { pr: 1, headSha: headA, title: 'qb-dev: A', body: 'Adds a.txt and shared.txt.' },
          { pr: 2, headSha: headB, title: 'qb-dev: B', body: 'Adds b.txt.' },
          { pr: 3, headSha: headC, title: 'qb-dev: C', body: 'Conflicts with A on shared.txt.' },
        ],
      });
      expect(result.kind).toBe('published');
      record = result.record;
      expect(record.entries.map((e) => e.status)).toEqual(['applied', 'applied', 'conflict']);

      // Local replay with plain git.
      git(dir, ['init', '-q']);
      const auth = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
      const authEnv = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: `Authorization: Basic ${auth}` };
      git(dir, ['fetch', '-q', `https://github.com/${OWNER}/${NAME}.git`, base.sha, headA, headB, headC, `+refs/heads/${record.ref}:refs/remotes/batch`], authEnv);
      const expected = replay(dir, base.sha, [headA, headB, headC]);
      const recorded = record.entries.map((e) => (e.status === 'conflict' ? 'conflict' : { tree: e.tree }));
      expect(recorded).toEqual(expected);

      // The published ref is linear: base <- squash A <- squash B, tip tree = last recorded tree.
      expect(git(dir, ['rev-parse', 'refs/remotes/batch^{tree}'])).toBe(record.tipTree);
      expect(git(dir, ['rev-list', '--parents', `${base.sha}..refs/remotes/batch`]).split('\n')).toHaveLength(2);
      expect(git(dir, ['log', '--format=%s', `${base.sha}..refs/remotes/batch`]).split('\n')).toEqual(['qb-dev: B (#2)', 'qb-dev: A (#1)']);

      console.info(JSON.stringify({ evidence: 'qb-live', base: base.sha, ref: record.ref, entries: record.entries, tipTree: record.tipTree, requests: client.stats }));
    } finally {
      for (const ref of created) {
        await deleteBranchRef(client, REPO, ref);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
