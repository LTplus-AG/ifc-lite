/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Merges one tested queue entry into the base branch (build plan D-4,
 * implementation plan §3.3). Merge exactly what was tested, or stop:
 *
 * 1. The PR must be open, target the base branch and still have `headSha`.
 * 2. The base branch must still be at `expectedBaseSha` (the previous
 *    entry's merge, or the batch base), read last before the merge.
 *    Otherwise `mainMoved`, nothing sent.
 * 3. `PUT /pulls/{n}/merge`, squash, `sha` = the tested head, title and body
 *    from the PR; the only trailers credit the PR's commit authors. Sent once: no retry on
 *    any failure, because a resent merge can land twice or land untested.
 * 4. The new commit's tree must equal `expectTree` and its parent must be
 *    `expectedBaseSha`. Otherwise `treeMismatch`.
 *
 * `treeMismatch`, `mainMoved` and `unknown` all mean: pause the queue and
 * page. The caller (the planner) must do that and must not merge further
 * entries of the batch. This module never decides to retry.
 */

import { buildSquashMessage, collectCoAuthors, type RepoRef } from './commit-message.js';
import type { GitHubClient } from './client.js';
import { GitHubApiError, GitHubTransportError, RateLimitError } from './errors.js';

export interface MergeEntryInput {
  repo: RepoRef;
  pr: number;
  /** The head sha the queue tested. */
  headSha: string;
  /** The tree recorded for this entry by the tree builder. */
  expectTree: string;
  /** Where the base branch must be right before this merge. */
  expectedBaseSha: string;
  /** Base branch name (default `main`). */
  baseBranch?: string;
  /** Overrides commit-author discovery; `Name <email>` strings. */
  coAuthors?: readonly string[];
  /** When set, defer before the merge PUT if the final PR read is draft, carries `holdLabel`, or has truncated labels (>=100) (#13786). */
  deferOnHoldOrDraft?: { holdLabel?: string };
  /** Other unmerged batch members to revalidate on REST before starting a multi-PR merge (#13786). */
  siblingPrs?: ReadonlyArray<{ pr: number; headSha: string }>;
}

export type MergeResult =
  | { kind: 'merged'; pr: number; mergeSha: string; tree: string }
  /** Merged, but the result is not what was tested. Pause + page. */
  | { kind: 'treeMismatch'; pr: number; mergeSha: string; expectTree: string; actualTree: string; expectedParent: string; actualParents: string[] }
  /** The base branch moved outside the queue. Nothing was sent. Pause + page. */
  | { kind: 'mainMoved'; pr: number; expectedSha: string; actualSha: string }
  /** The PR changed since it was tested (new head, closed, retargeted). Nothing was sent. */
  | { kind: 'prChanged'; pr: number; reason: 'head' | 'closed' | 'base'; detail: string }
  /** The PR is draft, held, or has truncated labels on the final read. Nothing was sent; defer to fresh planning (#13786). */
  | { kind: 'deferred'; pr: number; detail: string }
  /** GitHub refused the merge (405 not mergeable, 409 head moved, 422, rate limit). Not merged. */
  | { kind: 'rejected'; pr: number; status: number; message: string }
  /** The merge may or may not have happened, or happened but could not be verified. Pause + page; re-read state. */
  | { kind: 'unknown'; pr: number; mergeSha?: string; message: string };

interface PullRequest {
  number: number;
  state: 'open' | 'closed';
  merged?: boolean;
  title: string;
  body: string | null;
  user: { login: string } | null;
  head: { sha: string };
  base: { ref: string };
  draft?: boolean;
  labels?: Array<{ name?: string } | null>;
  stack?: { id?: number; number?: number; position?: number; size?: number } | null;
}

interface GitRef {
  object: { sha: string };
}

interface GitCommit {
  sha: string;
  tree: { sha: string };
  parents: Array<{ sha: string }>;
}

interface MergeResponse {
  sha: string;
  merged: boolean;
  message?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function holdOrDraftReason(pull: PullRequest, holdLabel: string | undefined): string | null {
  if (pull.draft === true) return 'draft';
  if (holdLabel !== undefined && pull.labels?.some((l) => l?.name === holdLabel) === true) return `label ${holdLabel}`;
  if (pull.labels !== undefined && pull.labels.length >= 100) return 'truncated labels';
  return null;
}

export async function mergeEntry(client: GitHubClient, input: MergeEntryInput): Promise<MergeResult> {
  const base = `/repos/${input.repo.owner}/${input.repo.repo}`;
  const baseBranch = input.baseBranch ?? 'main';
  const { pr } = input;

  // 1. The PR as it is now.
  const pull = (await client.get<PullRequest>(`${base}/pulls/${pr}`, { cache: false })).data;
  if (pull.state !== 'open') {
    return { kind: 'prChanged', pr, reason: 'closed', detail: pull.merged ? 'already merged' : 'closed' };
  }
  if (pull.base.ref !== baseBranch) {
    return { kind: 'prChanged', pr, reason: 'base', detail: `targets ${pull.base.ref}` };
  }
  if (pull.head.sha !== input.headSha) {
    return { kind: 'prChanged', pr, reason: 'head', detail: `head is ${pull.head.sha}, tested ${input.headSha}` };
  }
  if (input.deferOnHoldOrDraft) {
    const hold = input.deferOnHoldOrDraft.holdLabel;
    const reason = holdOrDraftReason(pull, hold);
    if (reason !== null) return { kind: 'deferred', pr, detail: `PR #${pr} is ${reason}; deferred to fresh planning` };
  }
  if (pull.stack != null) {
    return {
      kind: 'rejected',
      pr,
      status: 403,
      message: 'Merging stacked PRs via this endpoint is not supported (PR belongs to a GitHub stack).',
    };
  }
  if (input.deferOnHoldOrDraft) {
    const hold = input.deferOnHoldOrDraft.holdLabel;
    for (const sib of input.siblingPrs ?? []) {
      const sibPull = (await client.get<PullRequest>(`${base}/pulls/${sib.pr}`, { cache: false })).data;
      const sibReason =
        sibPull.state !== 'open'
          ? sibPull.merged ? 'already merged' : 'closed'
          : sibPull.base.ref !== baseBranch
            ? `targets ${sibPull.base.ref}`
            : sibPull.head.sha !== sib.headSha
              ? 'head moved'
              : holdOrDraftReason(sibPull, hold);
      if (sibReason !== null) return { kind: 'deferred', pr, detail: `batch sibling #${sib.pr} is ${sibReason}; deferred to fresh planning` };
    }
  }

  const coAuthors = input.coAuthors ?? (await collectCoAuthors(client, input.repo, pr, pull.user?.login));
  const message = buildSquashMessage({ number: pr, title: pull.title, body: pull.body, coAuthors });

  // 2. Base branch position, read last, right before the merge: fresh, never
  //    from the ETag cache. The merge API cannot be conditioned on the base
  //    (`sha` guards only the PR head), so this keeps the window to one round
  //    trip; a write to main inside it is caught by step 4's parent check,
  //    which pauses the queue. Closing it fully needs main's ruleset to let
  //    only the queue merge (README, "Going live: `main` must have one writer").
  const ref = await client.get<GitRef>(`${base}/git/ref/heads/${baseBranch}`, { cache: false });
  if (ref.data.object.sha !== input.expectedBaseSha) {
    return { kind: 'mainMoved', pr, expectedSha: input.expectedBaseSha, actualSha: ref.data.object.sha };
  }

  // 3. The merge itself: at most one attempt.
  let mergeSha: string;
  try {
    const res = await client.put<MergeResponse>(
      `${base}/pulls/${pr}/merge`,
      { merge_method: 'squash', sha: input.headSha, commit_title: message.title, commit_message: message.body },
      { retry: false },
    );
    if (!res.data.merged || typeof res.data.sha !== 'string') {
      return { kind: 'unknown', pr, message: `merge API answered ${res.status} without a merged commit` };
    }
    mergeSha = res.data.sha;
  } catch (error) {
    if (error instanceof RateLimitError) {
      return { kind: 'rejected', pr, status: 429, message: error.message };
    }
    if (error instanceof GitHubApiError && error.status >= 400 && error.status < 500) {
      return { kind: 'rejected', pr, status: error.status, message: error.githubMessage ?? error.message };
    }
    if (error instanceof GitHubApiError || error instanceof GitHubTransportError) {
      return { kind: 'unknown', pr, message: errorMessage(error) };
    }
    throw error;
  }

  // 4. Verify what landed. Reads may retry; the merge is not repeated.
  let commit: GitCommit;
  try {
    commit = (await client.get<GitCommit>(`${base}/git/commits/${mergeSha}`)).data;
  } catch (error) {
    return { kind: 'unknown', pr, mergeSha, message: `merged but not verified: ${errorMessage(error)}` };
  }
  const actualParents = commit.parents.map((p) => p.sha);
  // Intentionally strict: a parent other than `expectedBaseSha` is a
  // treeMismatch even when the tree matches. It means main moved outside the
  // queue between step 2 and the merge, and the queue must pause, not proceed.
  if (commit.tree.sha !== input.expectTree || actualParents.length !== 1 || actualParents[0] !== input.expectedBaseSha) {
    return {
      kind: 'treeMismatch',
      pr,
      mergeSha,
      expectTree: input.expectTree,
      actualTree: commit.tree.sha,
      expectedParent: input.expectedBaseSha,
      actualParents,
    };
  }
  return { kind: 'merged', pr, mergeSha, tree: commit.tree.sha };
}
