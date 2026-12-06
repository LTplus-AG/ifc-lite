/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * C-8: a batch of three PRs merging through `runTick` against a stateful fake
 * GitHub, one entry per tick, and a Worker that dies in the middle of it.
 * The invariants: every merge request is sent at most once, each entry lands
 * on the commit the previous one landed as, the last one lands the tested tip
 * tree, and a `main` that moved in between stops the batch.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import type { DoMemory, World } from '../../src/core/world.js';
import type { ReadWorldOptions, ReadWorldResult } from '../../src/github/read-world.js';
import type { Journal } from '../../src/runtime/state.js';
import { runTick, type TickDeps } from '../../src/runtime/tick.js';
import { API, REPO, harness, type FakeGitHub } from '../github/fake-github.js';
import { MAIN, T0, admitted, greenRun, memory, multiBatch, outcomes, policy, pr, sha, world } from '../helpers.js';
import { MemoryStorage } from './doubles.js';

const PRS = [pr(41), pr(42), pr(43)];
const TIP = sha('tip-b-0001');
/** Tree recorded for each entry by the tree builder (multiBatch): entry i lands tree-b-0001-<i+1>. */
const treeOf = (n: number) => `tree-b-0001-${n - 40}`;
const size3 = policy((p) => (p.batching.maxSize = 3));

/** GitHub as one repository: main moves when a merge lands; `rogue` moves it outside the queue. */
class Repo {
  main = MAIN;
  readonly merged = new Map<number, string>();
  readonly commits = new Map<string, { tree: string; parent: string }>();
  /** The next merge of this PR lands, but the Worker dies before it hears the answer. */
  landThenDie: number | null = null;
  /** Merges of a PR GitHub still refuses with 405 "Base branch was modified" (nothing lands). */
  readonly refuse = new Map<number, number>();

  rogue(s: string): void {
    this.commits.set(s, { tree: 'tree-rogue', parent: this.main });
    this.main = s;
  }

  script(gh: FakeGitHub): void {
    gh.on('GET', `${API}/git/ref/heads/main`, () => ({ status: 200, body: { object: { sha: this.main } } }));
    gh.on('GET', /\/pulls\/\d+\/commits$/, { status: 200, body: [] });
    gh.on('GET', /\/pulls\/\d+$/, (req) => {
      const n = Number(req.path.split('/').pop());
      const m = this.merged.get(n);
      const p = PRS.find((x) => x.number === n);
      return {
        status: 200,
        body: { number: n, state: m ? 'closed' : 'open', merged: !!m, merge_commit_sha: m ?? null, title: `PR ${n}`, body: '', user: { login: 'dev' }, head: { sha: p?.headSha }, base: { ref: 'main' } },
      };
    });
    gh.on('PUT', /\/pulls\/\d+\/merge$/, (req) => {
      const n = Number(req.path.split('/').at(-2));
      const left = this.refuse.get(n) ?? 0;
      if (left > 0) {
        this.refuse.set(n, left - 1);
        return { status: 405, body: { message: 'Base branch was modified. Review and try the merge again.' } };
      }
      const s = sha(`m${n}`);
      // A squash of entry n onto main: GitHub computes the same tree the tree builder recorded.
      this.commits.set(s, { tree: treeOf(n), parent: this.main });
      this.merged.set(n, s);
      this.main = s;
      if (this.landThenDie === n) {
        this.landThenDie = null;
        return { status: 502, body: { message: 'bad gateway' } };
      }
      return { status: 200, body: { sha: s, merged: true } };
    });
    gh.on('GET', /\/git\/commits\/[^/]+$/, (req) => {
      const s = req.path.split('/').pop() ?? '';
      const c = this.commits.get(s);
      return c ? { status: 200, body: { sha: s, tree: { sha: c.tree }, parents: [{ sha: c.parent }] } } : { status: 404, body: { message: 'Not Found' } };
    });
    gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    gh.on('DELETE', /\/git\/refs\/heads\//, { status: 204 });
  }

  read() {
    return async (opts: ReadWorldOptions): Promise<ReadWorldResult> => {
      const w: World = world({
        policy: size3,
        base: { ref: 'main', sha: this.main, tree: this.commits.get(this.main)?.tree ?? 'tree-main' },
        prs: PRS.filter((p) => !this.merged.has(p.number)),
        runs: [greenRun(TIP)],
        memory: opts.memory,
        now: opts.now,
      });
      return { world: w, meta: new Map(PRS.map((p) => [p.number, { title: `PR ${p.number}`, body: '', author: 'dev' }])), grokCommits: [], requests: 0 };
    };
  }
}

/** b-0001 holds #41, #42, #43, built on main and green (testing for `minutes`). */
function seed(storage: MemoryStorage, minutes = 5): void {
  const m: DoMemory = memory((x) => {
    PRS.forEach((p, i) => admitted(x, p, T0 - 300_000 + i));
    x.recentOutcomes = outcomes(20);
    x.batches = [multiBatch('b-0001', PRS, { testingSince: T0 - minutes * 60_000 })];
    x.counters.batchSeq = 1;
  });
  storage.data.set('memory', m);
  storage.data.set('cursor', { since: T0 - 1, seen: [] });
}

const clock = { now: T0 };

function deps(storage: MemoryStorage, gh: ReturnType<typeof harness>, repo: Repo): TickDeps {
  let n = 0;
  return { storage, client: gh.client, repo: REPO, now: () => clock.now, grokManagerEnabled: false, budget: 100, readWorld: repo.read(), newId: () => `t-${++n}` };
}

/** A fresh Worker instance on the same storage and repository. */
function instance(repo: Repo) {
  const h = harness();
  repo.script(h.gh);
  return h;
}

const puts = (gh: FakeGitHub, n: number) => gh.calls('PUT', `${API}/pulls/${n}/merge`).length;
const mem = (s: MemoryStorage) => s.data.get('memory') as DoMemory;

describe('a batch of three merging across ticks', () => {
  beforeEach(() => {
    clock.now = T0;
  });

  it('lands one entry per tick, each on the previous merge, ending on the tested tip tree', async () => {
    const storage = new MemoryStorage();
    seed(storage);
    const repo = new Repo();
    const h = instance(repo);
    for (const n of [41, 42, 43]) {
      const { report } = await runTick(deps(storage, h, repo));
      expect(report.ok, report.error ?? '').toBe(true);
      expect(report.facts).toContainEqual(expect.objectContaining({ kind: 'merge', pr: n, outcome: 'merged' }));
    }
    expect([41, 42, 43].map((n) => puts(h.gh, n))).toEqual([1, 1, 1]);
    // Each merge checked main at the previous merge before sending.
    expect(repo.commits.get(sha('m42'))?.parent).toBe(sha('m41'));
    expect(repo.commits.get(sha('m43'))?.parent).toBe(sha('m42'));
    // Main's tree is the tip tree CI tested.
    expect(repo.commits.get(repo.main)?.tree).toBe(multiBatch('b-0001', PRS).tipTree);
    const m = mem(storage);
    expect(m.batches).toEqual([]);
    expect(m.baseEquivalent).toBe(TIP);
    expect(m.pause).toEqual({ manual: null, safety: null });
  });

  it('survives a redeploy after entry 2 landed but before its answer was journalled: recovered, not resent, entry 3 lands', async () => {
    const storage = new MemoryStorage();
    seed(storage);
    const repo = new Repo();
    let h = instance(repo);
    await runTick(deps(storage, h, repo)); // #41 lands

    // Puts: 1 journal written, 2 mergeEntry started, 3 mergeEntry done <- dies here.
    storage.crashOnPut(3);
    const dead = await runTick(deps(storage, h, repo));
    expect(dead.report.ok).toBe(false);
    expect(puts(h.gh, 42)).toBe(1);
    const journal = storage.data.get('journal') as Journal;
    expect(journal.items.find((i) => i.prepared.action.kind === 'mergeEntry')).toMatchObject({ state: 'started', prepared: { action: { pr: 42 }, expectedBaseSha: sha('m41') } });

    h = instance(repo);
    const { report } = await runTick(deps(storage, h, repo));
    expect(report.recovered).toBe(true);
    expect(report.ok, report.error ?? '').toBe(true);
    expect(puts(h.gh, 42), 'a landed merge is never resent').toBe(0);
    expect(report.facts).toContainEqual(expect.objectContaining({ kind: 'merge', pr: 42, outcome: 'merged', detail: 'recovered after restart' }));
    expect(report.facts).toContainEqual(expect.objectContaining({ kind: 'merge', pr: 43, outcome: 'merged' }));
    expect(puts(h.gh, 43)).toBe(1);
    expect(repo.commits.get(repo.main)).toEqual({ tree: treeOf(43), parent: sha('m42') });
    expect(mem(storage).batches).toEqual([]);
    expect(mem(storage).pause.safety).toBeNull();
  });

  it('an ambiguous answer for entry 2 (landed, 502) pauses the queue; entry 3 does not merge', async () => {
    const storage = new MemoryStorage();
    seed(storage);
    const repo = new Repo();
    const h = instance(repo);
    await runTick(deps(storage, h, repo)); // #41
    repo.landThenDie = 42;
    await runTick(deps(storage, h, repo));
    expect(mem(storage).pause.safety?.cause).toBe('merge-unknown');
    await runTick(deps(storage, h, repo));
    expect(puts(h.gh, 43)).toBe(0);
  });

  it('main moved outside the queue between entries 1 and 2 while the Worker was down: nothing more merges', async () => {
    const storage = new MemoryStorage();
    seed(storage);
    const repo = new Repo();
    let h = instance(repo);
    await runTick(deps(storage, h, repo)); // #41
    // Dies right after journalling the #42 merge as started, before sending it.
    storage.crashOnPut(2);
    const dead = await runTick(deps(storage, h, repo));
    expect(dead.report.ok).toBe(false);
    repo.rogue(sha('rogue'));

    h = instance(repo);
    const { report } = await runTick(deps(storage, h, repo));
    expect(report.recovered).toBe(true);
    expect(puts(h.gh, 42) + puts(h.gh, 43)).toBe(0);
    expect(mem(storage).pause.safety).not.toBeNull();
    // Later ticks keep it stopped until a maintainer resumes.
    await runTick(deps(storage, h, repo));
    expect(puts(h.gh, 42) + puts(h.gh, 43)).toBe(0);
  });
  it('a 405 "Base branch was modified" on entry 2 is retried after its backoff, not left until the batch timeout', async () => {
    const storage = new MemoryStorage();
    seed(storage);
    const repo = new Repo();
    repo.refuse.set(42, 1);
    const h = instance(repo);
    await runTick(deps(storage, h, repo)); // #41
    const refused = await runTick(deps(storage, h, repo));
    expect(refused.report.actions.find((a) => a.kind === 'mergeEntry')).toMatchObject({ status: 'failed', pr: 42 });
    expect(mem(storage).batches[0].entries[1].mergeRefused?.count).toBe(1);
    // Inside the backoff: not asked again.
    clock.now += 10_000;
    await runTick(deps(storage, h, repo));
    expect(puts(h.gh, 42)).toBe(1);
    // After it: asked again through the checked path, lands, and entry 3 follows.
    clock.now += 30_000;
    await runTick(deps(storage, h, repo));
    await runTick(deps(storage, h, repo));
    expect([41, 42, 43].map((n) => puts(h.gh, n))).toEqual([1, 2, 1]);
    expect(repo.commits.get(repo.main)).toEqual({ tree: treeOf(43), parent: sha('m42') });
    expect(mem(storage).batches).toEqual([]);
    expect(mem(storage).pause.safety).toBeNull();
  });

  it('entry 2 refused 3 times: the half-landed batch is dropped at once with an alert, never merged further', async () => {
    const storage = new MemoryStorage();
    seed(storage);
    const repo = new Repo();
    repo.refuse.set(42, 99);
    const h = instance(repo);
    await runTick(deps(storage, h, repo)); // #41
    const reports = [];
    for (let i = 0; i < 4; i++) {
      reports.push((await runTick(deps(storage, h, repo))).report);
      clock.now += 120_000;
    }
    expect(puts(h.gh, 42)).toBe(3);
    expect(puts(h.gh, 43)).toBe(0);
    const last = reports[3];
    expect(last.actions).toContainEqual(expect.objectContaining({ kind: 'deleteRef', detail: expect.stringContaining('queue/main/b-0001') }));
    expect(last.actions.filter((a) => a.kind === 'alert').length).toBeGreaterThanOrEqual(2); // gave up + partial-merge notice
    expect(mem(storage).batches.some((b) => b.id === 'b-0001')).toBe(false);
    // Well inside batch_timeout_min: the refusal never waited for it.
    expect(clock.now - T0).toBeLessThan(15 * 60_000);
  });

  it('a batch that started landing at minute 89 still lands its next entry after minute 90', async () => {
    const storage = new MemoryStorage();
    seed(storage, 89);
    const repo = new Repo();
    const h = instance(repo);
    await runTick(deps(storage, h, repo)); // #41 at minute 89
    clock.now += 5 * 60_000; // minute 94, past batch_timeout_min
    await runTick(deps(storage, h, repo));
    await runTick(deps(storage, h, repo));
    expect([41, 42, 43].map((n) => puts(h.gh, n))).toEqual([1, 1, 1]);
    expect(repo.commits.get(repo.main)?.tree).toBe(treeOf(43));
    expect(mem(storage).batches).toEqual([]);
  });
});
