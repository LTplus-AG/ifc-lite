/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The queue bot's data model. `World` is everything one tick knows; `plan` turns it into `Action`s. Nothing in
 * `src/core` performs I/O: the GitHub module builds a `World`, the runtime applies the actions and records their
 * outcomes in `DoMemory` through the reducers in `memory.ts`. Shape follows the build plan (WS-C); refinements:
 * package README, "Data model changes".
 */

import type { JobLogFields } from './job-log.js';
import type { QueuePolicy } from './policy.js';

export type { QueuePolicy } from './policy.js';

/** Unix epoch milliseconds. */
export type Millis = number;

export type CheckState = 'success' | 'failure' | 'pending' | 'skipped' | 'missing';

/** Queue-only rules make GitHub report `blocked` on every PR, so readiness treats it like `clean`. */
export type Mergeable = 'clean' | 'dirty' | 'unknown' | 'blocked';

/** Ordering rank, highest first: hotfix > release train > high > normal. */
export type Priority = 'hotfix' | 'train' | 'high' | 'normal';

export interface PrState {
  number: number;
  headSha: string;
  /** Head branch name, e.g. `changeset-release/train-3` (release-train PRs). */
  headRef: string;
  /** Target base branch name (e.g. `main`), when read from GitHub. */
  baseRef?: string;
  headRepoIsFork: boolean;
  /** Fork PRs only: a maintainer approved the workflow runs for this head. */
  forkWorkflowsApproved: boolean;
  draft: boolean;
  labels: string[];
  /** A queue label kept in `labels` whose maintainer provenance was not verified this tick: never admitted or merged, not ejected. */
  queueLabelUnverified?: boolean;
  mergeable: Mergeable;
  /** Check name to state, for the PR head. A check never reported is `missing`. */
  checks: Record<string, CheckState>;
  releaseFreshnessBase?: string | null;
  checksIncomplete?: boolean; // The GitHub layer could not read every check context on the head: an unread one may be red.
  checkEntries?: number; // Check runs and statuses on the head, restarts included, as GitHub counts them.
  approvalUnread?: boolean; // A comment after the latest approve-workflows read as null, or an approval without an id: a newer one may block (#13724, #13768).
  unresolvedThreads: number;
  reviewThreadsIncomplete?: boolean; // Missing pages hold the batch without reporting an open thread.
  /** True when GitHub's `reviewDecision` is `CHANGES_REQUESTED` (branch protection refuses merge with 405). */
  changesRequested?: boolean;
  inGitHubStack?: boolean; // PR belongs to a GitHub native stack; REST PUT /pulls/{n}/merge rejects it (403).
  reviewPostedAtHead: boolean;
  changesFiles: string[]; // Changed paths, for singleton (ceilings), workflow-change and release rules.
  workflowApproval: WorkflowApproval | null; // Latest unmarked maintainer `/queue approve-workflows` and any verified successor head.
  readIncomplete?: boolean; // A connection read as null: nothing acts on the PR, its batch or its commands this tick (#13700).
  /** Recent PR commits carrying `Grok-Bot-Run:` (last 24 h), counted by `budgets.ts`; undefined means none read. */
  grokCommits?: GrokCommit[];
}

export interface GrokCommit {
  sha: string;
  /** Committer date. */
  at: Millis;
  /** Value of the `Grok-Bot-Run:` trailer. */
  grokRun: string;
  /** Value of the optional `Grok-Bot-Finding:` trailer: what the commit tries to fix. */
  finding: string | null;
}

export interface WorkflowApproval {
  /** GitHub login of the comment author. */
  by: string;
  /** PR head sha when the comment was made. */
  atHeadSha: string;
  commentId?: number | null;
  /** A newer head verified to have the same workflow content. */
  verifiedHeadSha?: string;
  /** Value of the hidden `grok-bot-run` marker, or null for an unmarked comment. */
  grokRun: string | null;
}

export type RunStatus = 'queued' | 'in_progress' | 'completed';
export type JobConclusion = 'success' | 'failure' | 'cancelled' | 'timed_out' | 'skipped' | 'neutral' | null;

export interface JobState extends JobLogFields {
  /** Check / job name, e.g. `Viewer tests (shard 0)`. */
  name: string;
  status: RunStatus;
  conclusion: JobConclusion;
  failedStep?: string; // First failed step, excluding post-cancellation cleanup.
  failedBeforeCancellation?: true; // Ordered steps establish a separate failure.
  /** Link to the job log, used as eject evidence. */
  url?: string;
}

/** A workflow run on a queue ref, matched to a batch by `headSha`. */
export interface RunState {
  runId: number;
  headSha: string;
  /** Branch the run was triggered on, e.g. `queue/main/b-0001`. */
  ref: string;
  attempt: number;
  status: RunStatus;
  jobs: JobState[];
  /** Its job list (or, with `runId` 0, its tip's run listing) could not be read in full: `jobs` is empty and stands for nothing (`hasUnreadableRun`). */
  unreadable?: true;
}

/** An unprocessed `/queue` comment. Parsed by `commands.ts` (C-6). */
export interface Command {
  commentId: number;
  /** PR number, or `control` for the queue control issue. */
  target: number | 'control';
  author: string;
  authorCanWrite: boolean;
  body: string;
  /** Value of the hidden `grok-bot-run` marker, or null for an unmarked comment. */
  grokRun: string | null;
  createdAt: Millis;
  updatedAt?: Millis; // last edit; a decision answer counts when this is before the deadline (#13724)
  /** PR head sha when the comment was made (GitHub layer; null/missing for control issue or when unknown). */
  prHeadSha?: string | null;
  holdLabelUnproven?: true; // active hold timestamp could not be verified: acknowledge budget holds only, do not remove label (#13786)
}

export type Hook =
  | 'admit'
  | 'admit_high_risk'
  | 'classify_unknown'
  | 'pause_resume'
  | 'train_go'
  | 'revert_offer';

export type Verdict =
  | 'admit'
  | 'hold'
  | 'pr'
  | 'flake'
  | 'infra'
  | 'keep_retrying'
  | 'go'
  | 'no_go'
  | 'open'
  | 'skip';

export type EjectReason = 'ci-failure' | 'conflict' | 'not-ready';

export type GrokEventKind =
  | 'pr.ready'
  | 'pr.ejected'
  | 'pr.conflict'
  | 'review.thread'
  | 'decision.requested'
  | 'main.red'
  | 'train.window';

export interface GrokEvent {
  kind: GrokEventKind;
  pr?: number;
  headSha?: string;
  reason?: string;
  detail?: string;
}

export type QueueCheckStatus = 'waiting' | 'queued' | 'testing' | 'held';

export type Action =
  /** Create `ref` on `base` (a commit sha) and squash-apply each PR head in order. */
  | { kind: 'buildBatch'; batchId: string; ref: string; base: string; prs: number[] }
  /** Squash-merge `pr` at `headSha`; the resulting `main` tree must equal `expectTree`. */
  | { kind: 'mergeEntry'; batchId: string; pr: number; headSha: string; expectTree: string }
  | { kind: 'rerunFailed'; runId: number }
  | { kind: 'eject'; pr: number; reason: EjectReason; evidence: string }
  | { kind: 'deleteRef'; name: string }
  | { kind: 'cancelRuns'; batchId: string; ref: string; sha: string } // a discarded batch's unfinished runs on `ref` at `sha`; best-effort
  | { kind: 'queueCheck'; pr: number; headSha: string; status: QueueCheckStatus; title: string; summary: string }
  | {
      kind: 'requestDecision';
      decisionId: string;
      hook: Hook;
      subject: number | 'queue';
      deadline: Millis | null;
      default: Verdict;
    }
  | { kind: 'emitEvent'; event: GrokEvent }
  | { kind: 'pause' | 'resume'; scope: PauseKind; reason: string }
  | { kind: 'startTrain'; train: 'weekly' | 'hotfix' }
  | { kind: 'alert'; severity: 'page' | 'info'; text: string }
  /** Add / remove labels on a PR (`/queue hold`, `/queue release`, budget holds). */
  | { kind: 'label'; pr: number; add: string[]; remove: string[] }
  /**
   * Post a comment: a reply to a `/queue` command (`inReplyTo` = its comment
   * id) or a notice such as a budget hold. Never shadowed: replies say when
   * report-only mode kept the effect from happening. `confirms`: see `reportFailures` (runtime/tick.ts).
   */
  | { kind: 'comment'; target: number | 'control'; inReplyTo: number | null; body: string; confirms?: { from: number; to: number; command: string } }
  /** QUEUE_ENABLED off: what the bot would have done. Never executed; logged for the replay diff. */
  | { kind: 'shadow'; would: MutatingAction };

export type ActionKind = Action['kind'];

/** Actions that change refs, merges, runs or PR state. Suppressed in report-only mode. */
export type MutatingAction = Extract<
  Action,
  {
    kind: 'buildBatch' | 'mergeEntry' | 'rerunFailed' | 'eject' | 'deleteRef' | 'cancelRuns' | 'pause' | 'resume' | 'startTrain' | 'label';
  }
>;

// ---------------------------------------------------------------------------
// Durable Object memory
// ---------------------------------------------------------------------------

export type BatchStatus = 'building' | 'testing';

export interface BatchEntry {
  pr: number;
  headSha: string;
  /** Tree after squash-applying this entry, recorded by the tree builder. */
  tree: string | null;
  /** Merged into `main` (set by `recordMerge` after the tree check passed). */
  merged: boolean;
  /** Commit it landed as (`recordMerge`); a partly merged batch stays valid only while `main` is still there. */
  mergeSha?: string;
  /** Clean merge refusals so far (`recordMergeRefused`); plan-batches.ts retries, then drops the batch. */
  mergeRefused?: { count: number; at: Millis; detail: string };
}

export interface BatchMemory {
  id: string;
  ref: string;
  /** Commit the batch was built on: `main` or the previous batch's tip. */
  baseSha: string;
  status: BatchStatus;
  entries: BatchEntry[];
  /** Tip commit of `ref` once built. */
  refSha: string | null;
  /** Tree of `refSha`, the tree CI tests; the last entry's `tree` must equal it before anything merges. */
  tipTree?: string | null;
  createdAt: Millis;
  /** When the tip was pushed and testing started. */
  testingSince: Millis | null;
  /** When the most recent entry in a partly merged batch landed (`recordMerge`), to bound landing waits. */
  lastMergedAt?: Millis;
  /** Contains a singleton (ceilings) PR: nothing runs beside it. */
  singleton: boolean;
  /** Set by `recordBuild` when an entry did not apply onto the batch base. */
  conflict: { pr: number; detail: string } | null;
  /** C-5: the action taken per failed run attempt (`<runId>#<attempt>`), so it is taken once. Optional for older memory. */
  failures?: Record<string, FailureRecord>;
  reruns?: number[]; // Runs whose failed jobs were rerun.
  /** Refused rerun requests per run id; a refusal does not use the rerun up (plan-failure.ts). */
  rerunRequests?: Record<string, { refused: number; at: Millis; detail: string }>;
  /** Fail-fast jobs already read and settled non-ejecting per run attempt (`<runId>#<attempt>`), so later ticks spend log excerpts on unread ones. */
  earlyChecked?: Record<string, string[]>;
}

/** What the failure policy did about one failed run attempt. `rerun`/`decide` keep the batch waiting. */
export interface FailureRecord {
  class: 'pr' | 'flake-suspect' | 'infra' | 'unknown';
  action: 'rerun' | 'decide' | 'eject' | 'breaker' | 'rebuild' | 'bisect';
  rule: string;
  decisionId?: string;
  timeoutRunIds?: number[]; // Runs that spent their timeout retry (#15101).
  /** Sorted unique gated job names already covered by an early `decide` record (fail-fast). */
  failedJobs?: string[];
}

export interface EntryMemory {
  /** First tick at which the PR was ready; FIFO key. Null while not ready. */
  readySince: Millis | null;
  /** The head the readiness / admission applies to. */
  headSha: string;
  /** Admitted to the queue (admit hook answered or defaulted). */
  admitted: boolean;
  /** Pending or answered admit decision for this head, if any. */
  admitDecisionId: string | null;
  /** Hook `admitted` / `admitDecisionId` came from; a label change that selects the other hook voids them. Optional for older memory. */
  admitHook?: 'admit' | 'admit_high_risk';
  /** Head that was ejected for a CI failure or conflict; not re-admitted until the head changes. */
  ejectedHead: string | null;
  /** Bisect group after a multi-PR batch failed for real (batching.ts): batched only with its group. */
  group?: string;
  speculativeConflict?: { baseSha: string; prefix: Array<{ pr: number; headSha: string }> };
}
export interface DecisionMemory {
  id: string;
  hook: Hook;
  subject: number | 'queue';
  /** Head the decision is about, for PR subjects. A new head voids it. */
  headSha: string | null;
  requestedAt: Millis;
  deadline: Millis | null;
  default: Verdict;
  /** Set by the decision handler (C-7) when an in-time answer arrives. */
  answer: Verdict | null;
}

/**
 * Why the queue is paused, which decides what still happens:
 * - `manual` (`/queue pause` or a Grok `pause_resume` decision): no new batch starts; running batches finish and merge in order when green.
 * - `safety` (tree mismatch after a merge, `main` moved outside the queue, the infra circuit breaker, a merge
 *   whose outcome is unknown): nothing merges and nothing starts until a human resumes the safety pause explicitly.
 * Both can be set at once; safety wins.
 */
export type PauseKind = 'manual' | 'safety';
export type ManualPauseSource = 'command' | 'grok';
export type SafetyCause = 'base-moved' | 'tree-mismatch' | 'breaker' | 'merge-unknown';

export interface ManualPause {
  kind: 'manual';
  source: ManualPauseSource;
  reason: string;
  since: Millis;
}

export interface SafetyPause {
  kind: 'safety';
  cause: SafetyCause;
  reason: string;
  since: Millis;
}

export type Pause = ManualPause | SafetyPause;

export interface DoMemory {
  /** `main` as of the queue's last merge or adoption. Null until first tick. */
  baseSha: string | null;
  /**
   * Queue tip whose tree `main` is known to equal after the queue's last merge (the squash commit differs from
   * the tip, the tree does not). A batch stacked on that tip stays valid. Cleared when `main` is adopted afresh.
   */
  baseEquivalent: string | null;
  /** Each kind is tracked separately so lifting one never lifts the other. */
  pause: { manual: ManualPause | null; safety: SafetyPause | null };
  /** Active batches, in stack order (index 0 sits on `main`). */
  batches: BatchMemory[];
  entries: Record<string, EntryMemory>;
  decisions: DecisionMemory[];
  /** Priority overrides from `/queue priority`, keyed by PR number. */
  priorities: Record<string, Priority>;
  /** Last `Queue` check posted per PR, so unchanged checks are not reposted. */
  lastCheck: Record<string, { headSha: string; status: QueueCheckStatus; title: string }>;
  counters: { batchSeq: number; decisionSeq: number; consecutiveInfra: number };
  /** Grok budgets and retries (G-5, C-6). Optional so older stored memory still loads. */
  grok?: GrokMemory;
  /** Last PR outcomes of queue testing, oldest first: the failure rate behind the batch size (batching.ts). */
  recentOutcomes?: Array<'merged' | 'failed'>;
}

export interface GrokMemory {
  /** PRs on a budget hold: the reason, when it started. Re-applied while over budget. */
  budgetHolds: Record<string, { reason: string; since: Millis }>;
  /** An unmarked `/queue release` by a writer on a budget-held PR: Grok commits up to this time no longer count for it. */
  budgetAcks: Record<string, Millis>;
  /** Marker-carrying `/queue retry` per PR head, limited by `max_attempts_per_finding`. */
  retries: Record<string, { headSha: string; count: number }>;
}

export interface World {
  now: Millis;
  base: { ref: 'main'; sha: string; tree: string };
  /** Parsed `.github/queue-bot.yml` at `base.sha`. */
  policy: QueuePolicy;
  /** `grokKill: 'unknown'` fails closed and is treated as `on`. */
  switches: { queueEnabled: boolean; grokKill: 'on' | 'off' | 'unknown' };
  prs: PrState[]; // open PRs with a queue label, plus any PR still referenced by a batch
  prsIncomplete?: boolean; // a PR node came back null: a queue entry missing from `prs` may still be open (#13700)
  closedPrs?: number[]; // batch PRs read as closed or merged: known gone even under `prsIncomplete` (#13704 review)
  queueRefs: { name: string; sha: string }[];
  runs: RunState[];
  commands: Command[];
  memory: DoMemory;
}

export function emptyMemory(): DoMemory {
  return {
    baseSha: null,
    baseEquivalent: null,
    pause: { manual: null, safety: null },
    batches: [],
    entries: {},
    decisions: [],
    priorities: {},
    lastCheck: {},
    counters: { batchSeq: 0, decisionSeq: 0, consecutiveInfra: 0 },
    grok: emptyGrokMemory(),
  };
}

export function emptyGrokMemory(): GrokMemory {
  return { budgetHolds: {}, budgetAcks: {}, retries: {} };
}

/** The pause that governs this tick: safety wins over manual. */
export function activePause(memory: DoMemory): Pause | null {
  return memory.pause.safety ?? memory.pause.manual;
}
