/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { recordBuild, recordMerge, resumeQueue } from '../src/core/memory.js';
import { LANDING_TIMEOUT_MS } from '../src/core/plan-batches.js';
import { plan, step } from '../src/core/plan.js';
import type { Action, World } from '../src/core/world.js';
import { PLAN_FIXTURES } from './fixtures/plan-transitions.js';
import { failFastPolicy } from './fixtures/fail-fast-jobs.js';
import { MAIN, POLICY, REQUIRED, T0, admitted, batch, greenRun, job, memory, outcomes, policy, pr, run, sha, world } from './helpers.js';

const MUTATING = new Set(['buildBatch', 'mergeEntry', 'rerunFailed', 'eject', 'deleteRef', 'cancelRuns', 'pause', 'resume', 'startTrain', 'label']);

describe('speculative conflicts', () => {
  it('waits for the conflicting prefix and retries after it leaves without blocking unrelated builds', () => {
    const first = pr(1);
    const second = pr(2);
    const unrelated = pr(3);
    const prefix = batch('b-0001', first);
    const state = memory((m) => {
      admitted(m, first);
      admitted(m, second);
      admitted(m, unrelated);
      m.counters.batchSeq = 2;
      m.batches = [prefix, batch('b-0002', second, {
        baseSha: prefix.refSha ?? '',
        status: 'building',
        refSha: null,
        testingSince: null,
        conflict: { pr: second.number, detail: '409 merge conflict' },
      })];
    });

    const deferred = step(world({ prs: [first, second, unrelated], memory: state }));
    expect(deferred.actions).not.toContainEqual(expect.objectContaining({ kind: 'eject' }));
    expect(deferred.actions).toContainEqual(expect.objectContaining({
      kind: 'queueCheck', pr: 2, title: 'Waiting: merge conflict with queue prefix (#1)',
    }));
    expect(deferred.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [3] }));
    expect(deferred.memory.entries['2'].ejectedHead).toBeNull();

    const released = step(world({ prs: [second], memory: deferred.memory }));
    expect(released.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', base: MAIN, prs: [2] }));
    expect(released.memory.entries['2'].speculativeConflict).toBeUndefined();
  });

  it('releases a deferred PR when its predecessor is held by admission', () => {
    const predecessor = pr(2, { labels: ['queue', 'risk:high'] });
    const deferred = pr(1);
    const state = memory((m) => {
      admitted(m, predecessor, T0 - 100_000);
      admitted(m, deferred);
      m.entries['1'].speculativeConflict = { baseSha: MAIN, prefix: [{ pr: 2, headSha: predecessor.headSha }] };
    });
    const result = step(world({ prs: [deferred, predecessor], memory: state, switches: { queueEnabled: true, grokKill: 'on' } }));
    expect(result.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [1] }));
    expect(result.memory.entries['1'].speculativeConflict).toBeUndefined();
  });

  it('records regained readiness before checking a speculative conflict', () => {
    const predecessor = pr(1);
    const deferred = pr(2);
    const state = memory((m) => {
      admitted(m, predecessor);
      admitted(m, deferred);
      m.batches = [batch('b-0001', predecessor)];
      m.entries['2'].speculativeConflict = { baseSha: MAIN, prefix: [{ pr: 1, headSha: predecessor.headSha }] };
    });
    const pending = pr(2, { checks: { ...deferred.checks, CLA: 'pending' } });
    const paused = step(world({ prs: [predecessor, pending], memory: state }));
    expect(paused.memory.entries['2'].readySince).toBeNull();

    const resumed = step(world({
      prs: [predecessor, deferred], memory: paused.memory,
      switches: { queueEnabled: true, grokKill: 'on' },
    }));
    expect(resumed.memory.entries['2'].readySince).toBe(T0);
    expect(resumed.actions).toContainEqual(expect.objectContaining({
      kind: 'queueCheck', pr: 2, title: 'Waiting: merge conflict with queue prefix (#1)',
    }));
  });
});

describe('plan transition fixtures', () => {
  it('has at least 40 fixtures with unique names', () => {
    expect(PLAN_FIXTURES.length).toBeGreaterThanOrEqual(40);
    expect(new Set(PLAN_FIXTURES.map((f) => f.name)).size).toBe(PLAN_FIXTURES.length);
  });

  for (const f of PLAN_FIXTURES) {
    it(f.name, () => {
      const w = f.world();
      const before = structuredClone(w);
      const { actions, memory } = step(w);
      expect(w, 'step must not mutate its input').toEqual(before);
      for (const want of f.includes ?? []) {
        expect(actions.some((a) => matches(a, want)), `missing ${JSON.stringify(want)} in ${JSON.stringify(actions)}`).toBe(true);
      }
      for (const kind of f.excludes ?? []) {
        expect(actions.filter((a) => a.kind === kind), `unexpected ${kind}`).toEqual([]);
      }
      f.memory?.(memory);
      expect(plan(f.world())).toEqual(actions);
    });
  }

  it('every mergeEntry in every fixture carries a non-empty expectTree', () => {
    for (const f of PLAN_FIXTURES) {
      for (const a of step(f.world()).actions) {
        if (a.kind === 'mergeEntry') expect(a.expectTree, f.name).toMatch(/\S/);
      }
    }
  });

  it('report-only mode never emits a mutating action in any fixture', () => {
    for (const f of PLAN_FIXTURES) {
      const w = f.world();
      w.switches = { ...w.switches, queueEnabled: false };
      const leaked = step(w).actions.filter((a) => MUTATING.has(a.kind));
      expect(leaked, f.name).toEqual([]);
    }
  });

  it('with the kill switch on, no fixture relays an event or asks a decision', () => {
    for (const f of PLAN_FIXTURES) {
      const w = f.world();
      w.switches = { ...w.switches, grokKill: 'on' };
      const grok = step(w).actions.filter((a) => a.kind === 'emitEvent' || a.kind === 'requestDecision');
      expect(grok, f.name).toEqual([]);
    }
  });

  it('nothing merges or builds while the queue is safety-paused, in any fixture', () => {
    for (const f of PLAN_FIXTURES) {
      const w = f.world();
      w.memory = { ...w.memory, pause: { ...w.memory.pause, safety: { kind: 'safety', cause: 'tree-mismatch', reason: 'test', since: T0 } } };
      expect(step(w).actions.filter((a) => a.kind === 'mergeEntry' || a.kind === 'buildBatch'), f.name).toEqual([]);
    }
  });

  it('nothing new is built while the queue is manually paused, in any fixture', () => {
    for (const f of PLAN_FIXTURES) {
      const w = f.world();
      w.memory = { ...w.memory, pause: { ...w.memory.pause, manual: { kind: 'manual', source: 'command', reason: 'test', since: T0 } } };
      expect(step(w).actions.filter((a) => a.kind === 'buildBatch'), f.name).toEqual([]);
    }
  });

  it('a manual pause never changes whether a fixture merges, unless a safety pause holds', () => {
    for (const f of PLAN_FIXTURES) {
      const w = f.world();
      if (w.memory.pause.safety) continue;
      const merges = (x: World) => step(x).actions.filter((a) => a.kind === 'mergeEntry');
      const paused = { ...w, memory: { ...w.memory, pause: { ...w.memory.pause, manual: { kind: 'manual' as const, source: 'command' as const, reason: 'test', since: T0 } } } };
      expect(merges(paused), f.name).toEqual(merges(w));
    }
  });

  it('stray-ref sweep leaves non-queue refs alone', () => {
    const { actions } = step(world({ queueRefs: [{ name: 'feature/x', sha: sha('f') }] }));
    expect(actions).toEqual([]);
  });
});

/** Shallow-deep partial match, equivalent to toMatchObject for plain data. */
function matches(actual: unknown, want: unknown): boolean {
  if (want === null || typeof want !== 'object') return Object.is(actual, want);
  // Vitest asymmetric matchers, e.g. `expect.stringContaining(...)` in a fixture.
  const asym = want as { asymmetricMatch?: (v: unknown) => boolean };
  if (typeof asym.asymmetricMatch === 'function') return asym.asymmetricMatch(actual);
  if (Array.isArray(want)) {
    return Array.isArray(actual) && actual.length === want.length && want.every((w, i) => matches(actual[i], w));
  }
  if (actual === null || typeof actual !== 'object') return false;
  return Object.entries(want).every(([k, v]) => matches((actual as Record<string, unknown>)[k], v));
}

describe('plan scenarios across ticks', () => {
  /** Runs one tick and carries the memory forward, as the Durable Object would. */
  function tick(w: World): { actions: Action[]; next: (over: Partial<World>) => World } {
    const { actions, memory } = step(w);
    return { actions, next: (over) => ({ ...w, ...over, memory: over.memory ?? memory }) };
  }

  it('E-1: ready → admitted → built → tested → merged, and our own merge does not pause', () => {
    const p1 = pr(1);
    let t = tick(world({ prs: [p1] }));
    expect(t.actions.map((a) => a.kind)).toContain('requestDecision');

    t = tick(t.next({ now: T0 + 121_000 }));
    const build = t.actions.find((a) => a.kind === 'buildBatch');
    expect(build).toMatchObject({ base: MAIN, prs: [1] });

    let w = t.next({ now: T0 + 130_000 });
    w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['tree-1'] }, T0 + 130_000) };
    t = tick({ ...w, runs: [greenRun(sha('tip1'))] });
    const merge = t.actions.find((a) => a.kind === 'mergeEntry');
    expect(merge).toEqual({ kind: 'mergeEntry', batchId: 'b-0001', pr: 1, headSha: p1.headSha, expectTree: 'tree-1' });

    w = t.next({});
    const after = recordMerge(w.memory, 'b-0001', 1, sha('main2'));
    t = tick({ ...w, memory: after, prs: [], runs: [], base: { ref: 'main', sha: sha('main2'), tree: 'tree-1' }, queueRefs: [{ name: 'queue/main/b-0001', sha: sha('tip1') }] });
    expect(t.actions).toEqual([{ kind: 'deleteRef', name: 'queue/main/b-0001' }]);
  });

  it('requires Version Packages freshness v2 at admission and again before landing (#14086)', () => {
    const switches = { queueEnabled: true, grokKill: 'on' as const };
    const train = pr(1, { headRef: 'changeset-release/main' });
    const first = tick(world({ prs: [train], switches }));
    expect(first.actions.some(a => a.kind === 'buildBatch')).toBe(true);
    const w = first.next({ now: T0 + 10_000 });
    const built = recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['tree-1'] }, w.now);
    const ready = { ...w, memory: built, runs: [greenRun(sha('tip1'))] };
    expect(tick(ready).actions.some(a => a.kind === 'mergeEntry')).toBe(true);
    for (const releaseFreshnessBase of [MAIN.slice(0, -1) + '1', null]) {
      const prs = [{ ...train, releaseFreshnessBase }];
      expect(tick({ ...ready, prs }).actions.some(a => a.kind === 'mergeEntry')).toBe(false);
    }
    for (const state of ['failure', 'pending', 'skipped', undefined] as const) {
      const checks = { ...train.checks };
      if (state) checks['Version Packages freshness v2'] = state;
      else delete checks['Version Packages freshness v2'];
      const prs = [{ ...train, checks }];
      expect(tick(world({ prs, switches })).actions.some(a => a.kind === 'buildBatch')).toBe(false);
      expect(tick({ ...ready, prs }).actions.some(a => a.kind === 'mergeEntry')).toBe(false);
    }
  });

  it('a release train never stacks on a running batch: it waits for it to land, then builds on main', () => {
    // A changeset-release/* PR stacked on a batch that adds a changeset would be
    // refused by test.yml's late-changeset gate (it would land a version commit
    // with a changeset it did not consume). Mergify interrupts the running
    // checks to avoid that; the bot waits instead.
    const switches = { queueEnabled: true, grokKill: 'on' as const };
    const p1 = pr(1);
    const train = pr(2, { headRef: 'changeset-release/main' });
    let t = tick(world({ prs: [p1], switches }));
    expect(t.actions.find((a) => a.kind === 'buildBatch')).toMatchObject({ base: MAIN, prs: [1] });

    let w = t.next({ now: T0 + 10_000 });
    w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['tree-1'] }, T0 + 10_000) };
    t = tick({ ...w, prs: [p1, train] });
    expect(t.actions.filter((a) => a.kind === 'buildBatch'), 'the train must not stack on b-0001').toEqual([]);
    expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'queueCheck', pr: 2, status: 'queued' }));

    t = tick(t.next({ runs: [greenRun(sha('tip1'))] }));
    expect(t.actions.find((a) => a.kind === 'mergeEntry')).toMatchObject({ pr: 1 });
    expect(t.actions.filter((a) => a.kind === 'buildBatch')).toEqual([]);

    w = t.next({});
    const after = recordMerge(w.memory, 'b-0001', 1, sha('main2'));
    t = tick({ ...w, memory: after, prs: [train], runs: [], base: { ref: 'main', sha: sha('main2'), tree: 'tree-1' } });
    expect(t.actions.some(a => a.kind === 'buildBatch')).toBe(false);
    t = tick(t.next({ prs: [{ ...train, releaseFreshnessBase: sha('main2') }] }));
    expect(t.actions.find((a) => a.kind === 'buildBatch')).toMatchObject({ base: sha('main2'), prs: [2] });
  });

  describe('C-8 batching', () => {
    const size3 = policy((p) => {
      p.batching.maxSize = 3;
      p.batching.parallel = 3;
    });
    const switches = { queueEnabled: true, grokKill: 'on' as const };
    const ps = [pr(1), pr(2), pr(3)];
    const queued = (recent = outcomes(20)) =>
      memory((m) => {
        ps.forEach((p, i) => admitted(m, p, T0 - 300_000 + i * 1000));
        m.recentOutcomes = recent;
      });
    const red = (tip: string) => run(tip, [job(REQUIRED[0], 'failure', { failedStep: 'Run build', logExcerpt: 'Error: build failed' })]);
    const mainAt = (s: string, tree: string) => ({ ref: 'main' as const, sha: s, tree });

    it('a batch of 3 lands entry by entry, each on the previous merge, and main ends on the tested tip tree', () => {
      let t = tick(world({ prs: ps, policy: size3, switches, memory: queued(outcomes(19, 1)) }));
      expect(t.actions.find((a) => a.kind === 'buildBatch')).toMatchObject({ batchId: 'b-0001', base: MAIN, prs: [1, 2, 3] });

      let w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['tree-a', 'tree-ab', 'tree-abc'], tipTree: 'tree-abc' }, T0) };
      const runs = [greenRun(sha('tip1'))];
      const expected: Array<[number, string, string]> = [
        [1, 'tree-a', MAIN],
        [2, 'tree-ab', sha('m1')],
        [3, 'tree-abc', sha('m2')],
      ];
      for (const [n, tree, base] of expected) {
        t = tick({ ...w, runs, base: mainAt(base, 'x'), prs: ps.filter((p) => p.number >= n) });
        const merges = t.actions.filter((a) => a.kind === 'mergeEntry');
        expect(merges, `entry #${n}`).toEqual([{ kind: 'mergeEntry', batchId: 'b-0001', pr: n, headSha: ps[n - 1].headSha, expectTree: tree }]);
        expect(t.actions.filter((a) => a.kind === 'deleteRef' || a.kind === 'pause' || a.kind === 'buildBatch')).toEqual([]);
        w = t.next({});
        // The runtime ran merge.ts: main was at `base`, the new commit has `tree` on parent `base`.
        w = { ...w, memory: recordMerge(w.memory, 'b-0001', n, sha(`m${n}`)) };
      }
      // Fully landed: main's tree is the tip tree CI tested; a batch stacked on the tip stays valid.
      expect(w.memory.batches).toEqual([]);
      expect(w.memory.baseSha).toBe(sha('m3'));
      expect(w.memory.baseEquivalent).toBe(sha('tip1'));
      expect(w.memory.recentOutcomes?.slice(-4)).toEqual(['failed', 'merged', 'merged', 'merged']);
      t = tick({ ...w, prs: [], runs: [], base: mainAt(sha('m3'), 'tree-abc'), queueRefs: [{ name: 'queue/main/b-0001', sha: sha('tip1') }] });
      expect(t.actions).toEqual([{ kind: 'deleteRef', name: 'queue/main/b-0001' }]);
    });

    it('builds a one-PR bisect group alone when the fallback batch size is 3', () => {
      const mem = queued(outcomes(13, 7));
      mem.entries['1'].group = 'b-0000/0';
      mem.entries['2'].group = 'b-0000/1';
      const adaptive = policy((p) => { p.batching.minSize = 3; });
      const t = tick(world({ prs: ps, policy: adaptive, switches, memory: mem }));
      expect(t.actions.find((a) => a.kind === 'buildBatch')).toMatchObject({ prs: [1] });
    });

    it('a failed batch of 3 is bisected: the culprit is ejected alone, the other two land', () => {
      let t = tick(world({ prs: ps, policy: size3, switches, memory: queued() }));
      let w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['t1', 't12', 't123'], tipTree: 't123' }, T0) };

      // Round 1 fails for real: nobody ejected, #1 rebuilt alone at the front.
      t = tick({ ...w, runs: [red(sha('tip1'))] });
      expect(t.actions.filter((a) => a.kind === 'eject')).toEqual([]);
      expect(t.actions.find((a) => a.kind === 'buildBatch')).toMatchObject({ batchId: 'b-0002', base: MAIN, prs: [1] });

      // The groups stack: #2 alone on #1's tip, #3 alone on #2's tip.
      w = t.next({ runs: [] });
      w = { ...w, memory: recordBuild(w.memory, 'b-0002', { ok: true, refSha: sha('tip2'), trees: ['t1'], tipTree: 't1' }, T0) };
      t = tick(w);
      expect(t.actions.find((a) => a.kind === 'buildBatch')).toMatchObject({ batchId: 'b-0003', base: sha('tip2'), prs: [2] });
      w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0003', { ok: true, refSha: sha('tip3'), trees: ['t12'], tipTree: 't12' }, T0) };
      t = tick(w);
      expect(t.actions.find((a) => a.kind === 'buildBatch')).toMatchObject({ batchId: 'b-0004', base: sha('tip3'), prs: [3] });
      w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0004', { ok: true, refSha: sha('tip4'), trees: ['t123'], tipTree: 't123' }, T0) };

      // #1 green, #2 red alone (the culprit), #3 still running.
      t = tick({ ...w, runs: [greenRun(sha('tip2')), red(sha('tip3'))] });
      expect(t.actions.find((a) => a.kind === 'mergeEntry')).toMatchObject({ pr: 1, expectTree: 't1' });
      expect(t.actions.filter((a) => a.kind === 'eject')).toEqual([expect.objectContaining({ pr: 2, reason: 'ci-failure' })]);
      expect(t.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0004' });
      // #3 is rebuilt at once without the culprit, stacked on #1's tip.
      expect(t.actions.find((a) => a.kind === 'buildBatch')).toMatchObject({ batchId: 'b-0005', base: sha('tip2'), prs: [3] });

      w = t.next({});
      w = { ...w, memory: recordMerge(w.memory, 'b-0002', 1, sha('m1')) };
      w = { ...w, memory: recordBuild(w.memory, 'b-0005', { ok: true, refSha: sha('tip5'), trees: ['t13'], tipTree: 't13' }, T0) };
      t = tick({ ...w, base: mainAt(sha('m1'), 't1'), prs: [ps[1], ps[2]], runs: [greenRun(sha('tip5'))] });
      const id = 'b-0005';
      expect(t.actions.find((a) => a.kind === 'mergeEntry')).toMatchObject({ pr: 3, expectTree: 't13' });
      w = t.next({});
      w = { ...w, memory: recordMerge(w.memory, id, 3, sha('m3')) };
      // One failure for the culprit, one merge per innocent PR.
      expect(w.memory.recentOutcomes?.slice(-3)).toEqual(['failed', 'merged', 'merged']);
      expect(w.memory.entries['2'].ejectedHead).toBe(ps[1].headSha);
    });

    it('drops a partly merged batch after safety resume without claiming main holds the intermediate tree', () => {
      const two = ps.slice(0, 2);
      const m = memory((x) => {
        two.forEach((p, i) => admitted(x, p, T0 - 300_000 + i * 1000));
        x.recentOutcomes = outcomes(20);
      });
      let t = tick(world({ prs: two, policy: size3, switches, memory: m }));
      let w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['t1', 't12'], tipTree: 't12' }, T0) };
      w = { ...w, memory: recordMerge(w.memory, 'b-0001', 1, sha('m1'), T0) };
      const rogue = mainAt(sha('rogue'), 'tree-rogue');
      t = tick({ ...w, prs: [two[1]], runs: [greenRun(sha('tip1'))], base: rogue });
      const m1 = t.next({}).memory;
      expect(m1.pause.safety?.cause).toBe('base-moved');
      const resumed = tick(t.next({ memory: resumeQueue(m1, { scope: 'safety', baseSha: rogue.sha }), base: rogue, runs: [] }));
      const alert = resumed.actions.find((a) => a.kind === 'alert');
      expect(alert && alert.kind === 'alert' ? alert.text : '').toContain(`main moved to ${rogue.sha.slice(0, 7)}`);
      expect(alert && alert.kind === 'alert' ? alert.text : '').not.toContain('intermediate tree');
      expect(resumed.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', base: rogue.sha, prs: [2] }));
    });

    it('does not eject remaining PRs when a batch tip fails CI after partial landing', () => {
      const two = ps.slice(0, 2);
      const m = memory((x) => {
        two.forEach((p, i) => admitted(x, p, T0 - 300_000 + i * 1000));
        x.recentOutcomes = outcomes(20);
      });
      let t = tick(world({ prs: two, policy: size3, switches, memory: m }));
      let w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['t1', 't12'], tipTree: 't12' }, T0) };
      w = { ...w, memory: recordMerge(w.memory, 'b-0001', 1, sha('m1'), T0) };
      t = tick({ ...w, prs: [two[1]], runs: [red(sha('tip1'))], base: mainAt(sha('m1'), 't1') });
      expect(t.actions.filter((a) => a.kind === 'eject')).toEqual([]);
      expect(t.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', base: sha('m1'), prs: [2] }));
      expect(t.next({}).memory.entries['2'].ejectedHead).toBeNull();
    });

    it('drops a partly merged batch whose next entry stays pending past LANDING_TIMEOUT_MS', () => {
      const two = ps.slice(0, 2);
      const m = memory((x) => {
        two.forEach((p, i) => admitted(x, p, T0 - 300_000 + i * 1000));
        x.recentOutcomes = outcomes(20);
      });
      let t = tick(world({ prs: two, policy: size3, switches, memory: m }));
      let w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['t1', 't12'], tipTree: 't12' }, T0) };
      w = { ...w, memory: recordMerge(w.memory, 'b-0001', 1, sha('m1'), T0) };
      const pendingTwo = pr(2, { checks: { CLA: 'success', 'PR review signal': 'pending', 'PR viewer selection': 'success' } });

      t = tick({ ...w, now: T0 + 5 * 60_000, prs: [pendingTwo], runs: [greenRun(sha('tip1'))], base: mainAt(sha('m1'), 't1') });
      expect(t.actions.filter((a) => a.kind === 'deleteRef')).toEqual([]);
      expect(t.next({}).memory.batches).toHaveLength(1);

      t = tick({ ...w, now: T0 + LANDING_TIMEOUT_MS + 1000, prs: [pendingTwo], runs: [greenRun(sha('tip1'))], base: mainAt(sha('m1'), 't1') });
      expect(t.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'alert', severity: 'info', text: expect.stringContaining('timed out while landing') }));
      expect(t.next({}).memory.batches).toEqual([]);
    });

    it('keeps a partly merged green batch across a safety pause past LANDING_TIMEOUT_MS and resumes merging on recovery', () => {
      const two = ps.slice(0, 2);
      const m = memory((x) => {
        two.forEach((p, i) => admitted(x, p, T0 - 300_000 + i * 1000));
        x.recentOutcomes = outcomes(20);
      });
      let t = tick(world({ prs: two, policy: size3, switches, memory: m }));
      let w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['t1', 't12'], tipTree: 't12' }, T0) };
      w = { ...w, memory: recordMerge(w.memory, 'b-0001', 1, sha('m1'), T0) };
      w.memory.pause.safety = { kind: 'safety', cause: 'breaker', reason: 'infra failed twice', since: T0 };

      const resumedAt = T0 + 30 * 60_000;
      t = tick({ ...w, now: resumedAt, prs: [two[1]], runs: [greenRun(sha('tip1'))], base: mainAt(sha('m1'), 't1') });
      expect(t.actions.filter((a) => a.kind === 'deleteRef' || a.kind === 'mergeEntry')).toEqual([]);
      const pausedMem = t.next({}).memory;
      expect(pausedMem.batches).toHaveLength(1);

      t = tick({
        ...w,
        now: resumedAt,
        prs: [two[1]],
        runs: [greenRun(sha('tip1'))],
        base: mainAt(sha('m1'), 't1'),
        memory: resumeQueue(pausedMem, { scope: 'safety', baseSha: sha('m1') }, resumedAt),
      });
      expect(t.actions.filter((a) => a.kind === 'deleteRef')).toEqual([]);
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'mergeEntry', batchId: 'b-0001', pr: 2, expectTree: 't12' }));

      const resumedMem = t.next({}).memory;
      t = tick({
        ...w,
        now: resumedAt + LANDING_TIMEOUT_MS + 1000,
        prs: [two[1]],
        runs: [greenRun(sha('tip1'))],
        base: mainAt(sha('m1'), 't1'),
        memory: resumedMem,
      });
      expect(t.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'alert', severity: 'info', text: expect.stringContaining('timed out while landing') }));
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', base: sha('m1'), prs: [2] }));
      expect(t.next({}).memory.batches.map((b) => b.id)).toEqual(['b-0002']);
    });

    it('drops a partly merged green batch that stalls past LANDING_TIMEOUT_MS without mergeRefused (e.g. repeated 429s)', () => {
      const two = ps.slice(0, 2);
      const m = memory((x) => {
        two.forEach((p, i) => admitted(x, p, T0 - 300_000 + i * 1000));
        x.recentOutcomes = outcomes(20);
      });
      let t = tick(world({ prs: two, policy: size3, switches, memory: m }));
      let w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['t1', 't12'], tipTree: 't12' }, T0) };
      w = { ...w, memory: recordMerge(w.memory, 'b-0001', 1, sha('m1'), T0) };

      t = tick({ ...w, now: T0 + 5 * 60_000, prs: [two[1]], runs: [greenRun(sha('tip1'))], base: mainAt(sha('m1'), 't1') });
      expect(t.actions.filter((a) => a.kind === 'deleteRef')).toEqual([]);
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'mergeEntry', batchId: 'b-0001', pr: 2, expectTree: 't12' }));
      expect(t.next({}).memory.batches).toHaveLength(1);

      t = tick({ ...w, now: T0 + LANDING_TIMEOUT_MS + 1000, prs: [two[1]], runs: [greenRun(sha('tip1'))], base: mainAt(sha('m1'), 't1') });
      expect(t.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'alert', severity: 'info', text: expect.stringContaining('timed out while landing') }));
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', base: sha('m1'), prs: [2] }));
      expect(t.next({}).memory.batches.map((b) => b.id)).toEqual(['b-0002']);
    });

    it('/queue resume safety refreshes lastMergedAt on a partly merged green batch past LANDING_TIMEOUT_MS', () => {
      const two = ps.slice(0, 2);
      const m = memory((x) => {
        two.forEach((p, i) => admitted(x, p, T0 - 300_000 + i * 1000));
        x.recentOutcomes = outcomes(20);
      });
      let t = tick(world({ prs: two, policy: size3, switches, memory: m }));
      let w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['t1', 't12'], tipTree: 't12' }, T0) };
      w = { ...w, memory: recordMerge(w.memory, 'b-0001', 1, sha('m1'), T0) };
      w.memory.pause.safety = { kind: 'safety', cause: 'breaker', reason: 'infra failed twice', since: T0 };

      const resumedAt = T0 + 30 * 60_000;
      t = tick({
        ...w,
        now: resumedAt,
        prs: [two[1]],
        runs: [greenRun(sha('tip1'))],
        base: mainAt(sha('m1'), 't1'),
        commands: [
          {
            commentId: 901,
            target: 'control',
            author: 'louistrue',
            authorCanWrite: true,
            body: '/queue resume safety',
            grokRun: null,
            createdAt: resumedAt - 1000,
          },
        ],
      });
      expect(t.actions.filter((a) => a.kind === 'deleteRef')).toEqual([]);
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'resume', scope: 'safety' }));
      expect(t.actions).toContainEqual(expect.objectContaining({ kind: 'mergeEntry', batchId: 'b-0001', pr: 2, expectTree: 't12' }));
      const resumedMem = t.next({}).memory;
      expect(resumedMem.batches[0]?.lastMergedAt).toBe(resumedAt);
    });

    it('skips early fail-fast on a partly merged batch whose checks still read pending', () => {
      const two = ps.slice(0, 2);
      const ffSize3 = failFastPolicy((p) => {
        p.batching.maxSize = 3;
        p.batching.parallel = 3;
      });
      const m = memory((x) => {
        two.forEach((p, i) => admitted(x, p, T0 - 300_000 + i * 1000));
        x.recentOutcomes = outcomes(20);
      });
      let t = tick(world({ prs: two, policy: ffSize3, switches: { queueEnabled: true, grokKill: 'off' }, memory: m }));
      let w = t.next({});
      w = { ...w, memory: recordBuild(w.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['t1', 't12'], tipTree: 't12' }, T0) };
      w = { ...w, memory: recordMerge(w.memory, 'b-0001', 1, sha('m1'), T0) };
      const pendingWithEarlyFail = run(
        sha('tip1'),
        [job(REQUIRED[0], null), job(REQUIRED[1], 'success'), job(REQUIRED[2], null), job('Node guards', 'failure', { failedStep: 'Guards', logExcerpt: 'AssertionError' })],
        { runId: 100, status: 'in_progress' },
      );

      t = tick({ ...w, now: T0 + 60_000, prs: [two[1]], runs: [pendingWithEarlyFail], base: mainAt(sha('m1'), 't1') });
      expect(t.actions.filter((a) => a.kind === 'requestDecision' || a.kind === 'eject' || a.kind === 'deleteRef')).toEqual([]);
      expect(t.next({}).memory.batches).toHaveLength(1);
    });
  });

  it('E-8: a manual resume keeps a base-move safety pause; the safety resume adopts main and rebuilds', () => {
    const p1 = pr(1);
    const t0 = step(world({ prs: [p1], memory: step(world({ prs: [p1], switches: { queueEnabled: true, grokKill: 'on' } })).memory }));
    expect(t0.memory.batches).toHaveLength(1);
    const built = recordBuild(t0.memory, 'b-0001', { ok: true, refSha: sha('tip1'), trees: ['tree-1'] }, T0);
    const rogue = { ref: 'main' as const, sha: sha('rogue'), tree: 'tree-rogue' };
    const paused = step(world({ base: rogue, prs: [p1], runs: [greenRun(sha('tip1'))], memory: built }));
    expect(paused.actions.some((a) => a.kind === 'mergeEntry')).toBe(false);
    expect(paused.memory.pause.safety?.cause).toBe('base-moved');

    const manualOnly = step(world({ base: rogue, prs: [p1], memory: resumeQueue(paused.memory, { scope: 'manual' }) }));
    expect(manualOnly.actions.filter((a) => a.kind === 'buildBatch' || a.kind === 'mergeEntry')).toEqual([]);
    expect(manualOnly.memory.pause.safety?.cause).toBe('base-moved');

    const resumed = step(world({ base: rogue, prs: [p1], memory: resumeQueue(paused.memory, { scope: 'safety', baseSha: rogue.sha }) }));
    expect(resumed.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
    expect(resumed.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', base: rogue.sha, prs: [1] }));
  });
});

describe('a green batch is not discarded by batch_timeout_min', () => {
  const timeoutMs = POLICY.queueRef.batchTimeoutMin * 60_000;
  const required = POLICY.queueRef.requiredChecks;

  /** Batches whose testing started at T0, observed `ageMs` later. */
  function aged(ageMs: number, prs: ReturnType<typeof pr>[], batches: ReturnType<typeof batch>[], runs: World['runs']): World {
    return world({
      now: T0 + ageMs,
      prs,
      runs,
      memory: memory((m) => {
        for (const p of prs) admitted(m, p);
        m.batches = batches.map((b) => ({ ...b, createdAt: T0, testingSince: T0 }));
        m.counters.batchSeq = batches.length;
      }),
    });
  }

  function ofKind(actions: Action[], kind: Action['kind']): Action[] {
    return actions.filter((a) => a.kind === kind);
  }

  it('merges a bottom batch whose required checks passed past batchTimeoutMin', () => {
    const p = pr(1);
    const b = batch('b-0001', p);
    const actions = plan(aged(timeoutMs + 30_000, [p], [b], [greenRun(b.refSha ?? '')]));
    expect(actions).toContainEqual(expect.objectContaining({ kind: 'mergeEntry', batchId: 'b-0001', pr: 1, expectTree: 'tree-b-0001' }));
    expect(ofKind(actions, 'deleteRef')).toEqual([]);
    expect(actions.filter((a) => a.kind === 'alert' && a.text.includes('timed out'))).toEqual([]);
  });

  it('keeps a stacked green batch when the bottom one passed past batchTimeoutMin', () => {
    const p1 = pr(1);
    const p2 = pr(2);
    const b1 = batch('b-1', p1);
    const b2 = batch('b-2', p2, { baseSha: b1.refSha ?? '' });
    const actions = plan(aged(timeoutMs + 30_000, [p1, p2], [b1, b2], [greenRun(b1.refSha ?? ''), greenRun(b2.refSha ?? '')]));
    expect(actions).toContainEqual(expect.objectContaining({ kind: 'mergeEntry', batchId: 'b-1', pr: 1 }));
    expect(ofKind(actions, 'deleteRef')).toEqual([]);
    expect(actions).toContainEqual(expect.objectContaining({ kind: 'queueCheck', pr: 2, title: expect.stringContaining('queue/main/b-2') }));
  });

  it('still times out a pending batch past batchTimeoutMin and deletes its ref', () => {
    const p = pr(1);
    const b = batch('b-0001', p);
    const pending = run(b.refSha ?? '', required.map((n) => job(n, null)), { status: 'in_progress' });
    const actions = plan(aged(timeoutMs + 30_000, [p], [b], [pending]));
    expect(actions).toContainEqual({ kind: 'deleteRef', name: b.ref });
    expect(actions).toContainEqual(
      expect.objectContaining({ kind: 'alert', severity: 'info', text: `${b.ref} timed out after ${POLICY.queueRef.batchTimeoutMin} min; rebuilding (PRs keep their place)` }),
    );
    expect(ofKind(actions, 'mergeEntry')).toEqual([]);
  });

  it('times out a failed batch past batchTimeoutMin before failure handling', () => {
    const p = pr(1);
    const b = batch('b-0001', p);
    const flake = job(required[0], 'failure', { failedStep: 'Run tests', logExcerpt: 'Error: Test timed out in 5000ms.' });
    const jobs = required.map((n, i) => (i === 0 ? flake : job(n, 'success')));
    const actions = plan(aged(timeoutMs + 30_000, [p], [b], [run(b.refSha ?? '', jobs)]));
    expect(actions).toContainEqual({ kind: 'deleteRef', name: b.ref });
    expect(actions).toContainEqual(
      expect.objectContaining({ kind: 'alert', text: `${b.ref} timed out after ${POLICY.queueRef.batchTimeoutMin} min; rebuilding (PRs keep their place)` }),
    );
    expect(ofKind(actions, 'rerunFailed')).toEqual([]);
    expect(ofKind(actions, 'eject')).toEqual([]);
  });

  it.each([{ checksIncomplete: true }, { reviewThreadsIncomplete: true }])(
    'holds a passed batch during the grace period for pending signals %j (#13354)', (pending) => {
    const p = pr(1, pending);
    const b = batch('b-0001', p);
    const green = [greenRun(b.refSha ?? '')];
    const held = plan(aged(timeoutMs + 60_000, [p], [b], green));
    expect(ofKind(held, 'deleteRef')).toEqual([]);
    expect(ofKind(held, 'mergeEntry')).toEqual([]);
    expect(held).toContainEqual(expect.objectContaining({ kind: 'queueCheck', pr: 1, title: expect.stringContaining('waiting to merge') }));

    const dropped = plan(aged(timeoutMs + 15 * 60_000 + 1_000, [p], [b], green));
    expect(dropped).toContainEqual({ kind: 'deleteRef', name: b.ref });
    expect(dropped).toContainEqual(
      expect.objectContaining({
        kind: 'alert',
        severity: 'info',
        text: `${b.ref} passed but remained waiting on a pending PR check past ${POLICY.queueRef.batchTimeoutMin} min + 15 min grace; rebuilding (PRs keep their place)`,
      }),
    );
    expect(ofKind(dropped, 'mergeEntry')).toEqual([]);
    expect(ofKind(dropped, 'eject')).toEqual([]);
  });
});

describe('transient mergeable unknown', () => {
  const ofKind = (actions: Action[], kind: Action['kind']): Action[] => actions.filter((a) => a.kind === kind);

  it('preserves readySince, admission, bisect group, and queued position for an already-admitted PR', () => {
    const p1 = pr(1, { mergeable: 'unknown' });
    const p2 = pr(2, { mergeable: 'clean' });
    const paused = step(
      world({
        prs: [p1, p2],
        memory: memory((m) => {
          m.pause.manual = { kind: 'manual', source: 'command', reason: 'builds paused', since: T0 };
          admitted(m, p1, T0 - 20_000);
          m.entries['1'].group = 'b-0001/0';
          admitted(m, p2, T0 - 10_000);
        }),
      }),
    );
    expect(paused.actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 1, status: 'queued', title: 'Queued: position 1 of 2 (queue paused: builds paused)' }),
    );
    expect(paused.actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 2, status: 'queued', title: 'Queued: position 2 of 2 (queue paused: builds paused)' }),
    );
    expect(ofKind(paused.actions, 'emitEvent')).toEqual([]);
    expect(ofKind(paused.actions, 'buildBatch')).toEqual([]);
    expect(paused.memory.entries['1']).toMatchObject({ readySince: T0 - 20_000, admitted: true, admitDecisionId: null, group: 'b-0001/0' });

    const active = step(
      world({
        prs: [p1],
        memory: memory((m) => {
          admitted(m, p1, T0 - 20_000);
          m.entries['1'].group = 'b-0001/0';
        }),
      }),
    );
    expect(active.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [1] }));
    expect(active.memory.entries['1'].group).toBe('b-0001/0');
  });

  it('still waits for an unadmitted PR with mergeable unknown', () => {
    const p1 = pr(1, { mergeable: 'unknown' });
    const { actions, memory: out } = step(world({ prs: [p1] }));
    expect(actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 1, status: 'waiting', title: 'Waiting: GitHub is computing mergeability' }),
    );
    expect(ofKind(actions, 'buildBatch')).toEqual([]);
    expect(ofKind(actions, 'requestDecision')).toEqual([]);
    expect(ofKind(actions, 'emitEvent')).toEqual([]);
    expect(out.entries['1']).toMatchObject({ readySince: null, admitted: false, admitDecisionId: null });
  });

  it('preserves readySince and open admit decision during mergeable unknown', () => {
    const p1 = pr(1, { mergeable: 'unknown' });
    const { actions, memory: out } = step(
      world({
        prs: [p1],
        memory: memory((m) => {
          m.entries['1'] = { headSha: p1.headSha, readySince: T0 - 5_000, admitted: false, admitDecisionId: 'd-0001', ejectedHead: null };
          m.decisions = [{ id: 'd-0001', hook: 'admit', subject: 1, headSha: p1.headSha, requestedAt: T0 - 5_000, deadline: null, default: 'admit', answer: null }];
          m.counters.decisionSeq = 1;
        }),
      }),
    );
    expect(actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 1, status: 'waiting', title: 'Waiting: GitHub is computing mergeability' }),
    );
    expect(ofKind(actions, 'buildBatch')).toEqual([]);
    expect(ofKind(actions, 'requestDecision')).toEqual([]);
    expect(ofKind(actions, 'emitEvent')).toEqual([]);
    expect(out.entries['1']).toMatchObject({ readySince: T0 - 5_000, admitted: false, admitDecisionId: 'd-0001' });
    expect(out.decisions.map((d) => d.id)).toEqual(['d-0001']);
  });

  it('still resets readySince, admission, and bisect group when mergeable becomes dirty', () => {
    const p1 = pr(1, { mergeable: 'dirty' });
    const { actions, memory: out } = step(
      world({
        prs: [p1],
        memory: memory((m) => {
          admitted(m, p1, T0 - 20_000);
          m.entries['1'].group = 'b-0001/0';
        }),
      }),
    );
    expect(actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 1, status: 'waiting', title: 'Waiting: merge conflict with main' }),
    );
    expect(out.entries['1']).toEqual({
      headSha: p1.headSha,
      readySince: null,
      admitted: false,
      admitDecisionId: null,
      ejectedHead: null,
    });
  });

  it('still re-checks admit_high_risk when risk:high is added during mergeable unknown', () => {
    const p1 = pr(1, { labels: ['queue', 'risk:high'], mergeable: 'unknown' });
    const { actions, memory: out } = step(
      world({
        prs: [p1],
        switches: { queueEnabled: true, grokKill: 'off' },
        memory: memory((m) => admitted(m, p1, T0 - 20_000)),
      }),
    );
    expect(actions).toContainEqual(expect.objectContaining({ kind: 'requestDecision', hook: 'admit_high_risk', subject: 1 }));
    expect(ofKind(actions, 'buildBatch')).toEqual([]);
    expect(out.entries['1'].admitted).toBe(false);
    expect(out.entries['1'].readySince).toBe(T0 - 20_000);
  });

  it('keeps CHANGES_REQUESTED PRs waiting and ejects them from an active batch while clean PRs continue', () => {
    const p1 = pr(1, { changesRequested: true });
    const p2 = pr(2);
    const p3 = pr(3);
    const sizeThree = policy((p) => {
      p.batching.maxSize = 3;
      p.batching.adaptiveBelowFailureRate = 0.3;
    });
    const { actions, memory: out } = step(
      world({
        prs: [p1, p2, p3],
        policy: sizeThree,
        memory: memory((m) => {
          m.recentOutcomes = outcomes(10);
          admitted(m, p2, T0 - 20_000);
          admitted(m, p3, T0 - 10_000);
        }),
      }),
    );
    expect(actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 1, status: 'waiting', title: 'Waiting: changes requested by a reviewer with write access' }),
    );
    expect(actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [2, 3] }));
    expect(out.entries['1']).toMatchObject({ readySince: null, admitted: false });

    const inFlight = step(
      world({
        prs: [p1, p2, p3],
        policy: sizeThree,
        memory: memory((m) => {
          m.baseSha = MAIN;
          m.recentOutcomes = outcomes(10);
          admitted(m, p2, T0 - 20_000);
          admitted(m, p3, T0 - 10_000);
          m.batches = [
            {
              id: 'b-0001',
              ref: 'queue/main/b-0001',
              baseSha: MAIN,
              status: 'testing',
              entries: [p1, p2, p3].map((x) => ({ pr: x.number, headSha: x.headSha, tree: `tree-${x.number}`, merged: false })),
              refSha: sha('tip1'),
              tipTree: 'tree-3',
              createdAt: T0 - 60_000,
              testingSince: T0 - 50_000,
              singleton: false,
              conflict: null,
            },
          ];
        }),
      }),
    );
    expect(inFlight.actions).toContainEqual(
      expect.objectContaining({ kind: 'eject', pr: 1, reason: 'not-ready', evidence: 'changes requested by a reviewer with write access' }),
    );
    expect(inFlight.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
    expect(inFlight.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [2, 3] }));

    const p1Pending = pr(1, { changesRequested: true, checks: { CLA: 'success', 'PR review signal': 'pending' } });
    const withPendingCheck = step(
      world({
        prs: [p1Pending, p2, p3],
        policy: sizeThree,
        memory: memory((m) => {
          m.baseSha = MAIN;
          m.recentOutcomes = outcomes(10);
          admitted(m, p2, T0 - 20_000);
          admitted(m, p3, T0 - 10_000);
          m.batches = [
            {
              id: 'b-0001',
              ref: 'queue/main/b-0001',
              baseSha: MAIN,
              status: 'testing',
              entries: [p1Pending, p2, p3].map((x) => ({ pr: x.number, headSha: x.headSha, tree: `tree-${x.number}`, merged: false })),
              refSha: sha('tip1'),
              tipTree: 'tree-3',
              createdAt: T0 - 60_000,
              testingSince: T0 - 50_000,
              singleton: false,
              conflict: null,
            },
          ];
        }),
      }),
    );
    expect(withPendingCheck.actions).toContainEqual(
      expect.objectContaining({ kind: 'eject', pr: 1, reason: 'not-ready', evidence: 'changes requested by a reviewer with write access' }),
    );
    expect(withPendingCheck.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
    expect(withPendingCheck.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [2, 3] }));
  });

  it('ejects a PR durably on repeated 405 repository rule violations instead of re-batching it', () => {
    const p1 = pr(1);
    const p2 = pr(2);
    const p3 = pr(3);
    const sizeThree = policy((p) => {
      p.batching.maxSize = 3;
      p.batching.adaptiveBelowFailureRate = 0.3;
    });
    const res = step(
      world({
        prs: [p2, p3],
        policy: sizeThree,
        runs: [greenRun(sha('tip1'))],
        base: { ref: 'main', sha: sha('m1'), tree: 't1' },
        memory: memory((m) => {
          m.baseSha = sha('m1');
          m.recentOutcomes = outcomes(20);
          admitted(m, p2, T0 - 200_000);
          admitted(m, p3, T0 - 100_000);
          m.batches = [
            {
              id: 'b-0001',
              ref: 'queue/main/b-0001',
              baseSha: MAIN,
              status: 'testing',
              entries: [
                { pr: 1, headSha: p1.headSha, tree: 't1', merged: true, mergeSha: sha('m1') },
                {
                  pr: 2,
                  headSha: p2.headSha,
                  tree: 't12',
                  merged: false,
                  mergeRefused: {
                    count: 3,
                    at: T0 - 1_000,
                    detail: 'GitHub refused to merge #2 (405): Repository rule violations found\n\n1 review requesting changes by reviewers with write access.\n\n',
                  },
                },
                { pr: 3, headSha: p3.headSha, tree: 't123', merged: false },
              ],
              refSha: sha('tip1'),
              tipTree: 't123',
              createdAt: T0 - 300_000,
              testingSince: T0 - 250_000,
              lastMergedAt: T0 - 2_000,
              singleton: false,
              conflict: null,
            },
          ];
        }),
      }),
    );
    expect(res.actions).toContainEqual(
      expect.objectContaining({
        kind: 'eject',
        pr: 2,
        reason: 'not-ready',
        evidence: expect.stringContaining('Repository rule violations found'),
      }),
    );
    expect(res.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
    expect(res.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', base: sha('m1'), prs: [3] }));
    expect(res.actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 2, status: 'waiting', title: expect.stringContaining('Push a fix to requeue') }),
    );
    expect(res.memory.entries['2'].ejectedHead).toBe(p2.headSha);
    expect(res.memory.batches.map((b) => b.entries.map((e) => e.pr))).toEqual([[3]]);

    // Next tick with no hold label still keeps #2 excluded until a new head or /queue retry.
    const nextTick = step(
      world({
        prs: [p2],
        policy: sizeThree,
        switches: { queueEnabled: true, grokKill: 'on' },
        base: { ref: 'main', sha: sha('m1'), tree: 't1' },
        memory: { ...res.memory, batches: [] },
      }),
    );
    expect(ofKind(nextTick.actions, 'buildBatch')).toEqual([]);
    expect(nextTick.actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 2, status: 'waiting', title: 'Ejected. Push a fix to requeue' }),
    );
    expect(nextTick.memory.entries['2'].ejectedHead).toBe(p2.headSha);

    const retried = step(
      world({
        prs: [p2],
        policy: sizeThree,
        switches: { queueEnabled: true, grokKill: 'on' },
        base: { ref: 'main', sha: sha('m1'), tree: 't1' },
        memory: nextTick.memory,
        commands: [
          {
            commentId: 991,
            target: 2,
            author: 'louistrue',
            authorCanWrite: true,
            body: '/queue retry',
            grokRun: null,
            createdAt: T0 + 120_000,
          },
        ],
      }),
    );
    expect(retried.memory.entries['2'].ejectedHead).toBeNull();
    expect(retried.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [2] }));
  });

  it('immediately ejects and holds a GitHub stacked PR on its first 403 merge refusal instead of deadlocking the queue', () => {
    const p1 = pr(1);
    const p2 = pr(2);
    const p3 = pr(3);
    const sizeThree = policy((p) => {
      p.batching.maxSize = 3;
      p.batching.adaptiveBelowFailureRate = 0.3;
    });
    const res = step(
      world({
        prs: [p2, p3],
        policy: sizeThree,
        runs: [greenRun(sha('tip1'))],
        base: { ref: 'main', sha: sha('m1'), tree: 't1' },
        memory: memory((m) => {
          m.baseSha = sha('m1');
          m.recentOutcomes = outcomes(20);
          admitted(m, p2, T0 - 200_000);
          admitted(m, p3, T0 - 100_000);
          m.batches = [
            {
              id: 'b-0001',
              ref: 'queue/main/b-0001',
              baseSha: MAIN,
              status: 'testing',
              entries: [
                { pr: 1, headSha: p1.headSha, tree: 't1', merged: true, mergeSha: sha('m1') },
                {
                  pr: 2,
                  headSha: p2.headSha,
                  tree: 't12',
                  merged: false,
                  mergeRefused: {
                    count: 1,
                    at: T0 - 1_000,
                    detail: 'GitHub refused to merge #2 (403): Merging stacked PRs via this endpoint is not supported. Use the asynchronous merge endpoint instead.',
                  },
                },
                { pr: 3, headSha: p3.headSha, tree: 't123', merged: false },
              ],
              refSha: sha('tip1'),
              tipTree: 't123',
              createdAt: T0 - 300_000,
              testingSince: T0 - 250_000,
              lastMergedAt: T0 - 2_000,
              singleton: false,
              conflict: null,
            },
          ];
        }),
      }),
    );
    expect(res.actions).toContainEqual(
      expect.objectContaining({
        kind: 'eject',
        pr: 2,
        reason: 'not-ready',
        evidence: expect.stringContaining('Merging stacked PRs via this endpoint is not supported'),
      }),
    );
    expect(res.actions).toContainEqual({ kind: 'label', pr: 2, add: ['queue:hold'], remove: [] });
    expect(res.actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 2, status: 'held', title: expect.stringContaining('on hold (queue:hold)') }),
    );
    expect(res.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
    expect(res.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', base: sha('m1'), prs: [3] }));
    expect(ofKind(res.actions, 'mergeEntry')).toEqual([]);
    expect(res.memory.entries['2'].ejectedHead).toBe(p2.headSha);
    expect(res.memory.batches.map((b) => b.entries.map((e) => e.pr))).toEqual([[3]]);

    // Unrelated 403 errors (e.g. transient permission/integration issue) keep normal retry backoff instead of ejecting.
    const other403 = step(
      world({
        prs: [p2, p3],
        policy: sizeThree,
        runs: [greenRun(sha('tip1'))],
        base: { ref: 'main', sha: sha('m1'), tree: 't1' },
        memory: memory((m) => {
          m.baseSha = sha('m1');
          m.recentOutcomes = outcomes(20);
          admitted(m, p2, T0 - 200_000);
          admitted(m, p3, T0 - 100_000);
          m.batches = [
            {
              id: 'b-0001',
              ref: 'queue/main/b-0001',
              baseSha: MAIN,
              status: 'testing',
              entries: [
                { pr: 1, headSha: p1.headSha, tree: 't1', merged: true, mergeSha: sha('m1') },
                {
                  pr: 2,
                  headSha: p2.headSha,
                  tree: 't12',
                  merged: false,
                  mergeRefused: { count: 1, at: T0 - 1_000, detail: 'GitHub refused to merge #2 (403): Resource not accessible by integration' },
                },
                { pr: 3, headSha: p3.headSha, tree: 't123', merged: false },
              ],
              refSha: sha('tip1'),
              tipTree: 't123',
              createdAt: T0 - 300_000,
              testingSince: T0 - 250_000,
              lastMergedAt: T0 - 2_000,
              singleton: false,
              conflict: null,
            },
          ];
        }),
      }),
    );
    expect(ofKind(other403.actions, 'eject')).toEqual([]);
    expect(ofKind(other403.actions, 'label')).toEqual([]);
    expect(other403.memory.batches).toHaveLength(1);
  });

  it('refuses to admit a GitHub stacked PR and ejects one if it becomes stacked mid-batch', () => {
    const stacked = pr(1, { inGitHubStack: true });
    const standalone = pr(2);
    const admittedRes = step(world({ prs: [stacked, standalone], switches: { queueEnabled: true, grokKill: 'on' } }));
    expect(admittedRes.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [2] }));
    expect(admittedRes.actions).toContainEqual(
      expect.objectContaining({
        kind: 'queueCheck',
        pr: 1,
        status: 'waiting',
        title: expect.stringContaining('PR belongs to a GitHub stack'),
      }),
    );

    const midBatch = step(
      world({
        prs: [stacked, standalone],
        memory: memory((m) => {
          admitted(m, stacked, T0 - 200_000);
          admitted(m, standalone, T0 - 100_000);
          m.batches = [
            {
              id: 'b-0001',
              ref: 'queue/main/b-0001',
              baseSha: MAIN,
              status: 'testing',
              entries: [
                { pr: 1, headSha: stacked.headSha, tree: 't1', merged: false },
                { pr: 2, headSha: standalone.headSha, tree: 't12', merged: false },
              ],
              refSha: sha('tip1'),
              tipTree: 't12',
              createdAt: T0 - 300_000,
              testingSince: T0 - 250_000,
              singleton: false,
              conflict: null,
            },
          ];
        }),
      }),
    );
    expect(midBatch.actions).toContainEqual(
      expect.objectContaining({
        kind: 'eject',
        pr: 1,
        reason: 'not-ready',
        evidence: expect.stringContaining('PR belongs to a GitHub stack'),
      }),
    );
    expect(midBatch.actions).toContainEqual({ kind: 'deleteRef', name: 'queue/main/b-0001' });
    expect(midBatch.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [2] }));
  });
});

describe('a PR node read as null (#13700)', () => {
  it('keeps a queue entry missing from the read, and posts no "removed from the queue", until a full read', () => {
    const p1 = pr(1);
    const w = world({
      prs: [],
      memory: memory((m) => {
        admitted(m, p1, T0 - 20_000);
        m.lastCheck['1'] = { headSha: p1.headSha, status: 'queued', title: 'Queued: position 1 of 1' };
      }),
    });
    const held = step({ ...w, prsIncomplete: true });
    expect(held.memory.entries['1']).toMatchObject({ readySince: T0 - 20_000, admitted: true });
    expect(held.actions).not.toContainEqual(expect.objectContaining({ title: 'Not queued: removed from the queue' }));
    // A PR that was read and lost its queue label still leaves, read in full or not.
    const p2 = pr(2, { labels: [] });
    const read = step({ ...w, prs: [p2], prsIncomplete: true, memory: memory((m) => {
      admitted(m, p1, T0 - 20_000);
      admitted(m, p2, T0 - 10_000);
      m.lastCheck['2'] = { headSha: p2.headSha, status: 'queued', title: 'Queued: position 2 of 2' };
    }) });
    expect(Object.keys(read.memory.entries)).toEqual(['1']);
    expect(read.actions).toContainEqual(expect.objectContaining({ pr: 2, title: 'Not queued: removed from the queue' }));
    // A full read without the PR: it left the queue.
    const full = step({ ...w, memory: held.memory });
    expect(full.memory.entries['1']).toBeUndefined();
    expect(full.actions).toContainEqual(expect.objectContaining({ title: 'Not queued: removed from the queue' }));
  });
});

// #13704 review: one fail-closed rule for a partial read. A PR read in part is held pending, and an
// unread control-issue comment starts no new batch.
describe('a partial read holds instead of acting (#13700)', () => {
  const ofKind = (actions: Action[], kind: Action['kind']): Action[] => actions.filter((a) => a.kind === kind);
  const at = (b: ReturnType<typeof batch>) => ({ queueRefs: [{ name: b.ref, sha: b.refSha ?? '' }], runs: [greenRun(b.refSha ?? '')] });

  it('never admits or batches a PR read in part: the unread comment may be "/queue hold"', () => {
    const p1 = pr(1, { readIncomplete: true });
    const out = step(world({ prs: [p1], memory: memory((m) => admitted(m, p1, T0 - 20_000)) }));
    expect(ofKind(out.actions, 'buildBatch')).toEqual([]);
    // It keeps its admission and place, and batches once read in full.
    expect(out.memory.entries['1']).toMatchObject({ readySince: T0 - 20_000, admitted: true });
    const next = step(world({ prs: [pr(1)], memory: out.memory }));
    expect(next.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [1] }));
  });

  it('neither merges nor ejects a batch member read in part, even one whose readable labels lost the queue label', () => {
    for (const member of [pr(1, { readIncomplete: true }), pr(1, { readIncomplete: true, labels: [] })]) {
      const b = batch('b-0001', member);
      const out = step(world({ prs: [member], memory: memory((m) => { admitted(m, member); m.batches = [b]; }), ...at(b) }));
      expect(ofKind(out.actions, 'mergeEntry')).toEqual([]);
      expect(ofKind(out.actions, 'eject')).toEqual([]);
      expect(ofKind(out.actions, 'deleteRef')).toEqual([]);
      expect(out.memory.batches.map((x) => x.id)).toEqual(['b-0001']);
      expect(out.memory.entries['1']).toBeDefined();
      expect(out.actions).not.toContainEqual(expect.objectContaining({ title: 'Not queued: removed from the queue' }));
    }
  });

  it('freezes a batch whose member is read in part: a known block ejects, discards and cancels nothing (#13704 review)', () => {
    for (const extra of [{ changesRequested: true }, { labels: ['queue', 'queue:hold'] }]) {
      const member = pr(1, { readIncomplete: true, ...extra });
      const b = batch('b-0001', pr(1));
      const out = step(world({ prs: [member], memory: memory((m) => { admitted(m, pr(1)); m.batches = [b]; }), ...at(b) }));
      for (const kind of ['mergeEntry', 'eject', 'deleteRef', 'cancelRuns'] as const) expect(ofKind(out.actions, kind)).toEqual([]);
      expect(out.memory.batches.map((x) => x.id)).toEqual(['b-0001']);
    }
  });

  it('still drops a frozen batch at its timeout, ejecting nobody, whether its tip is red, pending or green', () => {
    const p1 = pr(1, { readIncomplete: true });
    const b = { ...batch('b-0001', pr(1)), createdAt: T0, testingSince: T0 };
    const late = T0 + (POLICY.queueRef.batchTimeoutMin + 16) * 60_000;
    for (const runs of [[], [greenRun(b.refSha ?? '')]]) {
      const out = step(world({ now: late, prs: [p1], memory: memory((m) => { admitted(m, pr(1)); m.batches = [b]; }), queueRefs: [{ name: b.ref, sha: b.refSha ?? '' }], runs }));
      expect(out.memory.batches).toEqual([]);
      expect(ofKind(out.actions, 'eject')).toEqual([]);
      expect(out.memory.entries['1']).toMatchObject({ admitted: true });
    }
  });

  it('never admits a member of a frozen batch again, even after its head moved (#13704 review)', () => {
    const b = batch('b-0001', pr(1), { entries: [pr(1), pr(2)].map((p) => ({ pr: p.number, headSha: p.headSha, tree: null, merged: false })) });
    const moved = pr(2, { headSha: sha('new') });
    // #2's entry is admitted at its new head, as after the admission deadline: it must still not get a second batch.
    const out = step(world({ prs: [pr(1, { readIncomplete: true }), moved], memory: memory((m) => { admitted(m, pr(1)); admitted(m, moved); m.batches = [b]; }), ...at(b) }));
    expect(ofKind(out.actions, 'buildBatch')).toEqual([]);
    expect(out.memory.batches.map((x) => x.id)).toEqual(['b-0001']);
    // Its check names the frozen batch, not testing: the new head was never built.
    expect(out.actions).toContainEqual(expect.objectContaining({ kind: 'queueCheck', pr: 2, status: 'waiting', title: 'Waiting: queue/main/b-0001 waits for every member to read in full' }));
  });

  it('says on a frozen member\'s check why it waits, a known hold included (Opus on #13704)', () => {
    const b = batch('b-0001', pr(1));
    const out = step(world({ prs: [pr(1, { readIncomplete: true, labels: ['queue', 'queue:hold'] })], memory: memory((m) => { admitted(m, pr(1)); m.batches = [b]; }), ...at(b) }));
    expect(out.actions).toContainEqual(expect.objectContaining({ kind: 'queueCheck', pr: 1, status: 'held', title: expect.stringMatching(/b-0001 waits for every member to read in full \(on hold/) }));
  });

  it('drops a member the batch alias read as closed, even under a partial PR list (Opus on #13704)', () => {
    const b = batch('b-0001', pr(1));
    const base = { prs: [], prsIncomplete: true, memory: memory((m) => { admitted(m, pr(1)); m.batches = [b]; }), ...at(b) };
    expect(step(world({ ...base, closedPrs: [1] })).memory.batches).toEqual([]);
    expect(step(world(base)).memory.batches.map((x) => x.id)).toEqual(['b-0001']);
  });

  it('composes with an unreadable run (#13708): frozen, then pending, then merged once both read in full', () => {
    const b = batch('b-0001', pr(1));
    const tip = b.refSha ?? '';
    const unreadable = { ...greenRun(tip), runId: 0, jobs: [], unreadable: true as const };
    const tick = (p: ReturnType<typeof pr>, runs: ReturnType<typeof greenRun>[]) =>
      step(world({ prs: [p], memory: memory((m) => { admitted(m, pr(1)); m.batches = [b]; }), queueRefs: [{ name: b.ref, sha: tip }], runs }));
    for (const out of [tick(pr(1, { readIncomplete: true }), [unreadable]), tick(pr(1), [unreadable])]) {
      for (const kind of ['mergeEntry', 'eject', 'deleteRef', 'cancelRuns'] as const) expect(ofKind(out.actions, kind)).toEqual([]);
      expect(out.memory.batches.map((x) => x.id)).toEqual(['b-0001']);
    }
    expect(ofKind(tick(pr(1), [greenRun(tip)]).actions, 'mergeEntry')).toHaveLength(1);
  });

  it('still discards a frozen batch stacked on a discarded one', () => {
    const below = batch('b-0001', pr(1));
    const above = batch('b-0002', pr(2), { baseSha: below.refSha ?? '' });
    // #1 lost its queue label, so b-0001 is discarded and b-0002 above it is broken.
    const out = step(world({ prs: [pr(1, { labels: [] }), pr(2, { readIncomplete: true })], memory: memory((m) => { admitted(m, pr(1)); admitted(m, pr(2)); m.batches = [below, above]; }) }));
    expect(out.memory.batches).toEqual([]);
    expect(ofKind(out.actions, 'eject')).toEqual([]);
  });

  it('holds a batch member read in part without a visible queue label, even with requested changes', () => {
    const member = pr(1, { readIncomplete: true, labels: [], changesRequested: true });
    const b = batch('b-0001', member);
    const out = step(world({ prs: [member], memory: memory((m) => { admitted(m, member); m.batches = [b]; }), ...at(b) }));
    expect(ofKind(out.actions, 'eject')).toEqual([]);
    expect(out.memory.batches.map((x) => x.id)).toEqual(['b-0001']);
    expect(out.memory.entries['1']).toBeDefined();
  });

  it('keeps a waiting entry whose null label node may have been its queue label, with no closing check', () => {
    const p1 = pr(1, { readIncomplete: true, labels: [] });
    const out = step(world({ prs: [p1], memory: memory((m) => {
      admitted(m, p1, T0 - 20_000);
      m.lastCheck['1'] = { headSha: p1.headSha, status: 'queued', title: 'Queued: position 1 of 1' };
    }) }));
    expect(out.memory.entries['1']).toMatchObject({ readySince: T0 - 20_000, admitted: true });
    expect(out.actions).not.toContainEqual(expect.objectContaining({ title: 'Not queued: removed from the queue' }));
  });

  it('keeps an active batch whose member is missing from a partial PR read, without deleting its ref or cancelling runs', () => {
    const p1 = pr(1);
    const b = batch('b-0001', p1);
    const out = step(world({ prs: [], prsIncomplete: true, memory: memory((m) => { admitted(m, p1); m.batches = [b]; }), ...at(b) }));
    expect(ofKind(out.actions, 'deleteRef')).toEqual([]);
    expect(ofKind(out.actions, 'cancelRuns')).toEqual([]);
    expect(ofKind(out.actions, 'mergeEntry')).toEqual([]);
    expect(out.memory.batches.map((x) => x.id)).toEqual(['b-0001']);
    expect(out.memory.entries['1']).toBeDefined();
  });
});

describe('unverified queue-label provenance (#13196)', () => {
  const ofKind = (actions: Action[], kind: Action['kind']): Action[] => actions.filter((a) => a.kind === kind);

  it('keeps a queued PR in place without batching it, and never posts "removed from the queue"', () => {
    const p1 = pr(1, { queueLabelUnverified: true });
    const w = world({
      prs: [p1],
      memory: memory((m) => {
        admitted(m, p1, T0 - 20_000);
        m.lastCheck['1'] = { headSha: p1.headSha, status: 'queued', title: 'Queued: position 1 of 1' };
      }),
    });
    const out = step(w);
    expect(ofKind(out.actions, 'buildBatch')).toEqual([]);
    expect(out.memory.entries['1']).toMatchObject({ readySince: T0 - 20_000, admitted: true });
    expect(out.actions).not.toContainEqual(expect.objectContaining({ title: 'Not queued: removed from the queue' }));
    expect(out.actions).toContainEqual(
      expect.objectContaining({ kind: 'queueCheck', pr: 1, status: 'waiting', title: expect.stringContaining('provenance') }),
    );
    // Verified on a later tick: it is batched from the place it kept.
    const next = step({ ...w, prs: [pr(1)], memory: out.memory });
    expect(next.actions).toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: [1] }));
  });

  it("holds a batch member's merge instead of ejecting it", () => {
    const p = pr(1, { queueLabelUnverified: true });
    const b = batch('b-0001', p);
    const out = step(
      world({
        prs: [p],
        memory: memory((m) => {
          admitted(m, p);
          m.batches = [b];
        }),
        queueRefs: [{ name: b.ref, sha: b.refSha ?? '' }],
        runs: [greenRun(b.refSha ?? '')],
      }),
    );
    expect(ofKind(out.actions, 'mergeEntry')).toEqual([]);
    expect(ofKind(out.actions, 'eject')).toEqual([]);
    expect(ofKind(out.actions, 'deleteRef')).toEqual([]);
    expect(out.memory.batches.map((x) => x.id)).toEqual(['b-0001']);
    // Verified: the same green batch merges.
    const merged = step(world({ prs: [pr(1)], memory: out.memory, queueRefs: [{ name: b.ref, sha: b.refSha ?? '' }], runs: [greenRun(b.refSha ?? '')] }));
    expect(merged.actions).toContainEqual(expect.objectContaining({ kind: 'mergeEntry', batchId: 'b-0001', pr: 1 }));
  });
  it('ejects a batch member with changes requested even while its label is unverified (#13196)', () => {
    const p = pr(1, { queueLabelUnverified: true, changesRequested: true });
    const b = batch('b-0001', p);
    const out = step(
      world({
        prs: [p],
        memory: memory((m) => {
          admitted(m, p);
          m.batches = [b];
        }),
        queueRefs: [{ name: b.ref, sha: b.refSha ?? '' }],
        runs: [greenRun(b.refSha ?? '')],
      }),
    );
    expect(out.actions).toContainEqual(expect.objectContaining({ kind: 'eject', pr: 1, reason: 'not-ready' }));
    expect(ofKind(out.actions, 'mergeEntry')).toEqual([]);
  });

  it.each([[{}], [{ labels: [] }]])('neither ejects a conflict PR read in part nor discards its batch (#13704 review, %j)', (extra) => {
    const p1 = pr(1, { readIncomplete: true, ...extra });
    const b = batch('b-0001', pr(1), { status: 'building', refSha: null, testingSince: null, conflict: { pr: 1, detail: '409 merge conflict' } });
    const out = step(world({ prs: [p1], memory: memory((m) => { admitted(m, pr(1)); m.batches = [b]; }) }));
    for (const kind of ['eject', 'deleteRef', 'cancelRuns'] as const) expect(ofKind(out.actions, kind)).toEqual([]);
    expect(out.memory.batches.map((x) => x.id)).toEqual(['b-0001']);
    expect(out.memory.entries['1']).toMatchObject({ admitted: true, ejectedHead: null });
  });

  it('keeps deferring a speculative conflict while the label is unverified, without admitting it (#13196)', () => {
    const first = pr(1);
    const second = pr(2, { queueLabelUnverified: true });
    const prefix = batch('b-0001', first);
    const state = memory((m) => {
      admitted(m, first);
      admitted(m, second);
      m.counters.batchSeq = 2;
      m.batches = [prefix, batch('b-0002', second, {
        baseSha: prefix.refSha ?? '',
        status: 'building',
        refSha: null,
        testingSince: null,
        conflict: { pr: second.number, detail: '409 merge conflict' },
      })];
    });
    const out = step(world({ prs: [first, second], memory: state }));
    expect(ofKind(out.actions, 'eject')).toEqual([]);
    expect(out.memory.entries['2'].ejectedHead).toBeNull();
    expect(out.memory.entries['2'].speculativeConflict?.prefix).toEqual([{ pr: 1, headSha: first.headSha }]);
    expect(out.memory.batches.map((b) => b.id)).toEqual(['b-0001']);
    expect(out.actions).not.toContainEqual(expect.objectContaining({ kind: 'buildBatch', prs: expect.arrayContaining([2]) }));
    expect(out.actions).toContainEqual(expect.objectContaining({ kind: 'queueCheck', pr: 2, title: expect.stringContaining('provenance') }));
  });
});
