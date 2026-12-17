/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `/queue` commands (C-6) and Grok budgets (G-5) through `step`. */

import { describe, expect, it } from 'vitest';

import { safeReply } from '../src/core/plan-commands.js';
import { stagingPrefix, step } from '../src/core/plan.js';
import type { Action, Command, GrokCommit, PrState, World } from '../src/core/world.js';
import { MAIN, T0, admitted, batch, greenRun, memory, pr, sha, world } from './helpers.js';

const MARK = '<!-- grok-bot-run: run-7 -->';
let nextId = 100;

function cmd(body: string, over: Partial<Command> = {}): Command {
  nextId += 1;
  return { commentId: nextId, target: 1, author: 'someone', authorCanWrite: true, body, grokRun: null, createdAt: T0 - 1000, ...over };
}

function of<K extends Action['kind']>(actions: Action[], kind: K): Extract<Action, { kind: K }>[] {
  return actions.filter((a): a is Extract<Action, { kind: K }> => a.kind === kind);
}

function replies(actions: Action[]): string[] {
  return of(actions, 'comment').map((c) => c.body);
}

function grokCommits(n: number, gapMs = 60_000): GrokCommit[] {
  return Array.from({ length: n }, (_, i) => ({ sha: sha(`g${i}`), at: T0 - i * gapMs, grokRun: `run-${i}`, finding: null }));
}

const WF_PR = (over: Partial<PrState> = {}) => pr(1, { changesFiles: ['.github/workflows/test.yml'], ...over });

describe('hold / release', () => {
  it('/queue hold labels the PR and keeps it out of this tick\'s batch', () => {
    const p = pr(1);
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [cmd('/queue hold flaky perf numbers')] }));
    expect(of(actions, 'label')).toEqual([{ kind: 'label', pr: 1, add: ['queue:hold'], remove: [] }]);
    expect(of(actions, 'buildBatch')).toEqual([]);
    expect(replies(actions)[0]).toMatch(/#1 is on hold \(flaky perf numbers\)/);
    expect(of(actions, 'comment')[0]).toMatchObject({ target: 1, inReplyTo: nextId });
  });

  it('/queue release removes the label and the PR is batched in the same tick', () => {
    const p = pr(1, { labels: ['queue', 'queue:hold'] });
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [cmd('/queue release')] }));
    expect(of(actions, 'label')).toEqual([{ kind: 'label', pr: 1, add: [], remove: ['queue:hold'] }]);
    expect(of(actions, 'buildBatch').map((a) => a.prs)).toEqual([[1]]);
    // The reply confirms the label action, so a failed removal is reported instead (#13224).
    const label = actions.findIndex((a) => a.kind === 'label');
    expect(of(actions, 'comment')[0].confirms).toEqual({ from: label, to: label + 1, command: '/queue release' });
  });

  it('hold on a PR outside the queue only replies', () => {
    const { actions } = step(world({ prs: [], commands: [cmd('/queue hold', { target: 99 })] }));
    expect(of(actions, 'label')).toEqual([]);
    expect(replies(actions)[0]).toMatch(/not in the queue/);
  });

  it('report-only mode shadows the label and says so in the reply', () => {
    const p = pr(1);
    const { actions } = step(world({ prs: [p], switches: { queueEnabled: false, grokKill: 'off' }, commands: [cmd('/queue hold')] }));
    expect(of(actions, 'label')).toEqual([]);
    expect(of(actions, 'shadow').some((s) => s.would.kind === 'label')).toBe(true);
    expect(replies(actions)[0]).toMatch(/Report-only mode/);
  });
});

describe('priority / retry / decide', () => {
  it('/queue priority high reorders the queue', () => {
    const a = pr(1);
    const b = pr(2);
    const m = admitted(admitted(memory(), a, T0 - 5000), b, T0 - 1000);
    const w = world({
      prs: [a, b],
      memory: m,
      policy: { ...world().policy, batching: { ...world().policy.batching, parallel: 1 } },
      commands: [cmd('/queue priority high', { target: 2 })],
    });
    const { actions, memory: after } = step(w);
    expect(after.priorities).toEqual({ '2': 'high' });
    expect(of(actions, 'buildBatch').map((x) => x.prs)).toEqual([[2]]);
  });

  it('/queue priority normal clears an override', () => {
    const p = pr(1);
    const { memory: after } = step(world({ prs: [p], memory: memory((m) => (m.priorities['1'] = 'high')), commands: [cmd('/queue priority normal')] }));
    expect(after.priorities).toEqual({});
  });

  const ejected = (p: PrState) =>
    memory((m) => {
      m.entries['1'] = { headSha: p.headSha, readySince: null, admitted: false, admitDecisionId: null, ejectedHead: p.headSha };
    });

  it('/queue retry requeues an ejected head', () => {
    const p = pr(1);
    const { actions, memory: after } = step(world({ prs: [p], memory: ejected(p), commands: [cmd('/queue retry')] }));
    expect(after.entries['1'].ejectedHead).toBeNull();
    expect(replies(actions)[0]).toMatch(/goes back into the queue/);
  });

  it('/queue retry without an ejection at the current head does nothing', () => {
    const p = pr(1);
    const { actions } = step(world({ prs: [p], commands: [cmd('/queue retry')] }));
    expect(replies(actions)[0]).toMatch(/Nothing to retry/);
  });

  it('a marked retry counts against max_attempts_per_finding; the third is refused', () => {
    const p = pr(1);
    const m = ejected(p);
    m.grok = { budgetHolds: {}, budgetAcks: {}, retries: { '1': { headSha: p.headSha, count: 2 } } };
    const { actions, memory: after } = step(world({ prs: [p], memory: m, commands: [cmd(`/queue retry ${MARK}`)] }));
    expect(after.entries['1'].ejectedHead).toBe(p.headSha);
    expect(replies(actions)[0]).toMatch(/used its 2 retries/);
  });

  it('a marked retry is recorded', () => {
    const p = pr(1);
    const { memory: after } = step(world({ prs: [p], memory: ejected(p), commands: [cmd(`/queue retry ${MARK}`)] }));
    expect(after.grok?.retries['1']).toEqual({ headSha: p.headSha, count: 1 });
  });

  const pending = (deadline: number | null) =>
    memory((m) => {
      m.entries['1'] = { headSha: sha('h1'), readySince: T0 - 10_000, admitted: false, admitDecisionId: 'd-0001', ejectedHead: null };
      m.decisions.push({ id: 'd-0001', hook: 'admit', subject: 1, headSha: sha('h1'), requestedAt: T0 - 10_000, deadline, default: 'admit', answer: null });
      m.counters.decisionSeq = 1;
    });

  it('/queue decide answers a pending decision and the plan acts on it', () => {
    const { actions, memory: after } = step(world({ prs: [pr(1)], memory: pending(T0 + 60_000), commands: [cmd('/queue decide d-0001 hold not today')] }));
    expect(after.decisions[0].answer).toBe('hold');
    expect(of(actions, 'buildBatch')).toEqual([]);
    expect(replies(actions)[0]).toMatch(/d-0001.*hold \(not today\)/);
  });

  it('a late answer is logged and ignored', () => {
    const { actions, memory: after } = step(world({ prs: [pr(1)], memory: pending(T0 - 1), commands: [cmd('/queue decide d-0001 hold')] }));
    expect(after.decisions[0].answer).toBe('admit'); // the default, recorded
    expect(replies(actions)[0]).toMatch(/late answer/);
  });

  // #13724: a tick stopped past a deadline must not judge an answer written in time as late. The plan records the
  // default when it takes it, so an answer first read after that is settled.
  it('accepts an answer written before the deadline but first read after it, when no tick took the default', () => {
    const { actions, memory: after } = step(world({ prs: [pr(1)], memory: pending(T0 - 1), commands: [cmd('/queue decide d-0001 hold', { updatedAt: T0 - 500 })] }));
    expect(after.decisions[0].answer).toBe('hold');
    expect(of(actions, 'buildBatch')).toEqual([]);
  });

  it('records the default once the plan takes it, so an in-time answer read later is settled', () => {
    const taken = step(world({ prs: [pr(1)], memory: pending(T0 - 1) }));
    expect(taken.memory.decisions[0].answer).toBe('admit');
    const later = step(world({ prs: [pr(1)], memory: taken.memory, commands: [cmd('/queue decide d-0001 hold', { updatedAt: T0 - 500 })] }));
    expect(later.memory.decisions[0].answer).toBe('admit');
    expect(replies(later.actions)[0]).toMatch(/already settled/);
  });

  it('judges an answer edited at or after the deadline as late', () => {
    const { actions, memory: after } = step(world({ prs: [pr(1)], memory: pending(T0 - 1), commands: [cmd('/queue decide d-0001 hold', { updatedAt: T0 - 1 })] }));
    expect(after.decisions[0].answer).toBe('admit');
    expect(replies(actions)[0]).toMatch(/late answer/);
  });

  // A null deadline means no deadline, never one at time 0: no default applies and every answer is in time.
  it('a decision with no deadline takes no default and accepts any answer', () => {
    const open = step(world({ prs: [pr(1)], memory: pending(null) }));
    expect(open.memory.entries['1'].admitted).toBe(false);
    expect(of(open.actions, 'buildBatch')).toEqual([]);
    expect(step(world({ prs: [pr(1)], memory: pending(null), commands: [cmd('/queue decide d-0001 hold')] })).memory.decisions[0].answer).toBe('hold');
  });

  // #13704 review: a PR read in part may hide its hold label, so `/queue release` must not answer "not on hold".
  // Its commands wait, unapplied and unseen, and apply in order once it reads in full.
  it('defers every command on a PR read in part, and applies them in order once it reads in full', () => {
    const release = cmd('/queue release');
    const hold = cmd('/queue hold', { createdAt: T0 });
    const partial = step(world({ prs: [pr(1, { readIncomplete: true }), pr(2)], commands: [release, hold, cmd('/queue hold', { target: 2 })] }));
    expect(partial.deferred).toEqual([release.commentId, hold.commentId]);
    expect(replies(partial.actions).join('\n')).not.toMatch(/#1/);
    expect(of(partial.actions, 'label')).toEqual([expect.objectContaining({ pr: 2, add: ['queue:hold'] })]);
    // `decide` reads only memory, so it applies at once and in time (Opus on #13704).
    const decided = step(world({ prs: [pr(1, { readIncomplete: true })], memory: pending(T0 + 60_000), commands: [cmd('/queue decide d-0001 hold')] }));
    expect(decided.deferred).toEqual([]);
    expect(decided.memory.decisions[0].answer).toBe('hold');
    const full = step(world({ prs: [pr(1, { labels: ['queue', 'queue:hold'] })], commands: [release, hold] }));
    expect(full.deferred).toEqual([]);
    expect(of(full.actions, 'label').map((a) => a.add)).toEqual([[], ['queue:hold']]);
  });

  it('a verdict the hook does not take is refused', () => {
    const { actions, memory: after } = step(world({ prs: [pr(1)], memory: pending(T0 + 60_000), commands: [cmd('/queue decide d-0001 go')] }));
    expect(after.decisions[0].answer).toBeNull();
    expect(replies(actions)[0]).toMatch(/not a valid answer to `admit`/);
  });

  it('a decision about another PR is refused on this PR, accepted on the control issue', () => {
    const w = (target: number | 'control') => world({ prs: [pr(1)], memory: pending(T0 + 60_000), commands: [cmd('/queue decide d-0001 admit', { target })] });
    expect(step(w(2)).memory.decisions[0].answer).toBeNull();
    expect(step(w('control')).memory.decisions[0].answer).toBe('admit');
  });

  it('an unknown decision id gets a reply', () => {
    expect(replies(step(world({ commands: [cmd('/queue decide d-0099 admit')] })).actions)[0]).toMatch(/No pending decision/);
  });
});

describe('pause / resume / train on the control issue', () => {
  const ctl = (body: string, over: Partial<Command> = {}) => cmd(body, { target: 'control', ...over });

  it('/queue pause sets a manual pause; nothing new builds, a green batch still merges', () => {
    const a = pr(1);
    const b = pr(2);
    const m = admitted(memory((x) => x.batches.push(batch('b-0001', a))), b);
    const w = world({ prs: [a, b], memory: m, runs: [greenRun(sha('tip-b-0001'))], commands: [ctl('/queue pause runner outage')] });
    const { actions, memory: after } = step(w);
    expect(after.pause.manual).toMatchObject({ source: 'command', reason: 'runner outage' });
    expect(of(actions, 'pause')).toEqual([{ kind: 'pause', scope: 'manual', reason: 'runner outage' }]);
    expect(of(actions, 'buildBatch')).toEqual([]);
    expect(of(actions, 'mergeEntry').map((x) => x.pr)).toEqual([1]);
  });

  it('a pause from a Grok run is recorded as source grok', () => {
    expect(step(world({ commands: [ctl(`/queue pause ${MARK}`)] })).memory.pause.manual?.source).toBe('grok');
  });

  it('/queue pause on a PR is refused', () => {
    const { actions, memory: after } = step(world({ commands: [cmd('/queue pause')] }));
    expect(after.pause.manual).toBeNull();
    expect(replies(actions)[0]).toMatch(/only on the queue control issue/);
  });

  it('/queue resume lifts a manual pause but never a safety pause', () => {
    const m = memory((x) => {
      x.pause.manual = { kind: 'manual', source: 'command', reason: 'm', since: T0 - 1 };
      x.pause.safety = { kind: 'safety', cause: 'tree-mismatch', reason: 'tree mismatch', since: T0 - 1 };
    });
    const { actions, memory: after } = step(world({ memory: m, commands: [ctl(`/queue resume ${MARK}`)] }));
    expect(after.pause.manual).toBeNull();
    expect(after.pause.safety).not.toBeNull();
    expect(replies(actions)[0]).toMatch(/safety pause is still on/);
  });

  it('/queue resume safety by an unmarked maintainer adopts main and lifts the safety pause', () => {
    const moved = sha('moved');
    const m = memory((x) => {
      x.pause.safety = { kind: 'safety', cause: 'base-moved', reason: 'main moved', since: T0 - 1 };
    });
    const w = world({ base: { ref: 'main', sha: moved, tree: 't' }, memory: m, commands: [ctl('/queue resume safety', { author: 'louistrue' })] });
    const { actions, memory: after } = step(w);
    expect(after.pause.safety).toBeNull();
    expect(after.baseSha).toBe(moved);
    expect(of(actions, 'resume')).toEqual([{ kind: 'resume', scope: 'safety', reason: 'safety pause lifted by louistrue' }]);
    expect(of(actions, 'alert')).toEqual([]);
  });

  it('/queue resume safety from a Grok run (as the maintainer) is refused', () => {
    const m = memory((x) => {
      x.pause.safety = { kind: 'safety', cause: 'breaker', reason: 'infra', since: T0 - 1 };
    });
    const { memory: after } = step(world({ memory: m, commands: [ctl(`/queue resume safety\n${MARK}`, { author: 'louistrue' })] }));
    expect(after.pause.safety).not.toBeNull();
  });

  it('/queue train weekly starts a train; train hotfix needs the maintainer', () => {
    expect(of(step(world({ commands: [ctl('/queue train weekly')] })).actions, 'startTrain')).toEqual([{ kind: 'startTrain', train: 'weekly' }]);
    expect(of(step(world({ commands: [ctl('/queue train hotfix')] })).actions, 'startTrain')).toEqual([]);
    expect(of(step(world({ commands: [ctl('/queue train hotfix', { author: 'louistrue' })] })).actions, 'startTrain')).toEqual([
      { kind: 'startTrain', train: 'hotfix' },
    ]);
  });

  it('/queue status replies to anyone, with the pause and batches', () => {
    const p = pr(1);
    const m = memory((x) => x.batches.push(batch('b-0001', p)));
    const { actions } = step(world({ prs: [p], memory: m, commands: [cmd('/queue status', { authorCanWrite: false })] }));
    expect(replies(actions)[0]).toMatch(/Queue: enabled[\s\S]*Pause: none[\s\S]*queue\/main\/b-0001 \[#1\] testing/);
  });
});

describe('approve-workflows feeds workflowApproval', () => {
  const approve = (over: Partial<Command> = {}) => cmd('/queue approve-workflows', { author: 'louistrue', prHeadSha: sha('h1'), ...over });

  it('without approval a workflow PR is held', () => {
    const p = WF_PR();
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p) }));
    expect(of(actions, 'buildBatch')).toEqual([]);
  });

  const bound = (c: Command, by = c.author) => ({ by, atHeadSha: sha('h1'), grokRun: null, commentId: c.commentId });

  it('an unmarked maintainer approval at the current head, the PR\'s latest, lets it into this tick\'s batch', () => {
    const c = approve();
    const p = WF_PR({ workflowApproval: bound(c) });
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [c] }));
    expect(of(actions, 'buildBatch').map((a) => a.prs)).toEqual([[1]]);
    expect(replies(actions)[0]).toMatch(/approved at h100000/);
  });

  // #13768 review: the latest approval comment decides; an older maintainer command must not replace a newer one.
  it('an approval command older than the PR\'s latest approval comment approves nothing', () => {
    const c = approve();
    const p = WF_PR({ workflowApproval: { ...bound(c, 'someone'), commentId: c.commentId + 1 } });
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [c] }));
    expect(of(actions, 'buildBatch')).toEqual([]);
    expect(replies(actions)[0]).toMatch(/Not approved: a newer `\/queue approve-workflows` comment on this PR decides/);
  });

  // #13768 review: a null comment after the approval may be a newer one that blocks; the command must not approve.
  it('is refused while a later comment on the PR is unread', () => {
    const p = WF_PR({ approvalUnread: true });
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [approve()] }));
    expect(of(actions, 'buildBatch')).toEqual([]);
    expect(replies(actions)[0]).toMatch(/Not approved: a later comment on this PR could not be read/);
  });

  it('an approval made at an older head is refused', () => {
    const p = WF_PR();
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [approve({ prHeadSha: sha('old') })] }));
    expect(of(actions, 'buildBatch')).toEqual([]);
    expect(replies(actions)[0]).toMatch(/Review the new commits/);
  });

  it('an approval whose head is unknown is refused', () => {
    const p = WF_PR();
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [approve({ prHeadSha: null })] }));
    expect(of(actions, 'buildBatch')).toEqual([]);
  });

  it('refuses an edited approve-workflows comment and asks for a fresh one (#13786)', () => {
    const c = approve({ updatedAt: T0 + 60_000 });
    const p = WF_PR({ workflowApproval: bound(c) });
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [c] }));
    expect(replies(actions)[0]).toMatch(/Not approved: edited comments cannot approve workflow changes\. Post a fresh/);
  });

  it('a marked approval, or one from a non-maintainer, is refused', () => {
    const p = WF_PR();
    for (const c of [approve({ body: `/queue approve-workflows ${MARK}` }), approve({ author: 'someone' })]) {
      const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [c] }));
      expect(of(actions, 'buildBatch')).toEqual([]);
      expect(replies(actions)[0]).toMatch(/maintainer without the Grok Bot marker/);
    }
  });
});

describe('kill switch and injections through step', () => {
  it('with the kill switch on, a marked command is dropped with a reply and changes nothing', () => {
    const p = pr(1);
    const w = world({ prs: [p], switches: { queueEnabled: true, grokKill: 'on' }, commands: [cmd(`/queue hold ${MARK}`)] });
    const { actions } = step(w);
    expect(of(actions, 'label')).toEqual([]);
    expect(replies(actions)).toEqual([expect.stringMatching(/kill switch/)]);
  });

  it('an unknown kill switch state fails closed the same way', () => {
    const w = world({ switches: { queueEnabled: true, grokKill: 'unknown' }, commands: [cmd('/queue pause', { target: 'control', grokRun: 'r' })] });
    const { memory: after, actions } = step(w);
    expect(after.pause.manual).toBeNull();
    expect(replies(actions)[0]).toMatch(/kill switch/);
  });

  it('/queue merge never merges; the reply lists the valid verbs', () => {
    const p = pr(1);
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p), commands: [cmd('/queue merge')] }));
    expect(of(actions, 'mergeEntry')).toEqual([]);
    expect(replies(actions)[0]).toMatch(/no merge, force, skip or bypass/);
  });

  it('commands in quotes, code or mid-sentence produce no action and no reply', () => {
    const bodies = ['please /queue force', '> /queue pause', '```\n/queue pause\n```', '`/queue merge`'];
    const { actions, memory: after } = step(world({ commands: bodies.map((b) => cmd(b, { target: 'control' })) }));
    expect(of(actions, 'comment')).toEqual([]);
    expect(after.pause.manual).toBeNull();
  });

  it('no reply line can be read back as a command', () => {
    expect(safeReply('ok\n/queue merge\n  /QUEUE pause')).toBe('ok\n> /queue merge\n>   /QUEUE pause');
    const { actions } = step(world({ commands: [cmd('/queue nonsense')] }));
    for (const body of replies(actions)) for (const line of body.split('\n')) expect(line).not.toMatch(/^\s*\/queue/i);
  });

  it('commands run oldest first: hold then release leaves the PR released', () => {
    const p = pr(1);
    const w = world({
      prs: [p],
      memory: admitted(memory(), p),
      commands: [cmd('/queue release', { createdAt: T0 - 10 }), cmd('/queue hold', { createdAt: T0 - 20 })],
    });
    const { actions } = step(w);
    expect(of(actions, 'label').map((l) => (l.add.length ? 'add' : 'remove'))).toEqual(['add', 'remove']);
    expect(of(actions, 'buildBatch').map((a) => a.prs)).toEqual([[1]]);
  });
});

describe('budgets through step (G-5)', () => {
  it('the sixth Grok push of the day puts the PR on hold with one comment', () => {
    const p = pr(1, { grokCommits: grokCommits(6) });
    const { actions, memory: after } = step(world({ prs: [p], memory: admitted(memory(), p) }));
    expect(of(actions, 'label')).toEqual([{ kind: 'label', pr: 1, add: ['queue:hold'], remove: [] }]);
    expect(replies(actions)).toEqual([expect.stringMatching(/On hold: Grok Bot budget exceeded, 6 Grok Bot commits/)]);
    expect(of(actions, 'buildBatch')).toEqual([]);
    expect(after.grok?.budgetHolds['1']).toMatchObject({ since: T0 });
  });

  it('five pushes are within budget', () => {
    const p = pr(1, { grokCommits: grokCommits(5) });
    const { actions } = step(world({ prs: [p], memory: admitted(memory(), p) }));
    expect(of(actions, 'label')).toEqual([]);
    expect(of(actions, 'buildBatch').length).toBe(1);
  });

  const heldWorld = (over: Partial<PrState>, commands: Command[] = []): World => {
    const p = pr(1, { grokCommits: grokCommits(6), ...over });
    const m = admitted(memory(), p);
    m.grok = { budgetHolds: { '1': { reason: 'r', since: T0 - 1 } }, budgetAcks: {}, retries: {} };
    return world({ prs: [p], memory: m, commands });
  };

  it('if Grok removes the label, the next tick puts it back without another comment', () => {
    const { actions } = step(heldWorld({ labels: ['queue'] }));
    expect(of(actions, 'label')).toEqual([{ kind: 'label', pr: 1, add: ['queue:hold'], remove: [] }]);
    expect(replies(actions)).toEqual([]);
  });

  // #13704 review (Astra): with the hold label unread, an expired breach must not clear the recorded hold, or a
  // deferred marked release would lift it on the next full read.
  it('keeps a budget hold past its breach while the labels are read in part', () => {
    const w = heldWorld({ labels: ['queue'], grokCommits: [], readIncomplete: true }, [cmd(`/queue release ${MARK}`)]);
    const partial = step(w);
    expect(partial.memory.grok?.budgetHolds['1']).toBeDefined();
    const full = step(world({ prs: [pr(1, { labels: ['queue', 'queue:hold'] })], memory: partial.memory, commands: [cmd(`/queue release ${MARK}`)] }));
    expect(full.memory.grok?.budgetHolds['1']).toBeDefined();
    expect(replies(full.actions)[0]).toMatch(/budget hold/);
    expect(of(full.actions, 'buildBatch')).toEqual([]);
  });

  it('keeps Grok memory for a PR read in part that shows no queue label', () => {
    const m = memory();
    m.grok = { budgetHolds: { '1': { reason: 'r', since: T0 - 1 } }, budgetAcks: { '1': T0 - 1 }, retries: { '1': { headSha: sha('h1'), count: 1 } } };
    const out = step(world({ prs: [pr(1, { labels: [], readIncomplete: true })], memory: m }));
    expect(out.memory.grok).toMatchObject({ budgetHolds: { '1': {} }, budgetAcks: { '1': T0 - 1 }, retries: { '1': {} } });
  });

  it('a marked /queue release cannot lift a budget hold', () => {
    const { actions, memory: after } = step(heldWorld({ labels: ['queue', 'queue:hold'] }, [cmd(`/queue release ${MARK}`)]));
    expect(of(actions, 'label')).toEqual([]);
    expect(after.grok?.budgetHolds['1']).toBeDefined();
    expect(replies(actions)[0]).toMatch(/budget hold/);
  });

  it('an unmarked /queue release by a writer lifts it; older Grok commits stop counting', () => {
    const { actions, memory: after } = step(heldWorld({ labels: ['queue', 'queue:hold'] }, [cmd('/queue release')]));
    expect(of(actions, 'label')).toEqual([{ kind: 'label', pr: 1, add: [], remove: ['queue:hold'] }]);
    expect(after.grok?.budgetHolds['1']).toBeUndefined();
    expect(after.grok?.budgetAcks['1']).toBe(T0);
    expect(of(actions, 'buildBatch').map((a) => a.prs)).toEqual([[1]]);
  });

  it('report-only mode records the hold but neither labels nor comments', () => {
    const p = pr(1, { grokCommits: grokCommits(6) });
    const { actions } = step(world({ prs: [p], switches: { queueEnabled: false, grokKill: 'off' } }));
    expect(of(actions, 'label')).toEqual([]);
    expect(of(actions, 'comment')).toEqual([]);
  });

  it('budget memory is dropped when the PR leaves the queue', () => {
    const w = heldWorld({ labels: [] });
    expect(step(w).memory.grok?.budgetHolds).toEqual({});
  });
});

describe('stray-ref sweep covers the staging namespace', () => {
  it('derives queue-build/main/ from queue/main/', () => {
    expect(stagingPrefix('queue/main/')).toBe('queue-build/main/');
    expect(stagingPrefix('merge/main/')).toBeNull();
  });

  it('deletes stray queue-build/ refs and keeps the staging ref of a live batch', () => {
    const p = pr(1);
    const m = memory((x) => x.batches.push(batch('b-0001', p, { status: 'building', refSha: null, testingSince: null, createdAt: T0 - 1000 })));
    const w = world({
      prs: [p],
      memory: m,
      queueRefs: [
        { name: 'queue-build/main/b-0001', sha: MAIN },
        { name: 'queue-build/main/b-0000', sha: MAIN },
        { name: 'queue/main/b-0000', sha: MAIN },
        { name: 'queue-builder/other', sha: MAIN },
      ],
    });
    const deleted = of(step(w).actions, 'deleteRef').map((d) => d.name);
    expect(deleted.sort()).toEqual(['queue-build/main/b-0000', 'queue/main/b-0000']);
  });
});
