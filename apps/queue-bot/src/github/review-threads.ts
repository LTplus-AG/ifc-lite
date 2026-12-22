/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readiness } from '../core/readiness.js';
import type { PrState, QueuePolicy } from '../core/world.js';
import type { GitHubClient } from './client.js';
import type { RepoRef } from './commit-message.js';
import { BudgetExceededError, RateLimitError } from './errors.js';
import { reviewState, type RawPr } from './read-world-query.js';
import { QUEUE_ACTION_REQUEST_RESERVE } from './workflow-approval.js';

const PAGE_SIZE = 100;
const REQUEST_CAP = 10;

/** Persist only scheduling and cursor hints, never a review verdict. */
export interface ReviewProgress {
  at: number;
  total: number;
  cursors?: string[];
}
type Heads = Record<string, { sha: string; review?: ReviewProgress }>;
type Schedule = { baseSha?: string; prior?: Heads; heads: Heads; now: number };

type Connection = RawPr['reviewThreads'];
type Snapshot = Pick<RawPr, 'headRefOid' | 'reviewThreads'> & Record<`prior${number}`, Connection>;
type Page = { repository: { pullRequest: Snapshot | null } | null };

// Thread resolution can change without a push or count change. Discover cursors
// first, then request all pages together. Never combine verdicts across reads.
function pageQuery(repo: RepoRef, number: number, cursors: string[], final: boolean) {
  const fields = 'totalCount pageInfo { hasNextPage endCursor } nodes { id isResolved }';
  const variables = { owner: repo.owner, name: repo.repo, number, after: cursors.at(-1) };
  const params: string[] = [];
  const aliases: string[] = [];
  if (final) {
    for (let i = 0; i < cursors.length; i++) {
      if (i) {
        params.push(`$c${i}: String!`);
        Object.assign(variables, { [`c${i}`]: cursors[i - 1] });
      }
      aliases.push(`prior${i}: reviewThreads(first: ${PAGE_SIZE}${i ? `, after: $c${i}` : ''}) { ${fields} }`);
    }
  }
  const query = `query QueueReviewThreads($owner: String!, $name: String!, $number: Int!, $after: String! ${params.join(' ')}) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        headRefOid
        ${aliases.join('\n')}
        reviewThreads(first: ${PAGE_SIZE}, after: $after) { ${fields} }
      }
    }
  }`;
  return { query, variables };
}

function verifyPages(current: Snapshot, cursors: string[], total: number) {
  const nodes: Connection['nodes'] = [];
  for (const [i, cursor] of cursors.entries()) {
    const prior = current[`prior${i}`];
    if (!prior?.nodes?.length || prior.totalCount !== total ||
        prior.pageInfo?.hasNextPage !== true || prior.pageInfo.endCursor !== cursor) return;
    nodes.push(...prior.nodes);
  }
  const page = current.reviewThreads;
  return reviewState({ ...page, nodes: nodes.concat(page.nodes) });
}

export async function completeReviewThreads(
  client: GitHubClient, repo: RepoRef, eligible: readonly RawPr[], states: PrState[], policy: QueuePolicy,
  { prior, heads, now, baseSha }: Schedule,
): Promise<void> {
  if (!policy.readiness.requireZeroUnresolvedThreads) return;
  const byNumber = new Map(states.map((state) => [state.number, state]));
  // Give unserved PRs the next turn, including when the budget runs out on failures.
  const last = (pr: RawPr) => prior?.[pr.number]?.review?.at ?? 0;
  let remaining = REQUEST_CAP;
  for (const pr of [...eligible].sort((a, b) => last(a) - last(b))) {
    const first = pr.reviewThreads;
    const state = byNumber.get(pr.number);
    if (!state || !first.pageInfo.hasNextPage || !readiness({ ...state, reviewThreadsIncomplete: false }, policy, baseSha).ready) continue;
    const previous = prior?.[pr.number];
    const cached = previous?.sha === pr.headRefOid && previous.review?.total === first.totalCount
      ? previous.review : undefined;
    const head = heads[pr.number];
    if (cached) head.review = cached;
    const hint = cached?.cursors;
    const reuse = hint !== undefined && hint[0] === first.pageInfo.endCursor && hint.length <= REQUEST_CAP;
    const cursors = reuse ? hint.slice(0, -1) : [];
    let after = reuse ? hint.at(-1) : first.pageInfo.endCursor;
    let unread = first.totalCount - first.nodes.length;
    while (after && !cursors.includes(after) && unread > 0 && cursors.length < REQUEST_CAP) {
      const available = Math.min(remaining, client.remainingBudget - QUEUE_ACTION_REQUEST_RESERVE);
      if (available <= 0 || (!reuse && unread > available * PAGE_SIZE)) break;
      remaining--;
      head.review = { at: now, total: first.totalCount };
      cursors.push(after);
      const snapshot = reuse || unread <= PAGE_SIZE;
      const response = await client.request<{ data?: Page; errors?: unknown[] }>('POST', '/graphql', {
        body: pageQuery(repo, pr.number, cursors, snapshot), retry: false,
      }).catch((error: unknown) => {
        if (error instanceof RateLimitError || error instanceof BudgetExceededError) throw error;
        return null; // Ordinary read failures leave this PR pending for the next tick.
      });
      const current = response?.data?.data?.repository?.pullRequest;
      if (current?.headRefOid !== pr.headRefOid) break;
      const page = current.reviewThreads;
      // Alias errors and count drift prevent clearance but cannot erase same-head open threads.
      const pages = snapshot ? [...cursors.map((_, i) => current[`prior${i}`]), page] : [page];
      // A null thread on a later page is a partial read like one on the first: the PR is held (#13700).
      if (pages.some((part) => part?.nodes?.includes(null))) {
        state.readIncomplete = true;
        break;
      }
      const open = new Set<string>();
      for (const part of pages) {
        for (const thread of part?.nodes ?? []) if (thread?.isResolved === false) open.add(thread.id);
      }
      if (open.size) {
        state.unresolvedThreads = open.size;
        break;
      }
      if (response?.data?.errors?.length) break;
      if (!page?.nodes?.length || page.totalCount !== first.totalCount || !page.pageInfo) break;
      if (page.pageInfo.hasNextPage === false) {
        if (!snapshot) break;
        const verdict = verifyPages(current, cursors, first.totalCount);
        if (verdict && !verdict.reviewThreadsIncomplete) {
          Object.assign(state, verdict);
          if (cursors.length > 1 && cursors.every(c => c.length <= 256)) head.review.cursors = cursors;
        }
        break;
      }
      // A short page can still have a successor. Stale cached chains are
      // discarded and rediscovered from the first page on the next tick.
      if (reuse || page.pageInfo.hasNextPage !== true) break;
      unread -= page.nodes.length;
      after = page.pageInfo.endCursor;
    }
  }
}
