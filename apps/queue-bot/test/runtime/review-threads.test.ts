/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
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

function response(reviewThreads: RawPr['reviewThreads'], headRefOid = pr.headRefOid): FakeResponse {
  return { status: 200, body: { data: { repository: { pullRequest: { headRefOid, reviewThreads } } } } };
}

async function read(first: RawPr, pages: FakeResponse[], budget = 200, older?: RawPr) {
  const { gh, client } = harness();
  client.beginTick(budget);
  const pullRequests = { nodes: [first, rawPr(2), ...(older ? [older] : [])], pageInfo: { hasNextPage: false } };
  gh.on('POST', '/graphql', { status: 200, body: { data: { repository: { pullRequests } } } }, ...pages);
  scriptRepo(gh);
  const { world } = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: Date.now(), cursor: { since: 0, seen: [] } });
  if (older) expect(world.prs.find((p) => p.number === older.number)?.unresolvedThreads).toBe(1);
  const target = world.prs.find((p) => p.number === first.number)!;
  expect(readiness(world.prs[0], world.policy).ready).toBe(true);
  return {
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

  it('leaves the action reserve intact', async () => {
    expect(await read(pr, [response(page(100, 17))], 14)).toMatchObject({ ready: false, requests: [] });
  });

  it('skips an older PR too large to finish so #13169 can still clear in the same tick', async () => {
    const older = rawPr(100, { reviewThreads: page(0, 100, 2000) });
    const result = await read(pr, [response(page(100, 17))], 200, older);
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
    ]) expect(await read(pr, [result])).toMatchObject({ ready: false, requests: [{ after: '100' }] });
  });
});
