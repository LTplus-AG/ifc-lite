/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tick-by-tick replay of a recorded timeline through the queue-bot core
 * (build plan C-10). The core is passed in (`core`: `step`, `emptyMemory`,
 * `recordBuild`, `recordMerge`, `answerDecision`, `classifyBatch`), so the
 * engine is plain JS and the tests drive it with the real core.
 *
 * The engine plays the runtime's part:
 * - builds always succeed (merge conflicts are not in the record) and record
 *   a synthetic tip `ref-<batch>` / tree `tree-<batch>`;
 * - each build starts one simulated CI run (`SimulatedCi`); reruns consume the
 *   next recorded outcome for that head on the same run ID;
 * - `mergeEntry` merges at once: the simulated `main` advances and the PR
 *   leaves the world;
 * - decision requests are answered at once (`admit` for both admit hooks,
 *   the default otherwise), standing in for Grok Bot / the maintainer;
 * - the queue is enabled (the bot is primary); Mergify's merges are not
 *   applied, the bot's are.
 */

import { QUEUE_LABELS } from './history-normalize.mjs';
import { prStateAt, queueLabelTime } from './replay-world.mjs';
import { SimulatedCi, jobsAt, rootCauseJobs } from './sim-ci.mjs';

export const DEFAULT_TICK_MS = 60_000;

function answerFor(hook, fallback) {
  return hook === 'admit' || hook === 'admit_high_risk' ? 'admit' : fallback;
}

/**
 * @param {object} timeline  collect-history.mjs output
 * @param {object} core      queue-bot core functions
 * @param {object} policy    parsed `.github/queue-bot.yml` (QueuePolicy)
 * @param {{ tickMs?: number, parallel?: number, reviewPostedFallback?: boolean, lenientChecks?: boolean }} opts
 */
export function replay(timeline, core, policy, opts = {}) {
  const tickMs = opts.tickMs ?? DEFAULT_TICK_MS;
  const pol = structuredClone(policy);
  // A replay must still admit labels used at the time of the recording.
  pol.labels.queue = [...new Set([...pol.labels.queue, ...QUEUE_LABELS])];
  if (opts.parallel) pol.batching.parallel = opts.parallel;
  // The recording has one CI outcome per PR head, never one for a set of PRs
  // tested together, so the replay can only simulate one PR per batch,
  // whatever the policy's max_size (C-8 batching is covered by the queue-bot tests).
  pol.batching.maxSize = 1;
  const ci = new SimulatedCi(timeline);
  const prsByNumber = new Map(timeline.prs.map((p) => [p.number, p]));

  let memory = core.emptyMemory();
  let mainN = 0;
  const mainSha = () => `sim-main-${mainN}`;
  const runs = new Map(); // batchId -> run
  const merged = new Map(); // pr -> t
  const ejections = [];
  const rebuilds = [];
  const alerts = [];
  const lastTitle = new Map(); // pr -> last `Queue` check title other than the closing one
  const admittedAt = new Map(); // pr -> first tick it was admitted (QUEUED)
  let runSeq = 0;

  const { from, to } = timeline.window;
  for (let t = from; t <= to; t += tickMs) {
    const prs = [];
    for (const p of timeline.prs) {
      if (merged.has(p.number)) continue;
      const s = prStateAt(p, t, {
        reviewPostedFallback: opts.reviewPostedFallback ?? true,
        lenientChecks: opts.lenientChecks ?? true,
        replayFrom: from,
      });
      if (s) prs.push(s);
    }
    const liveRuns = [];
    for (const r of runs.values()) {
      if (r.discardedAt !== null) continue;
      const { startedAt, outcome } = r.attempts.at(-1);
      const jobs = jobsAt(outcome, startedAt, t);
      const done = jobs.every((j) => j.status === 'completed');
      liveRuns.push({ runId: r.runId, headSha: r.refSha, ref: r.ref, attempt: r.attempts.length, status: done ? 'completed' : 'in_progress', jobs });
    }
    const world = {
      now: t,
      base: { ref: 'main', sha: mainSha(), tree: `tree-${mainSha()}` },
      policy: pol,
      switches: { queueEnabled: true, grokKill: 'off' },
      prs,
      queueRefs: [],
      runs: liveRuns,
      commands: [],
      memory,
    };
    const res = core.step(world);
    memory = res.memory;
    for (const [key, e] of Object.entries(memory.entries)) {
      if (e.admitted && !admittedAt.has(Number(key))) admittedAt.set(Number(key), t);
    }
    const ejectedNow = new Set();
    for (const a of res.actions) {
      switch (a.kind) {
        case 'requestDecision':
          memory = core.answerDecision(memory, a.decisionId, answerFor(a.hook, a.default), t).memory;
          break;
        case 'buildBatch': {
          const refSha = `ref-${a.batchId}`;
          memory = core.recordBuild(memory, a.batchId, { ok: true, refSha, trees: a.prs.map(() => `tree-${a.batchId}`) }, t);
          const b = memory.batches.find((x) => x.id === a.batchId);
          const entry = b.entries[0];
          runSeq += 1;
          runs.set(a.batchId, {
            runId: runSeq,
            batchId: a.batchId,
            ref: a.ref,
            refSha,
            pr: entry.pr,
            headSha: entry.headSha,
            startedAt: t,
            attempts: [{ startedAt: t, outcome: ci.next(entry.pr, entry.headSha) }],
            discardedAt: null,
            mergedAt: null,
            stackDepth: memory.batches.indexOf(b),
          });
          break;
        }
        case 'rerunFailed': {
          const r = [...runs.values()].find((run) => run.runId === a.runId);
          if (!r) throw new Error(`Replay cannot rerun unknown run ${a.runId}`);
          r.attempts.push({ startedAt: t, outcome: ci.next(r.pr, r.headSha) });
          break;
        }
        case 'mergeEntry': {
          mainN += 1;
          memory = core.recordMerge(memory, a.batchId, a.pr, mainSha());
          merged.set(a.pr, t);
          const r = runs.get(a.batchId);
          if (r) r.mergedAt = t;
          break;
        }
        case 'eject': {
          ejectedNow.add(a.pr);
          const r = [...runs.values()].find((x) => x.pr === a.pr && x.discardedAt === null && x.mergedAt === null);
          const outcome = r?.attempts.at(-1).outcome;
          let cls = a.reason;
          let rule = a.evidence;
          if (a.reason === 'ci-failure' && outcome) {
            const c = core.classifyBatch(rootCauseJobs(outcome.failed).map(toJobState), pol);
            cls = c.class;
            rule = c.rule;
          }
          // `retriedGreen`: the record holds a later green run at this same head (Mergify retried it), i.e. a flake.
          const retriedGreen = r ? ci.attempts.some((x) => x.pr === r.pr && x.headSha === r.headSha && x.verdict === 'success') : false;
          ejections.push({ pr: a.pr, headSha: r?.headSha ?? null, t, reason: a.reason, cls, rule, retriedGreen, basis: outcome?.basis ?? null, sourceRunId: outcome?.runId ?? null });
          break;
        }
        case 'deleteRef': {
          const r = [...runs.values()].find((x) => x.ref === a.name && x.discardedAt === null);
          if (r) r.discardedAt = t;
          break;
        }
        case 'queueCheck':
          if (!a.title.startsWith('Not queued')) lastTitle.set(a.pr, a.title);
          break;
        case 'alert':
          alerts.push({ t, severity: a.severity, text: a.text });
          break;
        default:
          break;
      }
    }
    // Batches dropped this tick for a PR that was not itself ejected or changed: stack collateral.
    for (const r of runs.values()) {
      if (r.discardedAt !== t || ejectedNow.has(r.pr)) continue;
      const pr = prs.find((p) => p.number === r.pr);
      const why = !pr ? 'pr-closed' : pr.headSha !== r.headSha ? 'new-head' : ejectedNow.size ? 'ahead-ejected' : 'other';
      rebuilds.push({ pr: r.pr, t, why });
    }
  }

  const labelTimes = new Map();
  for (const [pr, t] of merged) labelTimes.set(pr, queueLabelTime(prsByNumber.get(pr), t));
  return {
    window: timeline.window,
    tickMs,
    parallel: pol.batching.parallel,
    lenientChecks: opts.lenientChecks ?? true,
    merges: [...merged.entries()].map(([pr, t]) => ({ pr, t, labelAt: labelTimes.get(pr) })).sort((a, b) => a.t - b.t),
    runs: [...runs.values()],
    ejections,
    rebuilds,
    alerts,
    ci,
    lastTitle,
    admittedAt,
    finalMemory: memory,
  };
}

function toJobState(f) {
  return { name: f.name, status: 'completed', conclusion: f.conclusion, failedStep: f.failedStep ?? undefined };
}
