/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { RateLimitError } from '../../src/github/errors.js';
import { emptyMemory } from '../../src/core/world.js';
import { readiness } from '../../src/core/readiness.js';
import { readWorld, type CommandCursor } from '../../src/github/read-world.js';
import type { RawPr } from '../../src/github/read-world-query.js';
import { harness, REPO, type FakeResponse } from '../github/fake-github.js';
import { rawPr, scriptRepo } from './github-fixture.js';

function page(start: number, count: number, totalCount = 117, open = 0): RawPr['reviewThreads'] {
  return {
    totalCount,
    pageInfo: { hasNextPage: start + count < totalCount, endCursor: String(start + count) },
    nodes: Array.from({ length: count }, (_, i) => ({ id: String(start + i), isResolved: i >= open })),
  };
}

const pr = rawPr(13169, { reviewThreads: page(0, 100) });

function response(reviewThreads: RawPr['reviewThreads'], headRefOid = pr.headRefOid, prefix = Array.from(
  { length: Math.floor(Number(reviewThreads.nodes[0]?.id) / 100) },
  (_, i) => page(i * 100, 100, reviewThreads.totalCount),
)): FakeResponse {
  const aliases = Object.fromEntries(prefix.map((v, i) => [`prior${i}`, v]));
  return { status: 200, body: { data: { repository: { pullRequest: { headRefOid, reviewThreads, ...aliases } } } } };
}

async function read(first: RawPr, pages: FakeResponse[], budget = 200, older: RawPr[] = []) {
  const { gh, client } = harness();
  client.beginTick(budget);
  const pullRequests = { nodes: [first, rawPr(2), ...older], pageInfo: { hasNextPage: false } };
  gh.on('POST', '/graphql', { status: 200, body: { data: { repository: { pullRequests } } } }, ...pages);
  scriptRepo(gh);
  const { world } = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: Date.now(), cursor: { since: 0, seen: [] } });
  for (const other of older) expect(readiness(world.prs.find((p) => p.number === other.number)!, world.policy).ready).toBe(false);
  const target = world.prs.find((p) => p.number === first.number)!;
  expect(readiness(world.prs[0], world.policy).ready).toBe(true);
  return {
    verdict: readiness(target, world.policy),
    ready: readiness(target, world.policy).ready,
    open: target.unresolvedThreads,
    requests: gh.calls('POST', '/graphql').slice(1).map((req) => (req.body as { variables: object }).variables),
  };
}

function paginatedTicks(nodes: RawPr[]) {
  let heads: CommandCursor['heads'];
  let now = 0;
  return async (reopen?: number) => {
    const { gh, client } = harness();
    const requests: number[] = [];
    gh.on('POST', '/graphql', ({ body }) => {
      const { variables } = body as { variables: { number?: number; after: string } };
      if (!variables.number) return { status: 200, body: { data: { repository: {
        pullRequests: { nodes, pageInfo: { hasNextPage: false } },
      } } } };
      const target = nodes.find(p => p.number === variables.number)!;
      requests.push(target.number);
      const start = Number(variables.after);
      const total = target.reviewThreads.totalCount;
      const prefix = Array.from({ length: start / 100 }, (_, i) =>
        page(i * 100, 100, total, i === 1 && target.number === reopen ? 1 : 0));
      return response(page(start, Math.min(100, total - start), total), target.headRefOid, prefix);
    });
    scriptRepo(gh);
    const result = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: ++now, cursor: { since: 0, seen: [], heads } });
    heads = result.heads;
    const ready = result.world.prs.filter(p => readiness(p, result.world.policy).ready).map(p => p.number);
    return { ready, requests };
  };
}

describe('review thread pagination (#13169)', () => {
  it('admits 117 resolved threads after reading the final 17 for this PR', async () => {
    const result = await read(pr, [response(page(100, 17))]);
    expect(result.ready).toBe(true);
    expect(result.requests).toEqual([{ owner: REPO.owner, name: REPO.repo, number: 13169, after: '100' }]);
  });

  // CodeRabbit on #13704: a null thread on a follow-up page holds the PR like one on the first page.
  it.each([['the final page', 0], ['a rechecked earlier page', 1]])('marks the PR read in part for a null thread on %s (#13700)', async (_, at) => {
    const pages = [page(0, 100), page(100, 17)];
    pages[at] = { ...pages[at], nodes: [null, ...pages[at].nodes.slice(1)] };
    const result = await read(pr, [response(pages[1], pr.headRefOid, [pages[0]])]);
    expect(result.verdict).toMatchObject({ rule: 'read-incomplete', pending: true });
  });

  it('rechecks earlier pages for threads reopened before the final page resolved (#13354)', async () => {
    const last = page(100, 17);
    const moved = { ...pr.reviewThreads, pageInfo: { hasNextPage: true, endCursor: 'shifted' } };
    expect(await read(pr, [response(last, pr.headRefOid, [moved])])).toMatchObject({ verdict: { pending: true } });
    const reopened = response(last, pr.headRefOid, [page(0, 100, 117, 1)]);
    expect(await read(pr, [reopened])).toMatchObject({ ready: false, open: 1, verdict: { pending: false } });
    expect(await read(pr, [response(last, pr.headRefOid, [])])).toMatchObject({ verdict: { pending: true } });
    const first = { ...pr, reviewThreads: page(0, 100, 203) };
    const changed = response(page(200, 3, 203), pr.headRefOid, [page(0, 100, 203), page(100, 100, 203, 1)]);
    expect(await read(first, [response(page(100, 100, 203)), changed])).toMatchObject({ ready: false, open: 1 });
  });

  it('keeps review budget for ready PRs behind ten blocked PRs (#13354)', async () => {
    const blocked = Array.from({ length: 10 }, (_, i) => rawPr(i + 3, {
      reviewThreads: page(0, 100), reviewDecision: 'CHANGES_REQUESTED',
    }));
    expect(await read(pr, [response(page(100, 17))], 200, blocked)).toMatchObject({
      ready: true, requests: [{ number: 13169 }],
    });
  });

  it('advances multiple cursors and preserves actual open threads', async () => {
    const first = { ...pr, reviewThreads: page(0, 100, 203) };
    const result = await read(first, [response(page(100, 100, 203)), response(page(200, 3, 203, 2))]);
    expect(result).toMatchObject({ ready: false, open: 2, requests: [{ after: '100' }, { after: '200' }] });
  });

  it('leaves short, already blocked, held and draft PRs alone', async () => {
    expect(await read(rawPr(13169), [])).toMatchObject({ ready: true, requests: [] });
    for (const first of [
      { ...pr, reviewThreads: page(0, 100, 117, 3) },
      { ...pr, isDraft: true },
      { ...pr, labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] } },
    ]) expect(await read(first, [])).toMatchObject({ ready: false, requests: [] });
  });

  it('rejects a truncated first page even if GitHub reports no next page', async () => {
    const first = { ...pr.reviewThreads, pageInfo: { hasNextPage: false, endCursor: null } };
    expect(await read({ ...pr, reviewThreads: first }, [])).toMatchObject({ ready: false, requests: [] });
  });

  it.each([
    { status: 403, headers: { 'retry-after': '60' }, body: { message: 'secondary rate limit' }, wait: 60000 },
    { status: 200, body: { errors: [{ message: 'You have exceeded a secondary rate limit.' }] }, wait: 60000 },
    ...[403, 429].map(status => ({
      status, headers: { 'x-ratelimit-remaining': '42' }, wait: 60000,
      body: { errors: [{ type: 'RATE_LIMITED', message: 'You have exceeded a secondary rate limit.' }] },
    })),
    { status: 200, headers: { 'retry-after': '83' }, body: {
      data: { repository: null }, errors: [{ message: 'partial' }, { type: 'RATE_LIMITED' }],
    }, wait: 83000 },
    { status: 200, body: { errors: [{ extensions: { code: 'RATE_LIMITED' } }] }, wait: 60000 },
    { status: 200, body: { errors: [{ type: 'ABUSE_DETECTED' }] }, wait: 60000 },
    { status: 200, body: { errors: [{ extensions: { code: 'ABUSE_DETECTED' } }] }, wait: 60000 },
    { status: 200, body: { errors: [{ message: 'You have triggered an abuse detection mechanism' }] }, wait: 60000 },
    { status: 200, headers: { 'retry-after': '73' }, body: {
      errors: [{ type: 'ABUSE_DETECTED', message: 'You have triggered an abuse detection mechanism' }],
    }, wait: 73000 },
  ])('stops before another PR on a rate limit (#13354, case %#)', async ({ status, headers, body, wait }) => {
    const { gh, client } = harness();
    const next = rawPr(13170, { reviewThreads: page(0, 100) });
    const pullRequests = { nodes: [pr, next], pageInfo: { hasNextPage: false } };
    gh.on('POST', '/graphql', { status: 200, body: { data: { repository: { pullRequests } } } },
      { status, headers, body });
    scriptRepo(gh);
    await expect(readWorld({ client, repo: REPO, memory: emptyMemory(), now: Date.now(), cursor: { since: 0, seen: [] } }))
      .rejects.toMatchObject({ name: RateLimitError.name, retryAfterMs: wait });
    expect(gh.calls('POST', '/graphql')).toHaveLength(2);
  });

  it('leaves the action reserve intact', async () => {
    expect(await read(pr, [response(page(100, 17))], 14)).toMatchObject({ ready: false, requests: [] });
  });

  it('skips an older PR too large to finish so #13169 can still clear in the same tick', async () => {
    const older = rawPr(100, { reviewThreads: page(0, 100, 2000) });
    const result = await read(pr, [response(page(100, 17))], 200, [older]);
    expect(result).toMatchObject({ ready: true, requests: [{ number: 13169, after: '100' }] });
  });

  it('follows short nonterminal pages even when the rest could fit in one request (#13354)', async () => {
    const a = page(0, 80, 180);
    const b = page(80, 80, 180);
    const c = page(160, 20, 180);
    const result = await read({ ...pr, reviewThreads: a }, [
      response(b, pr.headRefOid, [a]), response(c, pr.headRefOid, [a, b]),
    ]);
    expect(result).toMatchObject({ ready: true, requests: [{ after: '80' }, { after: '160', c1: '80' }] });
  });

  it('honors same-head open threads even when totals change, never clears on drift (#13354)', async () => {
    for (const pages of [
      [response(page(100, 18, 118, 1))],
      [response(page(100, 18, 118), pr.headRefOid, [page(0, 100, 118, 1)])],
    ]) expect(await read(pr, pages)).toMatchObject({ open: 1, verdict: { pending: false } });
    expect(await read(pr, [response(page(100, 18, 118, 1), 'other')])).toMatchObject({ verdict: { pending: true } });
  });

  it('lets a 1100-thread and 101-thread PR clear together, rechecking cached cursors (#13354)', async () => {
    const large = rawPr(100, { reviewThreads: page(0, 100, 1100) });
    const small = { ...pr, reviewThreads: page(0, 100, 101) };
    const tick = paginatedTicks([large, small]);
    expect(await tick()).toMatchObject({ ready: [100], requests: Array(10).fill(100) });
    expect(await tick()).toEqual({ ready: [100, 13169], requests: [13169, 100] });
    expect(await tick(100)).toMatchObject({ ready: [13169] });
  });

  it('rediscovers cursors on a new head or changed count (#13354)', async () => {
    const nodes = [rawPr(100, { reviewThreads: page(0, 100, 205) })];
    const tick = paginatedTicks(nodes);
    expect((await tick()).requests).toHaveLength(2);
    expect((await tick()).requests).toHaveLength(1);
    nodes[0] = rawPr(101, { number: 100, reviewThreads: page(0, 100, 205) });
    expect((await tick()).requests).toHaveLength(2);
    nodes[0].reviewThreads.totalCount = 207;
    expect((await tick()).requests).toHaveLength(2);
  });

  it('gives an unserved PR first turn even when ten earlier PRs each use one request (#13354)', async () => {
    const tick = paginatedTicks(Array.from({ length: 11 }, (_, i) => rawPr(i + 1, { reviewThreads: page(0, 100, 101) })));
    expect((await tick()).requests).toHaveLength(10);
    const second = await tick();
    expect(second.requests[0]).toBe(11);
    expect(second.ready).toContain(11);
  });

  it('stops on a missing or repeated cursor and caps long walks', async () => {
    const first = { ...pr, reviewThreads: page(0, 100, 1100) };
    for (const endCursor of [null, '100']) {
      const more = { ...page(100, 100, 1100), pageInfo: { hasNextPage: true, endCursor } };
      expect(await read(first, [response(more)])).toMatchObject({ ready: false, requests: [{ after: '100' }] });
    }
    const exact = await read(first, Array.from({ length: 10 }, (_, i) => response(page(100 * (i + 1), 100, 1100))));
    expect(exact.ready).toBe(true);
    expect(exact.requests).toHaveLength(10);
  });

  it('keeps same-head open evidence across alias errors without granting clearance (#13354)', async () => {
    const partial = (prior0: RawPr['reviewThreads'] | null, reviewThreads: RawPr['reviewThreads'] | null, headRefOid = pr.headRefOid) => ({
      status: 200, body: {
        data: { repository: { pullRequest: { headRefOid, prior0, reviewThreads } } },
        errors: [{ message: 'partial', path: ['repository', 'pullRequest', prior0 ? 'reviewThreads' : 'prior0'] }],
      },
    });
    const blocked = { open: 1, verdict: { ready: false, pending: false } };
    expect(await read(pr, [partial(null, page(100, 17, 117, 1))])).toMatchObject(blocked);
    expect(await read(pr, [partial(page(0, 100, 117, 1), null)])).toMatchObject(blocked);
    const pending = { open: 0, verdict: { ready: false, pending: true } };
    expect(await read(pr, [partial(null, page(100, 17, 117, 1), 'other')])).toMatchObject(pending);
    expect(await read(pr, [partial(pr.reviewThreads, page(100, 17))])).toMatchObject(pending);
  });

  it('keeps incomplete, overlapping, stale and failed reads blocked without blocking other PRs', async () => {
    const final = page(100, 17);
    const partial = { ...final, nodes: final.nodes.slice(1) };
    const data = { repository: { pullRequest: { headRefOid: pr.headRefOid, reviewThreads: final } } };
    for (const result of [
      response(partial), response(page(100, 18, 118)), response(final, 'different'),
      response({ ...final, nodes: [pr.reviewThreads.nodes[0], ...partial.nodes] }),
      { status: 200, body: { data, errors: [{ message: 'partial' }] } },
      { status: 200, body: { data, errors: [{ message: 'Cannot query field abuseReports' }] } },
      { status: 200, body: { data: { repository: { pullRequest: null } } } },
      { status: 503, body: 'unavailable' },
    ]) expect(await read(pr, [result])).toMatchObject({ verdict: { pending: true }, ready: false, requests: [{ after: '100' }] });
  });
});
