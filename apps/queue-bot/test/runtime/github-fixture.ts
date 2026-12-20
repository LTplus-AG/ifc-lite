/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Raw GitHub fixtures and a scripted repository for the read and apply tests. */

import { emptyMemory, type DoMemory } from '../../src/core/world.js';
import type { RawComment, RawContexts, RawPr } from '../../src/github/read-world-query.js';
import { API, sha, type FakeGitHub, type FakeResponse } from '../github/fake-github.js';
import { POLICY_TEXT } from '../helpers.js';

/** A GraphQL PR node that maps to a ready PR. */
export function rawPr(number: number, over: Partial<RawPr> = {}): RawPr {
  const head = `h${number}`.padEnd(40, '0');
  return {
    number,
    state: 'OPEN',
    title: `PR ${number}`,
    body: 'body',
    isDraft: false,
    isCrossRepository: false,
    baseRefName: 'main',
    headRefName: `feat/${number}`,
    headRefOid: head,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'BLOCKED',
    author: { login: 'dev' },
    labels: { nodes: [{ name: 'queue' }] },
    timelineItems: {
      filteredCount: 1,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [{ __typename: 'LabeledEvent', label: { name: 'queue' }, actor: { login: 'louistrue' } }],
    },
    files: { pageInfo: { hasNextPage: false }, nodes: [{ path: 'packages/x/src/a.ts' }] },
    reviewThreads: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: 'a' }, nodes: [{ id: 'a', isResolved: true }] },
    commits: { nodes: [{ commit: { oid: head, message: 'feat: x' } }] },
    head: {
      nodes: [
        {
          commit: {
            oid: head,
            checkSuites: { nodes: [{ createdAt: '2026-12-01T10:00:00Z' }] },
            statusCheckRollup: {
              contexts: {
                nodes: [
                  { __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'SUCCESS' },
                  { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'SUCCESS' },
                  { __typename: 'CheckRun', name: 'Review posted', status: 'COMPLETED', conclusion: 'SUCCESS' },
                  { __typename: 'StatusContext', context: 'PR viewer selection', state: 'SUCCESS' },
                ],
              },
            },
          },
        },
      ],
    },
    comments: { nodes: [] },
    ...over,
  };
}

/** The fixture's head commit; the type allows a null node, which `rawPr` never builds. */
export function headCommit(pr: RawPr) {
  const commit = pr.head.nodes[0]?.commit;
  if (!commit) throw new Error('fixture has no head commit');
  return commit;
}

export interface RepoScript {
  main?: string;
  tree?: string;
  policy?: FakeResponse;
  prs?: Array<RawPr | null>;
  /** Aliased batch PRs returned on the first page (`pr<N>`). */
  extras?: Record<number, RawPr | null>;
  control?: Array<RawComment | null> | null; // null: the issue reads as null
  writers?: string[]; // logins that hold write; default the policy maintainer
  queueRefs?: Array<{ name: string; sha: string }>;
  stagingRefs?: Array<{ name: string; sha: string }>;
  queueEnabled?: FakeResponse;
  killSwitch?: FakeResponse;
  halted?: FakeResponse;
  /** Follow-up check-context pages, keyed by the `after` cursor the reader sends. */
  contextPages?: Record<string, RawContexts>;
  /** Extra response headers on GraphQL world queries (e.g. `date` for clock-skew tests). */
  graphqlHeaders?: Record<string, string>;
}

export const MAIN_SHA = sha('main');

/** A memory with one building batch holding `pr` at its fixture head, created at `at`. */
export function buildingBatch(pr: number, at: number): DoMemory {
  const memory = emptyMemory();
  memory.batches.push({ id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'building', entries: [{ pr, headSha: rawPr(pr).headRefOid, tree: null, merged: false }], refSha: null, createdAt: at, testingSince: null, singleton: false, conflict: null });
  return memory;
}
export const MAIN_TREE_SHA = sha('maintree');

/** Registers every read `readWorld` makes against `gh`. */
export function scriptRepo(gh: FakeGitHub, s: RepoScript = {}): void {
  const main = s.main ?? MAIN_SHA;
  gh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: main } } });
  gh.on('GET', `${API}/git/commits/${main}`, { status: 200, body: { sha: main, tree: { sha: s.tree ?? MAIN_TREE_SHA } } });
  gh.on('GET', `${API}/contents/.github/queue-bot.yml`, s.policy ?? { status: 200, body: POLICY_TEXT });
  gh.on('POST', '/graphql', (req) => {
    const { query, variables } = req.body as { query: string; variables?: Record<string, unknown> };
    // `QueueContextsBatch` contains the substring `QueueContexts`; match it first.
    if (query.includes('QueueContextsBatch')) {
      const repository: Record<string, unknown> = {};
      const vars = variables ?? {};
      for (let i = 0; `after${i}` in vars; i++) {
        const page = s.contextPages?.[String(vars[`after${i}`])];
        repository[`c${i}`] = page ? { statusCheckRollup: { contexts: page } } : null;
      }
      return { status: 200, body: { data: { repository } } };
    }
    if (query.includes('QueueContexts')) {
      const page = s.contextPages?.[String(variables?.after)];
      return { status: 200, body: { data: { repository: { object: page ? { statusCheckRollup: { contexts: page } } : null } } } };
    }
    const repository: Record<string, unknown> = {
      pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: s.prs ?? [] },
    };
    for (const [n, pr] of Object.entries(s.extras ?? {})) if (query.includes(`pr${n}:`)) repository[`pr${n}`] = pr;
    if (query.includes('control:')) repository.control = s.control === null ? null : { comments: { nodes: s.control ?? [] } };
    return { status: 200, body: { data: { rateLimit: { cost: 1, remaining: 4999 }, repository } }, ...(s.graphqlHeaders ? { headers: s.graphqlHeaders } : {}) };
  });
  for (const login of s.writers ?? ['louistrue']) gh.on('GET', `${API}/collaborators/${login}/permission`, { status: 200, body: { permission: 'write' } });
  gh.on('GET', `${API}/git/matching-refs/heads/queue/main/`, {
    status: 200,
    body: (s.queueRefs ?? []).map((r) => ({ ref: `refs/heads/${r.name}`, object: { sha: r.sha } })),
  });
  gh.on('GET', `${API}/git/matching-refs/heads/queue-build/main/`, {
    status: 200,
    body: (s.stagingRefs ?? []).map((r) => ({ ref: `refs/heads/${r.name}`, object: { sha: r.sha } })),
  });
  gh.on('GET', `${API}/actions/variables/QUEUE_ENABLED`, s.queueEnabled ?? { status: 200, body: { name: 'QUEUE_ENABLED', value: 'false' } });
  gh.on('GET', `${API}/actions/variables/GROK_BOT_KILL_SWITCH`, s.killSwitch ?? { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } });
  gh.on('GET', `${API}/issues`, s.halted ?? { status: 200, body: [] });
}
