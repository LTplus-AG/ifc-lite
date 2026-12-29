/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { GitHubClient } from '../../src/github/client.js';
import { mergeEntry, type MergeEntryInput } from '../../src/github/merge.js';
import { API, REPO, harness, sha, type FakeGitHub, type FakeResponse } from './fake-github.js';

const MAIN = sha('main');
const HEAD = sha('head');
const TREE = sha('tree');
const MERGED = sha('merged');

const INPUT: MergeEntryInput = { repo: REPO, pr: 42, headSha: HEAD, expectTree: TREE, expectedBaseSha: MAIN };

const PULL = {
  number: 42,
  state: 'open',
  title: 'feat(viewer): faster load',
  body: 'Loads faster.\n\nCo-Authored-By: Agent <noreply@example.com>\nSigned-off-by: Dev <dev@example.com>',
  user: { login: 'dev' },
  head: { sha: HEAD },
  base: { ref: 'main' },
};

const COMMITS = [
  { author: { login: 'dev' }, commit: { author: { name: 'Dev', email: 'dev@example.com' } } },
  { author: { login: 'helper' }, commit: { author: { name: 'Helper', email: 'helper@example.com' } } },
  { author: { login: 'helper' }, commit: { author: { name: 'Helper', email: 'HELPER@example.com' } } },
];

function setup(gh: FakeGitHub, opts: { main?: string; pull?: object; merge?: FakeResponse | Error; commit?: FakeResponse } = {}) {
  gh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: opts.main ?? MAIN } } });
  gh.on('GET', `${API}/pulls/42`, { status: 200, body: { ...PULL, ...opts.pull } });
  gh.on('GET', `${API}/pulls/42/commits`, { status: 200, body: COMMITS });
  gh.on('PUT', `${API}/pulls/42/merge`, opts.merge ?? { status: 200, body: { sha: MERGED, merged: true, message: 'Pull Request successfully merged' } });
  gh.on('GET', `${API}/git/commits/${MERGED}`, opts.commit ?? { status: 200, body: { sha: MERGED, tree: { sha: TREE }, parents: [{ sha: MAIN }] } });
}

describe('mergeEntry', () => {
  it('squash-merges the tested head with the PR title and body, crediting commit authors only (not the body trailer)', async () => {
    const { gh, client } = harness();
    setup(gh);
    const result = await mergeEntry(client, INPUT);
    expect(result).toEqual({ kind: 'merged', pr: 42, mergeSha: MERGED, tree: TREE });
    const put = gh.calls('PUT', `${API}/pulls/42/merge`);
    expect(put).toHaveLength(1);
    expect(put[0].body).toEqual({
      merge_method: 'squash',
      sha: HEAD,
      commit_title: 'feat(viewer): faster load (#42)',
      // Agent (a Co-Authored-By line in the PR body) is not credited; Dev is the PR author.
      commit_message: 'Loads faster.\n\nCo-authored-by: Helper <helper@example.com>',
    });
    // The base position and the PR are read fresh, not from the ETag store.
    expect(gh.calls('GET', `${API}/git/ref/heads/main`)[0].headers['if-none-match']).toBeUndefined();
  });

  it('uses caller-supplied co-authors without listing commits', async () => {
    const { gh, client } = harness();
    setup(gh, { pull: { body: null } });
    await mergeEntry(client, { ...INPUT, coAuthors: ['Pat <pat@example.com>'] });
    expect(gh.calls('GET', `${API}/pulls/42/commits`)).toHaveLength(0);
    expect(gh.calls('PUT', `${API}/pulls/42/merge`)[0].body).toMatchObject({ commit_message: 'Co-authored-by: Pat <pat@example.com>' });
  });

  it('returns treeMismatch when the merged tree differs from the tested tree', async () => {
    const { gh, client } = harness();
    setup(gh, { commit: { status: 200, body: { sha: MERGED, tree: { sha: sha('other') }, parents: [{ sha: MAIN }] } } });
    expect(await mergeEntry(client, INPUT)).toEqual({
      kind: 'treeMismatch',
      pr: 42,
      mergeSha: MERGED,
      expectTree: TREE,
      actualTree: sha('other'),
      expectedParent: MAIN,
      actualParents: [MAIN],
    });
  });

  it('returns treeMismatch on a parent mismatch even when the tree matches (strict on purpose: main moved outside the queue)', async () => {
    const { gh, client } = harness();
    setup(gh, { commit: { status: 200, body: { sha: MERGED, tree: { sha: TREE }, parents: [{ sha: sha('sneaky') }] } } });
    expect(await mergeEntry(client, INPUT)).toMatchObject({ kind: 'treeMismatch', actualParents: [sha('sneaky')] });
  });

  it('returns mainMoved and sends no merge when main is not at the expected sha', async () => {
    const { gh, client } = harness();
    setup(gh, { main: sha('elsewhere') });
    expect(await mergeEntry(client, INPUT)).toEqual({ kind: 'mainMoved', pr: 42, expectedSha: MAIN, actualSha: sha('elsewhere') });
    expect(gh.calls('PUT', /merge$/)).toHaveLength(0);
  });

  it('reads main last, after the PR and its co-authors: main moving meanwhile sends no merge', async () => {
    const { gh, client } = harness();
    let moved = false;
    gh.on('GET', `${API}/git/ref/heads/main`, () => ({ status: 200, body: { object: { sha: moved ? sha('elsewhere') : MAIN } } }));
    gh.on('GET', `${API}/pulls/42/commits`, () => {
      moved = true; // another writer pushes to main while the co-authors are listed
      return { status: 200, body: COMMITS };
    });
    setup(gh);
    expect(await mergeEntry(client, INPUT)).toMatchObject({ kind: 'mainMoved', actualSha: sha('elsewhere') });
    expect(gh.calls('PUT', /merge$/)).toHaveLength(0);
  });

  it('returns unknown when the merge response body cannot be read (the merge may have landed)', async () => {
    const h = harness();
    setup(h.gh);
    const client = new GitHubClient({
      auth: { kind: 'token', token: 'test-token' },
      now: () => h.clock.now,
      sleep: async () => undefined,
      fetch: async (input, init) => {
        if (init?.method === 'PUT') {
          await h.gh.fetch(input, init);
          const broken = new ReadableStream({ start: (c) => c.error(new TypeError('connection reset mid-body')) });
          return new Response(broken, { status: 200 });
        }
        return h.gh.fetch(input, init);
      },
    });
    expect(await mergeEntry(client, INPUT)).toMatchObject({ kind: 'unknown', pr: 42 });
    expect(h.gh.calls('PUT', /merge$/)).toHaveLength(1);
  });

  it('returns prChanged and sends no merge when the head, state or base changed', async () => {
    for (const [pull, reason] of [
      [{ head: { sha: sha('newer') } }, 'head'],
      [{ state: 'closed', merged: false }, 'closed'],
      [{ base: { ref: 'release' } }, 'base'],
    ] as const) {
      const { gh, client } = harness();
      setup(gh, { pull });
      expect(await mergeEntry(client, INPUT)).toMatchObject({ kind: 'prChanged', reason });
      expect(gh.calls('PUT', /merge$/)).toHaveLength(0);
    }
  });

  it('returns rejected for 405 and 409 from the merge API, after exactly one attempt', async () => {
    for (const [status, message] of [
      [405, 'Pull Request is not mergeable'],
      [409, 'Head branch was modified. Review and try the merge again.'],
      [422, 'Validation Failed'],
    ] as const) {
      const { gh, client, sleeps } = harness();
      setup(gh, { merge: { status, body: { message } } });
      expect(await mergeEntry(client, INPUT)).toEqual({ kind: 'rejected', pr: 42, status, message });
      expect(gh.calls('PUT', /merge$/)).toHaveLength(1);
      expect(sleeps).toEqual([]);
    }
  });

  it('returns rejected on a rate-limited merge without waiting or resending', async () => {
    const { gh, client, sleeps } = harness();
    setup(gh, { merge: { status: 403, body: { message: 'secondary rate limit' }, headers: { 'retry-after': '5' } } });
    expect(await mergeEntry(client, INPUT)).toMatchObject({ kind: 'rejected', status: 429 });
    expect(gh.calls('PUT', /merge$/)).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('rejects a GitHub native stacked PR with 403 before calling PUT /merge or reading siblings', async () => {
    const { gh, client } = harness();
    setup(gh, { pull: { stack: { id: 5869298, number: 15520, position: 1, size: 3 } } });
    expect(
      await mergeEntry(client, {
        ...INPUT,
        deferOnHoldOrDraft: { holdLabel: 'queue:hold' },
        siblingPrs: [{ pr: 43, headSha: sha('sib') }],
      }),
    ).toEqual({
      kind: 'rejected',
      pr: 42,
      status: 403,
      message: 'Merging stacked PRs via this endpoint is not supported (PR belongs to a GitHub stack).',
    });
    expect(gh.calls('PUT', /merge$/)).toHaveLength(0);
    expect(gh.calls('GET', `${API}/pulls/43`)).toHaveLength(0);
  });

  it('returns rejected 403 when PUT /merge refuses a stacked PR whose stack field was absent on GET', async () => {
    const { gh, client, sleeps } = harness();
    const message = 'Merging stacked PRs via this endpoint is not supported. Use the asynchronous merge endpoint instead.';
    setup(gh, { merge: { status: 403, body: { message } } });
    expect(await mergeEntry(client, INPUT)).toEqual({ kind: 'rejected', pr: 42, status: 403, message });
    expect(gh.calls('PUT', /merge$/)).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('returns unknown, never retries, on a 5xx or a dropped connection during the merge', async () => {
    for (const merge of [{ status: 502, body: { message: 'Bad gateway' } }, new TypeError('socket hang up')]) {
      const { gh, client } = harness();
      setup(gh, { merge });
      expect(await mergeEntry(client, INPUT)).toMatchObject({ kind: 'unknown', pr: 42 });
      expect(gh.calls('PUT', /merge$/)).toHaveLength(1);
      expect(gh.calls('GET', `${API}/git/commits/${MERGED}`)).toHaveLength(0);
    }
  });

  it('returns unknown with the merge sha when the merged commit cannot be read back', async () => {
    const { gh, client } = harness({ maxRetries: 1 });
    setup(gh, { commit: { status: 404, body: { message: 'Not Found' } } });
    expect(await mergeEntry(client, INPUT)).toMatchObject({ kind: 'unknown', mergeSha: MERGED });
    expect(gh.calls('PUT', /merge$/)).toHaveLength(1);
  });

  it('merges into a non-default base branch when told to', async () => {
    const { gh, client } = harness();
    gh.on('GET', `${API}/git/ref/heads/release`, { status: 200, body: { object: { sha: MAIN } } });
    setup(gh, { pull: { base: { ref: 'release' } } });
    expect(await mergeEntry(client, { ...INPUT, baseBranch: 'release', coAuthors: [] })).toMatchObject({ kind: 'merged' });
  });
});
