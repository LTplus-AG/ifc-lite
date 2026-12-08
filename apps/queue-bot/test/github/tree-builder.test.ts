/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { GitHubApiError } from '../../src/github/errors.js';
import { TreeBuildError, buildBatch, deleteBranchRef, publishBatch, type BuildBatchResult } from '../../src/github/tree-builder.js';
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
function gitModel(
  gh: FakeGitHub,
  outcomes: Record<string, { tree: string } | 'conflict' | 'empty' | 'missing'>,
  opts: { failCreate?: (ref: string) => boolean } = {},
) {
  const refs = new Map<string, string>();
  let counter = 0;
  gh.on('GET', `${API}/git/commits/${BASE}`, { status: 200, body: { sha: BASE, tree: { sha: BASE_TREE }, parents: [] } });
  gh.on('GET', /\/git\/ref\/heads\//, (req: RecordedRequest) => {
    const at = refs.get(`refs/heads/${req.path.split('/git/ref/heads/')[1]}`);
    return at === undefined ? { status: 404, body: { message: 'Not Found' } } : { status: 200, body: { object: { sha: at } } };
  });
  gh.on('POST', `${API}/git/refs`, (req: RecordedRequest) => {
    const { ref, sha: at } = req.body as { ref: string; sha: string };
    if (opts.failCreate?.(ref)) return { status: 403, body: { message: 'Repository rule violations found' } };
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

/** Every write request (ref create/move/delete, merge, commit) that names a ref under `prefix`. */
function writesUnder(gh: FakeGitHub, prefix: string) {
  return gh.requests.filter((r) => {
    if (r.method === 'GET') return false;
    const body = (r.body ?? {}) as { ref?: string; base?: string };
    return r.path.includes(`/git/refs/heads/${prefix}`) || body.ref?.startsWith(`refs/heads/${prefix}`) || body.base?.startsWith(prefix);
  });
}

function published(result: BuildBatchResult) {
  expect(result.kind).toBe('published');
  return result.record;
}

describe('buildBatch', () => {
  it('builds a two-entry batch on the staging ref and publishes exactly one queue/main ref creation at the tip', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, { [HEAD_A]: { tree: sha('tA') }, [HEAD_B]: { tree: sha('tAB') } });

    const result = await buildBatch(client, {
      repo: REPO,
      batchId: 'b-1',
      baseSha: BASE,
      entries: [
        { pr: 11, headSha: HEAD_A, title: 'feat: a', body: 'Adds a.\n\nSigned-off-by: X <x@example.com>', coAuthors: ['Bea <bea@example.com>'] },
        { pr: 12, headSha: HEAD_B, title: 'fix: b', body: null },
      ],
    });
    expect(result).toEqual({ kind: 'published', record: expect.anything() });
    const record = published(result);

    expect(record.ref).toBe('queue/main/b-1');
    expect(record.stagingRef).toBe('queue-build/main/b-1');
    expect(record.baseTree).toBe(BASE_TREE);
    expect(record.entries).toEqual([
      { pr: 11, headSha: HEAD_A, status: 'applied', mergeSha: sha('merge1'), squashSha: sha('squash2'), parentSha: BASE, tree: sha('tA') },
      { pr: 12, headSha: HEAD_B, status: 'applied', mergeSha: sha('merge3'), squashSha: sha('squash4'), parentSha: sha('squash2'), tree: sha('tAB') },
    ]);
    expect(record.tipSha).toBe(sha('squash4'));
    expect(record.tipTree).toBe(sha('tAB'));

    // Staging is created at the base, the queue ref once at the final tip, and the staging ref is gone.
    expect(gh.calls('POST', `${API}/git/refs`).map((r) => r.body)).toEqual([
      { ref: 'refs/heads/queue-build/main/b-1', sha: BASE },
      { ref: 'refs/heads/queue/main/b-1', sha: sha('squash4') },
    ]);
    expect(gh.calls('DELETE', /git\/refs/).map((r) => r.path)).toEqual([`${API}/git/refs/heads/queue-build/main/b-1`]);
    expect([...refs.entries()]).toEqual([['refs/heads/queue/main/b-1', sha('squash4')]]);

    // Merges target the staging ref with the PR head sha.
    expect(gh.calls('POST', `${API}/merges`).map((r) => r.body)).toMatchObject([
      { base: 'queue-build/main/b-1', head: HEAD_A },
      { base: 'queue-build/main/b-1', head: HEAD_B },
    ]);
    // Squash commits: merge tree, single parent = previous tip, PR message.
    const commits = gh.calls('POST', `${API}/git/commits`).map((r) => r.body);
    expect(commits).toEqual([
      { tree: sha('tA'), parents: [BASE], message: 'feat: a (#11)\n\nAdds a.\n\nCo-authored-by: Bea <bea@example.com>' },
      { tree: sha('tAB'), parents: [sha('squash2')], message: 'fix: b (#12)' },
    ]);
    // Each squash is force-moved onto the staging ref (it is not a descendant of the merge commit).
    expect(gh.calls('PATCH', /git\/refs/).map((r) => [r.path, r.body])).toEqual([
      [`${API}/git/refs/heads/queue-build/main/b-1`, { sha: sha('squash2'), force: true }],
      [`${API}/git/refs/heads/queue-build/main/b-1`, { sha: sha('squash4'), force: true }],
    ]);
  });

  it('never writes an intermediate commit under queue/: the only write there is the final ref creation', async () => {
    const { gh, client } = harness();
    gitModel(gh, { [HEAD_A]: { tree: sha('tA') }, [HEAD_B]: 'conflict', [HEAD_C]: { tree: sha('tAC') } });
    const record = published(
      await buildBatch(client, {
        repo: REPO,
        batchId: 'b-7',
        baseSha: BASE,
        entries: [
          { pr: 1, headSha: HEAD_A, title: 'a' },
          { pr: 2, headSha: HEAD_B, title: 'b' },
          { pr: 3, headSha: HEAD_C, title: 'c' },
        ],
      }),
    );
    expect(writesUnder(gh, 'queue/').map((r) => [r.method, r.path, r.body])).toEqual([
      ['POST', `${API}/git/refs`, { ref: 'refs/heads/queue/main/b-7', sha: record.tipSha }],
    ]);
    // Every merge and ref move went to the staging namespace.
    expect(gh.calls('POST', `${API}/merges`).every((r) => (r.body as { base: string }).base === 'queue-build/main/b-7')).toBe(true);
    expect(gh.calls('PATCH', /git\/refs/).every((r) => r.path.includes('/git/refs/heads/queue-build/main/b-7'))).toBe(true);
  });

  it('returns conflict for a 409 and keeps building the rest on the previous tip', async () => {
    const { gh, client } = harness();
    gitModel(gh, { [HEAD_A]: { tree: sha('tA') }, [HEAD_B]: 'conflict', [HEAD_C]: { tree: sha('tAC') } });
    const record = published(
      await buildBatch(client, {
        repo: REPO,
        batchId: 'b-2',
        baseSha: BASE,
        entries: [
          { pr: 1, headSha: HEAD_A, title: 'a' },
          { pr: 2, headSha: HEAD_B, title: 'b' },
          { pr: 3, headSha: HEAD_C, title: 'c' },
        ],
      }),
    );
    expect(record.entries.map((e) => e.status)).toEqual(['applied', 'conflict', 'applied']);
    expect(record.entries[1]).toEqual({ pr: 2, headSha: HEAD_B, status: 'conflict', message: 'Merge conflict' });
    const third = record.entries[2];
    expect(third.status === 'applied' && third.parentSha).toBe(record.entries[0].status === 'applied' ? record.entries[0].squashSha : '');
    expect(gh.calls('POST', `${API}/git/commits`)).toHaveLength(2);
  });

  it('publishes the applied prefix when the batch ends at a conflict', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, { [HEAD_A]: { tree: sha('tA') }, [HEAD_B]: 'conflict' });
    const record = published(
      await buildBatch(client, {
        repo: REPO,
        batchId: 'b-8',
        baseSha: BASE,
        entries: [
          { pr: 1, headSha: HEAD_A, title: 'a' },
          { pr: 2, headSha: HEAD_B, title: 'b' },
        ],
      }),
    );
    expect(record.entries.map((e) => e.status)).toEqual(['applied', 'conflict']);
    expect(record.tipSha).toBe(sha('squash2'));
    expect(record.tipTree).toBe(sha('tA'));
    expect([...refs.entries()]).toEqual([['refs/heads/queue/main/b-8', sha('squash2')]]);
  });

  it('publishes nothing and removes the staging ref when no entry applied', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, { [HEAD_A]: 'conflict', [HEAD_B]: 'empty' });
    const result = await buildBatch(client, {
      repo: REPO,
      batchId: 'b-9',
      baseSha: BASE,
      entries: [
        { pr: 1, headSha: HEAD_A, title: 'a' },
        { pr: 2, headSha: HEAD_B, title: 'b' },
      ],
    });
    expect(result.kind).toBe('nothingApplied');
    expect(result.record.entries.map((e) => e.status)).toEqual(['conflict', 'empty']);
    expect(writesUnder(gh, 'queue/')).toHaveLength(0);
    expect(refs.size).toBe(0);
  });

  it('aborts on first conflict and deletes staging without publishing queue/ when stopOnConflict is true', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, { [HEAD_A]: { tree: sha('tA') }, [HEAD_B]: 'conflict', [HEAD_C]: { tree: sha('tAC') } });
    const result = await buildBatch(client, {
      repo: REPO,
      batchId: 'b-stop',
      baseSha: BASE,
      stopOnConflict: true,
      entries: [
        { pr: 1, headSha: HEAD_A, title: 'a' },
        { pr: 2, headSha: HEAD_B, title: 'b' },
        { pr: 3, headSha: HEAD_C, title: 'c' },
      ],
    });
    expect(result.kind).toBe('nothingApplied');
    expect(result.record.entries.map((e) => e.status)).toEqual(['applied', 'conflict']);
    expect(gh.calls('POST', `${API}/merges`)).toHaveLength(2);
    expect(writesUnder(gh, 'queue/')).toHaveLength(0);
    expect(refs.size).toBe(0);
  });

  it('records an already-contained head (204) as empty without a commit', async () => {
    const { gh, client } = harness();
    gitModel(gh, { [HEAD_A]: 'empty' });
    const result = await buildBatch(client, { repo: REPO, batchId: 'b-3', baseSha: BASE, entries: [{ pr: 5, headSha: HEAD_A, title: 'x' }] });
    expect(result.record.entries).toEqual([{ pr: 5, headSha: HEAD_A, status: 'empty', parentSha: BASE, tree: BASE_TREE }]);
    expect(result.record.tipSha).toBe(BASE);
    expect(gh.calls('POST', `${API}/git/commits`)).toHaveLength(0);
  });

  it('on a publish failure deletes nothing, keeps the staging ref, and publishBatch retries it', async () => {
    const { gh, client } = harness();
    let refuse = true;
    const refs = gitModel(gh, { [HEAD_A]: { tree: sha('tA') } }, { failCreate: (ref) => refuse && ref.startsWith('refs/heads/queue/') });
    const result = await buildBatch(client, { repo: REPO, batchId: 'b-10', baseSha: BASE, entries: [{ pr: 1, headSha: HEAD_A, title: 'a' }] });
    expect(result.kind).toBe('publishFailed');
    expect(result.kind === 'publishFailed' && result.message).toMatch(/could not publish queue\/main\/b-10: .*Repository rule violations/);
    expect(gh.calls('DELETE', /git\/refs/)).toHaveLength(0);
    expect([...refs.entries()]).toEqual([['refs/heads/queue-build/main/b-10', sha('squash2')]]);

    // The retry publishes from the record without rebuilding.
    refuse = false;
    const merges = gh.calls('POST', `${API}/merges`).length;
    const retry = await publishBatch(client, REPO, result.record);
    expect(retry.kind).toBe('published');
    expect(gh.calls('POST', `${API}/merges`)).toHaveLength(merges);
    expect([...refs.entries()]).toEqual([['refs/heads/queue/main/b-10', sha('squash2')]]);
  });

  it('treats an existing queue ref already at the tip as published (a lost answer to an earlier attempt)', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, { [HEAD_A]: { tree: sha('tA') } });
    const first = await buildBatch(client, { repo: REPO, batchId: 'b-11', baseSha: BASE, entries: [{ pr: 1, headSha: HEAD_A, title: 'a' }] });
    refs.set('refs/heads/queue-build/main/b-11', first.record.tipSha);
    expect((await publishBatch(client, REPO, first.record)).kind).toBe('published');
    refs.set('refs/heads/queue/main/b-11', sha('other'));
    expect((await publishBatch(client, REPO, first.record)).kind).toBe('publishFailed');
  });

  it('reports a staging ref it could not delete after publishing, without failing the batch', async () => {
    const { gh, client } = harness();
    gh.on('DELETE', /\/git\/refs\/heads\/queue-build\//, { status: 403, body: { message: 'Forbidden' } });
    gitModel(gh, { [HEAD_A]: { tree: sha('tA') } });
    const result = await buildBatch(client, { repo: REPO, batchId: 'b-12', baseSha: BASE, entries: [{ pr: 1, headSha: HEAD_A, title: 'a' }] });
    expect(result).toMatchObject({ kind: 'published', stagingLeft: 'queue-build/main/b-12' });
  });

  it('honours custom ref and staging prefixes', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, { [HEAD_A]: { tree: sha('tA') } });
    const record = published(
      await buildBatch(client, {
        repo: REPO,
        batchId: 'b-4',
        baseSha: BASE,
        refPrefix: 'qb-dev/',
        stagingPrefix: 'qb-dev-staging/',
        entries: [{ pr: 7, headSha: HEAD_A, title: 'x' }],
      }),
    );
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
    expect(failure.message).toMatch(/could not apply #2 to queue-build\/main\/b-5/);
    expect(failure.partial.entries.map((e) => e.pr)).toEqual([1]);
    expect(failure.refsCreated).toEqual(['queue-build/main/b-5']);
    expect(writesUnder(gh, 'queue/')).toHaveLength(0);
  });

  it('fails cleanly when the staging ref already exists', async () => {
    const { gh, client } = harness();
    const refs = gitModel(gh, {});
    refs.set('refs/heads/queue-build/main/b-6', sha('stale'));
    const error = (await buildBatch(client, { repo: REPO, batchId: 'b-6', baseSha: BASE, entries: [{ pr: 1, headSha: HEAD_A, title: 'a' }] }).catch(
      (e: unknown) => e,
    )) as TreeBuildError;
    expect(error).toBeInstanceOf(TreeBuildError);
    expect(error.refsCreated).toEqual([]);
    expect(error.message).toContain('Reference already exists');
  });

  it('rejects unsafe batch ids and unsafe or overlapping prefixes before calling GitHub', async () => {
    const { gh, client } = harness();
    const entries = [{ pr: 1, headSha: HEAD_A, title: 'a' }];
    await expect(buildBatch(client, { repo: REPO, batchId: '../main', baseSha: BASE, entries })).rejects.toThrow(/invalid batch id/);
    await expect(buildBatch(client, { repo: REPO, batchId: 'ok', baseSha: BASE, entries, refPrefix: 'queue/main' })).rejects.toThrow(/invalid ref prefix/);
    await expect(buildBatch(client, { repo: REPO, batchId: 'ok', baseSha: BASE, entries, stagingPrefix: 'queue/main/build/' })).rejects.toThrow(/overlaps/);
    await expect(buildBatch(client, { repo: REPO, batchId: 'ok', baseSha: BASE, entries, stagingPrefix: 'queue/main/' })).rejects.toThrow(/overlaps/);
    await expect(buildBatch(client, { repo: REPO, batchId: 'ok', baseSha: BASE, entries: [] })).rejects.toThrow(/at least one entry/);
    expect(gh.requests).toHaveLength(0);
  });

  it('anchors the staging ref on anchorBaseSha when stacking past a baseEquivalent merge', async () => {
    const MAIN_REAL = sha('realmain');
    const { gh, client } = harness();
    const refs = gitModel(gh, { [HEAD_A]: { tree: sha('tA') } });

    const record = published(
      await buildBatch(client, {
        repo: REPO,
        batchId: 'b-anchor',
        baseSha: BASE,
        anchorBaseSha: MAIN_REAL,
        entries: [{ pr: 11, headSha: HEAD_A, title: 'feat: a' }],
      }),
    );

    const commits = gh.calls('POST', `${API}/git/commits`).map((r) => r.body as { message: string; tree: string; parents: string[] });
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({ tree: BASE_TREE, parents: [MAIN_REAL] });
    expect(commits[0].message).toContain(`anchor b-anchor on ${MAIN_REAL.slice(0, 7)}`);
    expect(commits[1]).toMatchObject({ tree: sha('tA'), parents: [sha('squash1')] });
    expect(gh.calls('POST', `${API}/git/refs`).map((r) => r.body)).toEqual([
      { ref: 'refs/heads/queue-build/main/b-anchor', sha: sha('squash1') },
      { ref: 'refs/heads/queue/main/b-anchor', sha: sha('squash3') },
    ]);
    expect(record.baseSha).toBe(BASE);
    expect(record.baseTree).toBe(BASE_TREE);
    expect(record.tipSha).toBe(sha('squash3'));
    expect([...refs.entries()]).toEqual([['refs/heads/queue/main/b-anchor', sha('squash3')]]);
  });

  it('creates no anchor commit when anchorBaseSha matches baseSha', async () => {
    const { gh, client } = harness();
    gitModel(gh, { [HEAD_A]: { tree: sha('tA') } });
    await buildBatch(client, {
      repo: REPO,
      batchId: 'b-same',
      baseSha: BASE,
      anchorBaseSha: BASE,
      entries: [{ pr: 11, headSha: HEAD_A, title: 'feat: a' }],
    });
    const commits = gh.calls('POST', `${API}/git/commits`).map((r) => r.body as { parents: string[] });
    expect(commits).toHaveLength(1);
    expect(commits[0].parents).toEqual([BASE]);
  });

  it('fails cleanly before creating refs if creating the anchor commit fails', async () => {
    const { gh, client } = harness();
    gh.on('GET', `${API}/git/commits/${BASE}`, { status: 200, body: { sha: BASE, tree: { sha: BASE_TREE }, parents: [] } });
    gh.on('POST', `${API}/git/commits`, { status: 500, body: { message: 'Internal Error' } });

    const error = (await buildBatch(client, {
      repo: REPO,
      batchId: 'b-anchor-fail',
      baseSha: BASE,
      anchorBaseSha: sha('realmain'),
      entries: [{ pr: 11, headSha: HEAD_A, title: 'feat: a' }],
    }).catch((e: unknown) => e)) as TreeBuildError;

    expect(error).toBeInstanceOf(TreeBuildError);
    expect(error.message).toContain(`could not anchor queue-build/main/b-anchor-fail on ${sha('realmain').slice(0, 7)}`);
    expect(error.refsCreated).toEqual([]);
    expect(gh.calls('POST', `${API}/git/refs`)).toHaveLength(0);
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
