/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The queue state machine (build plan C-3, implementation plan §3.2):
 * WAITING → (admit hook) → QUEUED → TESTING → MERGED, or EJECTED back to
 * WAITING. Pure: `step(world)` returns the actions for this tick and the
 * memory to persist once they were applied; `plan(world)` is just the actions.
 *
 * Safety properties every fixture leans on:
 * - `main` moving outside the queue is a safety pause and pages. Nothing merges
 *   and nothing starts while safety-paused.
 * - A manual pause only stops new batches; green batches still merge in order.
 * - `mergeEntry` always carries the tree the batch tested (`expectTree`).
 * - QUEUE_ENABLED off: every mutating action is reported as `shadow`, never run.
 */

import { batchSize, fillBatch } from './batching.js';
import { cloneMemory } from './memory.js';
import { evaluateBatches } from './plan-batches.js';
import { applyBudgets, applyCommands } from './plan-commands.js';
import { speculativeConflictTitle } from './plan-conflict.js';
import { PlanContext } from './plan-context.js';
import { pendingFailureDecisions } from './plan-failure.js';
import { compareQueued, isQueueLabelled, isReleaseTrain, isSingleton } from './order.js';
import { frozenDisplay, readiness, waitingTitle } from './readiness.js';
import type { HookPolicy } from './policy.js';
import {
  activePause,
  type Action,
  type BatchMemory,
  type DoMemory,
  type EntryMemory,
  type PrState,
  type QueueCheckStatus,
  type Verdict,
  type World,
} from './world.js';

export const HIGH_RISK_LABEL = 'risk:high';

export interface StepResult {
  actions: Action[];
  memory: DoMemory;
  deferred: number[]; // command comment ids left unseen: a later tick reads them again
  refused: number[]; // accepted command ids refused at execution time (#13786)
}

type Display = { status: QueueCheckStatus; title: string };

export function plan(world: World): Action[] {
  return step(world).actions;
}

export function step(world: World): StepResult {
  const ctx = new PlanContext(world, cloneMemory(world.memory));
  const { mem } = ctx;

  // Commands first: a safety resume adopts main before checkBase looks at it,
  // and a hold or approval counts in this tick's readiness.
  applyCommands(ctx);
  applyBudgets(ctx);
  checkBase(ctx);

  // Report-only mode never builds, so batches only exist if the queue was
  // switched off mid-flight: keep them untouched, merge nothing.
  const active = ctx.enabled ? evaluateBatches(ctx) : mem.batches;
  mem.batches = active;
  if (ctx.enabled) sweepStrayRefs(ctx, active);

  const display = new Map<number, Display>();
  const inBatch = new Map<number, { batch: BatchMemory; ahead: number }>();
  active.forEach((b, i) => b.entries.forEach((e) => !e.merged && inBatch.set(e.pr, { batch: b, ahead: i })));

  const queued: PrState[] = [];
  for (const pr of [...ctx.prs.values()].sort((a, b) => a.number - b.number)) {
    if (!isQueueLabelled(pr, ctx.policy)) continue;
    const slot = inBatch.get(pr.number);
    const frozen = slot && ctx.batchFrozen(slot.batch); // keeps every member, a moved head included (#13704 review)
    if (slot && (frozen || slot.batch.entries.some((e) => e.pr === pr.number && e.headSha === pr.headSha))) {
      display.set(pr.number, frozen ? frozenDisplay(readiness(pr, ctx.policy, ctx.world.base.sha), slot.batch.ref) : testingDisplay(ctx, slot.batch, slot.ahead, pr.number));
      continue;
    }
    const d = candidate(ctx, pr);
    if (d === 'queued') queued.push(pr);
    else display.set(pr.number, d);
  }

  queued.sort((a, b) => compareQueued(a, b, ctx.policy, mem));
  const ahead = new Set(inBatch.keys());
  const runnable = queued.filter((pr) => {
    const conflict = speculativeConflictTitle(ctx, pr, ahead);
    if (conflict) {
      display.set(pr.number, { status: 'waiting', title: conflict });
      return false;
    }
    ahead.add(pr.number);
    return true;
  });
  build(ctx, runnable, active);
  const waitingInLine: PrState[] = [];
  for (const pr of runnable) {
    const slot = active.findIndex((b) => b.entries.some((e) => e.pr === pr.number));
    if (slot >= 0) display.set(pr.number, testingDisplay(ctx, active[slot], slot, pr.number));
    else waitingInLine.push(pr);
  }
  waitingInLine.forEach((pr, i) => display.set(pr.number, queuedDisplay(ctx, i, waitingInLine.length)));

  postChecks(ctx, display);
  cleanup(ctx);
  return { actions: ctx.actions, memory: mem, deferred: ctx.deferred, refused: ctx.refused };
}

/**
 * Adopts `main` on first sight; a safety pause and a page if it moved outside
 * the queue. Checked on every tick, so a resume that adopted a stale `main`
 * pauses again at once. An existing safety pause is not paged twice.
 */
function checkBase(ctx: PlanContext): void {
  const { mem, world } = ctx;
  if (!ctx.enabled) {
    // Shadow mode: Mergify still moves main, so follow it.
    if (mem.baseSha !== world.base.sha) mem.baseEquivalent = null;
    mem.baseSha = world.base.sha;
    return;
  }
  if (mem.baseSha === null) {
    mem.baseSha = world.base.sha;
    return;
  }
  if (world.base.sha === mem.baseSha || mem.pause.safety) return;
  const reason = `main moved outside the queue: expected ${mem.baseSha.slice(0, 7)}, found ${world.base.sha.slice(0, 7)}`;
  mem.pause.safety = { kind: 'safety', cause: 'base-moved', reason, since: world.now };
  ctx.mutate({ kind: 'pause', scope: 'safety', reason });
  ctx.emit({ kind: 'alert', severity: 'page', text: `${reason}. Queue paused; nothing merges until a maintainer resumes.` });
}

/**
 * Staging namespace the tree builder builds batches in before publishing them
 * once to the queue prefix: `queue/main/` → `queue-build/main/`. Null when the
 * prefix does not start with `queue/` (no staging namespace to sweep).
 */
export function stagingPrefix(queuePrefix: string): string | null {
  return queuePrefix.startsWith('queue/') ? `queue-build/${queuePrefix.slice('queue/'.length)}` : null;
}

/** Deletes refs under the queue and staging prefixes that no active batch owns. */
function sweepStrayRefs(ctx: PlanContext, active: readonly BatchMemory[]): void {
  const prefix = ctx.policy.queueRef.prefix;
  const staging = stagingPrefix(prefix);
  const live = new Set(active.map((b) => b.ref));
  if (staging) for (const b of active) if (b.ref.startsWith(prefix)) live.add(staging + b.ref.slice(prefix.length));
  for (const ref of ctx.world.queueRefs) {
    const ours = ref.name.startsWith(prefix) || (staging !== null && ref.name.startsWith(staging));
    if (ours && !live.has(ref.name)) ctx.deleteRef(ref.name);
  }
}

function freshEntry(pr: PrState): EntryMemory {
  return { headSha: pr.headSha, readySince: null, admitted: false, admitDecisionId: null, ejectedHead: null };
}

/** WAITING / admission for a labelled PR outside any batch. Returns its display, or `queued`. */
function candidate(ctx: PlanContext, pr: PrState): Display | 'queued' {
  const { mem, world, policy } = ctx;
  const key = String(pr.number);
  let e = mem.entries[key];
  if (!e || e.headSha !== pr.headSha) {
    e = freshEntry(pr);
    mem.entries[key] = e;
  }
  const note = ctx.notes.get(pr.number);

  const r = readiness(pr, policy, ctx.world.base.sha);
  // GitHub resets `mergeable` to UNKNOWN for every open PR after each merge on main.
  // Preserve readiness time, admission, and bisect group across that transient recompute;
  // an already-admitted non-ejected PR stays queued (buildBatch rejects genuine conflicts via 409).
  const transientMergeable = !r.ready && r.pending && r.rule === 'mergeable';
  if (!r.ready && !(transientMergeable && e.admitted && e.ejectedHead !== pr.headSha)) {
    // A queue label whose provenance the GitHub layer could not verify this tick keeps its place but is not batched.
    if (!transientMergeable && r.rule !== 'label-provenance' && r.rule !== 'read-incomplete') {
      e.readySince = null;
      e.admitted = false;
      e.admitDecisionId = null;
      // It rejoins at the back of the queue: a bisect group no longer applies.
      delete e.group;
    }
    const title = waitingTitle(r);
    const held = r.rule === 'hold' || r.rule === 'workflow-change';
    return { status: held ? 'held' : 'waiting', title: note ? `${note}. ${title}` : title };
  }
  if (e.ejectedHead === pr.headSha) {
    return { status: 'waiting', title: `${note ?? 'Ejected'}. Push a fix to requeue` };
  }

  if (e.readySince === null) {
    e.readySince = world.now;
    ctx.event({ kind: 'pr.ready', pr: pr.number, headSha: pr.headSha });
  }
  // Admission binds to the head and the hook: adding or removing `risk:high` asks again.
  const hook = admissionHook(pr);
  const asked = e.admitDecisionId === null ? undefined : mem.decisions.find((d) => d.id === e.admitDecisionId)?.hook;
  if ((e.admitted || e.admitDecisionId !== null) && (asked ?? e.admitHook ?? 'admit') !== hook) {
    e.admitted = false;
    e.admitDecisionId = null;
  }
  e.admitHook = hook;
  if (e.admitted) return 'queued';

  const verdict = admission(ctx, pr, e);
  if (verdict === 'admit') {
    e.admitted = true;
    return 'queued';
  }
  if (verdict === 'hold') return { status: 'held', title: 'Held: admission decision says hold' };
  return { status: 'waiting', title: 'Waiting: admission decision pending' };
}

function admissionHook(pr: PrState): 'admit' | 'admit_high_risk' {
  return pr.labels.includes(HIGH_RISK_LABEL) ? 'admit_high_risk' : 'admit';
}

/** Runs the `admit` / `admit_high_risk` hook. Returns the verdict, or null while it is pending. */
function admission(ctx: PlanContext, pr: PrState, e: EntryMemory): Verdict | null {
  const { mem, world, policy } = ctx;
  const hook = admissionHook(pr);
  const hp: HookPolicy = hook === 'admit_high_risk' ? policy.hooks.admitHighRisk : policy.hooks.admit;

  // Kill switch on (or unknown): nobody can answer, take the default now.
  if (!ctx.grokAvailable) return hp.default;

  if (e.admitDecisionId === null) {
    mem.counters.decisionSeq += 1;
    const id = `d-${String(mem.counters.decisionSeq).padStart(4, '0')}`;
    const deadline = hp.deadlineS === null ? null : world.now + hp.deadlineS * 1000;
    mem.decisions.push({
      id,
      hook,
      subject: pr.number,
      headSha: pr.headSha,
      requestedAt: world.now,
      deadline,
      default: hp.default,
      answer: null,
    });
    e.admitDecisionId = id;
    ctx.emit({ kind: 'requestDecision', decisionId: id, hook, subject: pr.number, deadline, default: hp.default });
    return hp.deadlineS === 0 ? hp.default : null;
  }
  const d = mem.decisions.find((x) => x.id === e.admitDecisionId);
  if (!d) return hp.default;
  if (d.answer !== null) return d.answer;
  if (d.deadline !== null && world.now >= d.deadline) return (d.answer = d.default); // recorded: a later answer is late (#13724)
  return null;
}

/**
 * Starts batches for the head of the queue, up to `parallel`, honouring
 * singletons. Any pause, manual or safety, stops new batches. Each batch takes
 * up to `batchSize` consecutive PRs (batching.ts: `max_size` while the recent
 * failure rate is below `adaptive_below_failure_rate`, else up to `min_size`); singletons and
 * release trains always run alone, and a batch never mixes priorities or
 * bisect groups.
 *
 * A release-train PR (`changeset-release/*`) only ever starts at the bottom of
 * the stack, on `main` itself. It consumes every pending changeset, so stacked
 * on a batch that adds one, its tested tree carries a changeset it did not
 * consume: test.yml's late-changeset gate (scripts/check-release-late-changesets.mjs)
 * refuses that ref, rightly, because landing it would publish nothing. Mergify
 * avoids the shape by interrupting the running checks (`allow_checks_interruption`
 * in .mergify.yml), which throws away both lanes' work. Here the train, first in
 * line by priority, waits for the running batches to land instead, and the
 * `break` keeps anything behind it from taking the freed slot first. Ordinary
 * PRs may still stack ON the train: the gate compares a queue entry with the
 * entries ahead of it (`<head>^1`), which hold the version bump, so a changeset
 * an ordinary PR adds there is not late.
 */
function build(ctx: PlanContext, queued: readonly PrState[], active: BatchMemory[]): void {
  const { mem, policy, world } = ctx;
  if (activePause(mem)) return;
  const size = batchSize(mem, policy);
  const alone = (p: PrState) => isSingleton(p, policy) || isReleaseTrain(p);
  const shadow: BatchMemory[] = [];
  for (let i = 0; i < queued.length; ) {
    const pr = queued[i];
    const stack = ctx.enabled ? active : shadow;
    if (stack.length >= policy.batching.parallel) break;
    if (stack.some((b) => b.singleton)) break;
    const single = isSingleton(pr, policy);
    if (single && stack.length > 0) break;
    if (isReleaseTrain(pr) && stack.length > 0) break;
    const top = stack[stack.length - 1];
    const base = top ? top.refSha : mem.baseSha;
    if (ctx.enabled && base === null) break; // predecessor still building
    // C-8: up to `size` consecutive PRs of one priority and bisect group; singletons and trains alone.
    const members = fillBatch(queued, i, size, mem, policy, alone);
    i += members.length;
    let id: string;
    if (ctx.enabled) {
      mem.counters.batchSeq += 1;
      id = `b-${String(mem.counters.batchSeq).padStart(4, '0')}`;
    } else {
      id = `shadow-${pr.number}`;
    }
    const batch: BatchMemory = {
      id,
      ref: `${policy.queueRef.prefix}${id}`,
      baseSha: base ?? `${top?.ref ?? 'main'}`,
      status: 'building',
      entries: members.map((m) => ({ pr: m.number, headSha: m.headSha, tree: null, merged: false })),
      refSha: null,
      createdAt: world.now,
      testingSince: null,
      singleton: single,
      conflict: null,
    };
    stack.push(batch);
    ctx.mutate({ kind: 'buildBatch', batchId: id, ref: batch.ref, base: batch.baseSha, prs: members.map((m) => m.number) });
    if (single) break;
  }
}

/** ` with #1, #2` when more than one PR remains unmerged in the batch, empty otherwise. */
function membersNote(b: BatchMemory): string {
  const open = b.entries.filter((e) => !e.merged);
  return open.length > 1 ? ` with #${open.map((e) => e.pr).join(', #')}` : '';
}

function testingDisplay(ctx: PlanContext, b: BatchMemory, ahead: number, pr: number): Display {
  const behind = ahead > 0 ? ` (${ahead} ahead)` : '';
  const who = membersNote(b);
  if (!ctx.enabled) return { status: 'testing', title: `Testing in ${b.ref}${who}: merges suspended (queue disabled)` };
  if (b.status === 'building') return { status: 'testing', title: `Building ${b.ref}${who}${behind}` };
  // This PR's own note from the batch pass (waiting to merge, merging); notes are per PR, so another entry's never shows here.
  const note = ctx.notes.get(pr);
  if (note) return { status: 'testing', title: `${note}${pauseNote(ctx.mem, true)}` };
  return { status: 'testing', title: `Testing in ${b.ref}${who}${behind}${pauseNote(ctx.mem, true)}` };
}

function queuedDisplay(ctx: PlanContext, index: number, total: number): Display {
  const where = `position ${index + 1} of ${total}`;
  if (!ctx.enabled) return { status: 'queued', title: `Queued (report-only): ${where}` };
  return { status: 'queued', title: `Queued: ${where}${pauseNote(ctx.mem, false)}` };
}

/** Check-title suffix naming the governing pause. A manual pause still merges running batches. */
function pauseNote(mem: DoMemory, running: boolean): string {
  const p = activePause(mem);
  if (!p) return '';
  if (p.kind === 'safety') return ` (queue safety-paused: ${p.reason}; nothing merges until a maintainer resumes)`;
  return ` (queue paused: ${p.reason}${running ? '; merges when green' : ''})`;
}

/** Posts a `Queue` check only when it changed since the last one. */
function postChecks(ctx: PlanContext, display: Map<number, Display>): void {
  const { mem } = ctx;
  for (const [n, d] of [...display.entries()].sort((a, b) => a[0] - b[0])) {
    const pr = ctx.prs.get(n);
    if (!pr) continue;
    const key = String(n);
    const last = mem.lastCheck[key];
    if (last && last.headSha === pr.headSha && last.status === d.status && last.title === d.title) continue;
    mem.lastCheck[key] = { headSha: pr.headSha, status: d.status, title: d.title };
    ctx.emit({ kind: 'queueCheck', pr: n, headSha: pr.headSha, status: d.status, title: d.title, summary: summaryFor(d) });
  }
  // PRs that left the queue get one closing check.
  for (const key of Object.keys(mem.lastCheck)) {
    if (display.has(Number(key)) || ctx.readInPart(Number(key))) continue;
    const last = mem.lastCheck[key];
    delete mem.lastCheck[key];
    const title = 'Not queued: removed from the queue';
    ctx.emit({ kind: 'queueCheck', pr: Number(key), headSha: last.headSha, status: 'waiting', title, summary: title });
  }
}

function summaryFor(d: Display): string {
  return `${d.title}\n\nThis check never blocks merging; it says what holds the PR. See the queue status page.`;
}

/** Drops memory for PRs that left the queue and decisions nobody is waiting on. */
function cleanup(ctx: PlanContext): void {
  const { mem } = ctx;
  const live = new Set<number>();
  for (const pr of ctx.world.prs) if (isQueueLabelled(pr, ctx.policy)) live.add(pr.number);
  for (const b of mem.batches) for (const e of b.entries) live.add(e.pr);
  const keep = (key: string) => live.has(Number(key)) || ctx.readInPart(Number(key)); // a PR read in part may still be queued (#13700)
  for (const key of Object.keys(mem.entries)) if (!keep(key)) delete mem.entries[key];
  const g = mem.grok;
  if (g) {
    for (const m of [g.budgetHolds, g.budgetAcks, g.retries]) {
      for (const key of Object.keys(m)) if (!keep(key)) delete m[key];
    }
  }
  const referenced = new Set<string | null>([...Object.values(mem.entries).map((e) => e.admitDecisionId), ...pendingFailureDecisions(mem.batches)]);
  mem.decisions = mem.decisions.filter((d) => (d.subject === 'queue' && d.hook !== 'classify_unknown') || referenced.has(d.id));
}
