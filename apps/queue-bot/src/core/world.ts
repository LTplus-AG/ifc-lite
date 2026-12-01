/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The queue bot's data model. `World` is everything one tick knows; `plan`
 * turns it into `Action`s. Nothing in `src/core` performs I/O: the GitHub
 * module builds a `World`, the runtime applies the actions and records their
 * outcomes in `DoMemory` through the reducers in `memory.ts`.
 *
 * Shape follows the build plan (WS-C). Refinements are listed in the
 * package README under "Data model changes".
 */

import type { QueuePolicy } from './policy.js';

export type { QueuePolicy } from './policy.js';

/** Unix epoch milliseconds. */
export type Millis = number;

export type CheckState = 'success' | 'failure' | 'pending' | 'skipped' | 'missing';

/**
 * GitHub's `mergeable_state`, folded. `blocked` is what every PR reports while
 * the `main` ruleset lets only the queue App update `main`, so readiness
 * treats it like `clean`.
 */
export type Mergeable = 'clean' | 'dirty' | 'unknown' | 'blocked';

/** Ordering rank, highest first: hotfix > release train > high > normal. */
export type Priority = 'hotfix' | 'train' | 'high' | 'normal';

export interface PrState {
  number: number;
  headSha: string;
  /** Head branch name, e.g. `changeset-release/train-3` (release-train PRs). */
  headRef: string;
  headRepoIsFork: boolean;
  /** Fork PRs only: a maintainer approved the workflow runs for this head. */
  forkWorkflowsApproved: boolean;
  draft: boolean;
  labels: string[];
  mergeable: Mergeable;
  /** Check name to state, for the PR head. A check never reported is `missing`. */
  checks: Record<string, CheckState>;
  unresolvedThreads: number;
  reviewPostedAtHead: boolean;
  /** Changed paths, for singleton (ceilings) and release rules. */
  changesFiles: string[];
}

export type RunStatus = 'queued' | 'in_progress' | 'completed';
export type JobConclusion =
  | 'success'
  | 'failure'
  | 'cancelled'
  | 'timed_out'
  | 'skipped'
  | 'neutral'
  | null;

export interface JobState {
  /** Check / job name, e.g. `Viewer tests (shard 0)`. */
  name: string;
  status: RunStatus;
  conclusion: JobConclusion;
  /** Name of the first failed step, when the job failed inside a step. */
  failedStep?: string;
  /** Last lines of the failed step's log, for classification. Bounded by the reader. */
  logExcerpt?: string;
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
  | { kind: 'pause' | 'resume'; reason: string }
  | { kind: 'startTrain'; train: 'weekly' | 'hotfix' }
  | { kind: 'alert'; severity: 'page' | 'info'; text: string }
  /** QUEUE_ENABLED off: what the bot would have done. Never executed; logged for the replay diff. */
  | { kind: 'shadow'; would: MutatingAction };

export type ActionKind = Action['kind'];

/** Actions that change refs, merges, runs or PR state. Suppressed in report-only mode. */
export type MutatingAction = Extract<
  Action,
  { kind: 'buildBatch' | 'mergeEntry' | 'rerunFailed' | 'eject' | 'deleteRef' | 'pause' | 'resume' | 'startTrain' }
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
  createdAt: Millis;
  /** When the tip was pushed and testing started. */
  testingSince: Millis | null;
  /** Contains a singleton (ceilings) PR: nothing runs beside it. */
  singleton: boolean;
  /** Set by `recordBuild` when an entry did not apply onto the batch base. */
  conflict: { pr: number; detail: string } | null;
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
  /** Head that was ejected for a CI failure or conflict; not re-admitted until the head changes. */
  ejectedHead: string | null;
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

export type PauseKind = 'base-moved' | 'manual' | 'breaker' | 'tree-mismatch';

export interface DoMemory {
  /** `main` as of the queue's last merge or adoption. Null until first tick. */
  baseSha: string | null;
  /**
   * Queue tip whose tree `main` is known to equal after the queue's last merge
   * (the squash commit differs from the tip, the tree does not). A batch
   * stacked on that tip stays valid. Cleared when `main` is adopted afresh.
   */
  baseEquivalent: string | null;
  paused: { kind: PauseKind; reason: string; since: Millis } | null;
  /** Active batches, in stack order (index 0 sits on `main`). */
  batches: BatchMemory[];
  entries: Record<string, EntryMemory>;
  decisions: DecisionMemory[];
  /** Priority overrides from `/queue priority`, keyed by PR number. */
  priorities: Record<string, Priority>;
  /** Last `Queue` check posted per PR, so unchanged checks are not reposted. */
  lastCheck: Record<string, { headSha: string; status: QueueCheckStatus; title: string }>;
  counters: { batchSeq: number; decisionSeq: number; consecutiveInfra: number };
}

export interface World {
  now: Millis;
  base: { ref: 'main'; sha: string; tree: string };
  /** Parsed `.github/queue-bot.yml` at `base.sha`. */
  policy: QueuePolicy;
  /** `grokKill: 'unknown'` fails closed and is treated as `on`. */
  switches: { queueEnabled: boolean; grokKill: 'on' | 'off' | 'unknown' };
  /** Open PRs with a queue label, plus any PR still referenced by a batch. */
  prs: PrState[];
  queueRefs: { name: string; sha: string }[];
  runs: RunState[];
  commands: Command[];
  memory: DoMemory;
}

export function emptyMemory(): DoMemory {
  return {
    baseSha: null,
    baseEquivalent: null,
    paused: null,
    batches: [],
    entries: {},
    decisions: [],
    priorities: {},
    lastCheck: {},
    counters: { batchSeq: 0, decisionSeq: 0, consecutiveInfra: 0 },
  };
}
