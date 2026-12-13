/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { RateLimitError } from '../../src/github/errors.js';
import { emptyMemory } from '../../src/core/world.js';
import { readiness } from '../../src/core/readiness.js';
import { readWorld } from '../../src/github/read-world.js';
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

describe('review thread pagination (#13169)', () => {
  it('admits 117 resolved threads after reading the final 17 for this PR', async () => {
    const result = await read(pr, [response(page(100, 17))]);
    expect(result.ready).toBe(true);
    expect(result.requests).toEqual([{ owner: REPO.owner, name: REPO.repo, number: 13169, after: '100' }]);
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
    { status: 200, headers: { 'retry-after': '83' }, body: {
      data: { repository: null }, errors: [{ message: 'partial' }, { type: 'RATE_LIMITED' }],
    }, wait: 83000 },
    { status: 200, body: { errors: [{ extensions: { code: 'RATE_LIMITED' } }] }, wait: 60000 },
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

  it('keeps incomplete, overlapping, stale and failed reads blocked without blocking other PRs', async () => {
    const final = page(100, 17);
    const partial = { ...final, nodes: final.nodes.slice(1) };
    const data = { repository: { pullRequest: { headRefOid: pr.headRefOid, reviewThreads: final } } };
    for (const result of [
      response(partial), response(page(100, 18, 118)), response(final, 'different'),
      response({ ...final, nodes: [pr.reviewThreads.nodes[0], ...partial.nodes] }),
      { status: 200, body: { data, errors: [{ message: 'partial' }] } },
      { status: 200, body: { data: { repository: { pullRequest: null } } } },
      { status: 503, body: 'unavailable' },
    ]) expect(await read(pr, [result])).toMatchObject({ verdict: { pending: true }, ready: false, requests: [{ after: '100' }] });
  });
});
