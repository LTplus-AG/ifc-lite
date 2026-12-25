/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `getCommitIndex` (and the `getPinnedModels` cache it shares with
 * `revision-methods.ts`): sweeping a project's version sets into a
 * per-model commit history.
 *
 * The field shapes mirrored here — date-only `lastModified`, a real
 * `version` revision number on a plain `files` area — are the ones a live
 * Dalux Build project was measured sending (2026-09-26, 22 version sets, 75
 * IFC files): every revision uploaded on one calendar day ties on
 * timestamp, which is why `version` has to outrank it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getCommitIndex, invalidateCommitIndex } from '../src/commit-index.js';
import { listVersionSetRevisions } from '../src/revision-methods.js';
import { getPinnedModels } from '../src/version-set-browse.js';
import { BrowserDaluxApiClient } from '../src/http-client.js';
import {
  createDaluxApiMock,
  createDaluxMockContext,
  DALUX_MOCK_BASE_URL,
  type DaluxMockWorld,
} from './dalux-api-mock.js';

function clientFor(world: DaluxMockWorld, pageSize = 1): BrowserDaluxApiClient {
  const ctx = createDaluxMockContext(createDaluxApiMock(world, { pageSize }));
  return new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' }, ctx);
}

function revision(id: string, version: string, lastModified: string, contentHash: string) {
  return { fileRevisionId: id, content: `BYTES-${id}`, version, lastModified, contentHash };
}

const WORLD: DaluxMockWorld = {
  projects: [
    {
      projectId: 'p-alpha',
      projectName: 'Alpha Tower',
      fileAreas: [
        {
          fileAreaId: 'fa-models',
          fileAreaName: 'Models',
          fileAreaType: 'DOCUMENTS',
          folders: [],
          files: [
            {
              fileId: 'file-structural',
              fileName: 'structural.ifc',
              fileRevisionId: 'rev-3',
              contentHash: 'hash-3',
              content: 'BYTES-rev-3',
              revisions: [
                revision('rev-1', '1', '2026-03-03', 'hash-1'),
                revision('rev-2', '2', '2026-09-12', 'hash-2'),
                revision('rev-3', '3', '2026-09-25', 'hash-3'),
              ],
            },
            { fileId: 'file-spec', fileName: 'spec.pdf', fileRevisionId: 'rev-spec', content: 'SPEC' },
          ],
        },
      ],
    },
  ],
};

// `versionSets` lives per-project. Rebuilt here as a function so each test
// gets its own set list rather than sharing (and mutating) one module-level
// array.
function worldWithSets(sets: DaluxMockWorld['projects'][number]['versionSets']): DaluxMockWorld {
  return {
    projects: [{ ...WORLD.projects[0], versionSets: sets }],
  };
}

describe('getCommitIndex', () => {
  beforeEach(() => {
    invalidateCommitIndex();
  });

  it('keeps only model files, dropping the documents a set also pins', async () => {
    const client = clientFor(
      worldWithSets([
        { versionSetId: 'vs-1', name: 'Initial delivery', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-1', 'file-spec': 'rev-spec' } },
      ]),
    );
    const index = await getCommitIndex(client, 'p-alpha');
    expect([...index.models.keys()]).toEqual(['file-structural']);
  });

  it('collapses two sets pinning the same revision into one commit', async () => {
    const client = clientFor(
      worldWithSets([
        { versionSetId: 'vs-2', name: 'Coordination round 14', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-2' } },
        { versionSetId: 'vs-3', name: 'Issued for tender', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-2' } },
      ]),
    );
    const index = await getCommitIndex(client, 'p-alpha');
    const history = index.models.get('file-structural')!;
    expect(history.commits).toHaveLength(1);
    expect(history.commits[0].versionSets.map((set) => set.versionSetId)).toEqual(['vs-2', 'vs-3']);
  });

  it('orders by revision number when every timestamp ties (Dalux sends date-only timestamps)', async () => {
    const flat = (id: string, version: string) => revision(id, version, '2026-09-25', `hash-${id}`);
    const client = clientFor({
      projects: [
        {
          ...WORLD.projects[0],
          fileAreas: [
            {
              ...WORLD.projects[0].fileAreas[0],
              files: [
                {
                  fileId: 'file-structural',
                  fileName: 'structural.ifc',
                  fileRevisionId: 'rev-3',
                  content: 'BYTES-rev-3',
                  revisions: [flat('rev-1', '1'), flat('rev-2', '2'), flat('rev-3', '3')],
                },
              ],
            },
          ],
          versionSets: [
            { versionSetId: 'vs-1', name: 'Set 1', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-1' } },
            { versionSetId: 'vs-2', name: 'Set 2', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-2' } },
            { versionSetId: 'vs-3', name: 'Set 3', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-3' } },
          ],
        },
      ],
    });
    const index = await getCommitIndex(client, 'p-alpha');
    const ids = index.models.get('file-structural')!.commits.map((commit) => commit.revisionId);
    expect(ids).toEqual(['rev-3', 'rev-2', 'rev-1']);
  });

  it('falls back to sweep order when neither revision numbers nor timestamps separate the rows', async () => {
    const bare = (id: string) => ({ fileRevisionId: id, content: `BYTES-${id}`, lastModified: '2026-09-25' });
    const client = clientFor({
      projects: [
        {
          ...WORLD.projects[0],
          fileAreas: [
            {
              ...WORLD.projects[0].fileAreas[0],
              files: [
                {
                  fileId: 'file-structural',
                  fileName: 'structural.ifc',
                  fileRevisionId: 'rev-3',
                  content: 'BYTES-rev-3',
                  revisions: [bare('rev-1'), bare('rev-2'), bare('rev-3')],
                },
              ],
            },
          ],
          versionSets: [
            { versionSetId: 'vs-1', name: 'Set 1', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-1' } },
            { versionSetId: 'vs-2', name: 'Set 2', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-2' } },
            { versionSetId: 'vs-3', name: 'Set 3', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-3' } },
          ],
        },
      ],
    });
    const index = await getCommitIndex(client, 'p-alpha');
    // Last set swept wins as newest — a stated assumption about an
    // undocumented list order, and the only signal left once revision
    // numbers and timestamps both tie.
    const ids = index.models.get('file-structural')!.commits.map((commit) => commit.revisionId);
    expect(ids).toEqual(['rev-3', 'rev-2', 'rev-1']);
  });

  it('marks the index truncated past the version-set sweep ceiling', async () => {
    const sets = Array.from({ length: 251 }, (_, i) => ({
      versionSetId: `vs-${i}`,
      name: `Set ${i}`,
      fileAreaId: 'fa-models',
      files: {},
    }));
    const client = clientFor(worldWithSets(sets), 50);
    const index = await getCommitIndex(client, 'p-alpha');
    expect(index.truncated).toBe(true);
    expect(index.versionSetCount).toBe(0);
    expect(index.models.size).toBe(0);
  });

  it('stops requesting pages after 251 valid sets establish oversize (#8647)', async () => {
    const sets = Array.from({ length: 1100 }, (_, i) => ({
      versionSetId: `vs-${i}`, name: `Set ${i}`, fileAreaId: 'fa-models', files: {},
    }));
    let requests = 0;
    const inner = createDaluxApiMock(worldWithSets(sets), { pageSize: 1 });
    const counting: typeof fetch = (input, init) => {
      requests += 1;
      return inner(input, init);
    };
    const client = new BrowserDaluxApiClient(
      { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' }, createDaluxMockContext(counting),
    );
    const index = await getCommitIndex(client, 'p-alpha');
    expect(index.truncated).toBe(true);
    expect(index.models.size).toBe(0);
    expect(requests).toBe(251);
  });

  it('caches the project sweep, while direct pinned-row reads are always fresh (#8647)', async () => {
    const spec = worldWithSets([
      { versionSetId: 'vs-1', name: 'Initial delivery', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-1' } },
    ]);
    let requests = 0;
    const inner = createDaluxApiMock(spec, { pageSize: 1 });
    const counting: typeof fetch = (input, init) => {
      requests += 1;
      return inner(input, init);
    };
    const client = new BrowserDaluxApiClient(
      { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' },
      createDaluxMockContext(counting),
    );

    await getCommitIndex(client, 'p-alpha');
    const afterFirstSweep = requests;
    // Direct reads are fresh: only the project index owns a cache.
    await getPinnedModels(client, 'p-alpha', 'vs-1');
    expect(requests).toBeGreaterThan(afterFirstSweep);
    const afterPinnedRead = requests;

    // A second call to the index itself, still within the TTL, is free too.
    await getCommitIndex(client, 'p-alpha');
    expect(requests).toBe(afterPinnedRead);
  });

  // Review on #8647 (louistrue, 2 Nov): the old comparator compared revision
  // numbers only when both sides had one, timestamps otherwise. With A (rev
  // 2, newest date), B (no number, middle date), C (rev 3, oldest date),
  // that rule gives C > A by number, A > B by date, and B > C by date -- a
  // cycle, so `Array.prototype.sort`'s result depends on which pairs it
  // happens to compare, i.e. on input order. Run every permutation of the
  // sweep order and require the identical result each time.
  it('orders a mix of numbered and unnumbered revisions the same way regardless of sweep order', async () => {
    const mixed = (id: string, version: string | undefined, lastModified: string) => ({
      fileRevisionId: id,
      content: `BYTES-${id}`,
      ...(version !== undefined ? { version } : {}),
      lastModified,
    });
    const world: DaluxMockWorld = {
      projects: [
        {
          ...WORLD.projects[0],
          fileAreas: [
            {
              ...WORLD.projects[0].fileAreas[0],
              files: [
                {
                  fileId: 'file-structural',
                  fileName: 'structural.ifc',
                  fileRevisionId: 'rev-A',
                  content: 'BYTES-rev-A',
                  revisions: [
                    mixed('rev-A', '2', '2026-01-03'),
                    mixed('rev-B', undefined, '2026-01-02'),
                    mixed('rev-C', '3', '2026-01-01'),
                  ],
                },
              ],
            },
          ],
          versionSets: [
            { versionSetId: 'vs-A', name: 'Set A', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-A' } },
            { versionSetId: 'vs-B', name: 'Set B', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-B' } },
            { versionSetId: 'vs-C', name: 'Set C', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-C' } },
          ],
        },
      ],
    };

    const permutationsOf = <T,>(items: readonly T[]): T[][] => {
      if (items.length <= 1) return [items.slice()];
      const out: T[][] = [];
      for (let i = 0; i < items.length; i++) {
        const rest = [...items.slice(0, i), ...items.slice(i + 1)];
        for (const tail of permutationsOf(rest)) out.push([items[i], ...tail]);
      }
      return out;
    };

    for (const order of permutationsOf(world.projects[0].versionSets!)) {
      invalidateCommitIndex();
      const client = clientFor({ projects: [{ ...world.projects[0], versionSets: order }] });
      const index = await getCommitIndex(client, 'p-alpha');
      expect(index.models.get('file-structural')!.commits.map((commit) => commit.revisionId))
        .toEqual(['rev-C', 'rev-A', 'rev-B']);
    }
  });

  it('invalidateCommitIndex forces fresh pinned rows on a refresh (#8647)', async () => {
    const spec = worldWithSets([
      { versionSetId: 'vs-1', name: 'Initial delivery', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-1' } },
    ]);
    let requests = 0;
    const inner = createDaluxApiMock(spec, { pageSize: 1 });
    const counting: typeof fetch = (input, init) => {
      requests += 1;
      return inner(input, init);
    };
    const client = new BrowserDaluxApiClient(
      { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' },
      createDaluxMockContext(counting),
    );

    await getCommitIndex(client, 'p-alpha');
    const afterFirstSweep = requests;
    invalidateCommitIndex();
    await getCommitIndex(client, 'p-alpha');
    expect(requests).toBeGreaterThan(afterFirstSweep);
  });

  // Review on #8647: the cache key was `baseUrl|projectId` only, so a node
  // switch or API-key rotation within the TTL silently returned the
  // PREVIOUS credential's index.
  it('does not share a cached index across different credentials at the same base URL', async () => {
    const spec = worldWithSets([
      { versionSetId: 'vs-1', name: 'Initial delivery', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-1' } },
    ]);
    let requests = 0;
    const inner = createDaluxApiMock(spec, { pageSize: 1 });
    const counting: typeof fetch = (input, init) => {
      requests += 1;
      return inner(input, init);
    };
    const ctx = createDaluxMockContext(counting);
    const keyOne = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'key-00059bba' }, ctx);
    const keyTwo = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'key-00089818' }, ctx);

    await getCommitIndex(keyOne, 'p-alpha');
    const afterFirstKey = requests;
    // A different key, same TTL window: must not reuse `keyOne`'s sweep.
    await getCommitIndex(keyTwo, 'p-alpha');
    expect(requests).toBeGreaterThan(afterFirstKey);
    const afterSecondKey = requests;
    // `keyOne`'s own entry is still there, untouched by `keyTwo`'s sweep.
    await getCommitIndex(keyOne, 'p-alpha');
    expect(requests).toBe(afterSecondKey);
  });

  // Review on #8647: a failed `/files` call was logged at debug level and
  // skipped, `truncated` stayed `false`, and the (incomplete) result was
  // cached for the full TTL.
  it('marks the index partial, and retries sooner than a complete sweep would', async () => {
    const spec = worldWithSets([
      { versionSetId: 'vs-good', name: 'Good set', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-1' } },
      { versionSetId: 'vs-bad', name: 'Bad set', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-1' } },
    ]);
    const inner = createDaluxApiMock(spec, { pageSize: 50 });
    let failBadSet = true;
    let requestsToBadSet = 0;
    const flaky: typeof fetch = (input, init) => {
      const href = typeof input === 'object' && input !== null && 'url' in input ? input.url : input.toString();
      const url = new URL(href);
      if (url.pathname.includes('/version_sets/vs-bad/files')) {
        requestsToBadSet += 1;
        if (failBadSet) return Promise.resolve(new Response('boom', { status: 500, statusText: 'Error' }));
      }
      return inner(input, init);
    };
    const client = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' }, createDaluxMockContext(flaky));

    const first = await getCommitIndex(client, 'p-alpha', undefined, 0);
    expect(first.partial).toBe(true);
    expect(first.truncated).toBe(false);
    // Failure isolation: the set that DID list must still contribute.
    expect(first.models.has('file-structural')).toBe(true);

    // Still within a COMPLETE sweep's TTL, but past the shorter partial one:
    // a partial result must not be remembered for the full window.
    failBadSet = false;
    const requestsBeforeRetry = requestsToBadSet;
    const second = await getCommitIndex(client, 'p-alpha', undefined, 60_000);
    expect(requestsToBadSet).toBeGreaterThan(requestsBeforeRetry);
    expect(second.partial).toBe(false);
  });

  it('refreshes a partial index after the wall clock moves backward (#8648)', async () => {
    const world = worldWithSets([{ versionSetId: 'vs-1', name: 'Set', fileAreaId: 'fa-models', files: {} }]);
    const inner = createDaluxApiMock(world);
    let broken = true;
    const fetcher: typeof fetch = (input, init) => {
      if (broken && String(input).includes('/version_sets/vs-1/files')) return Promise.resolve(new Response('unavailable', { status: 500 }));
      return inner(input, init);
    };
    const client = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' }, createDaluxMockContext(fetcher));
    expect((await getCommitIndex(client, 'p-alpha', undefined, 3_600_000)).partial).toBe(true);
    broken = false;
    expect((await getCommitIndex(client, 'p-alpha', undefined, 0)).partial).toBe(false);
  });

  // Review on #8647: a rejected old build must not evict a replacement.
  // In-flight builds now ignore TTL (#8648); explicit invalidation can still
  // replace an entry while its original callers await the old build.
  it('a rejected sweep evicts only its own cache entry, not a newer one', async () => {
    let resolveFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    let callCount = 0;
    const client = new BrowserDaluxApiClient(
      { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' },
      createDaluxMockContext(async (input, init) => {
        callCount += 1;
        if (callCount === 1) {
          await firstGate;
          throw new Error('first sweep network failure');
        }
        return createDaluxApiMock(worldWithSets([]), { pageSize: 1 })(input, init);
      }),
    );

    // Starts the first sweep (now = 0); it hangs on `firstGate`.
    const first = getCommitIndex(client, 'p-alpha', undefined, 0);
    // Explicit invalidation allows a fresh sweep without cancelling callers
    // already awaiting the first one. TTL alone must not start another build.
    invalidateCommitIndex();
    const second = await getCommitIndex(client, 'p-alpha', undefined, 10 * 60_000);
    expect(second.models.size).toBe(0);
    // Now let the first sweep's rejection land.
    resolveFirst();
    await expect(first).rejects.toThrow('first sweep network failure');

    // The second sweep's entry must still be cached -- a third call at the
    // same `now` must not re-sweep.
    const requestsBeforeThird = callCount;
    await getCommitIndex(client, 'p-alpha', undefined, 10 * 60_000);
    expect(callCount).toBe(requestsBeforeThird);
  });
});

describe('getPinnedModels', () => {
  beforeEach(() => {
    invalidateCommitIndex();
  });

  it('drops a pinned row with no revision id', async () => {
    // Dalux does send an empty-string `fileRevisionId` (see the note on
    // `LATEST_REVISION` in `mapping.ts`); pinning it this way is the only
    // path that reaches this provider's own drop-check rather than the
    // mock's own "nothing to pin" filter.
    const client = clientFor({
      projects: [
        {
          ...WORLD.projects[0],
          fileAreas: [
            {
              ...WORLD.projects[0].fileAreas[0],
              files: [{ fileId: 'file-blank', fileName: 'blank.ifc', fileRevisionId: '', content: 'X' }],
            },
          ],
          versionSets: [
            { versionSetId: 'vs-1', name: 'Set', fileAreaId: 'fa-models', files: { 'file-blank': '' } },
          ],
        },
      ],
    });
    const { models: pinned } = await getPinnedModels(client, 'p-alpha', 'vs-1');
    expect(pinned).toEqual([]);
  });
});

// Additional behavioural witnesses for the 7 Nov review of #8647.
describe('history sweep review regressions (#8647)', () => {
  beforeEach(() => invalidateCommitIndex());

  it('keeps numbered same-day revisions ordered beside a nonnumeric label', async () => {
    const base = WORLD.projects[0];
    const revisions = [revision('rev-4', '4', '2026-01-01', 'four'), revision('rev-5', '5', '2026-01-01', 'five'), revision('rev-A', 'A', '2026-01-01', 'letter')];
    const sets = revisions.map((r) => ({ versionSetId: r.fileRevisionId, name: r.fileRevisionId, fileAreaId: 'fa-models', files: { 'file-structural': r.fileRevisionId } }));
    for (const order of [sets, [...sets].reverse(), [sets[1], sets[0], sets[2]]]) {
      invalidateCommitIndex();
      const world: DaluxMockWorld = { projects: [{ ...base, versionSets: order, fileAreas: [{ ...base.fileAreas[0], files: [{ ...base.fileAreas[0].files[0], revisions }] }] }] };
      const result = await getCommitIndex(clientFor(world), 'p-alpha');
      expect(result.models.get('file-structural')?.commits.map((c) => c.revisionId)).toEqual(['rev-5', 'rev-4', 'rev-A']);
    }
  });

  it('a project rebuild reads changed pins even without explicit cache invalidation', async () => {
    const world = (id: string) => worldWithSets([{ versionSetId: 'vs-1', name: 'Unlocked', fileAreaId: 'fa-models', files: { 'file-structural': id } }]);
    let active = world('rev-1');
    const client = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' },
      createDaluxMockContext((input, init) => createDaluxApiMock(active)(input, init)));
    expect((await getCommitIndex(client, 'p-alpha', undefined, 0)).models.get('file-structural')?.commits[0].revisionId).toBe('rev-1');
    active = world('rev-2');
    expect((await getCommitIndex(client, 'p-alpha', undefined, 6 * 60_000)).models.get('file-structural')?.commits[0].revisionId).toBe('rev-2');
  });

  it('keeps project caches separate for the same API key on different nodes', async () => {
    const ctx = createDaluxMockContext(createDaluxApiMock(worldWithSets([{ versionSetId: 'vs-1', name: 'Set', fileAreaId: 'fa-models', files: { 'file-structural': 'rev-1' } }])));
    const one = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'same-key', node: 'node1' }, ctx);
    const two = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'same-key', node: 'node2' }, ctx);
    const first = await getCommitIndex(one, 'p-alpha');
    const second = await getCommitIndex(two, 'p-alpha');
    expect(second).not.toBe(first);
    expect(await getCommitIndex(one, 'p-alpha')).toBe(first);
  });

  it('reports a skipped undecodable version-set row as partial', async () => {
    const client = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' }, createDaluxMockContext(async () =>
      new Response(JSON.stringify({ items: [{ data: { name: 'missing required ids' } }] }), { headers: { 'Content-Type': 'application/json' } })));
    const index = await getCommitIndex(client, 'p-alpha');
    expect(index.partial).toBe(true);
    expect(index.truncated).toBe(false);
  });

  it('reports a skipped undecodable pinned-file row as partial', async () => {
    const inner = createDaluxApiMock(worldWithSets([{ versionSetId: 'vs-1', name: 'Set', fileAreaId: 'fa-models', files: {} }]));
    const client = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' }, createDaluxMockContext(async (input, init) => {
      const url = typeof input === 'object' && 'url' in input ? input.url : String(input);
      if (url.includes('/version_sets/vs-1/files')) return new Response(JSON.stringify({ items: [{ data: { fileName: 'missing-id.ifc' } }] }), { headers: { 'Content-Type': 'application/json' } });
      return inner(input, init);
    }));
    const index = await getCommitIndex(client, 'p-alpha');
    expect(index.partial).toBe(true);
    expect(index.models.size).toBe(0);
  });

  it('expires an index when the clock reads earlier than its build time (#8648)', async () => {
    let calls = 0;
    const inner = createDaluxApiMock(worldWithSets([]), { pageSize: 1 });
    const client = new BrowserDaluxApiClient(
      { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' },
      createDaluxMockContext((input, init) => {
        calls += 1;
        return inner(input, init);
      }),
    );
    await getCommitIndex(client, 'p-alpha', undefined, 10 * 60_000);
    const afterFirst = calls;
    // Same instant: served from cache.
    await getCommitIndex(client, 'p-alpha', undefined, 10 * 60_000);
    expect(calls).toBe(afterFirst);
    // A clock that went backwards gives no usable age; rebuild, don't keep it.
    await getCommitIndex(client, 'p-alpha', undefined, 0);
    expect(calls).toBeGreaterThan(afterFirst);
  });
});


describe('concurrent index retention (#8648)', () => {
  beforeEach(() => invalidateCommitIndex());

  it('shares an in-flight sweep even after its original TTL has elapsed', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const inner = createDaluxApiMock(worldWithSets([]));
    const client = new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' }, createDaluxMockContext(async (input, init) => {
      calls++; await gate; return inner(input, init);
    }));
    const first = getCommitIndex(client, 'p-alpha', undefined, 0);
    const second = getCommitIndex(client, 'p-alpha', undefined, 60 * 60_000);
    release();
    const [one, two] = await Promise.all([first, second]);
    expect(two).toBe(one);
    expect(calls).toBe(1);
  });

  it('evicts settled excess indexes after nine simultaneous builds complete', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const inner = createDaluxApiMock(worldWithSets([]));
    const clients = Array.from({ length: 9 }, () => new BrowserDaluxApiClient({ baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' }, createDaluxMockContext(async (input, init) => {
      await gate; return inner(input, init);
    })));
    const pending = clients.map(client => getCommitIndex(client, 'p-alpha', undefined, 0));
    release();
    const indexes = await Promise.all(pending);
    expect(await getCommitIndex(clients[0], 'p-alpha', undefined, 0)).not.toBe(indexes[0]);
  });
});

/** What the viewer's `SourceHost` does around every provider request: a 429 or 503 that carries `Retry-After`
 * is asked for again after that wait, three tries and 30 seconds of waiting at most. */
function hostFetch(inner: typeof fetch): typeof fetch {
  return async (input, init) => {
    let waited = 0;
    for (let attempt = 1; ; attempt++) {
      const response = await inner(input, init);
      const header = response.headers.get('Retry-After');
      if ((response.status !== 429 && response.status !== 503) || header === null || attempt === 3) return response;
      const wait = Math.min(Number(header) * 1000, 30_000 - waited);
      if (wait <= 0) return response;
      waited += wait;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  };
}

describe('bounded parallel sweep and throttling resilience', () => {
  beforeEach(() => invalidateCommitIndex());
  afterEach(() => { vi.useRealTimers(); });

  function makeMultiSetWorld(setCount: number): DaluxMockWorld {
    const revisions = Array.from({ length: setCount }, (_, i) =>
      revision(`rev-${i + 1}`, String(i + 1), `2026-01-${String((i % 28) + 1).padStart(2, '0')}`, `hash-${i + 1}`),
    );
    const versionSets = Array.from({ length: setCount }, (_, i) => ({
      versionSetId: `vs-${i}`,
      name: `Set ${i}`,
      fileAreaId: 'fa-models',
      files: { 'file-structural': `rev-${i + 1}` },
    }));
    return {
      projects: [{
        ...WORLD.projects[0],
        fileAreas: [{
          ...WORLD.projects[0].fileAreas[0],
          files: [{
            fileId: 'file-structural',
            fileName: 'structural.ifc',
            fileRevisionId: `rev-${setCount}`,
            content: `BYTES-rev-${setCount}`,
            revisions,
          }],
        }],
        versionSets,
      }],
    };
  }

  async function startHttpDaluxServer(
    world: DaluxMockWorld,
    behavior: {
      delayMs?: number;
      maxReqPerSec?: number;
      refuseEveryNth?: number;
      refuseStatus?: number;
      retryAfterHeader?: string;
      dropOnRequest?: number;
      permanentStatus?: number;
      malformedOnRequest?: number;
      onSetFiles?: () => void;
    } = {},
  ) {
    const { createServer } = await import('node:http');
    const mockFetch = createDaluxApiMock(world, { pageSize: 100 });
    let inFlight = 0;
    let maxInFlight = 0;
    let reqCount = 0;
    let setFilesReqCount = 0;
    let maxInFlightAfterThrottle = 0;
    let throttledAt = 0;
    let faults = 0;
    const windowTimestamps: number[] = [];

    const server = createServer(async (req, res) => {
      reqCount += 1;
      const isSetFiles = (req.url ?? '').includes('/version_sets/') && (req.url ?? '').includes('/files');
      if (isSetFiles) {
        setFilesReqCount += 1;
        behavior.onSetFiles?.();
      }
      // Taken before the delay: requests that wait together must not share a number.
      const ordinal = setFilesReqCount;
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      if (throttledAt > 0 && reqCount > throttledAt && inFlight > maxInFlightAfterThrottle) {
        maxInFlightAfterThrottle = inFlight;
      }

      try {
        if (behavior.delayMs) {
          await new Promise((resolve) => setTimeout(resolve, behavior.delayMs));
        }
        if (isSetFiles && behavior.permanentStatus) {
          if (throttledAt === 0) throttledAt = reqCount;
          res.writeHead(behavior.permanentStatus, {
            'content-type': 'text/plain',
            ...(behavior.retryAfterHeader !== undefined ? { 'retry-after': behavior.retryAfterHeader } : {}),
          });
          res.end('busy');
          return;
        }
        if (isSetFiles && behavior.malformedOnRequest === ordinal) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ items: [], links: {} }));
          return;
        }
        if (isSetFiles && behavior.dropOnRequest && ordinal === behavior.dropOnRequest) {
          if (throttledAt === 0) throttledAt = reqCount;
          faults += 1;
          res.destroy();
          return;
        }
        if (isSetFiles && behavior.refuseEveryNth && ordinal % behavior.refuseEveryNth === 0) {
          if (throttledAt === 0) throttledAt = reqCount;
          res.writeHead(behavior.refuseStatus ?? 429, {
            'content-type': 'text/plain',
            ...(behavior.retryAfterHeader !== undefined ? { 'retry-after': behavior.retryAfterHeader } : {}),
          });
          faults += 1;
          res.end('rate limited');
          return;
        }
        if (isSetFiles && behavior.maxReqPerSec) {
          const now = Date.now();
          while (windowTimestamps.length > 0 && now - windowTimestamps[0] >= 1000) {
            windowTimestamps.shift();
          }
          if (windowTimestamps.length >= behavior.maxReqPerSec) {
            if (throttledAt === 0) throttledAt = reqCount;
            res.writeHead(429, {
              'content-type': 'text/plain',
              'retry-after': behavior.retryAfterHeader ?? '1',
            });
            res.end('too many requests');
            return;
          }
          windowTimestamps.push(now);
        }

        const upstream = await mockFetch(`${DALUX_MOCK_BASE_URL}${req.url ?? ''}`);
        const body = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' });
        res.end(body);
      } finally {
        inFlight -= 1;
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    const client = new BrowserDaluxApiClient(
      { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' },
      createDaluxMockContext(hostFetch((input, init) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const parsed = new URL(raw);
        const rel = parsed.pathname.replace(/^\/service\/api/, '') + parsed.search;
        return fetch(`${baseUrl}${rel}`, init);
      })),
    );

    return {
      client,
      stats: () => ({ maxInFlight, reqCount, setFilesReqCount, maxInFlightAfterThrottle, throttledAt, faults }),
      close: () => new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
    };
  }

  it('fetches version-set files with bounded concurrency (2..4 in flight) and exact commit order', async () => {
    const world = makeMultiSetWorld(12);
    const srv = await startHttpDaluxServer(world, { delayMs: 25 });
    try {
      const index = await getCommitIndex(srv.client, 'p-alpha');
      expect(index.partial).toBe(false);
      expect(index.versionSetCount).toBe(12);
      const commits = index.models.get('file-structural')!.commits;
      expect(commits.map((c) => c.revisionId)).toEqual(
        Array.from({ length: 12 }, (_, i) => `rev-${12 - i}`),
      );
      const { maxInFlight } = srv.stats();
      expect(maxInFlight).toBeGreaterThan(1);
      expect(maxInFlight).toBeLessThanOrEqual(4);
    } finally {
      await srv.close();
    }
  });

  it('loses no rows when a server enforces N requests/second with 429 + Retry-After', async () => {
    const world = makeMultiSetWorld(8);
    const srv = await startHttpDaluxServer(world, { delayMs: 10, maxReqPerSec: 4, retryAfterHeader: '1' });
    try {
      const index = await getCommitIndex(srv.client, 'p-alpha');
      expect(index.partial).toBe(false);
      expect(index.models.get('file-structural')!.commits).toHaveLength(8);
      const s = srv.stats();
      expect(s.maxInFlight).toBeLessThanOrEqual(4);
      expect(s.throttledAt).toBeGreaterThan(0);
    } finally {
      await srv.close();
    }
  });

  it('recovers without losing any version set when every fifth request returns 429 or 503', async () => {
    for (const status of [429, 503]) {
      invalidateCommitIndex();
      const world = makeMultiSetWorld(12);
      const srv = await startHttpDaluxServer(world, {
        delayMs: 10,
        refuseEveryNth: 5,
        refuseStatus: status,
      });
      try {
        const index = await getCommitIndex(srv.client, 'p-alpha');
        expect(index.partial).toBe(false);
        expect(index.models.get('file-structural')!.commits.map((c) => c.revisionId)).toEqual(
          Array.from({ length: 12 }, (_, i) => `rev-${12 - i}`),
        );
        const s = srv.stats();
        expect(s.maxInFlight).toBeLessThanOrEqual(4);
        // Request 5 is refused with three others under way; from then on every fifth of a serial run.
        expect(s.faults).toBeGreaterThanOrEqual(2);
        expect(s.setFilesReqCount).toBe(12 + s.faults);
      } finally {
        await srv.close();
      }
    }
  });

  it('recovers without losing any version set when the connection drops midway', async () => {
    const world = makeMultiSetWorld(10);
    const srv = await startHttpDaluxServer(world, { delayMs: 15, dropOnRequest: 5 });
    try {
      const index = await getCommitIndex(srv.client, 'p-alpha');
      expect(index.partial).toBe(false);
      expect(index.models.get('file-structural')!.commits).toHaveLength(10);
      expect(srv.stats()).toMatchObject({ faults: 1, setFilesReqCount: 11 });
      expect(srv.stats().maxInFlight).toBeLessThanOrEqual(4);
    } finally {
      await srv.close();
    }
  });

  it('caps in-flight requests at 4 under 600 ms server latency', async () => {
    const world = makeMultiSetWorld(8);
    const srv = await startHttpDaluxServer(world, { delayMs: 600 });
    try {
      const index = await getCommitIndex(srv.client, 'p-alpha');
      expect(index.partial).toBe(false);
      expect(index.models.get('file-structural')!.commits).toHaveLength(8);
      expect(srv.stats().maxInFlight).toBe(4);
    } finally {
      await srv.close();
    }
  }, 15_000);

  it('rejects a caller that cancels during the sweep and completes the sweep for the others, as before', async () => {
    const controller = new AbortController();
    const srv = await startHttpDaluxServer(makeMultiSetWorld(8), {
      delayMs: 25,
      onSetFiles: () => controller.abort(new DOMException('cancelled', 'AbortError')),
    });
    const ref = { projectId: 'p-alpha', containerId: 'fa-models', fileId: 'file-structural' };
    try {
      const cancelled = listVersionSetRevisions(srv.client, ref, { signal: controller.signal });
      const other = listVersionSetRevisions(srv.client, ref);
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      expect((await other).items).toHaveLength(8);
      expect(srv.stats().setFilesReqCount).toBe(8);
    } finally {
      await srv.close();
    }
  });

  it('stops when one set has used its tries, because an incomplete history is not shown', async () => {
    const srv = await startHttpDaluxServer(makeMultiSetWorld(12), { permanentStatus: 503 });
    try {
      const index = await getCommitIndex(srv.client, 'p-alpha');
      expect(index.partial).toBe(true);
      expect(index.models.size).toBe(0);
      // Four at once and three more tries for the first; the other eight are not asked for.
      expect(srv.stats().setFilesReqCount).toBe(7);
    } finally {
      await srv.close();
    }
  });

  it('reports a busy server after about a minute, however many sets wait behind it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    const mock = createDaluxApiMock(makeMultiSetWorld(40), { pageSize: 100 });
    let refusals = 0;
    const client = new BrowserDaluxApiClient(
      { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' },
      createDaluxMockContext(hostFetch(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!/version_sets\/[^/]+\/files/.test(url)) return mock(input, init);
        refusals++;
        return new Response('busy', { status: 503, headers: { 'Retry-After': '30' } });
      })),
    );
    const start = performance.now();
    let seconds = -1;
    const history = listVersionSetRevisions(client, { projectId: 'p-alpha', containerId: 'fa-models', fileId: 'file-structural' })
      .catch((error: unknown) => error)
      .finally(() => { seconds = (performance.now() - start) / 1000; });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(String(await history)).toContain('Revision history is incomplete');
    // 30 s for the first four at once and 30 s for the one that is asked for again. One after another: 40 x 30 s.
    expect(seconds).toBeGreaterThan(60);
    expect(seconds).toBeLessThan(61);
    // Two tries each within the host's 30 s: four lists, and the first of them once more.
    expect(refusals).toBe(10);
  });

  it('starts no further try that would begin after the 30 seconds for trying again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    const mock = createDaluxApiMock(makeMultiSetWorld(1), { pageSize: 100 });
    const starts: number[] = [];
    const client = new BrowserDaluxApiClient(
      { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' },
      createDaluxMockContext(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!/version_sets\/[^/]+\/files/.test(url)) return mock(input, init);
        starts.push(performance.now());
        await new Promise((resolve) => setTimeout(resolve, 29_600));
        return new Response('busy', { status: 503 });
      }),
    );
    const pending = getCommitIndex(client, 'p-alpha');
    await vi.advanceTimersByTimeAsync(600_000);
    expect((await pending).partial).toBe(true);
    // The second try takes 150 ms + 29.6 s; a third would start after 30.05 s.
    expect(starts.map((at) => at - starts[0])).toEqual([0, 29_750]);
  });

  it('reads one list at a time once a refusal has reached the sweep', async () => {
    const mock = createDaluxApiMock(makeMultiSetWorld(12), { pageSize: 100 });
    let inFlight = 0, requests = 0, refused = false;
    const underWay: number[] = [];
    const client = new BrowserDaluxApiClient(
      { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'test-key' },
      createDaluxMockContext(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!/version_sets\/[^/]+\/files/.test(url)) return mock(input, init);
        const first = ++requests === 1;
        inFlight += 1;
        if (refused) underWay.push(inFlight);
        await new Promise((resolve) => setTimeout(resolve, first ? 5 : 40));
        inFlight -= 1;
        if (!first) return mock(input, init);
        refused = true;
        return new Response('busy', { status: 429 });
      }),
    );
    const index = await getCommitIndex(client, 'p-alpha');
    expect(index.partial).toBe(false);
    expect(index.models.get('file-structural')!.commits).toHaveLength(12);
    // The refused list again and the eight that had not started.
    expect(underWay).toEqual(Array.from({ length: 9 }, () => 1));
  });

  it('asks only once for a set that fails with another error, as before', async () => {
    const srv = await startHttpDaluxServer(makeMultiSetWorld(6), { permanentStatus: 404 });
    try {
      const index = await getCommitIndex(srv.client, 'p-alpha');
      expect(index.partial).toBe(true);
      expect(srv.stats().setFilesReqCount).toBe(6);
    } finally {
      await srv.close();
    }
  });

  it('asks only once for a set with a malformed answer, as before', async () => {
    // `links` is not a list, so decoding throws a TypeError, like a failed connection.
    const srv = await startHttpDaluxServer(makeMultiSetWorld(6), { malformedOnRequest: 1 });
    try {
      const index = await getCommitIndex(srv.client, 'p-alpha');
      expect(index.partial).toBe(true);
      expect(srv.stats().setFilesReqCount).toBe(6);
    } finally {
      await srv.close();
    }
  });
});
