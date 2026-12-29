/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * PR heads with more than 500 check entries. Every restart on a commit adds
 * entries, so #14122 (528), #14451 (548) and #14452 (546) went past the pages
 * the queue read and waited for good on 2026-12-22.
 */

import { describe, expect, it, vi } from 'vitest';
import { readiness } from '../../src/core/readiness.js';
import { emptyMemory } from '../../src/core/world.js';
import { readWorld } from '../../src/github/read-world.js';
import type { RawContexts, RawPr } from '../../src/github/read-world-query.js';
import { harness, REPO } from '../github/fake-github.js';
import { POLICY } from '../helpers.js';
import { headCommit, rawPr, scriptRepo } from './github-fixture.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const CURSOR = { since: NOW - 3_600_000, seen: [] };

const run = (name: string, conclusion = 'SUCCESS') => ({ __typename: 'CheckRun' as const, name, status: 'COMPLETED', conclusion });

/** Gives `pr` a head with `entries` checks in pages of 100. The required checks are the last ones listed. */
function fillHead(pr: RawPr, entries: number, last = 'SUCCESS'): Record<string, RawContexts> {
  const required = [...POLICY.readiness.requiredPrChecks, 'Review posted'].map((name) => run(name, last));
  const all = [...Array.from({ length: entries - required.length }, (_, i) => run(`Lane ${i}`)), ...required];
  const count = Math.ceil(entries / 100);
  const pages = Array.from({ length: count }, (_, i): RawContexts => ({
    pageInfo: { hasNextPage: i < count - 1, endCursor: i < count - 1 ? `${pr.number}-${i + 1}` : null },
    nodes: all.slice(i * 100, (i + 1) * 100),
  }));
  const contexts = headCommit(pr).statusCheckRollup?.contexts;
  if (!contexts) throw new Error('fixture');
  Object.assign(contexts, pages[0], { totalCount: entries });
  return Object.fromEntries(pages.slice(1).map((page, i) => [`${pr.number}-${i + 1}`, page]));
}

async function read(entries: number, opts: { last?: string; requestBudget?: number } = {}) {
  const { gh, client } = harness(opts.requestBudget === undefined ? {} : { requestBudget: opts.requestBudget });
  const pr = rawPr(5);
  scriptRepo(gh, { contextPages: fillHead(pr, entries, opts.last), prs: [pr] });
  const result = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
  return { state: result.world.prs[0], requests: result.requests };
}

describe('heads with more than 500 check entries', () => {
  it.each([548, 1_100])('reads all %i entries, so the PR can be queued', async (entries) => {
    const { state } = await read(entries);
    expect(state.checksIncomplete).toBe(false);
    expect(Object.keys(state.checks)).toHaveLength(entries);
    expect(readiness(state, POLICY)).toEqual({ ready: true });
  });

  it('sees a red required check past entry 500', async () => {
    const { state } = await read(548, { last: 'FAILURE' });
    expect(readiness(state, POLICY)).toMatchObject({ ready: false, rule: 'required-check', reason: expect.stringMatching(/failed$/) });
  });

  it('above the limit the PR waits, and the reason names the count and the way out', async () => {
    const { state } = await read(1_101);
    expect(readiness(state, POLICY)).toEqual({
      ready: false,
      rule: 'required-check',
      reason: 'this commit has 1101 check entries, the queue reads at most 1100; push a new commit to continue',
      pending: true,
    });
  });

  it('on a low request budget it leaves the deep pages for a later tick instead of failing this one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { state, requests } = await read(1_100, { requestBudget: 60 });
      expect(state.checksIncomplete).toBe(true);
      expect(readiness(state, POLICY)).toMatchObject({ ready: false, reason: 'check results could not be read in full', pending: true });
      expect(requests).toBeLessThan(60);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('request budget low'));
    } finally {
      warn.mockRestore();
    }
  });
});
