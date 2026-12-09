/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Strict parser for `.github/queue-bot.yml` (build plan §4.1). Unknown keys,
 * wrong types and out-of-range values throw `PolicyError` naming the path, so
 * a typo in a policy PR fails its tests instead of silently disabling a rule.
 */

import { parse as parseYaml } from 'yaml';

import { HOOK_VERDICTS } from './commands.js';
import type { GrokEventKind, Hook, Verdict } from './world.js';

export interface HookPolicy {
  /** Seconds to wait for an answer; null waits indefinitely. */
  deadlineS: number | null;
  default: Verdict;
}

export interface QueuePolicy {
  version: 1;
  base: string;
  labels: { queue: string[]; hold: string; hotfix: string; halt: string };
  controlIssue: number;
  /** Optional (default []). GitHub logins allowed to confirm gated actions such as workflow changes. */
  maintainers: string[];
  readiness: {
    requiredPrChecks: string[];
    /**
     * Optional (default false). Also require the `Review posted` check run to be
     * green on the PR's current head. Mergify's gate today does not: it asks for
     * `PR review signal`, zero unresolved threads and `PR viewer selection` not
     * failing or pending, so false matches it.
     */
    requireReviewPostedAtHead: boolean;
    requireZeroUnresolvedThreads: boolean;
    viewerSelectionStatus: string | null;
    coderabbitBlocking: 'never' | 'risk_high_only' | 'always';
    /**
     * Optional (default `require_maintainer_confirm`). A PR changing
     * `.github/workflows/**` waits for a maintainer's `/queue approve-workflows`
     * at its current head. GitHub cannot block workflow pushes on a public repo.
     */
    workflowChanges: 'allow' | 'require_maintainer_confirm';
  };
  queueRef: {
    prefix: string;
    requiredChecks: string[];
    batchTimeoutMin: number;
    /**
     * Optional (default []: off). Job-name patterns (`*` matches any run of
     * characters) for the jobs a required aggregate check gates: any one of
     * them ending `failure` or `timed_out` fails that aggregate, so the queue
     * acts on it before the aggregate reports (core/plan-fail-fast.ts). Only
     * jobs whose failure the aggregate turns into its own failure belong here,
     * never advisory or continue-on-error ones; test/fail-fast-jobs.test.ts
     * derives the list from test.yml's `needs:` and holds the key to it.
     */
    failFastJobs: string[];
  };
  batching: { maxSize: number; minSize: number; adaptiveBelowFailureRate: number; parallel: number };
  singletons: { paths: string[] };
  failure: {
    rerunFlakeOnce: boolean;
    /**
     * Optional (default false). A failure that only the catch-all rule ("a
     * named step failed") calls `pr`, with no signature behind it, is treated
     * as a flake suspect: its failed jobs are rerun once, and a second failure
     * is `pr`. For CI whose flakes print nothing recognisable (the sandbox
     * mirror); ifc-lite keeps it off so a real failure ejects at once.
     */
    rerunUnclassifiedOnce: boolean;
    infraBreakerConsecutive: number;
    infraSignatures: string[];
    /** Optional (default []). Regexes marking a failure as a flake suspect. */
    flakeSignatures: string[];
    /** Optional. Step names whose failure is a runner/setup problem, not the PR. */
    setupSteps: string[];
  };
  hooks: {
    admit: HookPolicy;
    admitHighRisk: HookPolicy;
    classifyUnknown: HookPolicy;
    pauseResume: HookPolicy;
    trainGo: HookPolicy;
    revertOffer: HookPolicy;
  };
  train: { weeklyCron: string; lane: string };
  grok: {
    relayEvents: GrokEventKind[];
    maxAttemptsPerFinding: number;
    maxPushesPerPrPerDay: number;
    maxConcurrentFixes: number;
  };
  merge: {
    method: 'squash';
    message: { title: 'pr-title'; body: 'pr-body'; trailers: 'co-authored-by'[] };
  };
}

export const DEFAULT_SETUP_STEPS: readonly string[] = ['Set up job', 'Set up runner', 'Initialize containers'];

const GROK_EVENTS: readonly GrokEventKind[] = [
  'pr.ready',
  'pr.ejected',
  'pr.conflict',
  'review.thread',
  'decision.requested',
  'main.red',
  'train.window',
];

const ROOT_KEYS = [
  'version',
  'base',
  'labels',
  'control_issue',
  'readiness',
  'queue_ref',
  'batching',
  'singletons',
  'failure',
  'hooks',
  'train',
  'grok',
  'merge',
] as const;

export class PolicyError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`queue-bot policy: ${path}: ${message}`);
    this.name = 'PolicyError';
  }
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Reads an object node and rejects keys outside `required` ∪ `optional`. */
function obj(v: unknown, path: string, required: readonly string[], optional: readonly string[] = []): Obj {
  if (!isObj(v)) throw new PolicyError(path, 'expected a mapping');
  const known = new Set([...required, ...optional]);
  for (const k of Object.keys(v)) {
    if (!known.has(k)) throw new PolicyError(`${path}.${k}`, 'unknown key');
  }
  for (const k of required) {
    if (!(k in v)) throw new PolicyError(`${path}.${k}`, 'missing required key');
  }
  return v;
}

function str(v: unknown, path: string): string {
  if (typeof v !== 'string' || v.length === 0) throw new PolicyError(path, 'expected a non-empty string');
  return v;
}

function bool(v: unknown, path: string): boolean {
  if (typeof v !== 'boolean') throw new PolicyError(path, 'expected true or false');
  return v;
}

function int(v: unknown, path: string, min: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) {
    throw new PolicyError(path, `expected an integer >= ${min}`);
  }
  return v;
}

function ratio(v: unknown, path: string): number {
  if (typeof v !== 'number' || !(v >= 0 && v <= 1)) throw new PolicyError(path, 'expected a number in [0, 1]');
  return v;
}

function strList(v: unknown, path: string, opts: { nonEmpty?: boolean } = {}): string[] {
  if (!Array.isArray(v)) throw new PolicyError(path, 'expected a list');
  if (opts.nonEmpty && v.length === 0) throw new PolicyError(path, 'expected at least one entry');
  const out = v.map((x, i) => str(x, `${path}[${i}]`));
  if (new Set(out).size !== out.length) throw new PolicyError(path, 'duplicate entry');
  return out;
}

function oneOf<T extends string>(v: unknown, path: string, allowed: readonly T[]): T {
  const found = allowed.find((a) => a === v);
  if (found === undefined) throw new PolicyError(path, `expected one of ${allowed.join(', ')}`);
  return found;
}

function regexList(v: unknown, path: string): string[] {
  const list = strList(v, path);
  list.forEach((src, i) => {
    try {
      new RegExp(src);
    } catch (err) {
      throw new PolicyError(`${path}[${i}]`, `invalid regular expression: ${(err as Error).message}`);
    }
  });
  return list;
}

/** A hook's default must be one of that hook's own verdicts, or the PR / batch it guards never moves. */
function hook(v: unknown, path: string, name: Hook): HookPolicy {
  if (!Array.isArray(v) || v.length !== 2) throw new PolicyError(path, 'expected [deadline_s | null, default]');
  const [deadline, def] = v as unknown[];
  const deadlineS = deadline === null ? null : int(deadline, `${path}[0]`, 0);
  return { deadlineS, default: oneOf(def, `${path}[1]`, HOOK_VERDICTS[name]) };
}

/** Parses already-loaded YAML/JSON data. Throws `PolicyError` on any violation. */
export function parsePolicyData(data: unknown): QueuePolicy {
  const root = obj(data, '$', ROOT_KEYS, ['maintainers']);
  if (root.version !== 1) throw new PolicyError('$.version', 'only version 1 is supported');

  const labels = obj(root.labels, '$.labels', ['queue', 'hold', 'hotfix', 'halt']);
  const readiness = obj(
    root.readiness,
    '$.readiness',
    ['required_pr_checks', 'require_zero_unresolved_threads'],
    ['require_review_posted_at_head', 'viewer_selection_status', 'coderabbit_blocking', 'workflow_changes'],
  );
  const queueRef = obj(root.queue_ref, '$.queue_ref', ['prefix', 'required_checks', 'batch_timeout_min'], ['fail_fast_jobs']);
  const batching = obj(root.batching, '$.batching', ['max_size', 'adaptive_below_failure_rate', 'parallel'], ['min_size']);
  const singletons = obj(root.singletons, '$.singletons', ['paths']);
  const failure = obj(
    root.failure,
    '$.failure',
    ['rerun_flake_once', 'infra_breaker_consecutive', 'infra_signatures'],
    ['flake_signatures', 'setup_steps', 'rerun_unclassified_once'],
  );
  const hooks = obj(root.hooks, '$.hooks', [
    'admit',
    'admit_high_risk',
    'classify_unknown',
    'pause_resume',
    'train_go',
    'revert_offer',
  ]);
  const train = obj(root.train, '$.train', ['weekly_cron', 'lane']);
  const grok = obj(root.grok, '$.grok', [
    'relay_events',
    'max_attempts_per_finding',
    'max_pushes_per_pr_per_day',
    'max_concurrent_fixes',
  ]);
  const merge = obj(root.merge, '$.merge', ['method', 'message']);
  const message = obj(merge.message, '$.merge.message', ['title', 'body', 'trailers']);

  const prefix = str(queueRef.prefix, '$.queue_ref.prefix');
  if (!prefix.endsWith('/')) throw new PolicyError('$.queue_ref.prefix', 'must end with "/"');

  const maintainers = root.maintainers === undefined ? [] : strList(root.maintainers, '$.maintainers');
  const workflowChanges =
    readiness.workflow_changes === undefined
      ? 'require_maintainer_confirm'
      : oneOf(readiness.workflow_changes, '$.readiness.workflow_changes', ['allow', 'require_maintainer_confirm'] as const);
  if (workflowChanges === 'require_maintainer_confirm' && maintainers.length === 0) {
    throw new PolicyError('$.maintainers', 'workflow_changes: require_maintainer_confirm needs at least one maintainer');
  }

  const maxSize = int(batching.max_size, '$.batching.max_size', 1);
  const minSize = batching.min_size === undefined ? 1 : int(batching.min_size, '$.batching.min_size', 1);
  if (minSize > maxSize) throw new PolicyError('$.batching.min_size', 'must be <= max_size');
  const weeklyCron = str(train.weekly_cron, '$.train.weekly_cron');
  if (weeklyCron.trim().split(/\s+/).length !== 5) {
    throw new PolicyError('$.train.weekly_cron', 'expected a five-field cron expression');
  }

  return {
    version: 1,
    base: str(root.base, '$.base'),
    labels: {
      queue: strList(labels.queue, '$.labels.queue', { nonEmpty: true }),
      hold: str(labels.hold, '$.labels.hold'),
      hotfix: str(labels.hotfix, '$.labels.hotfix'),
      halt: str(labels.halt, '$.labels.halt'),
    },
    controlIssue: int(root.control_issue, '$.control_issue', 0),
    maintainers,
    readiness: {
      requiredPrChecks: strList(readiness.required_pr_checks, '$.readiness.required_pr_checks'),
      requireReviewPostedAtHead:
        readiness.require_review_posted_at_head === undefined
          ? false
          : bool(readiness.require_review_posted_at_head, '$.readiness.require_review_posted_at_head'),
      requireZeroUnresolvedThreads: bool(
        readiness.require_zero_unresolved_threads,
        '$.readiness.require_zero_unresolved_threads',
      ),
      viewerSelectionStatus:
        readiness.viewer_selection_status === undefined
          ? null
          : str(readiness.viewer_selection_status, '$.readiness.viewer_selection_status'),
      coderabbitBlocking:
        readiness.coderabbit_blocking === undefined
          ? 'risk_high_only'
          : oneOf(readiness.coderabbit_blocking, '$.readiness.coderabbit_blocking', [
              'never',
              'risk_high_only',
              'always',
            ] as const),
      workflowChanges,
    },
    queueRef: {
      prefix,
      requiredChecks: strList(queueRef.required_checks, '$.queue_ref.required_checks', { nonEmpty: true }),
      batchTimeoutMin: int(queueRef.batch_timeout_min, '$.queue_ref.batch_timeout_min', 1),
      failFastJobs: queueRef.fail_fast_jobs === undefined ? [] : strList(queueRef.fail_fast_jobs, '$.queue_ref.fail_fast_jobs'),
    },
    batching: {
      maxSize,
      minSize,
      adaptiveBelowFailureRate: ratio(batching.adaptive_below_failure_rate, '$.batching.adaptive_below_failure_rate'),
      parallel: int(batching.parallel, '$.batching.parallel', 1),
    },
    singletons: { paths: strList(singletons.paths, '$.singletons.paths') },
    failure: {
      rerunFlakeOnce: bool(failure.rerun_flake_once, '$.failure.rerun_flake_once'),
      rerunUnclassifiedOnce:
        failure.rerun_unclassified_once === undefined
          ? false
          : bool(failure.rerun_unclassified_once, '$.failure.rerun_unclassified_once'),
      infraBreakerConsecutive: int(failure.infra_breaker_consecutive, '$.failure.infra_breaker_consecutive', 1),
      infraSignatures: regexList(failure.infra_signatures, '$.failure.infra_signatures'),
      flakeSignatures:
        failure.flake_signatures === undefined ? [] : regexList(failure.flake_signatures, '$.failure.flake_signatures'),
      setupSteps:
        failure.setup_steps === undefined
          ? [...DEFAULT_SETUP_STEPS]
          : strList(failure.setup_steps, '$.failure.setup_steps'),
    },
    hooks: {
      admit: hook(hooks.admit, '$.hooks.admit', 'admit'),
      admitHighRisk: hook(hooks.admit_high_risk, '$.hooks.admit_high_risk', 'admit_high_risk'),
      classifyUnknown: hook(hooks.classify_unknown, '$.hooks.classify_unknown', 'classify_unknown'),
      pauseResume: hook(hooks.pause_resume, '$.hooks.pause_resume', 'pause_resume'),
      trainGo: hook(hooks.train_go, '$.hooks.train_go', 'train_go'),
      revertOffer: hook(hooks.revert_offer, '$.hooks.revert_offer', 'revert_offer'),
    },
    train: { weeklyCron, lane: str(train.lane, '$.train.lane') },
    grok: {
      relayEvents: strList(grok.relay_events, '$.grok.relay_events').map((e, i) =>
        oneOf(e, `$.grok.relay_events[${i}]`, GROK_EVENTS),
      ),
      maxAttemptsPerFinding: int(grok.max_attempts_per_finding, '$.grok.max_attempts_per_finding', 0),
      maxPushesPerPrPerDay: int(grok.max_pushes_per_pr_per_day, '$.grok.max_pushes_per_pr_per_day', 0),
      maxConcurrentFixes: int(grok.max_concurrent_fixes, '$.grok.max_concurrent_fixes', 0),
    },
    merge: {
      method: oneOf(merge.method, '$.merge.method', ['squash'] as const),
      message: {
        title: oneOf(message.title, '$.merge.message.title', ['pr-title'] as const),
        body: oneOf(message.body, '$.merge.message.body', ['pr-body'] as const),
        trailers: strList(message.trailers, '$.merge.message.trailers').map((t, i) =>
          oneOf(t, `$.merge.message.trailers[${i}]`, ['co-authored-by'] as const),
        ),
      },
    },
  };
}

/** Parses the policy file text. YAML syntax errors and duplicate keys throw `PolicyError`. */
export function parsePolicy(text: string): QueuePolicy {
  let data: unknown;
  try {
    data = parseYaml(text, { uniqueKeys: true, strict: true });
  } catch (err) {
    throw new PolicyError('$', `invalid YAML: ${(err as Error).message}`);
  }
  return parsePolicyData(data);
}
