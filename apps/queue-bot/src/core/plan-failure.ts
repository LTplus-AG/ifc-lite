/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Failure policy (build plan C-5, implementation plan §3.4) for a batch whose
 * required check went red. The failed jobs are classified (`classify.ts`)
 * and then:
 *
 * - `flake-suspect`: rerun the failed jobs, once per (batch, run). The batch
 *   stays TESTING. A job timeout has its own retry even after a runner
 *   loss. A second timeout in the run is `pr` (#15101).
 * - `infra`: never ejects. The consecutive-infra counter goes up; at
 *   `failure.infra_breaker_consecutive` the circuit breaker sets a SAFETY
 *   pause (cause `breaker`), pages, and drops the batch with every PR kept in
 *   the queue. Below the threshold the failed jobs are rerun once; an infra
 *   failure after that rerun rebuilds the batch (PRs keep their place).
 * - `unknown`: a `classify_unknown` decision with the policy default. The
 *   batch waits; the answer (or the default at the deadline, or at once when
 *   the kill switch is on) is acted on as its class.
 * - `pr`: eject the culprit with evidence; batches above are rebuilt without it.
 *   A batch of several PRs is bisected instead (batching.ts): nobody is
 *   ejected, the PRs are retested in smaller groups until one fails alone.
 *
 * Every failed run attempt is acted on exactly once: the action is recorded
 * in `batch.failures` under `<runId>#<attempt>`, so the same red result read
 * on the next tick (before GitHub shows the rerun) changes nothing.
 *
 * Reruns wait for the whole run: GitHub refuses `rerun-failed-jobs` with 403
 * "This workflow is already running" while any job of the run is still going,
 * and a required job often fails before the others finish (live sandbox, run
 * 46698896575). A request GitHub did not accept is handed back
 * (`recordRerunRefused`) and asked again after a backoff. Since the request
 * is sent only once the run reads `completed`, "already running" counts as a
 * refusal: GitHub kept answering it for a completed run for 75+ minutes (live
 * sandbox, run 46712379857). After `MAX_RERUN_REFUSALS` refusals the failure
 * is handled without a rerun: a flake suspect is `pr`, infra rebuilds the
 * batch (never ejects). `batch_timeout_min` still bounds the whole wait
 * (plan-batches.ts checks it before any non-passing result).
 */

import { bisectGroups } from './batching.js';
import { classifyBatch, gatedTimeouts, isAggregate, type Classification, type FailureClass } from './classify.js';
import { jobNameMatches } from './glob.js';
import { evaluateRuns, isPassing, latestJobs, settledJob, type BatchResult } from './plan-batches.js';
import type { PlanContext } from './plan-context.js';
import { eject, failureEvidence } from './plan-eject.js';
import type { BatchEntry, BatchMemory, FailureRecord, JobState, Verdict } from './world.js';

export type FailedResult = Extract<BatchResult, { state: 'failed' }> & { timeoutRunIds?: number[] };

/** Key prefix of the records fail fast (plan-fail-fast.ts) keeps in `batch.failures`: `early:<runId>#<attempt>`. */
export const EARLY_KEY_PREFIX = 'early:';

/** Refused rerun requests for one run before its failure is handled without a rerun. */
export const MAX_RERUN_REFUSALS = 3;

/** Spacing after a request GitHub did not accept: 30 s, then 60 s, then 120 s. */
export function rerunBackoffMs(refused: number): number {
  return 30_000 * 2 ** Math.min(refused, 2);
}

/** What the caller does with the batch: keep it TESTING, or delete its ref (and rebuild above). */
export type FailureOutcome = 'keep' | 'discard';

/** One key per set of failed run attempts: a rerun creates a new attempt and so a new key. */
export function failureKey(result: FailedResult): string {
  return result.runs.map((r) => `${r.runId}#${r.attempt}`).join(',');
}

export function handleFailure(ctx: PlanContext, b: BatchMemory, failed: FailedResult): FailureOutcome {
  const result = withoutRerunsInFlight(ctx, b, failed);
  // Every failed run is one whose rerun GitHub has not shown yet.
  if (result === null) return 'keep';
  const key = failureKey(result);
  b.failures ??= {};
  const prior = b.failures[key];
  // The rerun was requested; GitHub has not shown the new attempt yet.
  if (prior?.action === 'rerun') return 'keep';
  // Already acted on and the batch dropped; never act twice on one result.
  if (prior && prior.action !== 'decide') return 'discard';

  const jobs = latestJobs(b.refSha ?? '', ctx.world.runs);
  const siblingsFor = (job: JobState) => {
    const run = jobs.get(job.name)?.run;
    return run?.jobs.map((sibling) => settledJob(sibling, run) ?? sibling) ?? [];
  };
  const timeouts = result.failed.filter(isAggregate).flatMap((gate) => gatedTimeouts(gate, ctx.policy, siblingsFor(gate)));
  const causes = [...result.failed, ...timeouts];
  const timeoutRunIds = causes.flatMap((j) => {
    const run = jobs.get(j.name)?.run;
    return j.conclusion === 'timed_out' && run ? [run.runId] : [];
  });
  const judged = timeoutRunIds.length ? { ...result, failed: causes, timeoutRunIds: [...new Set(timeoutRunIds)] } : result;
  if (prior?.action === 'decide') {
    const early = b.failures[EARLY_KEY_PREFIX + key];
    const reusedEarly = early?.action === 'decide' && early.decisionId === prior.decisionId;
    if (!reusedEarly || canReuseEarly(ctx, b, judged, early)) {
      const verdict = decisionVerdict(ctx, prior.decisionId ?? '');
      if (verdict === null) return 'keep';
      return act(ctx, b, judged, key, { class: verdictClass(verdict), rule: `classify_unknown ${prior.decisionId ?? ''} answered ${verdict}` });
    }
  }
  return act(ctx, b, judged, key, classifyBatch(judged.failed, ctx.policy, siblingsFor));
}

/**
 * The failed result without the run attempts already rerun: their rerun is in
 * flight, so they are waited on, not counted as failed again. Another run
 * that failed meanwhile is evaluated on its own (first rerun, eject, ...).
 * Null when nothing else failed.
 */
function withoutRerunsInFlight(ctx: PlanContext, b: BatchMemory, result: FailedResult): FailedResult | null {
  const inFlight = new Set<string>();
  for (const [key, f] of Object.entries(b.failures ?? {})) if (f.action === 'rerun') for (const k of key.split(',')) inFlight.add(k);
  if (!result.runs.some((r) => inFlight.has(`${r.runId}#${r.attempt}`))) return result;
  // A run being rerun keeps its place: passing jobs stay, every other job reads
  // as pending, so it still outranks an older run's job of the same name (red or
  // green) and the batch waits for the rerun instead of acting on stale results.
  const pendingUnlessPassed = (j: JobState): JobState =>
    j.status === 'completed' && isPassing(j.conclusion) ? j : { name: j.name, status: 'in_progress', conclusion: null };
  // The run itself reads as running too: its rerun is in flight, and a job with
  // no result in a completed run would otherwise count as finished.
  const runs = ctx.world.runs.map((r) =>
    inFlight.has(`${r.runId}#${r.attempt}`) ? { ...r, status: 'in_progress' as const, jobs: r.jobs.map(pendingUnlessPassed) } : r,
  );
  const rest = evaluateRuns(b.refSha ?? '', runs, ctx.policy.queueRef.requiredChecks);
  return rest.state === 'failed' ? rest : null;
}

function act(ctx: PlanContext, b: BatchMemory, result: FailedResult, key: string, cls: Classification): FailureOutcome {
  const failures = (b.failures ??= {});
  const reruns = (b.reruns ??= []);
  const fresh = result.runs.every(({ runId }) => result.timeoutRunIds?.includes(runId)
    ? !Object.entries(failures).some(([k, f]) => f.timeoutRunIds?.includes(runId) && k.split(',').some((part) => part.startsWith(`${runId}#`)))
    : !reruns.includes(runId));
  const record = (r: FailureRecord): void => {
    failures[key] = r;
  };

  if ((cls.class === 'flake-suspect' || cls.class === 'infra') && mustWait(ctx, b, result)) return 'keep';
  const refused = refusedOut(b, result);

  switch (cls.class) {
    case 'flake-suspect':
      if (ctx.policy.failure.rerunFlakeOnce && fresh) {
        if (refused) {
          ctx.emit({ kind: 'alert', severity: 'info', text: `${b.ref}: ${refused}; treating the flake suspect as pr` });
          return ejectCulprit(ctx, b, result, key, { class: 'pr', rule: `${cls.rule}; ${refused}` });
        }
        rerun(ctx, b, result, `flake suspect: ${cls.rule}`);
        record({ class: cls.class, action: 'rerun', rule: cls.rule, timeoutRunIds: result.timeoutRunIds });
        return 'keep';
      }
      return ejectCulprit(ctx, b, result, key, {
        class: 'pr',
        rule: fresh ? `${cls.rule}; reruns are off` : `failed again after one rerun (${cls.rule})`,
      });

    case 'infra': {
      // A rerun request asked again after a refusal is the same infra failure, not another one.
      if (!result.runs.some((r) => b.rerunRequests?.[String(r.runId)])) ctx.mem.counters.consecutiveInfra += 1;
      const n = ctx.mem.counters.consecutiveInfra;
      if (n >= ctx.policy.failure.infraBreakerConsecutive) {
        breaker(ctx, b, n, cls.rule);
        record({ class: cls.class, action: 'breaker', rule: cls.rule });
        return 'discard';
      }
      if (fresh && refused) {
        ctx.emit({ kind: 'alert', severity: 'info', text: `${b.ref}: infra failure and ${refused}; rebuilding, PRs keep their place` });
        record({ class: cls.class, action: 'rebuild', rule: `${cls.rule}; ${refused}` });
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

/**
 * True while a rerun cannot be asked yet: a failed run is still going (GitHub
 * would answer "already running"), or the last request GitHub did not accept
 * is inside its backoff. Nothing is recorded, so the next tick decides again.
 */
function mustWait(ctx: PlanContext, b: BatchMemory, result: FailedResult): boolean {
  for (const r of result.runs) {
    const run = ctx.world.runs.find((w) => w.runId === r.runId && w.attempt === r.attempt);
    if (run?.status !== 'completed') return true;
    const req = b.rerunRequests?.[String(r.runId)];
    if (req && req.refused < MAX_RERUN_REFUSALS && ctx.world.now < req.at + rerunBackoffMs(req.refused)) return true;
  }
  return false;
}

/** Why the rerun is given up, once GitHub refused it `MAX_RERUN_REFUSALS` times for a run; null otherwise. */
function refusedOut(b: BatchMemory, result: FailedResult): string | null {
  for (const r of result.runs) {
    const req = b.rerunRequests?.[String(r.runId)];
    if (req && req.refused >= MAX_RERUN_REFUSALS) {
      const stuck = /already running/i.test(req.detail) ? ' while the run reads completed (GitHub reports it still running)' : '';
      return `GitHub refused the rerun of run ${r.runId} ${req.refused} times${stuck} (last: ${req.detail})`;
    }
  }
  return null;
}

function rerun(ctx: PlanContext, b: BatchMemory, result: FailedResult, why: string): void {
  const reruns = (b.reruns ??= []);
  for (const r of result.runs) {
    ctx.mutate({ kind: 'rerunFailed', runId: r.runId });
    if (!reruns.includes(r.runId)) reruns.push(r.runId);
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

/** Ejects the batch's culprit for a real failure; `note` is appended to the evidence. Also used by fail-fast (plan-fail-fast.ts). */
export function ejectCulprit(ctx: PlanContext, b: BatchMemory, result: Pick<FailedResult, 'failed'>, key: string, cls: Classification, note = ''): FailureOutcome {
  ctx.mem.counters.consecutiveInfra = 0;
  const landed = b.entries.filter((e) => e.merged);
  const unmerged = b.entries.filter((e) => !e.merged);
  const evidence = failureEvidence(result.failed);
  // After partial landing, a batch-wide tip failure may come from an already-merged
  // entry rather than the remaining PRs: drop and requeue without ejecting anyone.
  if (landed.length > 0) {
    (b.failures ??= {})[key] = { class: 'pr', action: 'rebuild', rule: cls.rule };
    ctx.emit({
      kind: 'alert',
      severity: 'info',
      text: `${b.ref} failed after #${landed.map((e) => e.pr).join(', #')} already merged (${evidence}${note}); not blaming remaining ${unmerged.map((e) => `#${e.pr}`).join(', ')}, requeuing on main`,
    });
    for (const e of unmerged) ctx.notes.set(e.pr, `${b.ref} failed after partial merge; requeuing on main`);
    return 'discard';
  }
  // More than one PR: the culprit is unknown, so nobody is ejected; the PRs are retested in smaller groups (C-8).
  if (unmerged.length > 1) {
    (b.failures ??= {})[key] = { class: 'pr', action: 'bisect', rule: cls.rule };
    bisect(ctx, b, unmerged, `${evidence}${note}`);
    return 'discard';
  }
  (b.failures ??= {})[key] = { class: 'pr', action: 'eject', rule: cls.rule };
  // One PR left: it is the culprit.
  const culprit = unmerged[0];
  const again = cls.rule.startsWith('failed again') ? ' (failed again after one rerun)' : '';
  if (culprit) eject(ctx, culprit.pr, culprit.headSha, 'ci-failure', `${evidence}${again}${note}`);
  return 'discard';
}

function canReuseEarly(
  ctx: PlanContext,
  b: BatchMemory,
  result: FailedResult,
  early: FailureRecord | undefined,
): early is FailureRecord & { decisionId: string } {
  if (early?.action !== 'decide' || !early.decisionId) return false;
  const onlyAggregateGates = result.failed.length > 0 && result.failed.every((j) => j.conclusion === 'failure' && isAggregate(j));
  return onlyAggregateGates && uncoveredFailFastJobs(ctx, b, result, early.failedJobs).length === 0;
}

/** Puts each unmerged PR of a failed batch into a bisect group; they go back to the front of the queue (batching.ts). */
function bisect(ctx: PlanContext, b: BatchMemory, unmerged: readonly BatchEntry[], evidence: string): void {
  const groups = bisectGroups(unmerged, ctx.policy.batching.parallel);
  groups.forEach((g, i) => {
    for (const e of g) {
      const entry = ctx.mem.entries[String(e.pr)];
      if (entry && entry.headSha === e.headSha) entry.group = `${b.id}/${i}`;
    }
  });
  const split = groups.map((g) => g.map((e) => `#${e.pr}`).join(' + ')).join(', then ');
  ctx.emit({ kind: 'alert', severity: 'info', text: `${b.ref} failed with ${unmerged.length} PRs (${evidence}); retesting ${split} to find the culprit` });
  for (const e of unmerged) ctx.notes.set(e.pr, `${b.ref} failed; retesting in a smaller batch to find the culprit`);
}

function askUnknown(ctx: PlanContext, b: BatchMemory, result: FailedResult, key: string, cls: Classification): FailureOutcome {
  // Fail fast (plan-fail-fast.ts) may already have asked about this same run attempt
  // while it was going: one question per failure, so its decision is reused only when
  // every failed required check is a failing aggregate gate (`isAggregate`) and every
  // failed fail-fast job in the run is already covered.
  const early = b.failures?.[EARLY_KEY_PREFIX + key];
  if (canReuseEarly(ctx, b, result, early)) {
    const id = early.decisionId;
    const verdict = decisionVerdict(ctx, id);
    if (verdict === null) {
      (b.failures ??= {})[key] = { class: 'unknown', action: 'decide', rule: `${cls.rule}; reusing the fail-fast decision ${id}`, decisionId: id };
      return 'keep';
    }
    return act(ctx, b, result, key, { class: verdictClass(verdict), rule: `classify_unknown ${id} answered ${verdict}` });
  }
  const hp = ctx.policy.hooks.classifyUnknown;
  // Kill switch on (or unknown): nobody can answer, take the default now.
  if (!ctx.grokAvailable || hp.deadlineS === 0 || b.entries.every((e) => e.merged)) {
    return act(ctx, b, result, key, { class: verdictClass(hp.default), rule: `unknown (${cls.rule}); classify_unknown default ${hp.default}` });
  }
  openUnknownDecision(ctx, b, key, cls.rule);
  return 'keep';
}

function uncoveredFailFastJobs(ctx: PlanContext, b: BatchMemory, result: FailedResult, covered?: readonly string[]): JobState[] {
  if (covered === undefined || !b.refSha) return [];
  const failFast = ctx.policy.queueRef.failFastJobs;
  if (failFast.length === 0) return [];
  const runKeys = new Set(result.runs.map((r) => `${r.runId}#${r.attempt}`));
  const coveredSet = new Set(covered);
  const out: JobState[] = [];
  for (const [name, hit] of latestJobs(b.refSha, ctx.world.runs)) {
    if (!runKeys.has(`${hit.run.runId}#${hit.run.attempt}`)) continue;
    const job = settledJob(hit.job, hit.run);
    if (!job || (job.conclusion !== 'failure' && job.conclusion !== 'timed_out')) continue;
    if (!jobNameMatches(name, failFast) || coveredSet.has(name)) continue;
    out.push(job);
  }
  return out;
}

/** Asks `classify_unknown` about `b` (PR-scoped when one unmerged entry remains, else `'queue'`) and records the open decision under `key`. */
export function openUnknownDecision(
  ctx: PlanContext,
  b: BatchMemory,
  key: string,
  rule: string,
  failedJobs?: string[],
): void {
  const hp = ctx.policy.hooks.classifyUnknown;
  const { mem, world } = ctx;
  const unmerged = b.entries.filter((e) => !e.merged);
  const single = unmerged.length === 1 ? unmerged[0] : null;
  const subject: number | 'queue' = single ? single.pr : 'queue';
  const headSha = single ? single.headSha : null;
  mem.counters.decisionSeq += 1;
  const id = `d-${String(mem.counters.decisionSeq).padStart(4, '0')}`;
  const deadline = hp.deadlineS === null ? null : world.now + hp.deadlineS * 1000;
  mem.decisions.push({
    id,
    hook: 'classify_unknown',
    subject,
    headSha,
    requestedAt: world.now,
    deadline,
    default: hp.default,
    answer: null,
  });
  (b.failures ??= {})[key] = { class: 'unknown', action: 'decide', rule, decisionId: id, ...(failedJobs ? { failedJobs } : {}) };
  ctx.emit({ kind: 'requestDecision', decisionId: id, hook: 'classify_unknown', subject, deadline, default: hp.default });
}

/** The answer to a `classify_unknown` decision, its default once due, or null while it is open. */
export function decisionVerdict(ctx: PlanContext, id: string): Verdict | null {
  const d = ctx.mem.decisions.find((x) => x.id === id);
  if (!d) return ctx.policy.hooks.classifyUnknown.default;
  if (d.answer !== null) return d.answer;
  if (d.deadline !== null && ctx.world.now >= d.deadline) return (d.answer = d.default); // recorded: a later answer is late (#13724)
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
