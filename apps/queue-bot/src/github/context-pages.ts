/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads the check contexts of PR heads that carry more than the world query's first 100. */

import { MAX_CHECK_ENTRIES } from '../core/readiness.js';
import type { GitHubClient } from './client.js';
import type { RepoRef } from './commit-message.js';
import { buildContextsBatchQuery, CONTEXTS_BATCH_SIZE, CONTEXTS_PAGE_QUERY, type RawContexts, type RawContextsBatchPage, type RawContextsPage, type RawPr } from './read-world-query.js';

/** Extra pages of check contexts read per PR head (100 each). */
export const MAX_CONTEXT_PAGES = MAX_CHECK_ENTRIES / 100 - 1;

/** Extra pages read whatever the budget: ordinary heads carry 120-180 contexts, and up to 500 fit here. */
const ALWAYS_READ_PAGES = 4;

/** Requests left for the rest of the tick before a deeper page is read. A whole tick took 46 on 2026-12-22. */
const DEEP_PAGE_RESERVE = 60;

interface PendingContexts {
  oid: string;
  after: string;
  contexts: RawContexts;
}

/** Appends check contexts past 100 in batched GraphQL calls (up to `MAX_CONTEXT_PAGES`; missing pages fail closed). */
export async function completeAllContexts(client: GitHubClient, repo: RepoRef, prs: readonly RawPr[]): Promise<void> {
  let active = pendingContexts(prs);
  for (let page = 0; page < MAX_CONTEXT_PAGES && active.length > 0; page++) {
    const nextActive: PendingContexts[] = [];
    for (let start = 0; start < active.length; start += CONTEXTS_BATCH_SIZE) {
      if (page >= ALWAYS_READ_PAGES && client.remainingBudget <= DEEP_PAGE_RESERVE) {
        console.warn(`queue-bot: request budget low (${client.remainingBudget} left); heads with over ${(ALWAYS_READ_PAGES + 1) * 100} check contexts are not read in full this tick`);
        return;
      }
      const chunk = active.slice(start, start + CONTEXTS_BATCH_SIZE);
      if (chunk.length === 1) {
        const item = chunk[0];
        const data = await client.graphql<RawContextsPage>(CONTEXTS_PAGE_QUERY, { owner: repo.owner, name: repo.repo, oid: item.oid, after: item.after });
        absorbContexts(item, data.repository?.object?.statusCheckRollup?.contexts, nextActive);
      } else {
        const variables: Record<string, unknown> = { owner: repo.owner, name: repo.repo };
        chunk.forEach((item, i) => {
          variables[`oid${i}`] = item.oid;
          variables[`after${i}`] = item.after;
        });
        const data = await client.graphql<RawContextsBatchPage>(buildContextsBatchQuery(chunk.length), variables);
        chunk.forEach((item, i) => absorbContexts(item, data.repository?.[`c${i}`]?.statusCheckRollup?.contexts, nextActive));
      }
    }
    active = nextActive;
  }
}

function pendingContexts(prs: readonly RawPr[]): PendingContexts[] {
  const out: PendingContexts[] = [];
  for (const raw of prs) {
    const commit = raw.head.nodes[0]?.commit;
    const contexts = commit?.statusCheckRollup?.contexts;
    const after = contexts?.pageInfo?.endCursor;
    if (!commit || !contexts || commit.oid !== raw.headRefOid || !contexts.pageInfo?.hasNextPage || !after) continue;
    out.push({ oid: commit.oid, after, contexts });
  }
  return out;
}

/** Merges one follow-up page. A missing page leaves `pageInfo` unchanged so the head stays fail-closed and drops out of the next round. */
function absorbContexts(item: PendingContexts, more: RawContexts | undefined, next: PendingContexts[]): void {
  if (!more) return;
  item.contexts.nodes.push(...more.nodes);
  item.contexts.pageInfo = more.pageInfo ?? { hasNextPage: false, endCursor: null };
  if (item.contexts.pageInfo.hasNextPage && item.contexts.pageInfo.endCursor) {
    item.after = item.contexts.pageInfo.endCursor;
    next.push(item);
  }
}
