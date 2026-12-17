/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Executes the planner's actions against GitHub (build plan D-4 runtime half).
 *
 * `prepareActions` resolves each action's inputs from the tick's `World`
 * (PR titles for squash messages, the base a merge must sit on, which batch
 * an eject belongs to) and gives it an idempotency key
 * `(batchId, pr, headSha, kind)`. `executeAction` performs one prepared
 * action and returns an `ApplyOutcome`: the memory effects to record through
 * the core reducers, telemetry facts, and whether later merges must stop.
 *
 * Rules:
 * - `shadow` actions are logged and never executed.
 * - A merge goes through `merge.ts` only: one attempt, tree and parent
 *   verified. Anything but a verified merge or a clean refusal pauses the
 *   queue and halts every later merge in the tick.
 * - Nothing here retries a write; the runtime journal decides what a restart
 *   may re-run (see `apply-recover.ts`).
 * - The `Queue` check is always `neutral`: it informs, never blocks.
 */

import type { Action, DoMemory, Millis, SafetyCause, World } from '../core/world.js';
import { BOT_COMMENT_MARKER, keyOf, type ApplyOutcome, type PreparedAction } from './apply-types.js';
import type { GitHubClient } from './client.js';
import type { RepoRef } from './commit-message.js';
import { BudgetExceededError, GitHubApiError, isTokenAcquisitionError, RateLimitError } from './errors.js';
import { mergeEntry } from './merge.js';
import type { PrMeta } from './read-world.js';
import { buildBatch, deleteBranchRef, publishBatch, TreeBuildError, type BuildBatchResult } from './tree-builder.js';

export const QUEUE_CHECK_NAME = 'Queue';
export { BOT_COMMENT_MARKER } from './apply-types.js';

export interface ExecuteContext {
  client: GitHubClient;
  repo: RepoRef;
  /** Queue control issue (0: none). Alerts are posted there. */
  controlIssue: number;
  /** Staging prefix for the tree builder; default `queue-build/main/`. */
  stagingPrefix?: string;
  journalStartedAt?: Millis; // tick start time from active journal, for reply recovery (#13786)
  botLogin?: string; // configured queue-bot App login, validated during reply recovery (#13786)
  holdLabel?: string; // policy hold label, checked when recovering and on mergeEntry's final PR read (#13786)
  deferMultiPrMerge?: boolean; // true when a recovering `started` merge belongs to a multi-PR batch (#13786)
  siblingPrs?: ReadonlyArray<{ pr: number; headSha: string }>; // unmerged batch siblings revalidated before merge PUT (#13786)
  recoveryResumeUrl?: string; // persisted `prev` page URL for resuming a capped reply-recovery scan (#13786)
  recoveryMatchedIds?: readonly number[]; // distinct comment IDs already matched across interrupted legacy reply pages (#13786)
  beforeReplyPost?: () => Promise<void>; // durably clears recovery cursor before recovery POSTs a confirmed-absent reply (#13786)
  priorSameReplyCount?: number; // earlier `done` identical untagged replies in the same legacy journal (#13786)
}

/** Resolves inputs and keys. Uses the memory before the step for batch membership. */
export function prepareActions(actions: readonly Action[], world: World, meta: ReadonlyMap<number, PrMeta>, stepped: DoMemory): PreparedAction[] {
  const heads = new Map(world.prs.map((p) => [p.number, p.headSha]));
  const batchOf = (pr: number): string | null =>
    world.memory.batches.find((b) => b.entries.some((e) => e.pr === pr && !e.merged))?.id ?? null;

  return actions.map((action): PreparedAction => {
    switch (action.kind) {
      case 'buildBatch': {
        const entries = action.prs.map((pr) => ({
          pr,
          headSha: heads.get(pr) ?? '',
          title: meta.get(pr)?.title ?? `PR #${pr}`,
          body: meta.get(pr)?.body ?? null,
        }));
        const key = keyOf(action.batchId, action.prs.join('+'), entries.map((e) => e.headSha).join('+'), 'buildBatch');
        const mainSha = stepped.baseSha ?? world.base.sha;
        const bottom = stepped.batches[0];
        const anchorBaseSha = action.base !== mainSha && bottom && bottom.baseSha !== mainSha ? mainSha : undefined;
        return { key, action, entries, ...(anchorBaseSha ? { anchorBaseSha } : {}) };
      }
      case 'mergeEntry': {
        const ref = stepped.batches.find((b) => b.id === action.batchId)?.ref ?? action.batchId;
        return { key: keyOf(action.batchId, action.pr, action.headSha, 'mergeEntry'), action, expectedBaseSha: stepped.baseSha ?? world.base.sha, ref };
      }
      case 'eject': {
        const batchId = batchOf(action.pr);
        const headSha = world.memory.batches.flatMap((b) => b.entries).find((e) => e.pr === action.pr)?.headSha ?? heads.get(action.pr) ?? null;
        return { key: keyOf(batchId, action.pr, headSha, `eject:${action.reason}`), action, batchId, headSha };
      }
      case 'deleteRef':
        return { key: keyOf(null, null, action.name, 'deleteRef'), action };
      case 'rerunFailed':
        return { key: keyOf(null, null, String(action.runId), 'rerunFailed'), action };
      case 'cancelRuns':
        return { key: keyOf(action.batchId, null, action.sha, 'cancelRuns'), action };
      case 'requestDecision':
        return { key: keyOf(action.decisionId, String(action.subject), null, 'requestDecision'), action };
      case 'comment':
        // A reply answers one command comment, once.
        return { key: action.inReplyTo !== null ? keyOf(null, String(action.target), String(action.inReplyTo), 'comment') : null, action };
      default:
        return { key: null, action };
    }
  });
}

export async function executeAction(p: PreparedAction, ctx: ExecuteContext): Promise<ApplyOutcome> {
  const api = `/repos/${ctx.repo.owner}/${ctx.repo.repo}`;
  const a = p.action;
  switch (a.kind) {
    case 'shadow':
      return { status: 'skipped', detail: `shadow: would ${describe(a.would)}` };
    case 'buildBatch':
      return 'entries' in p ? build(ctx, a, p.entries, p.anchorBaseSha) : bug(a.kind);
    case 'mergeEntry':
      return 'expectedBaseSha' in p ? merge(ctx, a, p.expectedBaseSha, p.ref) : bug(a.kind);
    case 'eject': {
      const batchId = 'batchId' in p ? p.batchId : null;
      const headSha = 'headSha' in p ? p.headSha : null;
      const body = `${BOT_COMMENT_MARKER}\nRemoved from the merge queue (${a.reason}). ${a.evidence}\n\nPush a fix to requeue; the \`queue\` label stays.`;
      await ctx.client.post(`${api}/issues/${a.pr}/comments`, { body });
      return { status: 'done', detail: `ejected #${a.pr}: ${a.reason}`, facts: [{ kind: 'ejection', pr: a.pr, headSha, batchId, reason: a.reason, evidence: a.evidence }] };
    }
    case 'deleteRef': {
      const r = await deleteBranchRef(ctx.client, ctx.repo, a.name);
      return { status: 'done', detail: `${a.name}: ${r}` };
    }
    case 'rerunFailed':
      return rerunFailed(ctx, api, a.runId);
    case 'cancelRuns':
      return cancelRuns(ctx, api, a);
    case 'queueCheck':
      await postQueueCheck(ctx, a.headSha, a.title, a.summary);
      return { status: 'done', detail: `#${a.pr}: ${a.title}` };
    case 'requestDecision':
      return {
        status: 'done',
        detail: `decision ${a.decisionId} (${a.hook}) recorded; relay pending D-7`,
        facts: [{ kind: 'decision', decisionId: a.decisionId, hook: a.hook, subject: a.subject, deadline: a.deadline, default: a.default }],
      };
    case 'emitEvent':
      return { status: 'done', detail: `event ${a.event.kind} recorded; relay pending D-7`, facts: [{ kind: 'grok', event: a.event, source: 'relay' }] };
    case 'pause':
    case 'resume':
      // The planner already changed memory; the paging alert is its own action.
      return { status: 'done', detail: `${a.kind}: ${a.reason}` };
    case 'alert':
      if (ctx.controlIssue > 0) {
        await ctx.client.post(`${api}/issues/${ctx.controlIssue}/comments`, { body: `${BOT_COMMENT_MARKER}\n**${a.severity}**: ${a.text}` });
        return { status: 'done', detail: `alert posted to #${ctx.controlIssue}` };
      }
      return { status: 'done', detail: 'alert logged (no control issue configured)' };
    case 'startTrain':
      return { status: 'skipped', detail: `train ${a.train}: release trains (C-9) are not implemented` };
    case 'label':
      return applyLabels(ctx, api, a);
    case 'comment': {
      const issue = a.target === 'control' ? ctx.controlIssue : a.target;
      if (issue <= 0) return { status: 'skipped', detail: 'reply to the control issue skipped: none configured' };
      await ctx.client.post(`${api}/issues/${issue}/comments`, { body: `${BOT_COMMENT_MARKER}\n${a.body}` });
      return { status: 'done', detail: `commented on #${issue}${a.inReplyTo !== null ? ` (reply to ${a.inReplyTo})` : ''}` };
    }
  }
}

async function applyLabels(ctx: ExecuteContext, api: string, a: Extract<Action, { kind: 'label' }>): Promise<ApplyOutcome> {
  if (a.add.length > 0) await ctx.client.post(`${api}/issues/${a.pr}/labels`, { labels: a.add });
  const absent: string[] = [];
  for (const name of a.remove) {
    try {
      await ctx.client.delete(`${api}/issues/${a.pr}/labels/${encodeURIComponent(name)}`);
    } catch (error) {
      // Already gone: removing is done. Never treat a token-mint 404 as label-absent (#13786).
      if (!(error instanceof GitHubApiError && error.status === 404 && !isTokenAcquisitionError(error))) throw error;
      absent.push(name);
    }
  }
  return { status: 'done', detail: `#${a.pr}: +[${a.add.join(', ')}] -[${a.remove.join(', ')}]`, ...(absent.length > 0 ? { absentRemovals: absent } : {}) };
}

function bug(kind: string): ApplyOutcome {
  return { status: 'failed', detail: `${kind} was not prepared with its inputs` };
}

export function describe(a: Action): string {
  switch (a.kind) {
    case 'buildBatch':
      return `build ${a.ref} on ${a.base.slice(0, 7)} with #${a.prs.join(', #')}`;
    case 'mergeEntry':
      return `merge #${a.pr} at ${a.headSha.slice(0, 7)} from ${a.batchId}`;
    case 'eject':
      return `eject #${a.pr} (${a.reason})`;
    case 'deleteRef':
      return `delete ${a.name}`;
    case 'rerunFailed':
      return `rerun failed jobs of run ${a.runId}`;
    case 'cancelRuns':
      return `cancel the CI of ${a.ref} at ${a.sha.slice(0, 7)}`;
    case 'pause':
    case 'resume':
      return `${a.kind} ${a.scope} (${a.reason})`;
    case 'label':
      return `label #${a.pr} +[${a.add.join(', ')}] -[${a.remove.join(', ')}]`;
    case 'startTrain':
      return `start the ${a.train} train`;
    default:
      return a.kind;
  }
}

async function postQueueCheck(ctx: ExecuteContext, headSha: string, title: string, summary: string): Promise<void> {
  await ctx.client.post(`/repos/${ctx.repo.owner}/${ctx.repo.repo}/check-runs`, {
    name: QUEUE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed',
    conclusion: 'neutral',
    output: { title: title.slice(0, 250), summary: summary.slice(0, 60_000) },
  });
}

type BuildAction = Extract<Action, { kind: 'buildBatch' }>;

async function build(
  ctx: ExecuteContext,
  a: BuildAction,
  entries: Extract<PreparedAction, { entries: unknown }>['entries'],
  anchorBaseSha?: string,
): Promise<ApplyOutcome> {
  const missing = entries.find((e) => e.headSha === '');
  if (missing) return { status: 'failed', detail: `#${missing.pr} has no head`, effects: [{ kind: 'abandonBatch', batchId: a.batchId }] };
  const prefix = a.ref.slice(0, a.ref.length - a.batchId.length);
  let result: BuildBatchResult;
  try {
    result = await buildBatch(ctx.client, {
      repo: ctx.repo,
      batchId: a.batchId,
      baseSha: a.base,
      ...(anchorBaseSha ? { anchorBaseSha } : {}),
      entries: entries.map((e) => ({ pr: e.pr, headSha: e.headSha, title: e.title, body: e.body })),
      refPrefix: prefix,
      ...(ctx.stagingPrefix ? { stagingPrefix: ctx.stagingPrefix } : {}),
      stopOnConflict: true,
    });
    if (result.kind === 'publishFailed') result = await publishBatch(ctx.client, ctx.repo, result.record);
  } catch (error) {
    if (error instanceof TreeBuildError) {
      for (const ref of error.refsCreated) await deleteBranchRef(ctx.client, ctx.repo, ref).catch(() => 'absent');
    }
    return { status: 'failed', detail: `build of ${a.ref} failed: ${(error as Error).message}`, effects: [{ kind: 'abandonBatch', batchId: a.batchId }] };
  }
  if (result.kind === 'publishFailed') {
    await deleteBranchRef(ctx.client, ctx.repo, result.record.stagingRef).catch(() => 'absent');
    return { status: 'failed', detail: result.message, effects: [{ kind: 'abandonBatch', batchId: a.batchId }] };
  }
  const conflict = result.record.entries.find((e) => e.status === 'conflict');
  if (conflict && conflict.status === 'conflict') {
    return {
      status: 'done',
      detail: `${a.ref}: #${conflict.pr} conflicts`,
      effects: [{ kind: 'build', batchId: a.batchId, result: { ok: false, conflictPr: conflict.pr, detail: conflict.message } }],
    };
  }
  const trees = result.record.entries.map((e) => (e.status === 'conflict' ? '' : e.tree));
  return {
    status: 'done',
    detail: `${a.ref} published at ${result.record.tipSha.slice(0, 7)}`,
    effects: [{ kind: 'build', batchId: a.batchId, result: { ok: true, refSha: result.record.tipSha, trees, tipTree: result.record.tipTree } }],
  };
}

type MergeAction = Extract<Action, { kind: 'mergeEntry' }>;

async function merge(ctx: ExecuteContext, a: MergeAction, expectedBaseSha: string, ref: string): Promise<ApplyOutcome> {
  const r = await mergeEntry(ctx.client, { repo: ctx.repo, pr: a.pr, headSha: a.headSha, expectTree: a.expectTree, expectedBaseSha, deferOnHoldOrDraft: { holdLabel: ctx.holdLabel }, ...(ctx.siblingPrs?.length ? { siblingPrs: ctx.siblingPrs } : {}) });
  const fact = (outcome: string, detail: string, mergeSha: string | null) =>
    ({ kind: 'merge', pr: a.pr, headSha: a.headSha, batchId: a.batchId, mergeSha, outcome, detail }) as const;
  switch (r.kind) {
    case 'merged':
      await postQueueCheck(ctx, a.headSha, `Merged by the queue from ${ref}`, `Merged as ${r.mergeSha}; main's tree equals the tested tree ${r.tree}.`).catch(() => {
        /* swallow-ok: the merge landed and was verified; a lost courtesy check must not turn it into a failed action */
      });
      return {
        status: 'done',
        detail: `merged #${a.pr} as ${r.mergeSha.slice(0, 7)}`,
        effects: [{ kind: 'merge', batchId: a.batchId, pr: a.pr, mergeSha: r.mergeSha }],
        facts: [fact('merged', '', r.mergeSha)],
      };
    case 'treeMismatch': {
      const reason = `tree mismatch after merging #${a.pr}: expected ${r.expectTree.slice(0, 7)}, got ${r.actualTree.slice(0, 7)} (parents ${r.actualParents.map((s) => s.slice(0, 7)).join(',')})`;
      return pauseOutcome('tree-mismatch', reason, [fact('treeMismatch', reason, r.mergeSha)]);
    }
    case 'mainMoved': {
      const reason = `main moved before merging #${a.pr}: expected ${r.expectedSha.slice(0, 7)}, found ${r.actualSha.slice(0, 7)}`;
      return pauseOutcome('base-moved', reason, [fact('mainMoved', reason, null)]);
    }
    case 'unknown': {
      const reason = `merge outcome of #${a.pr} unknown: ${r.message}`;
      return pauseOutcome('merge-unknown', reason, [fact('unknown', reason, r.mergeSha ?? null)]);
    }
    // Clean refusals: nothing landed and merge.ts re-checks main and the head before any resend, so the ledger
    // forgets the key (retryable). Each one but a rate limit is handed to the planner (`mergeRefused`), which
    // retries after a backoff and drops the batch after MAX_MERGE_REFUSALS: a refused later entry of a batch
    // (405 "Base branch was modified" right after the entry before it) must not wait for batch_timeout_min.
    case 'prChanged': {
      const detail = `#${a.pr} changed since testing (${r.reason}: ${r.detail}); not merged`;
      return { status: 'failed', detail, retryable: true, effects: [{ kind: 'mergeRefused', batchId: a.batchId, pr: a.pr, detail }], facts: [fact('prChanged', r.detail, null)] };
    }
    case 'deferred':
      return { status: 'skipped', retryable: true, haltMerges: true, detail: r.detail };
    case 'rejected': {
      const detail = `GitHub refused to merge #${a.pr} (${r.status}): ${r.message}`;
      return {
        status: 'failed',
        detail,
        facts: [fact('rejected', r.message, null)],
        retryable: true,
        // A rate limit is our own "not now", not a refusal of this merge: it does not count.
        ...(r.status === 429 ? {} : { effects: [{ kind: 'mergeRefused', batchId: a.batchId, pr: a.pr, detail }] }),
      };
    }
  }
}

function pauseOutcome(cause: SafetyCause, reason: string, facts: ApplyOutcome['facts']): ApplyOutcome {
  return { status: 'failed', detail: reason, haltMerges: true, effects: [{ kind: 'pause', cause, reason }], ...(facts ? { facts } : {}) };
}

/**
 * `POST .../rerun-failed-jobs`. GitHub accepts it only once the whole run has
 * completed. Our own rate limit or budget means wait (not counted). Anything
 * else is a refusal, including a 403 "already running": the planner asks
 * only once it read the run as `completed` (plan-failure.ts `mustWait`), and
 * GitHub has kept answering "already running" for a completed run for over
 * an hour (live sandbox, run 46712379857), so that answer must count toward
 * `MAX_RERUN_REFUSALS` or the batch waits until its timeout. Neither throws:
 * the outcome carries a `rerunRefused` effect so the planner asks again on a
 * later tick (bounded, spaced) instead of waiting for a rerun never started.
 */
async function rerunFailed(ctx: ExecuteContext, api: string, runId: number): Promise<ApplyOutcome> {
  try {
    await ctx.client.post(`${api}/actions/runs/${runId}/rerun-failed-jobs`, {});
    return { status: 'done', detail: `rerun of run ${runId} requested` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const wait = error instanceof RateLimitError || error instanceof BudgetExceededError;
    const running = error instanceof GitHubApiError && error.status === 403 && /already running/i.test(error.githubMessage ?? error.message);
    const verdict = wait ? 'not accepted yet' : running ? 'refused as "already running" although the run read completed' : 'refused';
    const detail = `rerun of run ${runId} ${verdict}: ${message}`.slice(0, 300);
    return { status: 'failed', detail, retryable: true, effects: [{ kind: 'rerunRefused', runId, wait, detail }] };
  }
}

interface RawRunForCancel {
  id: number;
  head_sha: string;
  head_branch: string | null;
  status: string | null;
}

/**
 * Best-effort cancellation of runs a discarded batch left going (head == batch tip and
 * branch == batch ref or null once deleted). Never throws or retries; refusals log and fail.
 */
async function cancelRuns(ctx: ExecuteContext, api: string, a: Extract<Action, { kind: 'cancelRuns' }>): Promise<ApplyOutcome> {
  const fail = (detail: string): ApplyOutcome => {
    console.warn(`queue-bot: ${detail}`);
    return { status: 'failed', detail: detail.slice(0, 300) };
  };
  let runs: RawRunForCancel[];
  try {
    const pages = await ctx.client.paginatePages<{ workflow_runs: RawRunForCancel[] }>(
      `${api}/actions/runs`,
      { query: { head_sha: a.sha, per_page: 50 }, cache: false },
      10,
    );
    runs = pages.flatMap((p) => p.workflow_runs);
  } catch (error) {
    return fail(`cancel of ${a.ref} CI not done: listing its runs failed: ${errorText(error)}`);
  }
  // GitHub can report `head_branch: null` for a run once its ref is deleted (discard deletes the
  // ref first; readRuns handles the same case). The tip sha is a commit only the batch ref
  // ever carried, so a null branch with that sha is still this batch's run.
  const live = runs.filter((r) => (r.head_branch === a.ref || r.head_branch === null) && r.head_sha === a.sha && r.status !== 'completed');
  const done: number[] = [];
  const refused: string[] = [];
  for (const r of live) {
    try {
      await ctx.client.post(`${api}/actions/runs/${r.id}/cancel`, {});
      done.push(r.id);
    } catch (error) {
      // 409: the run finished meanwhile; nothing left to cancel.
      if (error instanceof GitHubApiError && error.status === 409) continue;
      const hint = error instanceof GitHubApiError && error.status === 403 ? ' (does the App have actions: write?)' : '';
      refused.push(`run ${r.id}: ${errorText(error)}${hint}`);
    }
  }
  const summary = `${a.ref}: cancelled ${done.length} of ${live.length} unfinished run(s)${done.length ? ` (${done.join(', ')})` : ''}`;
  if (refused.length > 0) return fail(`${summary}; refused ${refused.join('; ')}`);
  return { status: 'done', detail: summary };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
