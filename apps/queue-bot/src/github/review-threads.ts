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
): Promise<void> {
  if (!policy.readiness.requireZeroUnresolvedThreads) return;
  const byNumber = new Map(states.map((state) => [state.number, state]));
  let remaining = 10;
  for (const pr of eligible) {
    const first = pr.reviewThreads;
    const state = byNumber.get(pr.number);
    if (!state || !first.pageInfo.hasNextPage || !readiness({ ...state, reviewThreadsIncomplete: false }, policy).ready) continue;
    let unread = first.totalCount - first.nodes.length;
    const cursors: string[] = [];
    let after = first.pageInfo.endCursor;
    while (after && !cursors.includes(after) && unread > 0) {
      const available = Math.min(remaining, client.remainingBudget - QUEUE_ACTION_REQUEST_RESERVE);
      if (available <= 0) return;
      if (unread > available * PAGE_SIZE) break;
      remaining--;
      cursors.push(after);
      const final = unread <= PAGE_SIZE;
      const response = await client.request<{ data?: Page; errors?: unknown[] }>('POST', '/graphql', {
        body: pageQuery(repo, pr.number, cursors, final), retry: false,
      }).catch((error: unknown) => {
        if (error instanceof RateLimitError || error instanceof BudgetExceededError) throw error;
        return null; // Ordinary read failures leave this PR pending for the next tick.
      });
      const current = response?.data?.data?.repository?.pullRequest;
      if (response?.data?.errors?.length || current?.headRefOid !== pr.headRefOid) break;
      const page = current.reviewThreads;
      if (!page?.nodes?.length || page.totalCount !== first.totalCount || !page.pageInfo) break;
      if (final) {
        Object.assign(state, verifyPages(current, cursors, first.totalCount));
        break;
      }
      const verdict = reviewState(page);
      if (verdict.unresolvedThreads) {
        Object.assign(state, verdict);
        break;
      }
      if (!page.pageInfo.hasNextPage) break;
      unread -= page.nodes.length;
      after = page.pageInfo.endCursor;
    }
  }
}
