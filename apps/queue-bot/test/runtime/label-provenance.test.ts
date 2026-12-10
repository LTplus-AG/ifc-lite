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

import { emptyMemory } from '../../src/core/world.js';
import { isQueueLabelled } from '../../src/core/order.js';
import { BudgetExceededError, RateLimitError } from '../../src/github/errors.js';
import { linkRel } from '../../src/github/http-util.js';
import { MAX_LABEL_EVENT_PAGES, graphqlHistoryComplete, resolveAdmissionLabels } from '../../src/github/label-provenance.js';
import { readWorld } from '../../src/github/read-world.js';
import { admissionLabels, type RawLabelEvent, type RawPr } from '../../src/github/read-world-query.js';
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

/** A GraphQL slice: `nodes` returned out of `totalCount`, both page flags false (as on #12042). */
function slice(totalCount: number, nodes: RawLabelEvent[]): RawPr['timelineItems'] {
  return { totalCount, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes };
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
    const prev = rawPr(1, { timelineItems: { totalCount: 1, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [gql('labeled', 'louistrue')] } });
    expect(graphqlHistoryComplete(prev, ['queue'])).toBe(false);
    const next = rawPr(1, { timelineItems: { totalCount: 1, pageInfo: { hasPreviousPage: false, hasNextPage: true }, nodes: [gql('labeled', 'louistrue')] } });
    expect(graphqlHistoryComplete(next, ['queue'])).toBe(false);
    expect(graphqlHistoryComplete(full, ['queue', 'mergify-trial'])).toBe(false);
  });
});

describe('resolveAdmissionLabels', () => {
  it('uses a complete GraphQL history without any REST call', async () => {
    const { gh, client } = harness();
    const ok = rawPr(1, { timelineItems: slice(3, [gql('labeled', 'other'), gql('unlabeled', 'other'), gql('labeled', 'LouisTrue')]) });
    const bad = rawPr(2, { timelineItems: slice(3, [gql('labeled', 'louistrue'), gql('unlabeled', 'x'), gql('labeled', 'other-writer')]) });
    expect(await resolveAdmissionLabels(client, API, ok, POLICY)).toEqual(['queue']);
    expect(await resolveAdmissionLabels(client, API, bad, POLICY)).toEqual([]);
    expect(gh.requests).toEqual([]);
  });

  it('spends nothing on a PR without a queue label, even with a truncated history', async () => {
    const { gh, client } = harness();
    const pr = rawPr(1, { labels: { nodes: [{ name: 'queue:hold' }] }, timelineItems: slice(128, []) });
    expect(await resolveAdmissionLabels(client, API, pr, POLICY)).toEqual(['queue:hold']);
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
    expect(await resolveAdmissionLabels(client, API, pr, POLICY)).toEqual([]);
    expect(eventPages(gh, 7)).toEqual([1, 2]);
  });

  it('walks back from the last page along prev and stops once every applied queue label is resolved', async () => {
    const { gh, client } = harness();
    const pr = rawPr(3, {
      labels: { nodes: [{ name: 'queue' }, { name: 'mergify-trial' }, { name: 'area:viewer' }] },
      timelineItems: slice(450, []),
    });
    serveEvents(gh, 3, [
      [rest('labeled', 'other-writer'), ...noise(99)],
      [...noise(99), rest('labeled', 'louistrue', 'mergify-trial')],
      [rest('unlabeled', 'louistrue'), rest('labeled', 'louistrue'), ...noise(98)],
      noise(100),
      noise(50),
    ]);
    expect(await resolveAdmissionLabels(client, API, pr, POLICY)).toEqual(['queue', 'mergify-trial', 'area:viewer']);
    // page one, then last (5) -> 4 -> 3 resolves `queue` -> 2 resolves `mergify-trial`; page one is not re-read.
    expect(eventPages(gh, 3)).toEqual([1, 5, 4, 3, 2]);
  });

  it('reads a single-page history from page one alone', async () => {
    const { gh, client } = harness();
    const pr = rawPr(4, { timelineItems: slice(60, []) });
    serveEvents(gh, 4, [[rest('labeled', 'other-writer'), rest('unlabeled', 'other-writer'), rest('labeled', 'louistrue'), ...noise(10)]]);
    expect(await resolveAdmissionLabels(client, API, pr, POLICY)).toEqual(['queue']);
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
    expect(await resolveAdmissionLabels(client, API, pr, POLICY)).toEqual(['queue']);
    // Tick two: an unauthorized relabel lands on a new page two.
    tail = [rest('unlabeled', 'other-writer'), rest('labeled', 'other-writer')];
    expect(await resolveAdmissionLabels(client, API, pr, POLICY)).toEqual([]);
    expect(eventPages(gh, 9)).toEqual([1, 1, 2]);
    expect(gh.calls('GET', path).every((c) => c.headers['if-none-match'] === undefined)).toBe(true);
  });

  it('fails closed when the label is not resolved within the page cap', async () => {
    const { gh, client } = harness();
    const pr = rawPr(5, { timelineItems: slice(1500, []) });
    const pages = Array.from({ length: 15 }, () => noise(100));
    pages[0] = [rest('labeled', 'louistrue'), ...noise(99)];
    serveEvents(gh, 5, pages);
    expect(await resolveAdmissionLabels(client, API, pr, POLICY)).toEqual([]);
    expect(eventPages(gh, 5)).toEqual([1, ...Array.from({ length: MAX_LABEL_EVENT_PAGES }, (_, i) => 15 - i)]);
  });

  it('fails closed on a REST error and never falls back to the truncated GraphQL slice', async () => {
    const { gh, client } = harness();
    const pr = rawPr(6, { timelineItems: slice(128, [gql('labeled', 'louistrue')]) });
    gh.on('GET', `${API}/issues/6/events`, { status: 404, body: { message: 'Not Found' } });
    expect(await resolveAdmissionLabels(client, API, pr, POLICY)).toEqual([]);
  });

  it('fails closed when page one links next but names no last page', async () => {
    const { gh, client } = harness();
    const pr = rawPr(6, { timelineItems: slice(128, []) });
    gh.on('GET', `${API}/issues/6/events`, {
      status: 200,
      body: [rest('labeled', 'louistrue')],
      headers: { link: `<${BASE}${API}/issues/6/events?page=2>; rel="next"` },
    });
    expect(await resolveAdmissionLabels(client, API, pr, POLICY)).toEqual([]);
    expect(eventPages(gh, 6)).toEqual([1]);
  });

  it('propagates rate limits and the request budget instead of denying', async () => {
    const limited = harness({ maxRateLimitWaitMs: 1000 });
    limited.gh.on('GET', `${API}/issues/8/events`, {
      status: 403,
      body: { message: 'API rate limit exceeded' },
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(limited.clock.now / 1000) + 3600) },
    });
    const pr = rawPr(8, { timelineItems: slice(128, []) });
    await expect(resolveAdmissionLabels(limited.client, API, pr, POLICY)).rejects.toBeInstanceOf(RateLimitError);

    const budget = harness({ requestBudget: 1 });
    serveEvents(budget.gh, 8, [noise(100), [rest('labeled', 'louistrue')]]);
    await expect(resolveAdmissionLabels(budget.client, API, pr, POLICY)).rejects.toBeInstanceOf(BudgetExceededError);
  });
});

describe('readWorld label provenance', () => {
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
