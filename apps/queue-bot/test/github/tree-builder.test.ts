/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { GitHubApiError } from '../../src/github/errors.js';
import { TreeBuildError, buildBatch, deleteBranchRef } from '../../src/github/tree-builder.js';
import { API, REPO, harness, sha, type FakeGitHub, type RecordedRequest } from './fake-github.js';

const BASE = sha('base');
const BASE_TREE = sha('tbase');
const HEAD_A = sha('headA');
const HEAD_B = sha('headB');
const HEAD_C = sha('headC');

/**
 * A tiny git model behind the merges/commits/refs endpoints: it tracks each
 * ref's tip and answers `POST /merges` from a table of head -> resulting tree.
 */
function gitModel(gh: FakeGitHub, outcomes: Record<string, { tree: string } | 'conflict' | 'empty' | 'missing'>) {
  const refs = new Map<string, string>();
  let counter = 0;
  gh.on('GET', `${API}/git/commits/${BASE}`, { status: 200, body: { sha: BASE, tree: { sha: BASE_TREE }, parents: [] } });
  gh.on('POST', `${API}/git/refs`, (req: RecordedRequest) => {
    const { ref, sha: at } = req.body as { ref: string; sha: string };
    if (refs.has(ref)) return { status: 422, body: { message: 'Reference already exists' } };
    refs.set(ref, at);
    return { status: 201, body: { ref, object: { sha: at } } };
  });
  gh.on('POST', `${API}/merges`, (req: RecordedRequest) => {
    const { base, head } = req.body as { base: string; head: string };
    const outcome = outcomes[head];
    if (outcome === 'conflict') return { status: 409, body: { message: 'Merge conflict' } };
    if (outcome === 'empty') return { status: 204 };
    if (outcome === 'missing' || outcome === undefined) return { status: 404, body: { message: 'Head does not exist' } };
    const mergeSha = sha(`merge${++counter}`);
    refs.set(`refs/heads/${base}`, mergeSha);
    return { status: 201, body: { sha: mergeSha, commit: { tree: { sha: outcome.tree } }, parents: [] } };
  });
  gh.on('POST', `${API}/git/commits`, (req: RecordedRequest) => {
    const { tree } = req.body as { tree: string };
    return { status: 201, body: { sha: sha(`squash${++counter}`), tree: { sha: tree } } };
  });
  gh.on('PATCH', /\/git\/refs\/heads\//, (req: RecordedRequest) => {
    const name = `refs/${req.path.split('/git/refs/')[1]}`;
    refs.set(name, (req.body as { sha: string }).sha);
    return { status: 200, body: {} };
  });
  gh.on('DELETE', /\/git\/refs\/heads\//, (req: RecordedRequest) => {
    refs.delete(`refs/${req.path.split('/git/refs/')[1]}`);
    return { status: 204 };
  });
  return refs;
}

describe('buildBatch', () => {
  it('builds a two-entry batch as two squash commits and records each tree', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, { [HEAD_A]: { tree: sha('tA') }, [HEAD_B]: { tree: sha('tAB') } });

    const record = await buildBatch(client, {
      repo: REPO,
      batchId: 'b-1',
      baseSha: BASE,
      entries: [
        { pr: 11, headSha: HEAD_A, title: 'feat: a', body: 'Adds a.\n\nSigned-off-by: X <x@example.com>', coAuthors: ['Bea <bea@example.com>'] },
        { pr: 12, headSha: HEAD_B, title: 'fix: b', body: null },
      ],
    });

    expect(record.ref).toBe('queue/main/b-1');
    expect(record.baseTree).toBe(BASE_TREE);
    expect(record.entries).toEqual([
      { pr: 11, headSha: HEAD_A, status: 'applied', mergeSha: sha('merge1'), squashSha: sha('squash2'), parentSha: BASE, tree: sha('tA') },
      { pr: 12, headSha: HEAD_B, status: 'applied', mergeSha: sha('merge3'), squashSha: sha('squash4'), parentSha: sha('squash2'), tree: sha('tAB') },
    ]);
    expect(record.tipSha).toBe(sha('squash4'));
    expect(record.tipTree).toBe(sha('tAB'));
    expect(refs.get('refs/heads/queue/main/b-1')).toBe(sha('squash4'));

    // The ref is created at the base, merges target it with the PR head sha.
    expect(gh.calls('POST', `${API}/git/refs`)[0].body).toEqual({ ref: 'refs/heads/queue/main/b-1', sha: BASE });
    expect(gh.calls('POST', `${API}/merges`).map((r) => r.body)).toMatchObject([
      { base: 'queue/main/b-1', head: HEAD_A },
      { base: 'queue/main/b-1', head: HEAD_B },
    ]);
    // Squash commits: merge tree, single parent = previous tip, PR message.
    const commits = gh.calls('POST', `${API}/git/commits`).map((r) => r.body);
    expect(commits).toEqual([
      { tree: sha('tA'), parents: [BASE], message: 'feat: a (#11)\n\nAdds a.\n\nCo-authored-by: Bea <bea@example.com>' },
      { tree: sha('tAB'), parents: [sha('squash2')], message: 'fix: b (#12)' },
    ]);
    // Each squash is force-moved onto the ref (it is not a descendant of the merge commit).
    expect(gh.calls('PATCH', /git\/refs/).map((r) => [r.path, r.body])).toEqual([
      [`${API}/git/refs/heads/queue/main/b-1`, { sha: sha('squash2'), force: true }],
      [`${API}/git/refs/heads/queue/main/b-1`, { sha: sha('squash4'), force: true }],
    ]);
  });

  it('returns conflict for a 409 and keeps building the rest on the previous tip', async () => {
    const { gh, client } = harness();
    gitModel(gh, { [HEAD_A]: { tree: sha('tA') }, [HEAD_B]: 'conflict', [HEAD_C]: { tree: sha('tAC') } });
    const record = await buildBatch(client, {
      repo: REPO,
      batchId: 'b-2',
      baseSha: BASE,
      entries: [
        { pr: 1, headSha: HEAD_A, title: 'a' },
        { pr: 2, headSha: HEAD_B, title: 'b' },
        { pr: 3, headSha: HEAD_C, title: 'c' },
      ],
    });
    expect(record.entries.map((e) => e.status)).toEqual(['applied', 'conflict', 'applied']);
    expect(record.entries[1]).toEqual({ pr: 2, headSha: HEAD_B, status: 'conflict', message: 'Merge conflict' });
    const third = record.entries[2];
    expect(third.status === 'applied' && third.parentSha).toBe(record.entries[0].status === 'applied' ? record.entries[0].squashSha : '');
    expect(gh.calls('POST', `${API}/git/commits`)).toHaveLength(2);
  });

  it('records an already-contained head (204) as empty without a commit', async () => {
    const { gh, client } = harness();
    gitModel(gh, { [HEAD_A]: 'empty' });
    const record = await buildBatch(client, { repo: REPO, batchId: 'b-3', baseSha: BASE, entries: [{ pr: 5, headSha: HEAD_A, title: 'x' }] });
    expect(record.entries).toEqual([{ pr: 5, headSha: HEAD_A, status: 'empty', parentSha: BASE, tree: BASE_TREE }]);
    expect(record.tipSha).toBe(BASE);
    expect(gh.calls('POST', `${API}/git/commits`)).toHaveLength(0);
  });

  it('honours a custom ref prefix and a staging ref, publishing the final ref once', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, { [HEAD_A]: { tree: sha('tA') } });
    const record = await buildBatch(client, {
      repo: REPO,
      batchId: 'b-4',
      baseSha: BASE,
      refPrefix: 'qb-dev/',
      stagingPrefix: 'qb-dev-staging/',
      entries: [{ pr: 7, headSha: HEAD_A, title: 'x' }],
    });
    expect(record.ref).toBe('qb-dev/b-4');
    expect(gh.calls('POST', `${API}/merges`)[0].body).toMatchObject({ base: 'qb-dev-staging/b-4' });
    expect(gh.calls('POST', `${API}/git/refs`).map((r) => r.body)).toEqual([
      { ref: 'refs/heads/qb-dev-staging/b-4', sha: BASE },
      { ref: 'refs/heads/qb-dev/b-4', sha: record.tipSha },
    ]);
    expect([...refs.keys()]).toEqual(['refs/heads/qb-dev/b-4']);
  });

  it('wraps a mid-batch failure with what was built so the caller can clean up', async () => {
    const { gh, client } = harness();
    gitModel(gh, { [HEAD_A]: { tree: sha('tA') }, [HEAD_B]: 'missing' });
    const error = await buildBatch(client, {
      repo: REPO,
      batchId: 'b-5',
      baseSha: BASE,
      entries: [
        { pr: 1, headSha: HEAD_A, title: 'a' },
        { pr: 2, headSha: HEAD_B, title: 'b' },
      ],
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TreeBuildError);
    const failure = error as TreeBuildError;
    expect(failure.message).toMatch(/could not apply #2 to queue\/main\/b-5/);
    expect(failure.partial.entries.map((e) => e.pr)).toEqual([1]);
    expect(failure.refsCreated).toEqual(['queue/main/b-5']);
  });

  it('fails cleanly when the queue ref already exists', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, {});
    refs.set('refs/heads/queue/main/b-6', sha('stale'));
    const error = (await buildBatch(client, { repo: REPO, batchId: 'b-6', baseSha: BASE, entries: [{ pr: 1, headSha: HEAD_A, title: 'a' }] }).catch(
      (e: unknown) => e,
    )) as TreeBuildError;
    expect(error).toBeInstanceOf(TreeBuildError);
    expect(error.refsCreated).toEqual([]);
    expect(error.message).toContain('Reference already exists');
  });

  it('rejects unsafe batch ids and prefixes before calling GitHub', async () => {
    const { gh, client } = harness();
    const entries = [{ pr: 1, headSha: HEAD_A, title: 'a' }];
    await expect(buildBatch(client, { repo: REPO, batchId: '../main', baseSha: BASE, entries })).rejects.toThrow(/invalid batch id/);
    await expect(buildBatch(client, { repo: REPO, batchId: 'ok', baseSha: BASE, entries, refPrefix: 'queue/main' })).rejects.toThrow(/invalid ref prefix/);
    await expect(buildBatch(client, { repo: REPO, batchId: 'ok', baseSha: BASE, entries: [] })).rejects.toThrow(/at least one entry/);
    expect(gh.requests).toHaveLength(0);
  });
});

describe('deleteBranchRef', () => {
  it('deletes, and treats a missing ref as absent', async () => {
    const { gh, client } = harness();
    gh.on('DELETE', `${API}/git/refs/heads/queue/main/b-1`, { status: 204 });
    gh.on('DELETE', `${API}/git/refs/heads/queue/main/gone`, { status: 422, body: { message: 'Reference does not exist' } });
    gh.on('DELETE', `${API}/git/refs/heads/queue/main/locked`, { status: 403, body: { message: 'Forbidden' } });
    expect(await deleteBranchRef(client, REPO, 'queue/main/b-1')).toBe('deleted');
    expect(await deleteBranchRef(client, REPO, 'queue/main/gone')).toBe('absent');
    await expect(deleteBranchRef(client, REPO, 'queue/main/locked')).rejects.toBeInstanceOf(GitHubApiError);
  });
});
