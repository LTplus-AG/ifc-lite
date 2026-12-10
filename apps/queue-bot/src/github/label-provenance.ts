/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Who applied each queue label (#13154), with a REST fallback when GitHub's
 * GraphQL label history is incomplete.
 *
 * `timelineItems(last: 100, ...)` can silently return fewer nodes than
 * `totalCount` with both page flags false: on #12042 (128 label events) it
 * returned the 47 oldest and dropped the 9 newest, including the maintainer's
 * current `queue`. Trusting that slice both ejects authorized PRs and could
 * admit a stale maintainer event hiding a newer unauthorized relabel. So the
 * slice is trusted only when it is provably the whole history; otherwise the
 * newest `labeled`/`unlabeled` event per applied queue label is read from the
 * REST issue events, newest page first. Anything unresolved is unauthorized.
 */

import type { QueuePolicy } from '../core/world.js';
import type { GitHubClient } from './client.js';
import { BudgetExceededError, RateLimitError } from './errors.js';
import { linkRel } from './http-util.js';
import { admissionLabels, type RawLabelEvent, type RawPr } from './read-world-query.js';

/** REST event pages read per PR, newest first (100 events each). */
export const MAX_LABEL_EVENT_PAGES = 10;

interface RestIssueEvent {
  event?: string;
  label?: { name?: string } | null;
  actor?: { login?: string } | null;
}

/** `pr.labels` with every queue label not applied by a maintainer removed. */
export async function resolveAdmissionLabels(client: GitHubClient, api: string, pr: RawPr, policy: QueuePolicy): Promise<string[]> {
  const queueLabels = policy.labels.queue;
  const applied = appliedQueueLabels(pr, queueLabels);
  if (applied.length === 0 || graphqlHistoryComplete(pr, applied)) {
    return admissionLabels(pr, queueLabels, policy.maintainers);
  }
  const latest = await latestRestLabelEvents(client, api, pr.number, applied);
  // Only the resolved newest events: a label missing here has no event, so it is denied.
  return admissionLabels({ ...pr, timelineItems: { nodes: latest } }, queueLabels, policy.maintainers);
}

function appliedQueueLabels(pr: RawPr, queueLabels: readonly string[]): string[] {
  return [...new Set(pr.labels.nodes.map((l) => l.name).filter((name) => queueLabels.includes(name)))];
}

/**
 * True only when the GraphQL slice is the whole label history: every event
 * counted was returned, neither page flag is set, and every applied queue
 * label has an event in it. A missing `totalCount` is not proof.
 */
export function graphqlHistoryComplete(pr: RawPr, applied: readonly string[]): boolean {
  const items = pr.timelineItems;
  if (!items || typeof items.totalCount !== 'number' || items.nodes.length !== items.totalCount) return false;
  if (items.pageInfo?.hasNextPage || items.pageInfo?.hasPreviousPage) return false;
  const seen = new Set(items.nodes.map((n) => n?.label?.name));
  return applied.every((name) => seen.has(name));
}

/**
 * The newest label event for each of `labels`, from the REST issue events.
 * Reads page one; when `Link` names a `last` page, walks from
 * it backwards along `prev` until every label is resolved or
 * `MAX_LABEL_EVENT_PAGES` pages were read. Errors other than rate limit and
 * budget leave the remaining labels unresolved (denied).
 */
async function latestRestLabelEvents(client: GitHubClient, api: string, pr: number, labels: readonly string[]): Promise<RawLabelEvent[]> {
  const pending = new Set(labels);
  const out: RawLabelEvent[] = [];
  try {
    // Never conditional (#13196): page one's ETag can stay valid while new events land on later pages, and a 304
    // need not carry `Link`, so a cached page could pose as the whole history. Truncated histories are rare.
    const first = await client.get<RestIssueEvent[]>(`${api}/issues/${pr}/events`, { query: { per_page: 100 }, cache: false });
    const firstLink = first.headers.get('link');
    const last = linkRel(firstLink, 'last', client.baseUrl);
    // A `next` without a `last` gives no way to find the newest page: leave everything unresolved.
    if (!last && linkRel(firstLink, 'next', client.baseUrl)) return out;
    let page = last ? undefined : first;
    let url: string | undefined = last;
    for (let read = 1; pending.size > 0; read++) {
      if (!page) {
        if (!url || read > MAX_LABEL_EVENT_PAGES) break;
        page = await client.get<RestIssueEvent[]>(url, { cache: false });
      }
      if (!Array.isArray(page.data)) break;
      takeNewest(page.data, pending, out);
      url = linkRel(page.headers.get('link'), 'prev', client.baseUrl);
      page = undefined;
      if (!last) break; // page one was the whole history
    }
  } catch (error) {
    if (error instanceof RateLimitError || error instanceof BudgetExceededError) throw error;
    /* swallow-ok: an unreadable label history denies the unresolved queue labels, the safe answer */
  }
  return out;
}

/** Scans one page newest-first, recording the first event seen for each pending label. */
function takeNewest(events: readonly RestIssueEvent[], pending: Set<string>, out: RawLabelEvent[]): void {
  for (let i = events.length - 1; i >= 0 && pending.size > 0; i--) {
    const e = events[i];
    const name = e?.label?.name;
    if (!name || !pending.has(name) || (e.event !== 'labeled' && e.event !== 'unlabeled')) continue;
    pending.delete(name);
    const login = e.event === 'labeled' && typeof e.actor?.login === 'string' ? e.actor.login : null;
    out.push(
      e.event === 'labeled'
        ? { __typename: 'LabeledEvent', label: { name }, actor: login === null ? null : { login } }
        : { __typename: 'UnlabeledEvent', label: { name } },
    );
  }
}
