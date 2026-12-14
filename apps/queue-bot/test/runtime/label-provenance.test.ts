/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Queue-label provenance when GitHub's GraphQL label history is truncated
 * (#13154 follow-up). On #12042 `timelineItems(last: 100)` returned the 47
 * oldest of 128 events with both page flags false and dropped the newest
 * maintainer `queue`.
 */

import { describe, expect, it } from 'vitest';

import { emptyMemory, type DoMemory } from '../../src/core/world.js';
import { isQueueLabelled } from '../../src/core/order.js';
import { readiness } from '../../src/core/readiness.js';
import type { GitHubClient } from '../../src/github/client.js';
import { RateLimitError } from '../../src/github/errors.js';
import { linkRel } from '../../src/github/http-util.js';
import {
  LabelProvenance,
  MAX_LABEL_EVENT_PAGES,
  MAX_LABEL_EVENT_REQUESTS_PER_TICK,
  graphqlHistoryComplete,
  type LabelEventCache,
} from '../../src/github/label-provenance.js';
import { readWorld, type CommandCursor } from '../../src/github/read-world.js';
import { admissionLabels, toPrState, type RawLabelEvent, type RawPr } from '../../src/github/read-world-query.js';
import { POLICY } from '../helpers.js';
import { API, REPO, harness, type FakeGitHub, type RecordedRequest } from '../github/fake-github.js';
import { rawPr, scriptRepo } from './github-fixture.js';

const NOW = Date.parse('2026-12-10T14:00:00Z');
const CURSOR = { since: NOW - 3_600_000, seen: [] };
const BASE = 'https://api.github.com';

type Kind = 'labeled' | 'unlabeled';
interface RestEvent {
  event: string;
  label?: { name: string };
  actor: { login: string } | null;
}

const rest = (event: Kind, login: string, name = 'queue'): RestEvent => ({ event, label: { name }, actor: { login } });
const noise = (n: number): RestEvent[] =>
  Array.from({ length: n }, (_, i) => (i % 3 === 2 ? { event: 'head_ref_force_pushed', actor: { login: 'dev' } } : rest(i % 2 ? 'unlabeled' : 'labeled', 'dev', 'area:viewer')));

const gql = (event: Kind, login: string, name = 'queue'): RawLabelEvent =>
  event === 'labeled' ? { __typename: 'LabeledEvent', label: { name }, actor: { login } } : { __typename: 'UnlabeledEvent', label: { name } };

/** A GraphQL slice: `nodes` returned out of `filteredCount` label events, both page flags false (as on #12042). */
function slice(filteredCount: number, nodes: Array<RawLabelEvent | null>): RawPr['timelineItems'] {
  return { filteredCount, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes };
}

type Heads = Record<string, { labelEvents?: LabelEventCache }>;

interface Resolved {
  labels: string[];
  unverified: boolean;
  heads: Heads;
}

/** One tick of `LabelProvenance` over `prs`: admit each, then resolve. */
async function tick(
  client: GitHubClient,
  prs: RawPr[],
  opts: { memory?: DoMemory; prior?: Heads; eligible?: RawPr[]; policy?: typeof POLICY } = {},
): Promise<Map<number, Resolved>> {
  const heads: Heads = Object.fromEntries(prs.map((pr) => [String(pr.number), {}]));
  const memory = opts.memory ?? emptyMemory();
  const provenance = new LabelProvenance({ client, api: API, policy: opts.policy ?? POLICY, memory, prior: opts.prior, heads, eligible: opts.eligible ?? prs });
  const states = prs.map((pr) => {
    const state = toPrState(pr);
    provenance.admit(pr, state);
    return state;
  });
  await provenance.resolve();
  return new Map(states.map((s) => [s.number, { labels: s.labels, unverified: s.queueLabelUnverified === true, heads }]));
}

async function labelsOf(client: GitHubClient, pr: RawPr, opts: Parameters<typeof tick>[2] = {}): Promise<string[]> {
  return (await tick(client, [pr], opts)).get(pr.number)!.labels;
}

/** Memory in which `pr` already has a queue entry. */
function queuedMemory(...numbers: number[]): DoMemory {
  const m = emptyMemory();
  for (const n of numbers) m.entries[String(n)] = { headSha: 'x', readySince: 1, admitted: true, admitDecisionId: null, ejectedHead: null };
  return m;
}

/** Serves `pages` (oldest first) at `/issues/<pr>/events` with GitHub's `Link` header. */
function serveEvents(gh: FakeGitHub, pr: number, pages: RestEvent[][]): void {
  const path = `${API}/issues/${pr}/events`;
  const url = (n: number) => `${BASE}${path}?per_page=100&page=${n}`;
  gh.on('GET', path, (req: RecordedRequest) => {
    const n = Number(new URL(req.url).searchParams.get('page') ?? '1');
    const links: string[] = [];
    if (n > 1) links.push(`<${url(n - 1)}>; rel="prev"`, `<${url(1)}>; rel="first"`);
    if (n < pages.length) links.push(`<${url(n + 1)}>; rel="next"`, `<${url(pages.length)}>; rel="last"`);
    const headers: Record<string, string> = links.length ? { link: links.join(', ') } : {};
    return { status: 200, body: pages[n - 1] ?? [], headers };
  });
}

function eventPages(gh: FakeGitHub, pr: number): number[] {
  return gh.calls('GET', `${API}/issues/${pr}/events`).map((c) => Number(new URL(c.url).searchParams.get('page') ?? '1'));
}

describe('graphqlHistoryComplete', () => {
  it('trusts only a slice that is provably the whole history', () => {
    const full = rawPr(1, { timelineItems: slice(1, [gql('labeled', 'louistrue')]) });
    expect(graphqlHistoryComplete(full, ['queue'])).toBe(true);
    // #12042: 47 of 128 returned, page flags both false.
    expect(graphqlHistoryComplete(rawPr(1, { timelineItems: slice(128, [gql('labeled', 'louistrue')]) }), ['queue'])).toBe(false);
    expect(graphqlHistoryComplete(rawPr(1, { timelineItems: { nodes: [gql('labeled', 'louistrue')] } }), ['queue'])).toBe(false);
    const prev = rawPr(1, { timelineItems: { filteredCount: 1, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [gql('labeled', 'louistrue')] } });
    expect(graphqlHistoryComplete(prev, ['queue'])).toBe(false);
    const next = rawPr(1, { timelineItems: { filteredCount: 1, pageInfo: { hasPreviousPage: false, hasNextPage: true }, nodes: [gql('labeled', 'louistrue')] } });
    expect(graphqlHistoryComplete(next, ['queue'])).toBe(false);
    expect(graphqlHistoryComplete(full, ['queue', 'alternate'])).toBe(false);
  });
});

describe('LabelProvenance', () => {
  it('uses a complete GraphQL history without any REST call', async () => {
    const { gh, client } = harness();
    const ok = rawPr(1, { timelineItems: slice(3, [gql('labeled', 'other'), gql('unlabeled', 'other'), gql('labeled', 'LouisTrue')]) });
    const bad = rawPr(2, { timelineItems: slice(3, [gql('labeled', 'louistrue'), gql('unlabeled', 'x'), gql('labeled', 'other-writer')]) });
    expect(await labelsOf(client, ok)).toEqual(['queue']);
    expect(await labelsOf(client, bad)).toEqual([]);
    expect(gh.requests).toEqual([]);
  });

  it('spends nothing on a PR without a queue label, even with a truncated history', async () => {
    const { gh, client } = harness();
    const pr = rawPr(1, { labels: { nodes: [{ name: 'queue:hold' }] }, timelineItems: slice(128, []) });
    expect(await labelsOf(client, pr)).toEqual(['queue:hold']);
    expect(gh.requests).toEqual([]);
  });

  it('denies an unauthorized relabel hidden in the dropped tail even when the retained prefix has a maintainer queue', async () => {
    const { gh, client } = harness();
    const prefix = [gql('labeled', 'louistrue'), ...Array.from({ length: 46 }, () => gql('labeled', 'dev', 'area:viewer'))];
    const pr = rawPr(7, { timelineItems: slice(128, prefix) });
    // GraphQL alone would admit: its newest `queue` event is the maintainer's.
    expect(graphqlHistoryComplete(pr, ['queue'])).toBe(false);
    serveEvents(gh, 7, [
      [rest('labeled', 'louistrue'), ...noise(99)],
      [...noise(25), rest('unlabeled', 'louistrue'), rest('labeled', 'other-writer'), ...noise(1)],
    ]);
    expect(await labelsOf(client, pr)).toEqual([]);
    expect(eventPages(gh, 7)).toEqual([1, 2]);
  });

  it('walks back from the last page along prev and stops once every applied queue label is resolved', async () => {
    const { gh, client } = harness();
    const pr = rawPr(3, {
      labels: { nodes: [{ name: 'queue' }, { name: 'alternate' }, { name: 'area:viewer' }] },
      timelineItems: slice(450, []),
    });
    serveEvents(gh, 3, [
      [rest('labeled', 'other-writer'), ...noise(99)],
      [...noise(99), rest('labeled', 'louistrue', 'alternate')],
      [rest('unlabeled', 'louistrue'), rest('labeled', 'louistrue'), ...noise(98)],
      noise(100),
      noise(50),
    ]);
    const policy = { ...POLICY, labels: { ...POLICY.labels, queue: ['queue', 'alternate'] } };
    expect(await labelsOf(client, pr, { policy })).toEqual(['queue', 'alternate', 'area:viewer']);
    // page one, then last (5) -> 4 -> 3 resolves `queue` -> 2 resolves `alternate`; page one is not re-read.
    expect(eventPages(gh, 3)).toEqual([1, 5, 4, 3, 2]);
  });

  it('reads a single-page history from page one alone', async () => {
    const { gh, client } = harness();
    const pr = rawPr(4, { timelineItems: slice(60, []) });
    serveEvents(gh, 4, [[rest('labeled', 'other-writer'), rest('unlabeled', 'other-writer'), rest('labeled', 'louistrue'), ...noise(10)]]);
    expect(await labelsOf(client, pr)).toEqual(['queue']);
    expect(eventPages(gh, 4)).toEqual([1]);
  });

  it('never sends a conditional request, so a stale page-one 304 cannot pose as the whole history (#13196)', async () => {
    const { gh, client } = harness();
    const pr = rawPr(9, { timelineItems: slice(128, [gql('labeled', 'louistrue')]) });
    const path = `${API}/issues/9/events`;
    const pageOne = [...noise(99), rest('labeled', 'louistrue')];
    let tail: RestEvent[] = [];
    gh.on('GET', path, (req: RecordedRequest) => {
      const n = Number(new URL(req.url).searchParams.get('page') ?? '1');
      // Page one's 100 events never change, so GitHub would answer its ETag with a bare 304 (no `Link`).
      if (n === 1 && req.headers['if-none-match'] === '"p1"') return { status: 304, headers: { etag: '"p1"' } };
      const headers: Record<string, string> = { etag: n === 1 ? '"p1"' : '"p2"' };
      const url = (k: number) => `${BASE}${path}?per_page=100&page=${k}`;
      if (n === 1 && tail.length) headers.link = `<${url(2)}>; rel="next", <${url(2)}>; rel="last"`;
      if (n === 2) headers.link = `<${url(1)}>; rel="prev", <${url(1)}>; rel="first"`;
      return { status: 200, body: n === 1 ? pageOne : tail, headers };
    });
    // Tick one: one page, the maintainer's `queue` is newest.
    expect(await labelsOf(client, pr)).toEqual(['queue']);
    // Tick two: an unauthorized relabel lands on a new page two.
    tail = [rest('unlabeled', 'other-writer'), rest('labeled', 'other-writer')];
    expect(await labelsOf(client, pr)).toEqual([]);
    expect(eventPages(gh, 9)).toEqual([1, 1, 2]);
    expect(gh.calls('GET', path).every((c) => c.headers['if-none-match'] === undefined)).toBe(true);
  });

  it('fails closed when the label is not resolved within the page cap', async () => {
    const { gh, client } = harness();
    const pr = rawPr(5, { timelineItems: slice(1500, []) });
    const pages = Array.from({ length: 15 }, () => noise(100));
    pages[0] = [rest('labeled', 'louistrue'), ...noise(99)];
    serveEvents(gh, 5, pages);
    expect(await labelsOf(client, pr)).toEqual([]);
    expect(eventPages(gh, 5)).toEqual([1, ...Array.from({ length: MAX_LABEL_EVENT_PAGES }, (_, i) => 15 - i)]);
  });

  it('fails closed on a REST error and never falls back to the truncated GraphQL slice', async () => {
    const { gh, client } = harness();
    const pr = rawPr(6, { timelineItems: slice(128, [gql('labeled', 'louistrue')]) });
    gh.on('GET', `${API}/issues/6/events`, { status: 404, body: { message: 'Not Found' } });
    expect(await labelsOf(client, pr)).toEqual([]);
    // An already queued PR keeps its place but is held as unverified, and nothing is cached.
    const held = (await tick(client, [pr], { memory: queuedMemory(6) })).get(6)!;
    expect(held).toMatchObject({ labels: ['queue'], unverified: true });
    expect(held.heads['6'].labelEvents).toBeUndefined();
    expect(readiness(Object.assign(toPrState(pr), { queueLabelUnverified: true }), POLICY)).toMatchObject({ ready: false, rule: 'label-provenance', pending: true });
  });

  it('fails closed when page one links next but names no last page', async () => {
    const { gh, client } = harness();
    const pr = rawPr(6, { timelineItems: slice(128, []) });
    gh.on('GET', `${API}/issues/6/events`, {
      status: 200,
      body: [rest('labeled', 'louistrue')],
      headers: { link: `<${BASE}${API}/issues/6/events?page=2>; rel="next"` },
    });
    expect(await labelsOf(client, pr)).toEqual([]);
    expect(eventPages(gh, 6)).toEqual([1]);
  });

  it('propagates rate limits', async () => {
    const limited = harness({ maxRateLimitWaitMs: 1000 });
    limited.gh.on('GET', `${API}/issues/8/events`, {
      status: 403,
      body: { message: 'API rate limit exceeded' },
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(limited.clock.now / 1000) + 3600) },
    });
    const pr = rawPr(8, { timelineItems: slice(128, []) });
    await expect(labelsOf(limited.client, pr)).rejects.toBeInstanceOf(RateLimitError);
  });
});

describe('LabelProvenance completeness, caching and budget (#13196)', () => {
  it('falls back to REST when a GraphQL node is null or unreadable, even with the counts matching (#13196)', async () => {
    const { gh, client } = harness();
    const withNull = rawPr(91, { timelineItems: slice(2, [gql('labeled', 'louistrue'), null]) });
    // GraphQL alone would admit on the stale maintainer event: the null may be the newer, unauthorized relabel.
    expect(admissionLabels(withNull, POLICY.labels.queue, POLICY.maintainers)).toEqual(['queue']);
    expect(graphqlHistoryComplete(withNull, ['queue'])).toBe(false);
    serveEvents(gh, 91, [[rest('labeled', 'louistrue'), rest('unlabeled', 'other-writer'), rest('labeled', 'other-writer')]]);
    expect(await labelsOf(client, withNull)).toEqual([]);
    expect(eventPages(gh, 91)).toEqual([1]);
    const nameless = rawPr(92, {
      timelineItems: slice(2, [gql('labeled', 'louistrue'), { __typename: 'UnlabeledEvent', label: null }]),
    });
    expect(graphqlHistoryComplete(nameless, ['queue'])).toBe(false);
  });

  it('compares nodes with filteredCount, not the unfiltered totalCount', async () => {
    const { gh, client } = harness();
    // #13186: totalCount 81 timeline items, filteredCount 11 label events, 11 nodes: complete, no REST.
    const nodes = [...Array.from({ length: 10 }, () => gql('labeled', 'dev', 'area:viewer')), gql('labeled', 'louistrue')];
    const complete = rawPr(13186, { timelineItems: { ...slice(11, nodes)!, totalCount: 81 } as RawPr['timelineItems'] });
    expect(graphqlHistoryComplete(complete, ['queue'])).toBe(true);
    expect(await labelsOf(client, complete)).toEqual(['queue']);
    expect(gh.requests).toEqual([]);
    // filteredCount 56 but 47 nodes (#12042): REST decides.
    const truncated = rawPr(12042, { timelineItems: { ...slice(56, nodes)!, totalCount: 130 } as RawPr['timelineItems'] });
    serveEvents(gh, 12042, [[rest('labeled', 'louistrue'), rest('unlabeled', 'louistrue'), rest('labeled', 'other-writer')]]);
    expect(await labelsOf(client, truncated)).toEqual([]);
    expect(eventPages(gh, 12042)).toEqual([1]);
  });

  it('leaves the PR unresolved when the "last" page links onwards: events landed after page one was read', async () => {
    const { gh, client } = harness();
    const pr = rawPr(21, { timelineItems: slice(128, []) });
    const path = `${API}/issues/21/events`;
    const url = (k: number) => `${BASE}${path}?per_page=100&page=${k}`;
    gh.on('GET', path, (req: RecordedRequest) => {
      const n = Number(new URL(req.url).searchParams.get('page') ?? '1');
      if (n === 1) return { status: 200, body: noise(100), headers: { link: `<${url(2)}>; rel="next", <${url(2)}>; rel="last"` } };
      // Page two filled up and page three appeared, holding the newest (unauthorized) relabel.
      return { status: 200, body: [...noise(99), rest('labeled', 'louistrue')], headers: { link: `<${url(1)}>; rel="prev", <${url(3)}>; rel="next", <${url(3)}>; rel="last"` } };
    });
    const r = (await tick(client, [pr], { memory: queuedMemory(21) })).get(21)!;
    expect(r).toMatchObject({ labels: ['queue'], unverified: true });
    expect(r.heads['21'].labelEvents).toBeUndefined();
    expect(eventPages(gh, 21)).toEqual([1, 2]);
    expect(await labelsOf(client, pr)).toEqual([]);
  });

  it('reuses a verified verdict while the label event count is unchanged, and rereads once it moves', async () => {
    const { gh, client } = harness();
    serveEvents(gh, 22, [noise(100), [rest('labeled', 'louistrue')]]);
    const pr = rawPr(22, { timelineItems: slice(128, []) });
    const first = (await tick(client, [pr])).get(22)!;
    expect(first.labels).toEqual(['queue']);
    expect(first.heads['22'].labelEvents).toEqual({ count: 128, latest: { queue: 'louistrue' } });
    const second = (await tick(client, [pr], { prior: first.heads })).get(22)!;
    expect(second.labels).toEqual(['queue']);
    expect(second.heads['22'].labelEvents).toEqual(first.heads['22'].labelEvents);
    expect(eventPages(gh, 22)).toEqual([1, 2]);
    // Two new label events: the cache no longer applies.
    const moved = rawPr(22, { timelineItems: slice(130, []) });
    expect((await tick(client, [moved], { prior: first.heads })).get(22)!.labels).toEqual(['queue']);
    expect(eventPages(gh, 22)).toEqual([1, 2, 1, 2]);
  });

  it('records and reuses a queue label named __proto__ as an own key (#13196)', async () => {
    const { gh, client } = harness();
    const policy = { ...POLICY, labels: { ...POLICY.labels, queue: ['__proto__'] } };
    serveEvents(gh, 24, [noise(100), [rest('labeled', 'louistrue', '__proto__')]]);
    const pr = rawPr(24, { labels: { nodes: [{ name: '__proto__' }] }, timelineItems: slice(128, []) });
    const first = (await tick(client, [pr], { policy })).get(24)!;
    expect(first.labels).toEqual(['__proto__']);
    const cache = first.heads['24'].labelEvents!;
    expect(Object.hasOwn(cache.latest, '__proto__')).toBe(true);
    expect(cache.latest['__proto__']).toBe('louistrue');
    // Through storage (JSON) and back, the cached verdict still applies: no new request.
    const prior = JSON.parse(JSON.stringify(first.heads)) as Heads;
    const sent = gh.requests.length;
    expect((await tick(client, [pr], { policy, prior })).get(24)!.labels).toEqual(['__proto__']);
    expect(gh.requests.length).toBe(sent);
    // A cache without that own key (only an inherited one) does not count as verified.
    const other = rawPr(25, { labels: { nodes: [{ name: '__proto__' }] }, timelineItems: slice(128, []) });
    const inherited = { '25': { labelEvents: { count: 128, latest: {} } } } as Heads;
    serveEvents(gh, 25, [[rest('labeled', 'other-writer', '__proto__')]]);
    expect((await tick(client, [other], { policy, prior: inherited })).get(25)!.labels).toEqual([]);
    expect(eventPages(gh, 25)).toEqual([1]);
  });

  it('caches a page-cap denial so an unresolvable history is not reread every tick', async () => {
    const { gh, client } = harness();
    serveEvents(gh, 23, Array.from({ length: 15 }, () => noise(100)));
    const pr = rawPr(23, { timelineItems: slice(1500, []) });
    const first = (await tick(client, [pr])).get(23)!;
    expect(first.labels).toEqual([]);
    expect(first.heads['23'].labelEvents).toEqual({ count: 1500, latest: { queue: null } });
    const sent = gh.requests.length;
    expect((await tick(client, [pr], { prior: first.heads })).get(23)!.labels).toEqual([]);
    expect(gh.requests.length).toBe(sent);
  });

  it('caps REST requests per tick and resolves active batch members first', async () => {
    const { gh, client } = harness();
    const prs = Array.from({ length: 15 }, (_, i) => rawPr(30 + i, { timelineItems: slice(128, []) }));
    for (const pr of prs) serveEvents(gh, pr.number, [noise(100), [rest('labeled', 'louistrue')]]);
    const memory = emptyMemory();
    memory.batches = [{ id: 'b', ref: 'queue/main/b', baseSha: 'm', status: 'testing', entries: [{ pr: 44, headSha: 'x', tree: 't', merged: false }], refSha: 'r', createdAt: 0, testingSince: 0, singleton: false, conflict: null }];
    const out = await tick(client, prs, { memory });
    expect(gh.requests).toHaveLength(MAX_LABEL_EVENT_REQUESTS_PER_TICK);
    const verified = [...out.values()].filter((r) => r.labels.includes('queue') && !r.unverified);
    expect(verified).toHaveLength(MAX_LABEL_EVENT_REQUESTS_PER_TICK / 2);
    expect(out.get(44)).toMatchObject({ labels: ['queue'], unverified: false });
    // The deferred PR without a queue entry is not admitted (and it is not batched).
    expect(out.get(43)).toMatchObject({ labels: [], unverified: false });
    expect(out.get(43)!.heads['43'].labelEvents).toBeUndefined();
  });

  it('sends each label-event read once: a 500 leaves the PR unresolved without touching the reserve (#13196)', async () => {
    // Page one fails with 11 requests left.
    const one = harness({ requestBudget: 11 });
    one.gh.on('GET', `${API}/issues/81/events`, { status: 500, body: { message: 'Server Error' } });
    const pr81 = rawPr(81, { timelineItems: slice(128, []) });
    const r81 = (await tick(one.client, [pr81], { memory: queuedMemory(81) })).get(81)!;
    expect(one.gh.requests).toHaveLength(1);
    expect(one.client.remainingBudget).toBe(10);
    expect(r81).toMatchObject({ labels: ['queue'], unverified: true });
    expect(r81.heads['81'].labelEvents).toBeUndefined();

    // A later page fails with 11 requests left.
    const later = harness({ requestBudget: 12 });
    const path = `${API}/issues/82/events`;
    later.gh.on('GET', path, (req: RecordedRequest) =>
      new URL(req.url).searchParams.get('page') === '2'
        ? { status: 500, body: { message: 'Server Error' } }
        : { status: 200, body: noise(100), headers: { link: `<${BASE}${path}?per_page=100&page=2>; rel="next", <${BASE}${path}?per_page=100&page=2>; rel="last"` } },
    );
    const pr82 = rawPr(82, { timelineItems: slice(128, []) });
    const r82 = (await tick(later.client, [pr82])).get(82)!;
    expect(eventPages(later.gh, 82)).toEqual([1, 2]);
    expect(later.client.remainingBudget).toBe(10);
    expect(r82).toMatchObject({ labels: [], unverified: false });
    expect(r82.heads['82'].labelEvents).toBeUndefined();
  });

  it('never spends the queue-action reserve', async () => {
    const { gh, client } = harness({ requestBudget: 13 });
    const prs = [rawPr(51, { timelineItems: slice(128, []) }), rawPr(52, { timelineItems: slice(128, []) })];
    for (const pr of prs) serveEvents(gh, pr.number, [noise(100), [rest('labeled', 'louistrue')]]);
    const out = await tick(client, prs, { memory: queuedMemory(52) });
    expect(client.remainingBudget).toBe(10);
    expect(out.get(51)).toMatchObject({ labels: ['queue'], unverified: false });
    expect(out.get(52)).toMatchObject({ labels: ['queue'], unverified: true });
    expect(eventPages(gh, 52)).toEqual([1]);
  });

  it('spends nothing on readiness-ineligible PRs: a queued one is held unverified, any other loses the label', async () => {
    const { gh, client } = harness();
    const prs = [rawPr(61, { isDraft: true, timelineItems: slice(128, []) }), rawPr(62, { isDraft: true, timelineItems: slice(128, []) })];
    const out = await tick(client, prs, { memory: queuedMemory(61), eligible: [] });
    expect(gh.requests).toEqual([]);
    expect(out.get(61)).toMatchObject({ labels: ['queue'], unverified: true });
    expect(out.get(62)).toMatchObject({ labels: [], unverified: false });
  });
});

describe('readWorld label provenance budget (#13196)', () => {
  it('keeps the essential reads under a tight budget and verifies deferred PRs over later ticks', async () => {
    const truncated = Array.from({ length: 6 }, (_, i) => rawPr(70 + i, { timelineItems: slice(128, []) }));
    const memory = queuedMemory(...truncated.map((pr) => pr.number));
    // The same read with complete histories measures the essential requests.
    const quiet = harness();
    scriptRepo(quiet.gh, { prs: truncated.map((pr) => rawPr(pr.number)) });
    const essential = (await readWorld({ client: quiet.client, repo: REPO, memory, now: NOW, cursor: CURSOR })).requests;

    const { gh, client } = harness({ requestBudget: essential + 10 + 4 });
    scriptRepo(gh, { prs: truncated });
    for (const pr of truncated) serveEvents(gh, pr.number, [noise(100), [rest('labeled', 'louistrue')]]);
    let cursor: CommandCursor = CURSOR;
    const verifiedPerTick: number[] = [];
    for (let t = 0; t < 3; t++) {
      client.beginTick();
      const read = await readWorld({ client, repo: REPO, memory, now: NOW, cursor });
      expect(read.world.switches).toEqual({ queueEnabled: false, grokKill: 'off' });
      expect(client.remainingBudget).toBeGreaterThanOrEqual(10);
      for (const pr of read.world.prs) {
        // A deferred PR keeps its place, but readiness never lets it through.
        expect(isQueueLabelled(pr, read.world.policy)).toBe(true);
        if (pr.queueLabelUnverified) expect(readiness(pr, read.world.policy)).toMatchObject({ rule: 'label-provenance', pending: true });
      }
      verifiedPerTick.push(read.world.prs.filter((pr) => !pr.queueLabelUnverified).length);
      cursor = { ...cursor, heads: read.heads };
    }
    expect(verifiedPerTick).toEqual([2, 4, 6]);
  });


  it('admits #12042: the maintainer queue sits in the tail GraphQL dropped (47 of 128, page flags false)', async () => {
    const { gh, client } = harness();
    // As on #12042: the retained prefix ends with the label's removal (the ejection), and the maintainer's re-label is only in the dropped tail.
    const prefix = [gql('labeled', 'louistrue'), gql('unlabeled', 'grok-bot'), ...Array.from({ length: 45 }, () => gql('labeled', 'dev', 'area:viewer'))];
    const truncated = rawPr(12042, { timelineItems: slice(128, prefix) });
    // The GraphQL slice alone must deny, so only the REST tail can admit.
    expect(admissionLabels(truncated, POLICY.labels.queue, POLICY.maintainers)).toEqual([]);
    scriptRepo(gh, { prs: [truncated, rawPr(13017)] });
    serveEvents(gh, 12042, [noise(100), [...noise(19), rest('unlabeled', 'grok-bot'), rest('labeled', 'louistrue'), ...noise(7)]]);
    const { world } = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(world.prs.filter((pr) => isQueueLabelled(pr, world.policy)).map((pr) => pr.number)).toEqual([12042, 13017]);
    expect(eventPages(gh, 12042)).toEqual([1, 2]);
    // A complete GraphQL history costs no REST call.
    expect(eventPages(gh, 13017)).toEqual([]);
  });
});

describe('release PR admission (automation-applied queue label)', () => {
  // Release automation labels the version PR as `github-actions` (#13017, 2026-12-13 22:47 UTC).
  const botLabel = slice(1, [gql('labeled', 'github-actions')]);
  type Commit = NonNullable<RawPr['commits']['nodes'][number]>;
  const HEAD = rawPr(13017).headRefOid;
  const commit = (oid: string, over: Partial<NonNullable<Commit['commit']>> = {}): Commit => ({
    commit: {
      oid,
      message: 'chore: version packages',
      author: { user: { login: 'ifc-lite-release-bot' } },
      signature: { isValid: true, wasSignedByGitHub: true },
      ...over,
    },
  });
  const versionCommit = commit(HEAD);
  const release = (over: Partial<RawPr> = {}): RawPr =>
    rawPr(13017, {
      headRefName: 'changeset-release/main',
      author: { login: 'ifc-lite-release-bot' },
      commits: { totalCount: 1, nodes: [versionCommit] },
      timelineItems: botLabel,
      ...over,
    });
  /** The tip stays the valid head commit, so only `earlier` can fail the check. */
  const withEarlier = (earlier: Commit): Partial<RawPr> => ({ commits: { totalCount: 2, nodes: [earlier, versionCommit] } });

  it('refuses a bot-applied queue label on a non-release PR', async () => {
    const { gh, client } = harness();
    const pr = rawPr(41, { author: { login: 'ifc-lite-release-bot' }, timelineItems: botLabel });
    expect(await labelsOf(client, pr)).toEqual([]);
    expect(gh.requests).toEqual([]);
  });

  // Each case changes one thing from the admitted release PR.
  it.each<[string, Partial<RawPr>]>([
    ['another author', { author: { login: 'dev' } }],
    ['an author login with a [bot] suffix', { author: { login: 'ifc-lite-release-bot[bot]' } }],
    ['no author', { author: null }],
    ['a fork', { isCrossRepository: true }],
    ['no repo identity', { isCrossRepository: undefined as unknown as boolean }],
    ['another changeset-release branch', { headRefName: 'changeset-release/experiment' }],
    ['another base', { baseRefName: 'next' }],
    ['no base', { baseRefName: undefined }],
    ['an earlier commit by another author', withEarlier(commit('d'.repeat(40), { author: { user: { login: 'dev' } } }))],
    ['an earlier commit with an invalid signature', withEarlier(commit('e'.repeat(40), { signature: { isValid: false, wasSignedByGitHub: true } }))],
    ['an earlier commit not signed by GitHub', withEarlier(commit('f'.repeat(40), { signature: { isValid: true, wasSignedByGitHub: false } }))],
    ['an earlier unsigned commit', withEarlier(commit('a'.repeat(40), { signature: null }))],
    ['a head commit by another author', { commits: { totalCount: 1, nodes: [commit(HEAD, { author: { user: { login: 'dev' } } })] } }],
    ['a head commit not signed by GitHub', { commits: { totalCount: 1, nodes: [commit(HEAD, { signature: { isValid: true, wasSignedByGitHub: false } })] } }],
    ['a signed release commit that is not the head', { commits: { totalCount: 1, nodes: [commit('b'.repeat(40))] } }],
    ['a commit with no id', { commits: { totalCount: 1, nodes: [commit(undefined as unknown as string)] } }],
    // GitHub can return a null node: the rule cannot verify it, so it refuses (#13681).
    ['a null commit node (#13681)', { commits: { totalCount: 2, nodes: [null, versionCommit] } }],
    ['a node with no commit (#13681)', { commits: { totalCount: 2, nodes: [{ commit: null }, versionCommit] } }],
    ['a null commit node after the head (#13681)', { commits: { totalCount: 2, nodes: [versionCommit, null] } }],
    ['a node with no commit after the head (#13681)', { commits: { totalCount: 2, nodes: [versionCommit, { commit: null }] } }],
    // Missing ids must fail closed (#13672 review).
    ['an earlier commit with no id', withEarlier(commit(undefined as unknown as string))],
    ['no head id and a commit with no id', { headRefOid: undefined as unknown as string, commits: { totalCount: 1, nodes: [commit(undefined as unknown as string)] } }],
    ['an empty head id and an empty commit id', { headRefOid: '', commits: { totalCount: 1, nodes: [commit('')] } }],
    ['more than 50 commits', { commits: { totalCount: 51, nodes: [versionCommit] } }],
    ['no commit count', { commits: { nodes: [versionCommit] } }],
    ['no commits', { commits: { totalCount: 0, nodes: [] } }],
  ])('refuses the release PR with %s', async (_, over) => {
    const { client } = harness();
    expect(await labelsOf(client, release(over))).toEqual([]);
  });

  it('finds the head by id, not by its place in the commit list (#13672)', async () => {
    const { client } = harness();
    const older = commit('c'.repeat(40));
    expect(await labelsOf(client, release({ commits: { totalCount: 2, nodes: [versionCommit, older] } }))).toEqual(['queue']);
    expect(await labelsOf(client, release({ commits: { totalCount: 2, nodes: [older, versionCommit] } }))).toEqual(['queue']);
  });

  it('matches the release login case-insensitively', async () => {
    const { client } = harness();
    const upper = commit(HEAD, { author: { user: { login: 'IFC-Lite-Release-Bot' } } });
    const pr = release({ author: { login: 'IFC-Lite-Release-Bot' }, commits: { totalCount: 1, nodes: [upper] } });
    expect(await labelsOf(client, pr)).toEqual(['queue']);
  });

  it('admits the release PR with a bot-applied label, reading no label history', async () => {
    const { gh, client } = harness();
    expect(await labelsOf(client, release())).toEqual(['queue']);
    // #13017's shape: 281 label events, the GraphQL slice incomplete and REST unable to reach the newest.
    const long = release({ timelineItems: slice(281, [gql('labeled', 'github-actions')]) });
    const r = (await tick(client, [long], { memory: queuedMemory(13017) })).get(13017)!;
    expect(r.labels).toEqual(['queue']);
    expect(r.unverified).toBe(false);
    expect(gh.requests).toEqual([]);
  });
});

describe('linkRel', () => {
  const header = `<${BASE}/x?page=2>; rel="next", <${BASE}/x?page=9>; rel="last", <${BASE}/x?page=1>; rel="prev first"`;
  it('reads each relation and rejects links outside the API origin', () => {
    expect(linkRel(header, 'next', BASE)).toBe(`${BASE}/x?page=2`);
    expect(linkRel(header, 'last', BASE)).toBe(`${BASE}/x?page=9`);
    expect(linkRel(header, 'prev', BASE)).toBe(`${BASE}/x?page=1`);
    expect(linkRel(header, 'first', BASE)).toBe(`${BASE}/x?page=1`);
    expect(linkRel(null, 'last', BASE)).toBeUndefined();
    expect(linkRel('<https://evil.example/x>; rel="last"', 'last', BASE)).toBeUndefined();
    expect(linkRel('<https://api.github.com.evil.example/x>; rel="last"', 'last', BASE)).toBeUndefined();
  });
});

describe('a null label node (#13700)', () => {
  const partial = () => rawPr(1, { labels: { nodes: [null, { name: 'queue' }] } });

  it('never verifies a partial label list: an unread label may be the hold label', async () => {
    const { client } = harness();
    expect((await tick(client, [partial()])).get(1)).toMatchObject({ labels: [], unverified: false });
  });

  it('marks a queue entry unverified even when the null node may be its queue label (the planner holds it as readIncomplete)', async () => {
    const { client } = harness();
    const pr = rawPr(1, { labels: { nodes: [null] } });
    expect((await tick(client, [pr], { memory: queuedMemory(1) })).get(1)).toMatchObject({ labels: [], unverified: true });
  });

  it('keeps a queue entry\'s readable labels and holds it pending', async () => {
    const { client } = harness();
    const r = (await tick(client, [partial()], { memory: queuedMemory(1) })).get(1)!;
    expect(r).toMatchObject({ labels: ['queue'], unverified: true });
  });
});
