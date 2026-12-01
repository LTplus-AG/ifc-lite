/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Failure policy (build plan C-5, implementation plan §3.4) for a batch whose
 * required check went red. The failed jobs are classified (`classify.ts`)
 * and then:
 *
 * - `flake-suspect`: rerun the failed jobs, once per (batch, run). The batch
 *   stays TESTING; the next attempt's result decides. A second failure of a
 *   run already rerun is `pr`.
 * - `infra`: never ejects. The consecutive-infra counter goes up; at
 *   `failure.infra_breaker_consecutive` the circuit breaker sets a SAFETY
 *   pause (cause `breaker`), pages, and drops the batch with every PR kept in
 *   the queue. Below the threshold the failed jobs are rerun once; an infra
 *   failure after that rerun rebuilds the batch (PRs keep their place).
 * - `unknown`: a `classify_unknown` decision with the policy default. The
 *   batch waits; the answer (or the default at the deadline, or at once when
 *   the kill switch is on) is acted on as its class.
 * - `pr`: eject the culprit with evidence; batches above are rebuilt without it.
 *
 * Every failed run attempt is acted on exactly once: the action is recorded
 * in `batch.failures` under `<runId>#<attempt>`, so the same red result read
 * on the next tick (before GitHub shows the rerun) changes nothing.
 */

import { classifyBatch, type Classification, type FailureClass } from './classify.js';
import type { BatchResult } from './plan-batches.js';
import type { PlanContext } from './plan-context.js';
import { eject, failureEvidence } from './plan-eject.js';
import type { BatchMemory, FailureRecord, Verdict } from './world.js';

export type FailedResult = Extract<BatchResult, { state: 'failed' }>;

/** What the caller does with the batch: keep it TESTING, or delete its ref (and rebuild above). */
export type FailureOutcome = 'keep' | 'discard';

/** One key per set of failed run attempts: a rerun creates a new attempt and so a new key. */
export function failureKey(result: FailedResult): string {
  return result.runs.map((r) => `${r.runId}#${r.attempt}`).join(',');
}

export function handleFailure(ctx: PlanContext, b: BatchMemory, result: FailedResult): FailureOutcome {
  const key = failureKey(result);
  b.failures ??= {};
  const prior = b.failures[key];
  // The rerun was requested; GitHub has not shown the new attempt yet.
  if (prior?.action === 'rerun') return 'keep';
  // Already acted on and the batch dropped; never act twice on one result.
  if (prior && prior.action !== 'decide') return 'discard';

  let cls: Classification;
  if (prior?.action === 'decide') {
    const verdict = decisionVerdict(ctx, prior.decisionId ?? '');
    if (verdict === null) return 'keep';
    cls = { class: verdictClass(verdict), rule: `classify_unknown ${prior.decisionId ?? ''} answered ${verdict}` };
  } else {
    cls = classifyBatch(result.failed, ctx.policy);
  }
  return act(ctx, b, result, key, cls);
}

function act(ctx: PlanContext, b: BatchMemory, result: FailedResult, key: string, cls: Classification): FailureOutcome {
  const failures = (b.failures ??= {});
  const reruns = (b.reruns ??= []);
  const fresh = result.runs.every((r) => !reruns.includes(r.runId));
  const record = (r: FailureRecord): void => {
    failures[key] = r;
  };

  switch (cls.class) {
    case 'flake-suspect':
      if (ctx.policy.failure.rerunFlakeOnce && fresh) {
        rerun(ctx, b, result, `flake suspect: ${cls.rule}`);
        record({ class: cls.class, action: 'rerun', rule: cls.rule });
        return 'keep';
      }
      return ejectCulprit(ctx, b, result, key, {
        class: 'pr',
        rule: fresh ? `${cls.rule}; reruns are off` : `failed again after one rerun (${cls.rule})`,
      });

    case 'infra': {
      ctx.mem.counters.consecutiveInfra += 1;
      const n = ctx.mem.counters.consecutiveInfra;
      if (n >= ctx.policy.failure.infraBreakerConsecutive) {
        breaker(ctx, b, n, cls.rule);
        record({ class: cls.class, action: 'breaker', rule: cls.rule });
        return 'discard';
      }
      if (fresh) {
        rerun(ctx, b, result, `infra (${n} in a row): ${cls.rule}`);
        record({ class: cls.class, action: 'rerun', rule: cls.rule });
        return 'keep';
      }
      ctx.emit({ kind: 'alert', severity: 'info', text: `${b.ref}: infra failure again after a rerun (${cls.rule}); rebuilding, PRs keep their place` });
      record({ class: cls.class, action: 'rebuild', rule: cls.rule });
      return 'discard';
    }

    case 'unknown':
      return askUnknown(ctx, b, result, key, cls);

    case 'pr':
      return ejectCulprit(ctx, b, result, key, cls);
  }
}

function rerun(ctx: PlanContext, b: BatchMemory, result: FailedResult, why: string): void {
  const reruns = (b.reruns ??= []);
  for (const r of result.runs) {
    ctx.mutate({ kind: 'rerunFailed', runId: r.runId });
    reruns.push(r.runId);
  }
  ctx.emit({
    kind: 'alert',
    severity: 'info',
    text: `${b.ref}: rerunning the failed jobs once (${why}): ${failureEvidence(result.failed)}`,
  });
}

/** The circuit breaker: safety pause, page, every PR stays queued (the batch is rebuilt on resume). */
function breaker(ctx: PlanContext, b: BatchMemory, n: number, rule: string): void {
  ctx.mem.counters.consecutiveInfra = 0;
  if (ctx.mem.pause.safety) return; // already safety-paused and paged
  const reason = `circuit breaker: ${n} infra failures in a row, last on ${b.ref} (${rule})`;
  ctx.mem.pause.safety = { kind: 'safety', cause: 'breaker', reason, since: ctx.world.now };
  ctx.mutate({ kind: 'pause', scope: 'safety', reason });
  ctx.emit({
    kind: 'alert',
    severity: 'page',
    text: `${reason}. Queue safety-paused; every PR keeps its place. Resume with scope safety once CI is healthy.`,
  });
}

function ejectCulprit(ctx: PlanContext, b: BatchMemory, result: FailedResult, key: string, cls: Classification): FailureOutcome {
  ctx.mem.counters.consecutiveInfra = 0;
  (b.failures ??= {})[key] = { class: 'pr', action: 'eject', rule: cls.rule };
  // Batch size 1: the only unmerged entry is the culprit. Bisect (C-8) replaces this.
  const culprit = b.entries.find((e) => !e.merged);
  const evidence = failureEvidence(result.failed);
  const again = cls.rule.startsWith('failed again') ? ' (failed again after one rerun)' : '';
  if (culprit) eject(ctx, culprit.pr, culprit.headSha, 'ci-failure', `${evidence}${again}`);
  return 'discard';
}

function askUnknown(ctx: PlanContext, b: BatchMemory, result: FailedResult, key: string, cls: Classification): FailureOutcome {
  const hp = ctx.policy.hooks.classifyUnknown;
  const culprit = b.entries.find((e) => !e.merged);
  // Kill switch on (or unknown): nobody can answer, take the default now.
  if (!ctx.grokAvailable || hp.deadlineS === 0 || !culprit) {
    return act(ctx, b, result, key, { class: verdictClass(hp.default), rule: `unknown (${cls.rule}); classify_unknown default ${hp.default}` });
  }
  const { mem, world } = ctx;
  mem.counters.decisionSeq += 1;
  const id = `d-${String(mem.counters.decisionSeq).padStart(4, '0')}`;
  const deadline = hp.deadlineS === null ? null : world.now + hp.deadlineS * 1000;
  mem.decisions.push({
    id,
    hook: 'classify_unknown',
    subject: culprit.pr,
    headSha: culprit.headSha,
    requestedAt: world.now,
    deadline,
    default: hp.default,
    answer: null,
  });
  (b.failures ??= {})[key] = { class: 'unknown', action: 'decide', rule: cls.rule, decisionId: id };
  ctx.emit({ kind: 'requestDecision', decisionId: id, hook: 'classify_unknown', subject: culprit.pr, deadline, default: hp.default });
  return 'keep';
}

/** The answer to a `classify_unknown` decision, its default once due, or null while it is open. */
function decisionVerdict(ctx: PlanContext, id: string): Verdict | null {
  const d = ctx.mem.decisions.find((x) => x.id === id);
  if (!d) return ctx.policy.hooks.classifyUnknown.default;
  if (d.answer !== null) return d.answer;
  if (d.deadline !== null && ctx.world.now >= d.deadline) return d.default;
  // The kill switch went on while waiting: nobody will answer.
  if (!ctx.grokAvailable) return d.default;
  return null;
}

/** `flake` and `infra` answers keep their class; anything else (including `pr`) is a real failure. */
export function verdictClass(v: Verdict): Exclude<FailureClass, 'unknown'> {
  if (v === 'flake') return 'flake-suspect';
  if (v === 'infra') return 'infra';
  return 'pr';
}

/** Decision ids a batch's failure record still waits on, so `cleanup` keeps them. */
export function pendingFailureDecisions(batches: readonly BatchMemory[]): Set<string> {
  const out = new Set<string>();
  for (const b of batches) for (const f of Object.values(b.failures ?? {})) if (f.decisionId) out.add(f.decisionId);
  return out;
}
