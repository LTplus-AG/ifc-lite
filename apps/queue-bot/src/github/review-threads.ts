/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PrState } from '../core/world.js';
import type { GitHubClient } from './client.js';
import type { RepoRef } from './commit-message.js';
import { unresolvedThreads, type RawPr } from './read-world-query.js';
import { QUEUE_ACTION_REQUEST_RESERVE } from './workflow-approval.js';

const PAGE_SIZE = 100;
const QUERY = `query QueueReviewThreads($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      reviewThreads(first: ${PAGE_SIZE}, after: $after) {
        totalCount pageInfo { hasNextPage endCursor } nodes { id isResolved }
      }
    }
  }
}`;

type Page = { repository: { pullRequest: Pick<RawPr, 'headRefOid' | 'reviewThreads'> | null } | null };

/** #13169: only replace the conservative first-page verdict after a complete read.
 * A failed optional read must not prevent other PRs from making progress. */
export async function completeReviewThreads(
  client: GitHubClient, repo: RepoRef, eligible: readonly RawPr[], states: PrState[],
): Promise<void> {
  const byNumber = new Map(states.map((state) => [state.number, state]));
  let remaining = 10;
  for (const pr of eligible) {
    const first = pr.reviewThreads;
    if (!first.pageInfo.hasNextPage || first.nodes.some((t) => t?.isResolved !== true)) continue;
    const state = byNumber.get(pr.number);
    if (!state) continue;
    const nodes = [...first.nodes];
    const seen = new Set<string>();
    let after = first.pageInfo.endCursor;
    while (after && !seen.has(after) && nodes.length < first.totalCount) {
      const available = Math.min(remaining, client.remainingBudget - QUEUE_ACTION_REQUEST_RESERVE);
      if (available <= 0) return;
      // Save requests for later PRs when even full pages cannot finish this one.
      if (first.totalCount - nodes.length > available * PAGE_SIZE) break;
      remaining--;
      seen.add(after);
      const variables = { owner: repo.owner, name: repo.repo, number: pr.number, after };
      const response = await client.request<{ data?: Page; errors?: unknown[] }>('POST', '/graphql', {
        body: { query: QUERY, variables }, retry: false,
      }).catch(() => null); // A failed read leaves this PR blocked until the next tick.
      const current = response?.data?.data?.repository?.pullRequest;
      if (response?.data?.errors?.length || current?.headRefOid !== pr.headRefOid) break;
      const page = current.reviewThreads;
      if (!page?.nodes?.length || page.totalCount !== first.totalCount || !page.pageInfo) break;
      nodes.push(...page.nodes);
      if (page.pageInfo.hasNextPage === false || page.nodes.some((t) => t?.isResolved !== true)) {
        state.unresolvedThreads = unresolvedThreads({ ...pr, reviewThreads: { ...page, nodes } });
        break;
      }
      after = page.pageInfo.endCursor;
    }
  }
}
