/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Who applied each queue label (#13154), with a REST fallback when GitHub's
 * GraphQL label history is incomplete.
 *
 * `timelineItems(last: 100, ...)` can silently return fewer nodes than its
 * `filteredCount` with both page flags false: on #12042 (56 label events) it
 * returned the 47 oldest and dropped the 9 newest, including the maintainer's
 * current `queue`. Trusting that slice both ejects authorized PRs and could
 * admit a stale maintainer event hiding a newer unauthorized relabel. So the
 * slice is trusted only when it is provably the whole history.
 *
 * Otherwise the verdict comes from, in order:
 *   1. the verdict cached in the command cursor for this PR, while the label
 *      event count (`filteredCount`) is unchanged: no new label event since;
 *   2. the REST issue events, newest page first, read after the tick's
 *      essential reads, batch members first, within a per-tick request cap
 *      that leaves the queue-action reserve untouched (#13196).
 * A PR still unresolved after that is never admitted. If it was already queued
 * (a batch member or a queue entry) its label is kept but marked
 * `queueLabelUnverified`, which readiness holds as pending: nothing is ejected
 * for a deferral. Any other unresolved queue label is dropped.
 *
 * Release PRs are the one exception: see `isVersionPr`.
 */

import { TRAIN_HEAD_PREFIX } from '../core/order.js';
import type { DoMemory, PrState, QueuePolicy } from '../core/world.js';
import type { GitHubClient } from './client.js';
import { BudgetExceededError, RateLimitError } from './errors.js';
import { linkRel } from './http-util.js';
import { admissionLabels, labelNames, type RawLabelEvent, type RawPr } from './read-world-query.js';
import { QUEUE_ACTION_REQUEST_RESERVE } from './workflow-approval.js';

/**
 * The changesets version PR is admitted on any applied queue label, without
 * reading its label history, which is too long for REST (README, "Queue
 * admission"). The login is hardcoded, not a policy key: the strict policy
 * parser would reject a key merged before the Worker reading it is deployed.
 * The world query reads the last 50 commits, so a PR with more never
 * qualifies and falls back to label provenance; the version PR is one commit.
 */
const RELEASE_PR_AUTHOR = 'ifc-lite-release-bot';

const isReleaseAccount = (login: string | undefined): boolean => login?.toLowerCase() === RELEASE_PR_AUTHOR;
const isId = (oid: unknown): oid is string => typeof oid === 'string' && oid.length > 0;

function isVersionPr(raw: RawPr, base: string): boolean {
  const { nodes, totalCount } = raw.commits;
  return raw.isCrossRepository === false && raw.headRefName === `${TRAIN_HEAD_PREFIX}${base}` && raw.baseRefName === base &&
    isReleaseAccount(raw.author?.login) && totalCount === nodes.length &&
    // The commits checked must be the PR's: the head is among them (by id, not list position). Every id is
    // a non-empty string (below), so a missing or empty head id matches nothing.
    nodes.some((n) => n?.commit?.oid === raw.headRefOid) &&
    // GitHub resolves the author from its email, which anyone can set; only GitHub's own signature
    // (the release action commits through the API) shows the commit was not made locally. A null
    // node cannot be verified, so it fails the rule.
    nodes.every((n) => {
      const commit = n?.commit;
      return isId(commit?.oid) && isReleaseAccount(commit.author?.user?.login) && commit.signature?.isValid === true && commit.signature.wasSignedByGitHub === true;
    });
}

/** REST event pages read per PR, newest first (100 events each). */
export const MAX_LABEL_EVENT_PAGES = 10;

/** REST label-event requests per tick. A PR usually needs two; the rest wait for the next tick. */
export const MAX_LABEL_EVENT_REQUESTS_PER_TICK = 24;

/** A verified verdict, valid while the PR's label event count is `count`. Login of the newest applier, or null. */
export interface LabelEventCache {
  count: number;
  latest: Record<string, string | null>;
}

type HeadRecord = { labelEvents?: LabelEventCache };

interface RestIssueEvent {
  event?: string;
  label?: { name?: string } | null;
  actor?: { login?: string } | null;
}

interface Deferred {
  raw: RawPr;
  state: PrState;
  applied: string[];
  batch: boolean;
}

export interface LabelProvenanceOptions {
  client: GitHubClient;
  api: string;
  policy: QueuePolicy;
  /** Last tick's cursor heads, holding cached verdicts. */
  prior: Record<string, HeadRecord> | undefined;
  /** This tick's cursor heads; verdicts are written here. */
  heads: Record<string, HeadRecord>;
  /** Active batches (resolved first) and queue entries: an unresolved label on a queued PR is held, not dropped. */
  memory: DoMemory;
  /** Readiness-eligible PRs: only these spend REST requests. */
  eligible: readonly RawPr[];
}

/** One tick's label provenance: `admit` while mapping PRs, `resolve` after the essential reads. */
export class LabelProvenance {
  private readonly deferred: Deferred[] = [];
  private readonly eligible: Set<number>;
  private readonly batch = new Set<number>();
  private spent = 0;

  constructor(private readonly o: LabelProvenanceOptions) {
    this.eligible = new Set(o.eligible.map((raw) => raw.number));
    for (const b of o.memory.batches) for (const e of b.entries) if (!e.merged) this.batch.add(e.pr);
  }

  /** Sets `state.labels` from GraphQL or the cache, or provisionally and queues the PR for `resolve`. */
  admit(raw: RawPr, state: PrState): void {
    const { policy } = this.o;
    // An unread label may be the hold label, so a partial label list is never verified (#13700).
    if (raw.labels.nodes.includes(null)) {
      this.provisional(raw, state);
      // The null node may be the queue label itself: an entry keeps one, unverified, and is held rather than dropped.
      if (state.queueLabelUnverified && !state.labels.some((l) => policy.labels.queue.includes(l))) state.labels.push(policy.labels.queue[0]);
      return;
    }
    if (isVersionPr(raw, policy.base)) return; // every applied label stands, as `toPrState` mapped it
    const applied = appliedQueueLabels(raw, policy.labels.queue);
    if (applied.length === 0 || graphqlHistoryComplete(raw, applied)) {
      state.labels = admissionLabels(raw, policy.labels.queue, policy.maintainers);
      return;
    }
    const key = String(raw.number);
    const count = raw.timelineItems?.filteredCount;
    const cached = this.o.prior?.[key]?.labelEvents;
    if (typeof count === 'number' && cached?.count === count && applied.every((l) => Object.hasOwn(cached.latest, l))) {
      this.record(raw, state, cached);
      return;
    }
    this.provisional(raw, state);
    if (this.eligible.has(raw.number)) this.deferred.push({ raw, state, applied, batch: this.batch.has(raw.number) });
  }

  /** Drops unverified queue labels, except on a batch member or queue entry, which keeps them and holds pending. */
  private provisional(raw: RawPr, state: PrState): void {
    state.labels = admissionLabels({ ...raw, timelineItems: { nodes: [] } }, this.o.policy.labels.queue, this.o.policy.maintainers);
    if (this.batch.has(raw.number) || this.o.memory.entries[String(raw.number)] !== undefined) {
      state.labels = labelNames(raw);
      state.queueLabelUnverified = true;
    }
  }

  /** Reads REST label events for the deferred PRs, batch members first, within the tick's cap and reserve. */
  async resolve(): Promise<void> {
    const order = [...this.deferred].sort((a, b) => Number(b.batch) - Number(a.batch) || a.raw.number - b.raw.number);
    for (const d of order) {
      const latest = await this.latestRestLabelEvents(d.raw.number, d.applied);
      if (!latest) continue; // deferred or unreadable: the provisional answer from `admit` stands
      const count = d.raw.timelineItems?.filteredCount;
      this.record(d.raw, d.state, { count: typeof count === 'number' ? count : -1, latest }, typeof count === 'number');
    }
  }

  private record(raw: RawPr, state: PrState, verdict: LabelEventCache, cache = true): void {
    const nodes: RawLabelEvent[] = Object.entries(verdict.latest).map(([name, login]) =>
      login === null ? { __typename: 'UnlabeledEvent', label: { name } } : { __typename: 'LabeledEvent', label: { name }, actor: { login } },
    );
    state.labels = admissionLabels({ ...raw, timelineItems: { nodes } }, this.o.policy.labels.queue, this.o.policy.maintainers);
    delete state.queueLabelUnverified;
    const head = this.o.heads[String(raw.number)];
    if (cache && head) head.labelEvents = verdict;
  }

  /** A request slot within the per-tick cap and above the queue-action reserve, or false. */
  private take(): boolean {
    if (this.spent >= MAX_LABEL_EVENT_REQUESTS_PER_TICK || this.o.client.remainingBudget <= QUEUE_ACTION_REQUEST_RESERVE) return false;
    this.spent++;
    return true;
  }

  /**
   * The newest label event for each of `labels` (null for removed, unknown or
   * not found within `MAX_LABEL_EVENT_PAGES`), or undefined when the history
   * could not be read in full this tick. Reads page one; when `Link` names a
   * `last` page, walks from it backwards along `prev`.
   */
  private async latestRestLabelEvents(pr: number, labels: readonly string[]): Promise<Record<string, string | null> | undefined> {
    const { client, api } = this.o;
    const pending = new Set(labels);
    const latest: Record<string, string | null> = Object.create(null);
    try {
      if (!this.take()) return undefined;
      // Never conditional (#13196): page one's ETag can stay valid while new events land on later pages, and a 304
      // need not carry `Link`, so a cached page could pose as the whole history. Never retried: `take()` charges one
      // request, so a 500 leaves the PR unresolved instead of spending the reserve.
      const first = await client.get<RestIssueEvent[]>(`${api}/issues/${pr}/events`, { query: { per_page: 100 }, cache: false, retry: false });
      const firstLink = first.headers.get('link');
      const last = linkRel(firstLink, 'last', client.baseUrl);
      // A `next` without a `last` gives no way to find the newest page.
      if (!last && linkRel(firstLink, 'next', client.baseUrl)) return undefined;
      if (!last) return takeNewest(first.data, pending, latest) ? finish(latest, pending) : undefined;
      let url: string | undefined = last;
      for (let read = 1; url && pending.size > 0 && read <= MAX_LABEL_EVENT_PAGES; read++) {
        if (!this.take()) return undefined;
        const page = await client.get<RestIssueEvent[]>(url, { cache: false, retry: false });
        const link = page.headers.get('link');
        // The "last" page links onwards: events landed after page one was read, so it is not the newest page.
        if (read === 1 && linkRel(link, 'next', client.baseUrl)) return undefined;
        if (!takeNewest(page.data, pending, latest)) return undefined;
        url = linkRel(link, 'prev', client.baseUrl);
      }
      return finish(latest, pending);
    } catch (error) {
      if (error instanceof RateLimitError || error instanceof BudgetExceededError) throw error;
      /* swallow-ok: an unreadable label history leaves the PR unresolved, which never admits it */
      return undefined;
    }
  }
}

function appliedQueueLabels(pr: RawPr, queueLabels: readonly string[]): string[] {
  return [...new Set(labelNames(pr).filter((name) => queueLabels.includes(name)))];
}

/**
 * True only when the GraphQL slice is the whole label history: every label
 * event (`filteredCount`; `totalCount` counts all timeline items) was
 * returned, each is a readable label event, neither page flag is set, and
 * every applied queue label has an event in it. A missing `filteredCount` is
 * not proof.
 */
export function graphqlHistoryComplete(pr: RawPr, applied: readonly string[]): boolean {
  const items = pr.timelineItems;
  if (!items || typeof items.filteredCount !== 'number' || items.nodes.length !== items.filteredCount) return false;
  if (items.pageInfo?.hasNextPage || items.pageInfo?.hasPreviousPage) return false;
  // A null or unreadable node is an event of unknown effect, possibly the newest one (#13196): REST decides.
  if (!items.nodes.every(isLabelEvent)) return false;
  const seen = new Set(items.nodes.map((n) => n?.label?.name));
  return applied.every((name) => seen.has(name));
}

function isLabelEvent(n: RawLabelEvent | null): boolean {
  return n != null && (n.__typename === 'LabeledEvent' || n.__typename === 'UnlabeledEvent') && typeof n.label?.name === 'string';
}

/** Labels still unresolved after the walk (page cap, never labelled) have no maintainer: null. */
function finish(latest: Record<string, string | null>, pending: ReadonlySet<string>): Record<string, string | null> {
  for (const name of pending) latest[name] = null;
  return latest;
}

/** Scans one page newest-first, recording the first event seen for each pending label. False for a non-list body. */
function takeNewest(events: unknown, pending: Set<string>, latest: Record<string, string | null>): boolean {
  if (!Array.isArray(events)) return false;
  for (let i = events.length - 1; i >= 0 && pending.size > 0; i--) {
    const e = events[i] as RestIssueEvent | null;
    const name = e?.label?.name;
    if (!name || !pending.has(name) || (e.event !== 'labeled' && e.event !== 'unlabeled')) continue;
    pending.delete(name);
    latest[name] = e.event === 'labeled' && typeof e.actor?.login === 'string' ? e.actor.login : null;
  }
  return true;
}
